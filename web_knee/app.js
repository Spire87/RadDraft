/**
 * KneeRadDraft MVP - 膝关节 CT / MRI 辅助报告引擎（15 常见病多选 + 跨病种防冲突 + 纯阳性印象）
 */

const NORMAL_MODE_ID = "__normal__";
const STORAGE_KEY_SETTINGS = "knee_raddraft_settings_v1";
const IS_STANDALONE = Boolean(window.__STANDALONE_SCHEMAS__);

const state = {
  l1Base: null,
  l2Diseases: null,
  side: "右膝",
  protocolKey: "mri_plain",
  styleKey: "standard",
  activeCategory: "全部",
  searchQuery: "",
  highlightEnabled: true,
  activeView: "semantic",
  isNormalMode: false,
  selectedDiseaseIds: [],
  slotsByDisease: {},
  negStates: {},
  selectedIncidentals: new Set(),
  lastAutoReport: {
    technique: "",
    findingsPlain: "",
    impressionPlain: ""
  },
  manualEditsDirty: false,
  customAiOverride: null,
  settings: {
    baseUrl: "",
    model: "",
    apiKey: "",
    styleSample: ""
  }
};

const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.remove("show"), 2600);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function highlightPlaceholders(escapedHtml) {
  return escapedHtml.replace(/(\[[^\]]*__[^\]]*\])/g, '<span class="seg-placeholder">$1</span>');
}

function applySide(text) {
  return String(text || "").replaceAll("{side}", state.side);
}

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_SETTINGS);
    if (raw) Object.assign(state.settings, JSON.parse(raw));
  } catch {
    // ignore
  }
  $("llmBaseUrl").value = state.settings.baseUrl || "";
  $("llmModel").value = state.settings.model || "";
  $("llmApiKey").value = state.settings.apiKey || "";
  $("personalStyleSample").value = state.settings.styleSample || "";
}

function saveSettings() {
  state.settings.baseUrl = $("llmBaseUrl").value.trim();
  state.settings.model = $("llmModel").value.trim();
  state.settings.apiKey = $("llmApiKey").value.trim();
  state.settings.styleSample = $("personalStyleSample").value.trim();
  localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(state.settings));
  $("settingsDialog").close();
  showToast("个人风格与 LLM 配置已保存");
}

function getDiseaseById(id) {
  return state.l2Diseases?.diseases.find((d) => d.id === id) || null;
}

function getSelectedDiseases() {
  if (state.isNormalMode) return [];
  return state.selectedDiseaseIds.map(getDiseaseById).filter(Boolean);
}

function getIncidentals() {
  return state.l2Diseases?.incidental_library || [];
}

function ensureDiseaseInitialized(diseaseId, forceClearSlots = false) {
  const disease = getDiseaseById(diseaseId);
  if (!disease) return;

  if (!state.slotsByDisease[diseaseId] || forceClearSlots) {
    const map = {};
    disease.positive_slots.forEach((s) => {
      map[s.key] = "";
    });
    state.slotsByDisease[diseaseId] = map;
  }

  disease.pertinent_negatives.forEach((pn) => {
    if (!state.negStates[pn.id]) {
      state.negStates[pn.id] = {
        status: "unverified_neg",
        customPositiveText: pn.positive_override_template
      };
    }
  });
}

function setNormalMode() {
  state.isNormalMode = true;
  state.selectedDiseaseIds = [];
  state.customAiOverride = null;
  state.manualEditsDirty = false;
  renderAllPanels();
}

function setSelectedDiseases(diseaseIds, forceClearSlots = false) {
  const unique = [...new Set(diseaseIds)].filter((id) => Boolean(getDiseaseById(id)));
  if (unique.length === 0) {
    setNormalMode();
    return;
  }
  state.isNormalMode = false;
  state.selectedDiseaseIds = unique;
  state.customAiOverride = null;
  unique.forEach((id) => ensureDiseaseInitialized(id, forceClearSlots));
  state.manualEditsDirty = false;
  renderAllPanels();
}

function toggleDiseaseSelection(diseaseId) {
  state.customAiOverride = null;
  if (state.isNormalMode) {
    setSelectedDiseases([diseaseId], false);
    return;
  }
  if (state.selectedDiseaseIds.includes(diseaseId)) {
    const remaining = state.selectedDiseaseIds.filter((id) => id !== diseaseId);
    if (remaining.length === 0) setNormalMode();
    else setSelectedDiseases(remaining, false);
  } else {
    setSelectedDiseases([...state.selectedDiseaseIds, diseaseId], false);
  }
}

function renderAllPanels() {
  renderCategoryTabs();
  renderDiseasePills();
  renderSlotEditors();
  renderNegativesChecklist();
  renderReport();
}

/* ==================== 1. 跨病种冲突与去重引擎 ==================== */

function evaluateNegativesMeta(selectedDiseases) {
  const conflictRules = state.l2Diseases?.conflict_rules || {};
  const dedupeTopics = state.l2Diseases?.dedupe_topics || {};
  const selectedIdSet = new Set(selectedDiseases.map((d) => d.id));
  const meta = {};

  for (const d of selectedDiseases) {
    for (const pn of d.pertinent_negatives) {
      const conflictIds = conflictRules[pn.id] || [];
      const conflictingDiseases = conflictIds
        .filter((cid) => cid !== d.id && selectedIdSet.has(cid))
        .map(getDiseaseById)
        .filter(Boolean);
      meta[pn.id] = { conflictWith: conflictingDiseases, dedupedBy: null };
    }
  }

  const seenTopics = {};
  for (const d of selectedDiseases) {
    for (const pn of d.pertinent_negatives) {
      if (meta[pn.id].conflictWith.length > 0) continue;
      const st = state.negStates[pn.id];
      if (!st || st.status === "skipped" || st.status === "flipped_pos") continue;
      const topic = dedupeTopics[pn.id];
      if (!topic) continue;
      if (seenTopics[topic]) {
        meta[pn.id].dedupedBy = seenTopics[topic].diseaseName;
      } else {
        seenTopics[topic] = { pnId: pn.id, diseaseName: d.short_name };
      }
    }
  }

  return meta;
}

/* ==================== 2. 膝关节短句智能解析（支持多病种 + 侧别 + 尺寸） ==================== */

function detectDiseasesFromText(text) {
  const lower = text.toLowerCase();
  const scored = [];
  for (const d of state.l2Diseases.diseases) {
    let score = 0;
    for (const kw of d.keywords) {
      if (lower.includes(kw.toLowerCase())) {
        score += kw.length >= 3 ? 3 : 2;
      }
    }
    if (score > 0) scored.push({ disease: d, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.map((s) => s.disease);
}

function extractSize(text) {
  const match = text.match(/(\d+(?:\.\d+)?(?:\s*[×xX*]\s*\d+(?:\.\d+)?)?\s*(?:mm|cm|毫米|厘米))/i);
  if (!match) return "";
  let raw = match[1].replace(/\s+/g, "");
  if (/cm|厘米/i.test(raw)) {
    const num = parseFloat(raw);
    if (!Number.isNaN(num)) return `${Math.round(num * 10)}mm`;
  }
  return raw.replace(/毫米/g, "mm");
}

function extractPrelimDx(text) {
  const match = text.match(/(?:初步)?(?:考虑|拟诊|提示|倾向于?|符合|诊断为?)([^，。；\n]+)/);
  return match && match[1] ? match[1].trim() : "";
}

function extractSlotsForDisease(disease, clauseText) {
  ensureDiseaseInitialized(disease.id, false);
  const slotMap = state.slotsByDisease[disease.id];
  const size = extractSize(clauseText);
  const prelim = extractPrelimDx(clauseText);

  if (prelim && "prelim_dx" in slotMap) slotMap.prelim_dx = prelim;
  if (size && "size_mm" in slotMap) slotMap.size_mm = size;

  switch (disease.id) {
    case "meniscal_tear": {
      const mLoc = clauseText.match(/(?:内侧|外侧)半月板(?:前角|后角|体部(?:及[前后]角)?)?/);
      if (mLoc) slotMap.location = mLoc[0];
      if (/水平撕裂/.test(clauseText)) slotMap.tear_pattern = "线状高信号达关节面（水平撕裂）";
      else if (/斜行撕裂/.test(clauseText)) slotMap.tear_pattern = "斜行高信号达关节面（斜行撕裂）";
      else if (/纵行撕裂|纵裂/.test(clauseText)) slotMap.tear_pattern = "垂直高信号达关节面（纵行撕裂）";
      else if (/复合撕裂/.test(clauseText)) slotMap.tear_pattern = "复合撕裂伴形态不规整";
      else if (/线状高信号|撕裂/.test(clauseText)) slotMap.tear_pattern = "线状高信号影达关节面（Stoller III 级）";
      break;
    }
    case "acl_tear": {
      if (/完全撕裂|完全断裂/.test(clauseText)) slotMap.tear_grade = "完全撕裂";
      else if (/部分撕裂/.test(clauseText)) slotMap.tear_grade = "部分撕裂";
      const signs = [];
      if (/中段/.test(clauseText)) signs.push("中段");
      if (/股骨止点/.test(clauseText)) signs.push("股骨止点区");
      if (/连续性中断|断裂/.test(clauseText)) signs.push("连续性中断");
      if (/增粗/.test(clauseText)) signs.push("纤维松弛增粗");
      if (/高信号/.test(clauseText)) signs.push("伴 PDWI/T2WI 高信号");
      if (signs.length) slotMap.site_signs = signs.join("、");
      if (/对吻|骨挫伤|骨髓水肿/.test(clauseText)) {
        slotMap.bone_bruise = "股骨外侧髁及胫骨平台外侧后缘见典型对吻骨髓水肿（骨挫伤）";
      }
      break;
    }
    case "pcl_tear": {
      if (/完全撕裂|完全断裂/.test(clauseText)) slotMap.tear_grade = "完全撕裂";
      else if (/部分撕裂/.test(clauseText)) slotMap.tear_grade = "部分撕裂";
      else if (/撕脱/.test(clauseText)) slotMap.tear_grade = "胫骨止点撕脱损伤";
      if (/增粗|中断|高信号/.test(clauseText)) {
        slotMap.site_signs = "体部明显增粗、纤维连续性中断伴 PDWI 高信号";
      }
      break;
    }
    case "collateral_ligament_injury": {
      if (/内侧副韧带|mcl/i.test(clauseText)) slotMap.ligament_side = "内侧副韧带（MCL）";
      else if (/外侧副韧带|lcl/i.test(clauseText)) slotMap.ligament_side = "外侧副韧带（LCL）";
      if (/iii级|3级|完全断裂/i.test(clauseText)) slotMap.injury_grade = "III 级损伤（完全断裂、回缩）";
      else if (/ii级|2级|部分/i.test(clauseText)) slotMap.injury_grade = "II 级损伤（部分纤维中断、增粗伴高信号）";
      else if (/i级|1级|水肿/i.test(clauseText)) slotMap.injury_grade = "I 级损伤（韧带连续完整，周围水肿）";
      break;
    }
    case "knee_osteoarthritis": {
      if (/内侧/.test(clauseText)) slotMap.compartment = "内侧胫股间室为主";
      else if (/外侧/.test(clauseText)) slotMap.compartment = "外侧胫股间室为主";
      else if (/髌股/.test(clauseText)) slotMap.compartment = "髌股间室为主";
      else slotMap.compartment = "全膝三间室（以内侧为著）";
      const s = [];
      if (/间隙.*窄/.test(clauseText)) s.push("关节间隙变窄");
      if (/骨赘|增生/.test(clauseText)) s.push("关节缘多发骨赘形成");
      if (/硬化/.test(clauseText)) s.push("软骨下骨质硬化");
      if (/囊变/.test(clauseText)) s.push("伴小囊变");
      if (/软骨/.test(clauseText)) s.push("及局灶关节软骨磨损变薄");
      if (s.length) slotMap.oa_signs = s.join("，");
      break;
    }
    case "chondromalacia_patellae": {
      if (/内侧.*外侧|双侧/.test(clauseText)) slotMap.facet = "髌骨中央嵴及双侧关节面";
      else if (/外侧/.test(clauseText)) slotMap.facet = "髌骨外侧关节面";
      else if (/内侧/.test(clauseText)) slotMap.facet = "髌骨内侧关节面";
      if (/iv级|4级|全层/i.test(clauseText)) slotMap.grade_signs = "软骨全层缺损伴软骨下骨暴露囊变（IV级）";
      else if (/iii级|3级|50%/i.test(clauseText)) slotMap.grade_signs = "软骨深裂隙/缺损 > 50%（III级）";
      else if (/ii级|2级/i.test(clauseText)) slotMap.grade_signs = "软骨表浅毛糙缺损 < 50%（II级）";
      else if (/i级|1级/i.test(clauseText)) slotMap.grade_signs = "软骨肿胀信号增高、表面尚完整（I级）";
      break;
    }
    case "patellar_dislocation_mpfl": {
      if (/mpfl|内侧髌股韧带|内侧支持带/i.test(clauseText)) {
        slotMap.mpfl_signs = "内侧髌股韧带（MPFL）髌骨附着处连续性中断伴周围显著水肿";
      }
      if (/对吻|骨挫伤|水肿/.test(clauseText)) {
        slotMap.kissing_bruise = "髌骨内侧缘及股骨外侧髁外侧份见典型对吻骨挫伤";
      }
      break;
    }
    case "tibial_plateau_fracture": {
      if (/外侧平台/.test(clauseText)) slotMap.location = "胫骨外侧平台";
      else if (/内侧平台/.test(clauseText)) slotMap.location = "胫骨内侧平台";
      else if (/双侧|双髁/.test(clauseText)) slotMap.location = "胫骨双侧平台（干骺端分离）";

      if (/ii\s*型|2\s*型|劈裂.*塌陷/i.test(clauseText)) slotMap.fracture_pattern = "劈裂伴关节面塌陷（Schatzker II 型）";
      else if (/iii\s*型|3\s*型/i.test(clauseText)) slotMap.fracture_pattern = "单纯中央塌陷骨折（Schatzker III 型）";
      else if (/iv\s*型|4\s*型/i.test(clauseText)) slotMap.fracture_pattern = "内侧平台骨折（Schatzker IV 型）";
      else if (/v\s*型|vi\s*型|5\s*型|6\s*型/i.test(clauseText)) slotMap.fracture_pattern = "双髁骨折（Schatzker V/VI 型）";
      else if (/劈裂/.test(clauseText)) slotMap.fracture_pattern = "单纯劈裂骨折（Schatzker I 型）";

      const disp = clauseText.match(/(?:塌陷|移位)[^，。；]*/g);
      if (disp) slotMap.displacement = disp.join("，");
      else if (size) slotMap.displacement = `关节面最大塌陷深度约 ${size}`;
      break;
    }
    case "patellar_fracture": {
      if (/横行/.test(clauseText)) slotMap.pattern = "横行骨折";
      else if (/粉碎/.test(clauseText)) slotMap.pattern = "粉碎性（星芒状）骨折";
      else if (/纵行/.test(clauseText)) slotMap.pattern = "纵行骨折";
      else if (/撕脱/.test(clauseText)) slotMap.pattern = "下极撕脱性骨折";
      const disp = clauseText.match(/(?:分离|台阶|移位)[^，。；]*/g);
      if (disp) slotMap.displacement = disp.join("，");
      else if (size) slotMap.displacement = `断端分离约 ${size}`;
      break;
    }
    case "baker_cyst": {
      if (/腓肠肌|半膜肌|长圆形|液性/.test(clauseText)) {
        slotMap.morphology = "位于腓肠肌内侧头与半膜肌腱之间，呈均匀液性信号，边界清晰";
      }
      break;
    }
    case "synovitis_effusion": {
      if (/大量/.test(clauseText)) slotMap.effusion_amount = "大量";
      else if (/中量/.test(clauseText)) slotMap.effusion_amount = "中量";
      else if (/少量/.test(clauseText)) slotMap.effusion_amount = "少量";
      if (/增厚|水肿/.test(clauseText)) slotMap.synovium_signs = "滑膜弥漫性轻中度增厚伴水肿";
      break;
    }
    case "ocd_osteonecrosis": {
      if (/股骨内侧髁外侧面/.test(clauseText)) slotMap.location = "股骨内侧髁外侧面（经典 OCD 好发区）";
      else if (/股骨内侧髁/.test(clauseText)) slotMap.location = "股骨内侧髁负重区";
      else if (/股骨外侧髁/.test(clauseText)) slotMap.location = "股骨外侧髁负重区";
      else if (/胫骨/.test(clauseText)) slotMap.location = "胫骨内侧平台负重区";
      if (/低信号|水肿/.test(clauseText)) {
        slotMap.signal_signs = "软骨下局限性异常信号灶，T1WI 低信号、周围见骨髓水肿";
      }
      break;
    }
    case "synovial_chondromatosis": {
      if (/髌上囊.*后关节囊/.test(clauseText)) slotMap.distribution = "髌上囊及前后关节囊弥漫分布";
      else if (/髌上囊/.test(clauseText)) slotMap.distribution = "髌上囊为主";
      else if (/后关节囊|腘窝/.test(clauseText)) slotMap.distribution = "后关节囊及腘窝内为主";
      if (size) slotMap.nodule_features = `多发大小相仿类圆形钙化/骨化结节，较大者约 ${size}`;
      break;
    }
    case "patellar_tendinopathy_hoffa": {
      if (/髌韧带/.test(clauseText) && /脂肪垫|hoffa/i.test(clauseText)) {
        slotMap.target_structure = "髌韧带近端及 Hoffa 脂肪垫";
      } else if (/脂肪垫|hoffa/i.test(clauseText)) {
        slotMap.target_structure = "髌下脂肪垫（Hoffa 脂肪垫）上外侧区";
      } else if (/髌韧带|髌腱/.test(clauseText)) {
        slotMap.target_structure = "髌韧带近端（髌骨下极止点）";
      }
      if (/增粗|高信号|水肿/.test(clauseText)) {
        slotMap.mri_signs = "局限性增粗伴 PDWI 条片状高信号水肿";
      }
      break;
    }
    case "knee_bone_tumor_lesion": {
      if (/股骨远端/.test(clauseText)) slotMap.location = "股骨远端干骺端";
      else if (/胫骨近端/.test(clauseText)) slotMap.location = "胫骨近端干骺端/骨端";
      else if (/腓骨/.test(clauseText)) slotMap.location = "腓骨近端";
      else if (/髌骨/.test(clauseText)) slotMap.location = "髌骨";
      if (/骨软骨瘤|带蒂|软骨帽/.test(clauseText)) {
        slotMap.lesion_features = "带蒂骨性突起背离关节面生长，骨皮质及髓腔与母骨延续，软骨帽薄";
      } else if (/溶骨|膨胀/.test(clauseText)) {
        slotMap.lesion_features = "偏心膨胀性溶骨性骨质破坏区，边界尚清";
      }
      break;
    }
  }
}

function parseQuickInput(text) {
  const cleaned = text.trim();
  if (!cleaned) {
    showToast("请先输入一句话初步诊断或点击「填入已选病种示例」");
    return;
  }

  // Auto-detect side
  if (/左膝|左胫骨|左股骨|左髌骨/.test(cleaned)) {
    state.side = "左膝";
    $("sideSelect").value = "左膝";
  } else if (/右膝|右胫骨|右股骨|右髌骨/.test(cleaned)) {
    state.side = "右膝";
    $("sideSelect").value = "右膝";
  } else if (/双膝/.test(cleaned)) {
    state.side = "双膝";
    $("sideSelect").value = "双膝";
  }

  if (/^(?:左膝|右膝|双膝)?(?:关节)?(?:ct|mri)?(?:平扫|增强)?(?:正常|未见明显异常|未见异常|无明显异常|无异常|阴性)$/i.test(cleaned)) {
    setNormalMode();
    $("parseHint").textContent = `已切换为「${state.side}正常 / 未见明显异常」底板模式。`;
    showToast(`已切换：${state.side}正常（未见明显异常）`);
    return;
  }

  const clauses = cleaned
    .split(/[；;\n。]+|(?:同时|另见|合并见)/)
    .map((c) => c.trim())
    .filter(Boolean);

  const clauseMap = new Map();
  for (const clause of clauses) {
    const matched = detectDiseasesFromText(clause);
    if (matched.length > 0) {
      const top = matched[0];
      if (!clauseMap.has(top.id)) clauseMap.set(top.id, []);
      clauseMap.get(top.id).push(clause);
    }
  }

  const matchedIds = [...clauseMap.keys()];
  if (matchedIds.length === 0) {
    const fb = detectDiseasesFromText(cleaned);
    if (fb.length > 0) {
      matchedIds.push(fb[0].id);
      clauseMap.set(fb[0].id, [cleaned]);
    }
  }

  if (matchedIds.length === 0) {
    showToast("未自动匹配到知识库病种，请直接点击上方病种胶囊勾选");
    return;
  }

  setSelectedDiseases(matchedIds, true);
  for (const id of matchedIds) {
    const d = getDiseaseById(id);
    const dText = (clauseMap.get(id) || [cleaned]).join("，");
    extractSlotsForDisease(d, dText);
  }

  state.manualEditsDirty = false;
  renderAllPanels();

  const names = matchedIds.map((id) => getDiseaseById(id)?.short_name).filter(Boolean).join(" + ");
  $("parseHint").textContent = `已识别【${state.side}】${matchedIds.length} 个病种（${names}）并提取槽位，冲突阴性已自动处理。`;
  showToast(`已匹配：${state.side} · ${names}`);
}

/* ==================== 3. L1 (CT/MRI自适应) + 多病种 L2 无冲突融合 ==================== */

function getSlotValue(disease, key) {
  const slotDef = disease.positive_slots.find((s) => s.key === key);
  const val = (state.slotsByDisease[disease.id]?.[key] || "").trim();
  if (val) return val;
  return slotDef ? slotDef.default_empty : "";
}

function buildPositiveSentence(disease) {
  let tpl = applySide(disease.findings_template);
  for (const s of disease.positive_slots) {
    tpl = tpl.replaceAll(`{${s.key}}`, getSlotValue(disease, s.key));
  }
  const slotMap = state.slotsByDisease[disease.id] || {};
  const bruiseVal = (slotMap.bone_bruise || "").trim();
  tpl = tpl.replaceAll("{bone_bruise_clause}", bruiseVal ? `，${bruiseVal}` : "");
  return tpl.replace(/，，+/g, "，").replace(/，。/g, "。").replace(/；。/g, "。");
}

function getModuleDefaultNormal(mod, modalityMode, isConcise) {
  let raw = "";
  if (modalityMode === "ct") {
    raw = isConcise ? mod.default_normal_ct_concise : mod.default_normal_ct_standard;
  } else {
    raw = isConcise ? mod.default_normal_mri_concise : mod.default_normal_mri_standard;
  }
  return applySide(raw);
}

function assembleReport() {
  const l1 = state.l1Base;
  if (!l1) return null;

  const protocol = l1.scan_protocols[state.protocolKey] || l1.scan_protocols.mri_plain;
  const modalityMode = protocol.modality_mode || "mri";
  const technique = applySide(protocol.technique_text);
  const isConcise = state.styleKey === "concise";

  const incidentalByModule = {};
  const incidentalImpressions = [];
  for (const inc of getIncidentals()) {
    if (state.selectedIncidentals.has(inc.id)) {
      if (!incidentalByModule[inc.target_module]) incidentalByModule[inc.target_module] = [];
      incidentalByModule[inc.target_module].push(applySide(inc.finding));
      incidentalImpressions.push(applySide(inc.impression));
    }
  }

  // Normal mode
  if (state.isNormalMode) {
    const findingsLinesHtml = [];
    const findingsLinesPlain = [];
    for (const mod of l1.modules) {
      const modIncs = incidentalByModule[mod.id] || [];
      if (modIncs.length > 0) {
        findingsLinesPlain.push(modIncs.join(""));
        findingsLinesHtml.push(modIncs.map((t) => `<span class="seg-pos">${escapeHtml(t)}</span>`).join(""));
      } else {
        const defNormal = getModuleDefaultNormal(mod, modalityMode, isConcise);
        findingsLinesPlain.push(defNormal);
        findingsLinesHtml.push(escapeHtml(defNormal));
      }
    }

    let impressionPlain = "";
    let impressionHtml = "";
    if (incidentalImpressions.length > 0) {
      impressionPlain = incidentalImpressions.map((t, i) => `${i + 1}. ${t}`).join("\n");
      impressionHtml = incidentalImpressions.map((t, i) => `${i + 1}. <span class="seg-pos">${escapeHtml(t)}</span>`).join("\n");
    } else {
      const normalImp = applySide(protocol.normal_impression || l1.normal_impression_default || "未见明显异常。");
      impressionPlain = normalImp;
      impressionHtml = escapeHtml(normalImp);
    }

    return {
      technique,
      findingsHtml: findingsLinesHtml.join("\n"),
      findingsPlain: findingsLinesPlain.join("\n"),
      impressionHtml,
      impressionPlain,
      guidelineRef: `L1 膝关节标准正常底板（${protocol.label}）`,
      missingPlaceholders: [],
      unverifiedCount: 0,
      verifiedCount: 0,
      totalNegCount: 0,
      conflictSuppressedCount: 0,
      isNormalMode: true
    };
  }

  const selectedDiseases = getSelectedDiseases();
  if (selectedDiseases.length === 0) return null;

  if (state.customAiOverride) {
    return {
      technique,
      findingsHtml: highlightPlaceholders(escapeHtml(state.customAiOverride.findings)),
      findingsPlain: state.customAiOverride.findings,
      impressionHtml: highlightPlaceholders(escapeHtml(state.customAiOverride.impression)),
      impressionPlain: state.customAiOverride.impression,
      guidelineRef: "AI 自由病种推理草稿（请主治医师逐条核对）",
      missingPlaceholders: (state.customAiOverride.findings + state.customAiOverride.impression).match(/\[[^\]]*__[^\]]*\]/g) || [],
      unverifiedCount: 0,
      totalNegCount: 0,
      conflictSuppressedCount: 0,
      isNormalMode: false
    };
  }

  const negMeta = evaluateNegativesMeta(selectedDiseases);
  const primaryPosByModule = {};
  const moduleOverrides = {};
  const flippedByDisease = {};
  let unverifiedCount = 0;
  let verifiedCount = 0;
  let totalActiveNegCount = 0;
  let conflictSuppressedCount = 0;

  for (const d of selectedDiseases) {
    const posSentence = buildPositiveSentence(d);
    if (!primaryPosByModule[d.primary_module]) primaryPosByModule[d.primary_module] = [];
    primaryPosByModule[d.primary_module].push(posSentence);
    flippedByDisease[d.id] = [];

    for (const pn of d.pertinent_negatives) {
      const m = negMeta[pn.id];
      if (m.conflictWith.length > 0) {
        conflictSuppressedCount += 1;
        continue;
      }

      const st = state.negStates[pn.id] || { status: "unverified_neg", customPositiveText: pn.positive_override_template };
      if (st.status === "skipped") continue;
      if (st.status !== "flipped_pos" && m.dedupedBy) continue;

      totalActiveNegCount += 1;
      if (st.status === "unverified_neg") unverifiedCount += 1;
      if (st.status === "verified_neg") verifiedCount += 1;

      if (!moduleOverrides[pn.target_module]) moduleOverrides[pn.target_module] = [];

      if (st.status === "flipped_pos") {
        const posText = applySide((st.customPositiveText || pn.positive_override_template).trim());
        moduleOverrides[pn.target_module].push({ type: "flip-pos", text: posText });
        flippedByDisease[d.id].push(applySide(pn.positive_impression_addition));
      } else {
        const negText = applySide(isConcise ? pn.negative_text_concise : pn.negative_text_standard);
        moduleOverrides[pn.target_module].push({
          type: st.status === "verified_neg" ? "neg-verified" : "neg-unverified",
          text: negText
        });
      }
    }
  }

  for (const modId of Object.keys(moduleOverrides)) {
    const entries = moduleOverrides[modId];
    if (entries.some((e) => e.type === "flip-pos") && modId !== "bones_marrow") {
      moduleOverrides[modId] = entries.filter((e) => e.type === "flip-pos");
    }
  }

  const findingsLinesHtml = [];
  const findingsLinesPlain = [];

  for (const mod of l1.modules) {
    const segmentsHtml = [];
    const segmentsPlain = [];
    const modPosList = primaryPosByModule[mod.id] || [];
    const modPNs = moduleOverrides[mod.id] || [];
    const modIncs = incidentalByModule[mod.id] || [];

    if (modPosList.length > 0) {
      for (const posSentence of modPosList) {
        segmentsPlain.push(posSentence);
        segmentsHtml.push(`<span class="seg-pos">${highlightPlaceholders(escapeHtml(posSentence))}</span>`);
      }
      for (const item of modPNs) {
        segmentsPlain.push(item.text);
        const cls = item.type === "flip-pos" ? "seg-flip-pos" : item.type === "neg-verified" ? "seg-neg-verified" : "seg-neg-unverified";
        segmentsHtml.push(`<span class="${cls}">${highlightPlaceholders(escapeHtml(item.text))}</span>`);
      }
      for (const incText of modIncs) {
        segmentsPlain.push(incText);
        segmentsHtml.push(`<span class="seg-pos">${escapeHtml(incText)}</span>`);
      }
      if (mod.id === "bones_marrow") {
        const rem = modalityMode === "ct" ? mod.remaining_normal_ct : mod.remaining_normal_mri;
        if (rem) {
          segmentsPlain.push(rem);
          segmentsHtml.push(escapeHtml(rem));
        }
      }
    } else if (modPNs.length > 0) {
      for (const item of modPNs) {
        segmentsPlain.push(item.text);
        const cls = item.type === "flip-pos" ? "seg-flip-pos" : item.type === "neg-verified" ? "seg-neg-verified" : "seg-neg-unverified";
        segmentsHtml.push(`<span class="${cls}">${highlightPlaceholders(escapeHtml(item.text))}</span>`);
      }
      for (const incText of modIncs) {
        segmentsPlain.push(incText);
        segmentsHtml.push(`<span class="seg-pos">${escapeHtml(incText)}</span>`);
      }
    } else if (modIncs.length > 0) {
      for (const incText of modIncs) {
        segmentsPlain.push(incText);
        segmentsHtml.push(`<span class="seg-pos">${escapeHtml(incText)}</span>`);
      }
    } else {
      const defNormal = getModuleDefaultNormal(mod, modalityMode, isConcise);
      segmentsPlain.push(defNormal);
      segmentsHtml.push(escapeHtml(defNormal));
    }

    findingsLinesPlain.push(segmentsPlain.join(""));
    findingsLinesHtml.push(segmentsHtml.join(""));
  }

  // Strictly Positive-Only Impression
  const impItemsPlain = [];
  const impItemsHtml = [];
  const recommendations = [];
  const guidelineRefs = [];
  let idx = 1;

  for (const d of selectedDiseases) {
    const impRules = d.impression_rules;
    let primaryImp = applySide(impRules.primary_template);
    for (const s of d.positive_slots) {
      primaryImp = primaryImp.replaceAll(`{${s.key}}`, getSlotValue(d, s.key));
    }
    let linePlain = `${idx}. ${primaryImp}`;
    let lineHtml = `${idx}. <span class="seg-pos">${highlightPlaceholders(escapeHtml(primaryImp))}</span>`;

    const flips = flippedByDisease[d.id] || [];
    if (flips.length > 0) {
      const flipSuffix = flips.join("；") + "。";
      linePlain += flipSuffix;
      lineHtml += `<span class="seg-flip-pos">${highlightPlaceholders(escapeHtml(flipSuffix))}</span>`;
    }

    impItemsPlain.push(linePlain);
    impItemsHtml.push(lineHtml);
    idx += 1;

    if (impRules.recommendation) recommendations.push(impRules.recommendation);
    if (impRules.guideline_ref) guidelineRefs.push(impRules.guideline_ref);
  }

  for (const incImp of incidentalImpressions) {
    impItemsPlain.push(`${idx}. ${incImp}`);
    impItemsHtml.push(`${idx}. <span class="seg-pos">${escapeHtml(incImp)}</span>`);
    idx += 1;
  }

  if (recommendations.length === 1) {
    impItemsPlain.push(`建议：${recommendations[0]}`);
    impItemsHtml.push(`建议：${escapeHtml(recommendations[0])}`);
  } else if (recommendations.length > 1) {
    const mergedRec = recommendations.map((r, i) => `（${i + 1}）${r}`).join("");
    impItemsPlain.push(`建议：${mergedRec}`);
    impItemsHtml.push(`建议：${escapeHtml(mergedRec)}`);
  }

  const findingsPlain = findingsLinesPlain.join("\n");
  const impressionPlain = impItemsPlain.join("\n");
  const missingPlaceholders = (findingsPlain + "\n" + impressionPlain).match(/\[[^\]]*__[^\]]*\]/g) || [];

  return {
    technique,
    findingsHtml: findingsLinesHtml.join("\n"),
    findingsPlain,
    impressionHtml: impItemsHtml.join("\n"),
    impressionPlain,
    guidelineRef: guidelineRefs.join("；"),
    missingPlaceholders,
    unverifiedCount,
    verifiedCount,
    totalNegCount: totalActiveNegCount,
    conflictSuppressedCount,
    isNormalMode: false
  };
}

/* ==================== 4. UI 渲染层 ==================== */

function renderTopSelects() {
  const sideSelect = $("sideSelect");
  sideSelect.innerHTML = "";
  for (const s of state.l1Base.sides) {
    const opt = document.createElement("option");
    opt.value = s.key;
    opt.textContent = s.label;
    sideSelect.appendChild(opt);
  }
  sideSelect.value = state.side;

  const pSelect = $("protocolSelect");
  pSelect.innerHTML = "";
  for (const [key, val] of Object.entries(state.l1Base.scan_protocols)) {
    const opt = document.createElement("option");
    opt.value = key;
    opt.textContent = val.label;
    pSelect.appendChild(opt);
  }
  pSelect.value = state.protocolKey;

  const sSelect = $("styleSelect");
  sSelect.innerHTML = "";
  for (const [key, val] of Object.entries(state.l1Base.style_presets)) {
    const opt = document.createElement("option");
    opt.value = key;
    opt.textContent = val.label;
    sSelect.appendChild(opt);
  }
  sSelect.value = state.styleKey;
}

function renderCategoryTabs() {
  const container = $("categoryTabs");
  container.innerHTML = "";
  const categories = state.l2Diseases.categories || ["全部"];

  for (const cat of categories) {
    const count = cat === "全部"
      ? state.l2Diseases.diseases.length
      : state.l2Diseases.diseases.filter((d) => d.category === cat).length;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cat-btn" + (state.activeCategory === cat ? " active" : "");
    btn.textContent = `${cat} (${count})`;
    btn.addEventListener("click", () => {
      state.activeCategory = cat;
      renderCategoryTabs();
      renderDiseasePills();
    });
    container.appendChild(btn);
  }
}

function renderDiseasePills() {
  const container = $("diseasePills");
  container.innerHTML = "";

  const countBadge = $("selectedCountBadge");
  if (countBadge) {
    countBadge.textContent = state.isNormalMode ? "正常模式" : `已选 ${state.selectedDiseaseIds.length} 个`;
  }

  // Always show Normal pill when category is 全部 and no search query
  if (state.activeCategory === "全部" && !state.searchQuery.trim()) {
    const normalBtn = document.createElement("button");
    normalBtn.type = "button";
    normalBtn.className = "disease-pill" + (state.isNormalMode ? " active" : "");
    normalBtn.textContent = (state.isNormalMode ? "✓ " : "") + "正常（未见明显异常）";
    normalBtn.addEventListener("click", () => {
      setNormalMode();
      $("quickInput").value = "";
      $("parseHint").textContent = "已切换为「正常底板」模式；诊断印象仅输出未见明显异常。";
    });
    container.appendChild(normalBtn);
  }

  const q = state.searchQuery.trim().toLowerCase();
  const filtered = state.l2Diseases.diseases.filter((d) => {
    const matchCat = state.activeCategory === "全部" || d.category === state.activeCategory;
    if (!matchCat) return false;
    if (!q) return true;
    return (
      d.name.toLowerCase().includes(q) ||
      d.short_name.toLowerCase().includes(q) ||
      d.category.toLowerCase().includes(q) ||
      d.keywords.some((kw) => kw.toLowerCase().includes(q))
    );
  });

  if (filtered.length === 0) {
    container.innerHTML = '<span class="helper-text">未找到匹配病种，请清空搜索词。</span>';
    return;
  }

  for (const d of filtered) {
    const isSelected = !state.isNormalMode && state.selectedDiseaseIds.includes(d.id);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "disease-pill" + (isSelected ? " active" : "");
    btn.setAttribute("aria-pressed", String(isSelected));
    btn.title = `${d.name}（${d.category} · 推荐模态：${d.modality_hint}）— 点击勾选或取消合并`;
    btn.innerHTML = `${isSelected ? "✓ " : "+ "}${escapeHtml(d.short_name)}<span class="mod-tag">${escapeHtml(d.modality_hint)}</span>`;
    btn.addEventListener("click", () => {
      toggleDiseaseSelection(d.id);
      const selected = getSelectedDiseases();
      if (selected.length === 0) {
        $("parseHint").textContent = "已切换为「正常底板」模式。";
      } else if (selected.length === 1) {
        $("parseHint").textContent = `已选「${selected[0].short_name}」，可继续勾选其他病种合并，或点击「填入已选病种示例」。`;
      } else {
        $("parseHint").textContent = `多病种合并：${selected.map((x) => x.short_name).join(" + ")}，系统已自动处理跨病种冲突与去重。`;
      }
    });
    container.appendChild(btn);
  }
}

function createSlotCard(disease, slot) {
  const slotMap = state.slotsByDisease[disease.id] || {};
  const val = slotMap[slot.key] || "";
  const isMissing = slot.required && !val.trim();

  const card = document.createElement("div");
  card.className = "slot-item" + (isMissing ? " missing-required" : "");

  const head = document.createElement("div");
  head.className = "slot-head";
  const lbl = document.createElement("label");
  lbl.htmlFor = `slot_${disease.id}_${slot.key}`;
  lbl.textContent = slot.label;
  const badge = document.createElement("span");
  badge.className = "req-badge" + (isMissing ? "" : " ok");
  badge.textContent = slot.required ? (isMissing ? `待填 ${slot.default_empty}` : "已填") : "选填";
  head.append(lbl, badge);

  const input = document.createElement("input");
  input.type = "text";
  input.id = `slot_${disease.id}_${slot.key}`;
  input.value = val;
  input.placeholder = slot.placeholder;
  input.addEventListener("input", (e) => {
    state.slotsByDisease[disease.id][slot.key] = e.target.value;
    state.customAiOverride = null;
    state.manualEditsDirty = false;
    const nowMissing = slot.required && !e.target.value.trim();
    card.classList.toggle("missing-required", nowMissing);
    badge.className = "req-badge" + (nowMissing ? "" : " ok");
    badge.textContent = slot.required ? (nowMissing ? `待填 ${slot.default_empty}` : "已填") : "选填";
    renderReport();
  });

  card.append(head, input);

  if (slot.options && slot.options.length > 0) {
    const optRow = document.createElement("div");
    optRow.className = "quick-options";
    for (const optText of slot.options) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "opt-chip" + (val === optText ? " active" : "");
      chip.textContent = optText;
      chip.addEventListener("click", () => {
        state.slotsByDisease[disease.id][slot.key] = optText;
        state.customAiOverride = null;
        state.manualEditsDirty = false;
        renderSlotEditors();
        renderReport();
      });
      optRow.appendChild(chip);
    }
    card.appendChild(optRow);
  }

  return card;
}

function renderSlotEditors() {
  const container = $("slotContainer");
  container.innerHTML = "";
  if (state.isNormalMode) {
    container.innerHTML = '<div class="slot-item"><p class="helper-text" style="margin:0;">当前为<strong>正常底板模式</strong>，无需填写阳性病变槽位。右侧【影像所见】已随所选 CT/MRI 协议生成正常底板，【诊断印象】直接输出“未见明显异常”。</p></div>';
    return;
  }

  const selectedDiseases = getSelectedDiseases();
  const isMulti = selectedDiseases.length > 1;

  for (const disease of selectedDiseases) {
    if (isMulti) {
      const group = document.createElement("div");
      group.className = "slot-disease-group";

      const header = document.createElement("div");
      header.className = "slot-disease-header";
      const title = document.createElement("span");
      title.className = "slot-disease-title";
      title.textContent = `● ${disease.name}`;
      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "btn-link muted";
      removeBtn.textContent = "移除";
      removeBtn.addEventListener("click", () => toggleDiseaseSelection(disease.id));
      header.append(title, removeBtn);
      group.appendChild(header);

      for (const slot of disease.positive_slots) {
        group.appendChild(createSlotCard(disease, slot));
      }
      container.appendChild(group);
    } else {
      for (const slot of disease.positive_slots) {
        container.appendChild(createSlotCard(disease, slot));
      }
    }
  }
}

function renderIncidentalChips() {
  const container = $("incidentalChips");
  container.innerHTML = "";
  for (const inc of getIncidentals()) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "incidental-chip" + (state.selectedIncidentals.has(inc.id) ? " active" : "");
    btn.textContent = (state.selectedIncidentals.has(inc.id) ? "✓ " : "+ ") + inc.label;
    btn.addEventListener("click", () => {
      if (state.selectedIncidentals.has(inc.id)) state.selectedIncidentals.delete(inc.id);
      else state.selectedIncidentals.add(inc.id);
      state.manualEditsDirty = false;
      renderIncidentalChips();
      renderReport();
    });
    container.appendChild(btn);
  }
}

function renderNegativesChecklist() {
  const container = $("negativesContainer");
  container.innerHTML = "";
  if (state.isNormalMode) {
    container.innerHTML = `
      <div class="neg-card state-verified_neg">
        <span class="neg-intent">正常底板模式</span>
        <h4 class="neg-title">全解剖模块均为正常描述（无病种鉴别阴性待核查）</h4>
        <p class="neg-desc">当前已套用 L1 膝关节 8 大解剖模块标准正常底板（支持 MRI / CT 术语自动切换），右侧【诊断印象】直接输出「未见明显异常」。</p>
      </div>
    `;
    return;
  }

  const selectedDiseases = getSelectedDiseases();
  const isMulti = selectedDiseases.length > 1;
  const negMeta = evaluateNegativesMeta(selectedDiseases);

  const groups = [
    { key: "differential", title: "A. 鉴别诊断排除（Differential Negatives）" },
    { key: "staging", title: "B. 合并伤、分期与并发症排除（Associated Injuries & Staging）" }
  ];

  for (const disease of selectedDiseases) {
    if (isMulti) {
      const banner = document.createElement("div");
      banner.className = "neg-disease-banner";
      banner.innerHTML = `<span>${escapeHtml(disease.name)}</span><span class="neg-intent" style="margin:0;">${escapeHtml(disease.modality_hint)}</span>`;
      container.appendChild(banner);
    }

    for (const grp of groups) {
      const items = disease.pertinent_negatives.filter((pn) => pn.group === grp.key);
      if (!items.length) continue;

      const h = document.createElement("div");
      h.className = "neg-group-title";
      h.textContent = grp.title;
      container.appendChild(h);

      for (const pn of items) {
        const meta = negMeta[pn.id];
        const isConflict = meta.conflictWith.length > 0;
        const st = state.negStates[pn.id];

        const card = document.createElement("div");
        card.className = `neg-card state-${isConflict ? "auto_conflict" : st.status}`;

        const intent = document.createElement("span");
        intent.className = "neg-intent";
        intent.textContent = pn.clinical_intent;
        card.appendChild(intent);

        if (!isConflict && meta.dedupedBy && st.status !== "flipped_pos" && st.status !== "skipped") {
          const dup = document.createElement("span");
          dup.className = "dedupe-tag";
          dup.textContent = `🔁 已与「${meta.dedupedBy}」同项合并去重`;
          card.appendChild(dup);
        }

        const title = document.createElement("h4");
        title.className = "neg-title";
        title.textContent = pn.label;

        const desc = document.createElement("p");
        desc.className = "neg-desc";
        desc.textContent = applySide(state.styleKey === "concise" ? pn.negative_text_concise : pn.negative_text_standard);

        card.append(title, desc);

        if (isConflict) {
          const conflictNames = meta.conflictWith.map((c) => `「${c.short_name}」`).join("、");
          const tag = document.createElement("div");
          tag.className = "conflict-tag";
          tag.textContent = `⚡ 与已选共病 ${conflictNames} 冲突，已自动屏蔽防报告自相矛盾`;
          card.appendChild(tag);
          container.appendChild(card);
          continue;
        }

        const controls = document.createElement("div");
        controls.className = "tri-control";

        const btnVerified = document.createElement("button");
        btnVerified.type = "button";
        btnVerified.className = "tri-btn" + (st.status === "verified_neg" ? " active-verified" : st.status === "unverified_neg" ? " active-unverified" : "");
        btnVerified.textContent = st.status === "verified_neg" ? "✓ 已确认阴性" : st.status === "unverified_neg" ? "待核查·点此确认阴性" : "✓ 设为阴性";
        btnVerified.addEventListener("click", () => {
          st.status = "verified_neg";
          state.customAiOverride = null;
          state.manualEditsDirty = false;
          renderNegativesChecklist();
          renderReport();
        });

        const btnPos = document.createElement("button");
        btnPos.type = "button";
        btnPos.className = "tri-btn" + (st.status === "flipped_pos" ? " active-positive" : "");
        btnPos.textContent = "! 改为阳性";
        btnPos.addEventListener("click", () => {
          st.status = "flipped_pos";
          state.customAiOverride = null;
          state.manualEditsDirty = false;
          renderNegativesChecklist();
          renderReport();
        });

        const btnSkip = document.createElement("button");
        btnSkip.type = "button";
        btnSkip.className = "tri-btn" + (st.status === "skipped" ? " active-skipped" : "");
        btnSkip.textContent = "× 跳过";
        btnSkip.addEventListener("click", () => {
          st.status = "skipped";
          state.customAiOverride = null;
          state.manualEditsDirty = false;
          renderNegativesChecklist();
          renderReport();
        });

        controls.append(btnVerified, btnPos, btnSkip);
        card.appendChild(controls);

        if (st.status === "flipped_pos") {
          const flipBox = document.createElement("div");
          flipBox.className = "flip-editor";
          const lbl = document.createElement("label");
          lbl.textContent = "阳性改写描述（将自动替换对应模块并同步写入【诊断印象】）：";
          const ta = document.createElement("textarea");
          ta.rows = 2;
          ta.value = st.customPositiveText;
          ta.addEventListener("input", (e) => {
            st.customPositiveText = e.target.value;
            state.manualEditsDirty = false;
            renderReport();
          });
          flipBox.append(lbl, ta);
          card.appendChild(flipBox);
        }

        container.appendChild(card);
      }
    }
  }
}

function renderReport() {
  const assembled = assembleReport();
  if (!assembled) return;

  state.lastAutoReport = {
    technique: assembled.technique,
    findingsPlain: assembled.findingsPlain,
    impressionPlain: assembled.impressionPlain
  };

  const prog = $("verifyProgress");
  if (assembled.isNormalMode) {
    prog.textContent = "正常底板模式";
    prog.classList.add("complete");
  } else if (assembled.unverifiedCount === 0) {
    prog.textContent = `全部核查完毕 (${assembled.totalNegCount}/${assembled.totalNegCount})`;
    prog.classList.add("complete");
  } else {
    prog.textContent = `待核查 ${assembled.unverifiedCount}/${assembled.totalNegCount}`;
    prog.classList.remove("complete");
  }

  const vBar = $("validationBar");
  const pills = [];
  if (assembled.isNormalMode) {
    pills.push(`<span class="val-pill ok">✓ 正常底板已就绪，可直接复制</span>`);
  } else {
    if (state.selectedDiseaseIds.length > 1) {
      pills.push(`<span class="val-pill ok">✓ 多病种合并 (${state.selectedDiseaseIds.length})</span>`);
    }
    if (assembled.missingPlaceholders.length > 0) {
      pills.push(`<span class="val-pill danger">⚠ 尚有 ${assembled.missingPlaceholders.length} 处未填占位符 [__]</span>`);
    } else {
      pills.push(`<span class="val-pill ok">✓ 无缺失占位符</span>`);
    }
    if (assembled.unverifiedCount > 0) {
      pills.push(`<span class="val-pill warn">⚠ ${assembled.unverifiedCount} 条鉴别阴性待核对</span>`);
    } else {
      pills.push(`<span class="val-pill ok">✓ 鉴别阴性均已确认</span>`);
    }
    if (assembled.conflictSuppressedCount > 0) {
      pills.push(`<span class="val-pill ok">⚡ 已自动屏蔽 ${assembled.conflictSuppressedCount} 条跨病种冲突项</span>`);
    }
  }
  vBar.innerHTML = pills.join("");

  const semanticView = $("semanticView");
  semanticView.classList.toggle("hl-enabled", state.highlightEnabled);
  $("legendBar").classList.toggle("hidden", !state.highlightEnabled);

  $("previewTechnique").textContent = assembled.technique;
  $("previewFindings").innerHTML = assembled.findingsHtml;
  $("previewImpression").innerHTML = assembled.impressionHtml;
  $("guidelineBadge").textContent = `参考依据：${assembled.guidelineRef}`;

  if (!state.manualEditsDirty) {
    $("editFindings").value = assembled.findingsPlain;
    $("editImpression").value = assembled.impressionPlain;
  }
}

/* ==================== 5. 快捷组合试跑、复制、语音与反馈 ==================== */

function runPresetCombo(comboKey) {
  if (comboKey === "triad") {
    state.side = "右膝";
    state.protocolKey = "mri_plain";
    $("sideSelect").value = "右膝";
    $("protocolSelect").value = "mri_plain";
    const ids = ["acl_tear", "meniscal_tear", "collateral_ligament_injury"];
    setSelectedDiseases(ids, true);
    const demos = ids.map((id) => getDiseaseById(id).demo_input);
    $("quickInput").value = demos.join("；\n");
    ids.forEach((id) => extractSlotsForDisease(getDiseaseById(id), getDiseaseById(id).demo_input));
    renderAllPanels();
    showToast("已载入经典多病种组合：不幸三联征（ACL + 半月板 + MCL）");
  } else if (comboKey === "oa_baker") {
    state.side = "右膝";
    state.protocolKey = "mri_plain";
    $("sideSelect").value = "右膝";
    $("protocolSelect").value = "mri_plain";
    const ids = ["knee_osteoarthritis", "baker_cyst"];
    setSelectedDiseases(ids, true);
    const demos = ids.map((id) => getDiseaseById(id).demo_input);
    $("quickInput").value = demos.join("；\n");
    ids.forEach((id) => extractSlotsForDisease(getDiseaseById(id), getDiseaseById(id).demo_input));
    renderAllPanels();
    showToast("已载入经典组合：骨关节炎 (OA) + 腘窝囊肿");
  } else if (comboKey === "ct_fx") {
    state.side = "右膝";
    state.protocolKey = "ct_plain_3d";
    $("sideSelect").value = "右膝";
    $("protocolSelect").value = "ct_plain_3d";
    const ids = ["tibial_plateau_fracture"];
    setSelectedDiseases(ids, true);
    const d = getDiseaseById("tibial_plateau_fracture");
    $("quickInput").value = d.demo_input;
    extractSlotsForDisease(d, d.demo_input);
    renderAllPanels();
    showToast("已切换至膝关节 CT 三维重建模式：胫骨平台骨折");
  }
}

async function copyText(text, label) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    showToast(`已复制${label}（纯文本无格式，可直接粘贴）`);
  } catch {
    showToast("复制失败，请手动选中复制");
  }
}

function getEffectivePlainReport() {
  if (state.activeView === "editable" || state.manualEditsDirty) {
    return {
      technique: state.lastAutoReport.technique,
      findings: $("editFindings").value.trim(),
      impression: $("editImpression").value.trim()
    };
  }
  return {
    technique: state.lastAutoReport.technique,
    findings: state.lastAutoReport.findingsPlain,
    impression: state.lastAutoReport.impressionPlain
  };
}

function buildFeedbackText() {
  const selected = getSelectedDiseases();
  const diseaseLabel = state.isNormalMode
    ? "正常（未见明显异常）"
    : selected.map((d) => d.name).join(" + ") || "未知";
  const protocolLabel = state.l1Base?.scan_protocols[state.protocolKey]?.label || state.protocolKey;
  const comment = ($("doctorComment")?.value || "").trim();
  const current = getEffectivePlainReport();
  const lines = [
    `【KneeRadDraft 膝关节 Demo 试用反馈】`,
    `侧别与检查：${state.side} · ${protocolLabel} | 风格：${state.styleKey === "concise" ? "精炼高年资版" : "标准规范版"}`,
    `病种：${diseaseLabel}`,
    `输入短句：${$("quickInput").value.trim() || "（空）"}`
  ];
  if (comment) lines.push(`\n【医生建议】\n${comment}`);
  lines.push(`\n【微调后·影像所见】\n${current.findings}`);
  lines.push(`\n【微调后·诊断印象】\n${current.impression}`);
  return lines.join("\n");
}

async function saveDoctorFeedback() {
  if (IS_STANDALONE) {
    await copyText(buildFeedbackText(), "修改反馈（请直接粘贴回微信发送）");
    return;
  }
  const payload = {
    anatomy: "knee",
    side: state.side,
    disease_ids: state.isNormalMode ? [NORMAL_MODE_ID] : state.selectedDiseaseIds,
    protocol: state.protocolKey,
    style: state.styleKey,
    quick_input: $("quickInput").value.trim(),
    doctor_comment: ($("doctorComment")?.value || "").trim(),
    auto_findings: state.lastAutoReport.findingsPlain,
    edited_findings: $("editFindings").value.trim(),
    auto_impression: state.lastAutoReport.impressionPlain,
    edited_impression: $("editImpression").value.trim()
  };
  try {
    const res = await fetch("/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || "保存失败");
    showToast(`已记录本次修改偏好至 ${data.saved_to}`);
  } catch (err) {
    showToast(`保存失败：${err.message}`);
  }
}

async function callLlmEndpoint(mode) {
  if (!state.settings.baseUrl || !state.settings.model) {
    $("settingsDialog").showModal();
    showToast("请先配置本地 Ollama 或 OpenAI 兼容模型地址");
    return;
  }
  const btn = mode === "custom_disease" ? $("customAiBtn") : $("llmPolishBtn");
  const oldText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "AI 处理中...";
  try {
    const current = getEffectivePlainReport();
    const res = await fetch("/api/llm-polish", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode,
        base_url: state.settings.baseUrl,
        model: state.settings.model,
        api_key: state.settings.apiKey,
        style_sample: state.settings.styleSample,
        quick_input: $("quickInput").value.trim(),
        findings: current.findings,
        impression: current.impression
      })
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || "LLM 请求失败");
    const result = data.result;
    if (mode === "custom_disease") {
      state.isNormalMode = false;
      state.customAiOverride = { findings: result.findings || "", impression: result.impression || "" };
      state.manualEditsDirty = false;
      renderReport();
      showToast("AI 自由病种草稿生成成功");
    } else {
      $("editFindings").value = result.findings || current.findings;
      $("editImpression").value = result.impression || current.impression;
      state.manualEditsDirty = true;
      switchView("editable");
      showToast("AI 语境润色完成");
    }
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = oldText;
  }
}

function setupVoiceInput() {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  const btn = $("voiceInputBtn");
  if (!SpeechRec) {
    btn.addEventListener("click", () => showToast("当前浏览器不支持语音识别，建议使用 Chrome 或直接打字"));
    return;
  }
  let recognition = null;
  let isListening = false;
  btn.addEventListener("click", () => {
    if (isListening && recognition) {
      recognition.stop();
      return;
    }
    recognition = new SpeechRec();
    recognition.lang = "zh-CN";
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.onstart = () => {
      isListening = true;
      btn.textContent = "⏹ 正在听写...";
    };
    recognition.onresult = (ev) => {
      const t = ev.results[0][0].transcript;
      const box = $("quickInput");
      box.value = box.value ? `${box.value}；${t}` : t;
      parseQuickInput(box.value);
    };
    recognition.onerror = () => showToast("语音识别未获取有效内容");
    recognition.onend = () => {
      isListening = false;
      btn.textContent = "🎙 语音口述";
    };
    recognition.start();
  });
}

function switchView(view) {
  state.activeView = view;
  const isSemantic = view === "semantic";
  $("tabSemantic").classList.toggle("active", isSemantic);
  $("tabSemantic").setAttribute("aria-selected", String(isSemantic));
  $("tabEditable").classList.toggle("active", !isSemantic);
  $("tabEditable").setAttribute("aria-selected", String(!isSemantic));
  $("semanticView").classList.toggle("hidden", !isSemantic);
  $("editableView").classList.toggle("hidden", isSemantic);
}

/* ==================== 6. 事件绑定与初始化 ==================== */

function bindEvents() {
  $("sideSelect").addEventListener("change", (e) => {
    state.side = e.target.value;
    state.manualEditsDirty = false;
    renderNegativesChecklist();
    renderReport();
  });

  $("protocolSelect").addEventListener("change", (e) => {
    state.protocolKey = e.target.value;
    state.manualEditsDirty = false;
    renderReport();
  });

  $("styleSelect").addEventListener("change", (e) => {
    state.styleKey = e.target.value;
    state.manualEditsDirty = false;
    renderNegativesChecklist();
    renderReport();
  });

  $("highlightToggle").addEventListener("change", (e) => {
    state.highlightEnabled = e.target.checked;
    renderReport();
  });

  $("themeToggleBtn").addEventListener("click", () => {
    const html = document.documentElement;
    const isDark = html.getAttribute("data-theme") === "dark";
    html.setAttribute("data-theme", isDark ? "light" : "dark");
    $("themeToggleBtn").textContent = isDark ? "☾" : "☀";
  });

  $("diseaseSearchInput").addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    renderDiseasePills();
  });

  document.querySelectorAll(".combo-chip").forEach((btn) => {
    btn.addEventListener("click", () => runPresetCombo(btn.getAttribute("data-combo")));
  });

  $("loadDemoBtn").addEventListener("click", () => {
    if (state.isNormalMode) {
      $("quickInput").value = `${state.side}未见明显异常`;
      showToast("当前为正常底板模式，右侧已生成「未见明显异常」报告");
      return;
    }
    const selected = getSelectedDiseases();
    if (selected.length === 0) return;
    $("quickInput").value = selected.map((d) => d.demo_input).join("；\n");
    for (const d of selected) {
      ensureDiseaseInitialized(d.id, true);
      extractSlotsForDisease(d, d.demo_input);
    }
    state.manualEditsDirty = false;
    renderAllPanels();
    showToast(`已填入 ${selected.length} 个已选病种的示范数据`);
  });

  $("parseInputBtn").addEventListener("click", () => parseQuickInput($("quickInput").value));

  $("clearInputBtn").addEventListener("click", () => {
    $("quickInput").value = "";
    if (!state.isNormalMode) setSelectedDiseases(state.selectedDiseaseIds, true);
  });

  $("confirmAllNegBtn").addEventListener("click", () => {
    for (const d of getSelectedDiseases()) {
      for (const pn of d.pertinent_negatives) {
        if (state.negStates[pn.id]?.status === "unverified_neg") {
          state.negStates[pn.id].status = "verified_neg";
        }
      }
    }
    state.manualEditsDirty = false;
    renderNegativesChecklist();
    renderReport();
    showToast("已将所有待核查鉴别阴性标记为「已确认」");
  });

  $("resetNegBtn").addEventListener("click", () => {
    for (const d of getSelectedDiseases()) {
      for (const pn of d.pertinent_negatives) {
        state.negStates[pn.id] = {
          status: "unverified_neg",
          customPositiveText: pn.positive_override_template
        };
      }
    }
    state.manualEditsDirty = false;
    renderNegativesChecklist();
    renderReport();
  });

  $("tabSemantic").addEventListener("click", () => switchView("semantic"));
  $("tabEditable").addEventListener("click", () => switchView("editable"));

  $("editFindings").addEventListener("input", () => (state.manualEditsDirty = true));
  $("editImpression").addEventListener("input", () => (state.manualEditsDirty = true));

  $("syncFromAutoBtn").addEventListener("click", () => {
    state.manualEditsDirty = false;
    renderReport();
    showToast("已重新同步左侧自动生成内容");
  });

  $("saveFeedbackBtn").addEventListener("click", saveDoctorFeedback);
  $("copyFindingsBtn").addEventListener("click", () => copyText(getEffectivePlainReport().findings, "【影像所见】"));
  $("copyImpressionBtn").addEventListener("click", () => copyText(getEffectivePlainReport().impression, "【诊断印象】"));
  $("copyFullReportBtn").addEventListener("click", () => {
    const r = getEffectivePlainReport();
    copyText(`【检查技术】\n${r.technique}\n\n【影像所见】\n${r.findings}\n\n【诊断印象】\n${r.impression}`, "完整结构化报告");
  });
  $("llmPolishBtn").addEventListener("click", () => callLlmEndpoint("polish"));
  $("copyWechatFeedbackBtn")?.addEventListener("click", () => copyText(buildFeedbackText(), "修改反馈（可直接粘贴发微信）"));
  $("customAiBtn").addEventListener("click", () => {
    if (!$("quickInput").value.trim()) {
      showToast("请先填写自由病种初步判断与所见");
      return;
    }
    callLlmEndpoint("custom_disease");
  });

  $("schemaModalBtn").addEventListener("click", () => {
    $("schemaJsonView").textContent = JSON.stringify(state.l1Base, null, 2);
    $("showL1Btn").className = "btn btn-sm btn-primary";
    $("showL2Btn").className = "btn btn-sm btn-ghost";
    $("schemaDialog").showModal();
  });
  $("showL1Btn").addEventListener("click", () => {
    $("schemaJsonView").textContent = JSON.stringify(state.l1Base, null, 2);
    $("showL1Btn").className = "btn btn-sm btn-primary";
    $("showL2Btn").className = "btn btn-sm btn-ghost";
  });
  $("showL2Btn").addEventListener("click", () => {
    $("schemaJsonView").textContent = JSON.stringify(state.l2Diseases, null, 2);
    $("showL2Btn").className = "btn btn-sm btn-primary";
    $("showL1Btn").className = "btn btn-sm btn-ghost";
  });

  $("settingsModalBtn").addEventListener("click", () => $("settingsDialog").showModal());
  $("saveSettingsBtn").addEventListener("click", saveSettings);

  document.querySelectorAll(".close-modal").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-close");
      if (id) $(id).close();
    });
  });
  ["schemaDialog", "settingsDialog"].forEach((id) => {
    const dlg = $(id);
    dlg.addEventListener("click", (e) => {
      if (e.target === dlg) dlg.close();
    });
  });

  setupVoiceInput();
}

function applyStandaloneUiAdjustments() {
  if (!IS_STANDALONE) return;
  $("llmPolishBtn")?.classList.add("hidden");
  $("customAiBtn")?.classList.add("hidden");
  $("settingsModalBtn")?.classList.add("hidden");
  $("copyWechatFeedbackBtn")?.classList.remove("hidden");
  const saveBtn = $("saveFeedbackBtn");
  if (saveBtn) saveBtn.textContent = "一键复制修改反馈（发微信）";
  const hint = $("editableHintText");
  if (hint) {
    hint.textContent = "离线单文件试用版：修改完文案或填写下方建议后，点击「一键复制修改反馈（发微信）」即可直接粘贴发回给开发者。";
  }
}

async function bootstrap() {
  loadSettings();
  bindEvents();
  applyStandaloneUiAdjustments();
  try {
    if (IS_STANDALONE) {
      state.l1Base = window.__STANDALONE_SCHEMAS__.l1_base;
      state.l2Diseases = window.__STANDALONE_SCHEMAS__.l2_diseases;
    } else {
      const res = await fetch("/api/knee-schemas");
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "Knee Schema 加载失败");
      state.l1Base = data.l1_base;
      state.l2Diseases = data.l2_diseases;
    }

    renderTopSelects();
    renderIncidentalChips();

    // Default start with Meniscal Tear demo
    const first = state.l2Diseases.diseases[0];
    setSelectedDiseases([first.id], true);
    $("quickInput").value = first.demo_input;
    parseQuickInput(first.demo_input);
  } catch (err) {
    showToast(`初始化失败：${err.message}`);
  }
}

bootstrap();
