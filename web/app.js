/**
 * ChestCT RadDraft MVP - 前端核心引擎（支持单/多病种合并 + 跨病种防冲突去重）
 * 1. 加载 L1 底板 + L2 Top 5 病种 Schema（兼容本地服务模式与单文件离线 HTML 模式）
 * 2. 支持「正常（未见明显异常）」与 Top 5 病种自由多选合并
 * 3. 短句关键词智能解析（支持一句话同时识别多病种并分句提取各自槽位）
 * 4. 跨病种逻辑防冲突（如合并肺结节时自动屏蔽肺气肿的“未见结节”阴性项）与同主题阴性去重
 * 5. 防漏诊核查机制（待核查阴性 / 已核查阴性 / 改为阳性 / 跳过）
 * 6. 诊断印象严格不含阴性诊断（正常模式除外），纯文本一键复制 + 反馈导出
 */

const NORMAL_MODE_ID = "__normal__";

const INCIDENTAL_LIBRARY = [
  {
    id: "coronary_calc",
    label: "冠脉钙化",
    target_module: "heart_great_vessels",
    finding: "冠状动脉走行区见点条状高密度钙化影。",
    impression: "冠状动脉钙化，请结合临床心电图评估。"
  },
  {
    id: "aortic_athero",
    label: "主动脉硬化",
    target_module: "heart_great_vessels",
    finding: "主动脉壁见散在点片状钙化影。",
    impression: "主动脉粥样硬化改变。"
  },
  {
    id: "old_fibrosis",
    label: "少许慢性纤维灶",
    target_module: "lung_parenchyma",
    finding: "另见双肺少许陈旧性纤维条索影。",
    impression: "双肺少许慢性纤维条索灶。"
  },
  {
    id: "fatty_liver",
    label: "扫描野脂肪肝提示",
    target_module: "upper_abdomen",
    finding: "扫描野内所见肝脏实质密度减低，提示脂肪肝可能。",
    impression: "脂肪肝可能，建议腹部超声进一步评估。"
  },
  {
    id: "spine_degen",
    label: "胸椎退行性变",
    target_module: "thoracic_cage",
    finding: "胸椎椎体边缘见轻度骨质增生，呈退行性改变。",
    impression: "胸椎退行性变。"
  }
];

/**
 * 跨病种阴性冲突规则：当患者同时勾选了某些共病时，
 * 另一病种中与之矛盾的阴性描述应自动屏蔽，避免报告自相矛盾。
 */
const PN_CONFLICT_RULES = {
  pn_copd_occult_ca: ["lung_nodule_suspicious_ca", "pulmonary_infection_pneumonia", "pulmonary_tuberculosis"],
  pn_ca_tb_diff: ["pulmonary_tuberculosis", "pulmonary_infection_pneumonia"],
  pn_pneu_tb_diff: ["pulmonary_tuberculosis"],
  pn_tb_ca_diff: ["lung_nodule_suspicious_ca"],
  pn_tb_ntm_diff: ["bronchiectasis_infection"]
};

/**
 * 跨病种同主题阴性去重标签：同一解剖主题若在多个已选病种中均保持阴性，
 * 报告正文仅保留更全面/靠前的表述，防止重复啰嗦；若任一项被“改为阳性”则阳性优先。
 */
const PN_DEDUPE_TOPICS = {
  pn_ca_pleura_bone: "pleura_effusion",
  pn_pneu_effusion: "pleura_effusion",
  pn_copd_pah: "pah_heart",
  pn_bronch_pah: "pah_heart",
  pn_ca_lymph_nodes: "mediastinal_nodes",
  pn_tb_node_pleura: "mediastinal_nodes",
  pn_pneu_obstructive_ca: "trachea_airway",
  pn_tb_endobronchial: "trachea_airway",
  pn_bronch_obstruction: "trachea_airway",
  pn_tb_fungus_diff: "aspergilloma",
  pn_bronch_aspergilloma: "aspergilloma"
};

const STORAGE_KEY_SETTINGS = "chestct_raddraft_settings_v1";
const IS_STANDALONE = Boolean(window.__STANDALONE_SCHEMAS__);

const state = {
  l1Base: null,
  l2Diseases: null,
  protocolKey: "plain",
  styleKey: "standard",
  highlightEnabled: true,
  activeView: "semantic", // semantic | editable
  isNormalMode: false,
  selectedDiseaseIds: [], // ordered multi-select array
  slotsByDisease: {}, // diseaseId -> { slotKey: value }
  // pnId -> { status: 'unverified_neg' | 'verified_neg' | 'flipped_pos' | 'skipped', customPositiveText: '' }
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

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_SETTINGS);
    if (raw) {
      Object.assign(state.settings, JSON.parse(raw));
    }
  } catch {
    // ignore storage errors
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
  const exists = state.selectedDiseaseIds.includes(diseaseId);
  if (exists) {
    const remaining = state.selectedDiseaseIds.filter((id) => id !== diseaseId);
    if (remaining.length === 0) {
      setNormalMode();
    } else {
      setSelectedDiseases(remaining, false);
    }
  } else {
    setSelectedDiseases([...state.selectedDiseaseIds, diseaseId], false);
  }
}

function renderAllPanels() {
  renderDiseasePills();
  renderSlotEditors();
  renderNegativesChecklist();
  renderReport();
}

/* ==================== 1. 跨病种冲突与去重评估 ==================== */

function evaluateNegativesMeta(selectedDiseases) {
  const selectedIdSet = new Set(selectedDiseases.map((d) => d.id));
  const meta = {}; // pnId -> { conflictWith: Disease[], dedupedBy: string | null }

  // Pass 1: Detect cross-disease conflicts
  for (const d of selectedDiseases) {
    for (const pn of d.pertinent_negatives) {
      const conflictIds = PN_CONFLICT_RULES[pn.id] || [];
      const conflictingDiseases = conflictIds
        .filter((cid) => cid !== d.id && selectedIdSet.has(cid))
        .map(getDiseaseById)
        .filter(Boolean);
      meta[pn.id] = {
        conflictWith: conflictingDiseases,
        dedupedBy: null
      };
    }
  }

  // Pass 2: Deduplicate overlapping negative topics across co-selected diseases
  // (If an item is flipped to positive, it is NEVER deduped; positive always wins.)
  const seenNegativeTopics = {}; // topic -> { pnId, diseaseName }
  for (const d of selectedDiseases) {
    for (const pn of d.pertinent_negatives) {
      if (meta[pn.id].conflictWith.length > 0) continue;
      const st = state.negStates[pn.id];
      if (!st || st.status === "skipped" || st.status === "flipped_pos") continue;

      const topic = PN_DEDUPE_TOPICS[pn.id];
      if (!topic) continue;

      if (seenNegativeTopics[topic]) {
        meta[pn.id].dedupedBy = seenNegativeTopics[topic].diseaseName;
      } else {
        seenNegativeTopics[topic] = { pnId: pn.id, diseaseName: d.short_name };
      }
    }
  }

  return meta;
}

/* ==================== 2. 短句智能解析（支持多病种同时提取） ==================== */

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
    if (score > 0) {
      scored.push({ disease: d, score });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.map((s) => s.disease);
}

function extractLocation(text) {
  const patterns = [
    /(?:双肺|右肺|左肺)[上下中]叶(?:[尖后前内外背基底舌]+段)?(?:及[双左右]?肺?[上下中]?叶?[尖后前内外背基底舌]+段)?/g,
    /(?:双肺|右肺|左肺)(?:上|中|下)叶(?:胸膜下)?/g,
    /(?:双肺|右肺|左肺)弥漫/g,
    /双肺(?:野)?/g
  ];
  for (const regex of patterns) {
    const matches = text.match(regex);
    if (matches && matches.length > 0) {
      return [...new Set(matches)].join("及");
    }
  }
  return "";
}

function extractSize(text) {
  const match = text.match(/(\d+(?:\.\d+)?(?:\s*[×xX*]\s*\d+(?:\.\d+)?)?\s*(?:mm|cm|毫米|厘米))/i);
  if (!match) return "";
  let raw = match[1].replace(/\s+/g, "");
  if (/cm|厘米/i.test(raw)) {
    const num = parseFloat(raw);
    if (!Number.isNaN(num)) {
      return `${Math.round(num * 10)}mm`;
    }
  }
  return raw.replace(/毫米/g, "mm");
}

function extractPrelimDx(text) {
  const match = text.match(/(?:初步)?(?:考虑|拟诊|提示|倾向于?|符合|诊断为?)([^，。；\n]+)/);
  if (match && match[1]) {
    return match[1].trim();
  }
  return "";
}

function extractSlotsForDisease(disease, clauseText) {
  ensureDiseaseInitialized(disease.id, false);
  const slotMap = state.slotsByDisease[disease.id];

  const loc = extractLocation(clauseText);
  const size = extractSize(clauseText);
  const prelim = extractPrelimDx(clauseText);

  if (loc && "location" in slotMap) slotMap.location = loc;
  if (prelim && "prelim_dx" in slotMap) slotMap.prelim_dx = prelim;

  if (disease.id === "lung_nodule_suspicious_ca") {
    if (size) slotMap.size_mm = size;
    if (/混杂|部分实性|mggn/i.test(clauseText)) slotMap.density_type = "混杂磨玻璃密度";
    else if (/纯磨玻璃|pggn/i.test(clauseText)) slotMap.density_type = "纯磨玻璃密度";
    else if (/磨玻璃|ggn/i.test(clauseText)) slotMap.density_type = "磨玻璃密度";
    else if (/实性/i.test(clauseText)) slotMap.density_type = "实性密度";

    const margins = [];
    if (/分叶/.test(clauseText)) margins.push("浅分叶状");
    if (/短毛刺/.test(clauseText)) margins.push("边缘见短毛刺");
    else if (/毛刺/.test(clauseText)) margins.push("边缘见毛刺");
    if (/胸膜牵拉|胸膜凹陷/.test(clauseText)) margins.push("邻近胸膜牵拉凹陷");
    if (margins.length) slotMap.margin_signs = margins.join("，");

    const internals = [];
    if (/空泡/.test(clauseText)) internals.push("内见小空泡征");
    if (/支气管充气|空气支气管/.test(clauseText)) internals.push("内见支气管充气征");
    if (/血管集束|血管穿行/.test(clauseText)) internals.push("伴血管集束征");
    if (internals.length) slotMap.internal_signs = internals.join("，");
  } else if (disease.id === "pulmonary_infection_pneumonia") {
    const morph = [];
    if (/大片状?实变|大片实变/.test(clauseText)) morph.push("大片状实变影");
    else if (/实变/.test(clauseText)) morph.push("斑片状实变影");
    if (/磨玻璃|渗出/.test(clauseText)) morph.push("周围磨玻璃渗出影");
    if (/斑片/.test(clauseText) && morph.length === 0) morph.push("多发斑片状高密度影");
    if (morph.length) slotMap.morphology = morph.join("伴");

    const signs = [];
    if (/空气支气管|支气管充气/.test(clauseText)) signs.push("内见空气支气管征");
    if (/边界模糊|边缘欠清/.test(clauseText)) signs.push("边界模糊");
    if (signs.length) slotMap.internal_signs = signs.join("，");
  } else if (disease.id === "pulmonary_tuberculosis") {
    const poly = [];
    if (/斑片/.test(clauseText)) poly.push("斑片状高密度影");
    if (/结节/.test(clauseText)) poly.push("多发小结节影");
    if (/条索/.test(clauseText)) poly.push("纤维条索影");
    if (/钙化/.test(clauseText)) poly.push("点状钙化灶");
    if (poly.length) slotMap.polymorphism = poly.join("、");

    const act = [];
    if (/树芽/.test(clauseText)) act.push("伴小叶中心结节及“树芽征”");
    if (/空洞/.test(clauseText)) act.push("局部见空洞影");
    if (/模糊|欠清/.test(clauseText)) act.push("部分边缘模糊欠清");
    if (act.length) slotMap.activity_signs = act.join("，");
  } else if (disease.id === "bronchiectasis_infection") {
    const dil = [];
    if (/柱状/.test(clauseText)) dil.push("柱状");
    if (/囊状/.test(clauseText)) dil.push("囊状");
    if (dil.length) {
      slotMap.dilation_type = `${dil.join("、")}扩张` + (/管壁增厚/.test(clauseText) ? "，管壁增厚" : "");
    }
    const inf = [];
    if (/黏液栓|粘液栓/.test(clauseText)) inf.push("局部管腔内见黏液栓");
    if (/渗出|斑片/.test(clauseText)) inf.push("周围见斑片状渗出影");
    if (/印戒征/.test(clauseText)) inf.push("可见“印戒征”");
    if (inf.length) slotMap.infection_signs = inf.join("，");
  } else if (disease.id === "copd_emphysema_bullae") {
    const sub = [];
    if (/小叶中心/.test(clauseText)) sub.push("小叶中心型");
    if (/间隔旁/.test(clauseText)) sub.push("间隔旁型");
    if (/全小叶/.test(clauseText)) sub.push("全小叶型");
    const baseSub = sub.length ? `${sub.join("及")}肺气肿改变` : "多发无壁低密度肺气肿改变";
    slotMap.subtype = (/透亮度增高/.test(clauseText) ? "双肺透亮度增高，见" : "") + baseSub;

    if (/肺大[疱泡]/.test(clauseText)) {
      const bLocMatch = clauseText.match(/([左右双]肺[上下中]叶(?:胸膜下)?)(?:[^，。]*?)(\d+(?:\.\d+)?\s*(?:mm|cm))?[^，。]*肺大[疱泡]/i);
      if (bLocMatch) {
        const bSize = bLocMatch[2] ? `，最大径约${bLocMatch[2].replace(/\s+/g, "")}` : (size ? `，最大径约${size}` : "");
        slotMap.bullae = `${bLocMatch[1]}见肺大疱${bSize}`;
      } else {
        slotMap.bullae = `局部胸膜下见肺大疱${size ? `，最大径约${size}` : ""}`;
      }
    }
  }
}

function parseQuickInput(text) {
  const cleaned = text.trim();
  if (!cleaned) {
    showToast("请先输入一句话初步诊断或点击「填入已选病种示例」");
    return;
  }

  if (/^(?:正常|未见明显异常|未见异常|无明显异常|无异常|阴性|胸部\s*ct\s*(?:平扫|增强)?未见明显异常)$/i.test(cleaned)) {
    setNormalMode();
    $("parseHint").textContent = "已切换为「正常 / 未见明显异常」底板模式，可直接复制报告。";
    showToast("已切换：正常（未见明显异常）");
    return;
  }

  // Split multi-disease statements by major separators
  const clauses = cleaned
    .split(/[；;\n。]+|(?:同时|另见|合并见)/)
    .map((c) => c.trim())
    .filter(Boolean);

  const clauseMap = new Map(); // diseaseId -> clauseText[]
  for (const clause of clauses) {
    const matchedInClause = detectDiseasesFromText(clause);
    if (matchedInClause.length > 0) {
      const topDisease = matchedInClause[0];
      if (!clauseMap.has(topDisease.id)) clauseMap.set(topDisease.id, []);
      clauseMap.get(topDisease.id).push(clause);
    }
  }

  // Fallback to whole-text detection if clause routing missed anything
  const matchedIds = [...clauseMap.keys()];
  if (matchedIds.length === 0) {
    const fallback = detectDiseasesFromText(cleaned);
    if (fallback.length > 0) {
      matchedIds.push(fallback[0].id);
      clauseMap.set(fallback[0].id, [cleaned]);
    }
  }

  if (matchedIds.length === 0) {
    if (state.isNormalMode) {
      showToast("未自动匹配到 Top 5 病种，请直接点击上方病种胶囊手动勾选");
      return;
    }
    // Extract into currently selected first disease
    const active = getSelectedDiseases();
    if (active.length > 0) {
      extractSlotsForDisease(active[0], cleaned);
      renderAllPanels();
      showToast(`已尝试提取至「${active[0].short_name}」`);
    }
    return;
  }

  // Activate all matched diseases and populate each disease's slots from its own clauses
  setSelectedDiseases(matchedIds, true);
  for (const id of matchedIds) {
    const d = getDiseaseById(id);
    const dText = (clauseMap.get(id) || [cleaned]).join("，");
    extractSlotsForDisease(d, dText);
  }

  state.manualEditsDirty = false;
  renderAllPanels();

  const names = matchedIds.map((id) => getDiseaseById(id)?.short_name).filter(Boolean).join(" + ");
  $("parseHint").textContent = `已自动匹配 ${matchedIds.length} 个病种（${names}）并分病种提取槽位；跨病种冲突阴性已自动处理。`;
  showToast(`已匹配：${names}`);
}

/* ==================== 3. L1 + 多病种 L2 无冲突报告融合引擎 ==================== */

function getSlotValue(disease, key) {
  const slotDef = disease.positive_slots.find((s) => s.key === key);
  const val = (state.slotsByDisease[disease.id]?.[key] || "").trim();
  if (val) return val;
  return slotDef ? slotDef.default_empty : "";
}

function buildPositiveSentence(disease) {
  let tpl = disease.findings_template;
  for (const s of disease.positive_slots) {
    const val = getSlotValue(disease, s.key);
    tpl = tpl.replaceAll(`{${s.key}}`, val);
  }

  const slotMap = state.slotsByDisease[disease.id] || {};
  const internalVal = (slotMap.internal_signs || "").trim();
  tpl = tpl.replaceAll("{internal_clause}", internalVal ? `，${internalVal}` : "");

  const bullaeVal = (slotMap.bullae || "").trim();
  tpl = tpl.replaceAll("{bullae_clause}", bullaeVal ? `；${bullaeVal}` : "");

  return tpl.replace(/，，+/g, "，").replace(/，。/g, "。").replace(/；。/g, "。");
}

function assembleReport() {
  const l1 = state.l1Base;
  if (!l1) return null;

  const technique = l1.scan_protocols[state.protocolKey]?.technique_text || "";
  const isConcise = state.styleKey === "concise";

  // Bucket optional incidentals by target_module
  const incidentalByModule = {};
  const incidentalImpressions = [];
  for (const inc of INCIDENTAL_LIBRARY) {
    if (state.selectedIncidentals.has(inc.id)) {
      if (!incidentalByModule[inc.target_module]) incidentalByModule[inc.target_module] = [];
      incidentalByModule[inc.target_module].push(inc.finding);
      incidentalImpressions.push(inc.impression);
    }
  }

  // Normal mode (正常 / 未见明显异常)
  if (state.isNormalMode) {
    const findingsLinesHtml = [];
    const findingsLinesPlain = [];
    for (const mod of l1.modules) {
      const modIncs = incidentalByModule[mod.id] || [];
      if (modIncs.length > 0) {
        findingsLinesPlain.push(modIncs.join(""));
        findingsLinesHtml.push(modIncs.map((t) => `<span class="seg-pos">${escapeHtml(t)}</span>`).join(""));
      } else {
        const defNormal = isConcise ? mod.default_normal_concise : mod.default_normal_standard;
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
      const normalImp = l1.scan_protocols[state.protocolKey]?.normal_impression || l1.normal_impression_default || "未见明显异常。";
      impressionPlain = normalImp;
      impressionHtml = escapeHtml(normalImp);
    }

    return {
      technique,
      findingsHtml: findingsLinesHtml.join("\n"),
      findingsPlain: findingsLinesPlain.join("\n"),
      impressionHtml,
      impressionPlain,
      guidelineRef: "L1 胸部 CT 标准正常底板",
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

  // Custom AI disease override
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

  // Collect primary positive findings by module
  const primaryPosByModule = {};
  const moduleOverrides = {};
  const flippedByDisease = {}; // diseaseId -> string[]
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

      if (st.status !== "flipped_pos" && m.dedupedBy) {
        // Deduped negative already covered by an earlier selected disease
        continue;
      }

      totalActiveNegCount += 1;
      if (st.status === "unverified_neg") unverifiedCount += 1;
      if (st.status === "verified_neg") verifiedCount += 1;

      if (!moduleOverrides[pn.target_module]) moduleOverrides[pn.target_module] = [];

      if (st.status === "flipped_pos") {
        const posText = (st.customPositiveText || pn.positive_override_template).trim();
        moduleOverrides[pn.target_module].push({ type: "flip-pos", text: posText });
        flippedByDisease[d.id].push(pn.positive_impression_addition);
      } else {
        const negText = isConcise ? pn.negative_text_concise : pn.negative_text_standard;
        moduleOverrides[pn.target_module].push({
          type: st.status === "verified_neg" ? "neg-verified" : "neg-unverified",
          text: negText
        });
      }
    }
  }

  // If a module has BOTH a flipped-to-positive entry and a negative entry from two different diseases,
  // drop any generic negative in that exact module that contradicts the positive flip.
  for (const modId of Object.keys(moduleOverrides)) {
    const entries = moduleOverrides[modId];
    const hasFlip = entries.some((e) => e.type === "flip-pos");
    if (hasFlip && modId !== "lung_parenchyma") {
      moduleOverrides[modId] = entries.filter((e) => e.type === "flip-pos");
    }
  }

  const hasCopd = state.selectedDiseaseIds.includes("copd_emphysema_bullae");

  // Assemble Findings across all L1 modules in canonical order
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

      if (mod.remaining_lung_normal && !hasCopd) {
        segmentsPlain.push(mod.remaining_lung_normal);
        segmentsHtml.push(escapeHtml(mod.remaining_lung_normal));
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
      const defNormal = isConcise ? mod.default_normal_concise : mod.default_normal_standard;
      segmentsPlain.push(defNormal);
      segmentsHtml.push(escapeHtml(defNormal));
    }

    findingsLinesPlain.push(segmentsPlain.join(""));
    findingsLinesHtml.push(segmentsHtml.join(""));
  }

  // Assemble Impression (STRICTLY NO NEGATIVE DIAGNOSES)
  const impItemsPlain = [];
  const impItemsHtml = [];
  const recommendations = [];
  const guidelineRefs = [];
  let idx = 1;

  for (const d of selectedDiseases) {
    const impRules = d.impression_rules;
    let primaryImp = impRules.primary_template;
    for (const s of d.positive_slots) {
      primaryImp = primaryImp.replaceAll(`{${s.key}}`, getSlotValue(d, s.key));
    }
    const marginVal = (state.slotsByDisease[d.id]?.margin_signs || "").trim() || "恶性/高危征象";
    primaryImp = primaryImp.replaceAll("{margin_summary}", marginVal);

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

function renderProtocolAndStyleSelects() {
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

function renderDiseasePills() {
  const container = $("diseasePills");
  container.innerHTML = "";

  const countBadge = $("selectedCountBadge");
  if (countBadge) {
    if (state.isNormalMode) {
      countBadge.textContent = "正常模式";
    } else {
      countBadge.textContent = `已选 ${state.selectedDiseaseIds.length} 个`;
    }
  }

  const normalBtn = document.createElement("button");
  normalBtn.type = "button";
  normalBtn.className = "disease-pill" + (state.isNormalMode ? " active" : "");
  normalBtn.textContent = (state.isNormalMode ? "✓ " : "") + "正常（未见明显异常）";
  normalBtn.title = "清空异常病种，直接生成 L1 胸部 CT 标准正常报告";
  normalBtn.addEventListener("click", () => {
    setNormalMode();
    $("quickInput").value = "";
    $("parseHint").textContent = "已切换为「正常底板」模式；若存在轻微附带征象（如冠脉钙化），可在下方一键勾选。";
  });
  container.appendChild(normalBtn);

  for (const d of state.l2Diseases.diseases) {
    const isSelected = !state.isNormalMode && state.selectedDiseaseIds.includes(d.id);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "disease-pill" + (isSelected ? " active" : "");
    btn.setAttribute("aria-pressed", String(isSelected));
    btn.textContent = (isSelected ? "✓ " : "+ ") + d.short_name;
    btn.title = `${d.name}（${d.category}）— 点击勾选或取消合并`;
    btn.addEventListener("click", () => {
      toggleDiseaseSelection(d.id);
      const selected = getSelectedDiseases();
      if (selected.length === 0) {
        $("parseHint").textContent = "已切换为「正常底板」模式。";
      } else if (selected.length === 1) {
        $("parseHint").textContent = `已选「${selected[0].short_name}」，可继续点击其他病种进行多病种合并，或点右上角填入示例。`;
      } else {
        $("parseHint").textContent = `多病种合并模式：已选 ${selected.map((x) => x.short_name).join(" + ")}，系统已自动去重并屏蔽冲突阴性项。`;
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
    container.innerHTML = '<div class="slot-item"><p class="helper-text" style="margin:0;">当前为<strong>正常底板模式</strong>，无需填写阳性病变槽位。右侧【影像所见】已自动生成标准正常描述，【诊断印象】直接输出“未见明显异常”。</p></div>';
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
  for (const inc of INCIDENTAL_LIBRARY) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "incidental-chip" + (state.selectedIncidentals.has(inc.id) ? " active" : "");
    btn.textContent = (state.selectedIncidentals.has(inc.id) ? "✓ " : "+ ") + inc.label;
    btn.addEventListener("click", () => {
      if (state.selectedIncidentals.has(inc.id)) {
        state.selectedIncidentals.delete(inc.id);
      } else {
        state.selectedIncidentals.add(inc.id);
      }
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
        <p class="neg-desc">当前已完整套用 L1 胸部 CT 7 大解剖模块正常底板；若本次检查完全正常，右侧【诊断印象】直接输出「未见明显异常」。</p>
      </div>
    `;
    return;
  }

  const selectedDiseases = getSelectedDiseases();
  const isMulti = selectedDiseases.length > 1;
  const negMeta = evaluateNegativesMeta(selectedDiseases);

  const groups = [
    { key: "differential", title: "A. 鉴别诊断排除（Differential Negatives）" },
    { key: "staging", title: "B. 分期与关键并发症排除（Staging & Complications）" }
  ];

  for (const disease of selectedDiseases) {
    if (isMulti) {
      const banner = document.createElement("div");
      banner.className = "neg-disease-banner";
      banner.innerHTML = `<span>${escapeHtml(disease.name)}</span><span class="neg-intent" style="margin:0;">${escapeHtml(disease.category)}</span>`;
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
        desc.textContent = state.styleKey === "concise" ? pn.negative_text_concise : pn.negative_text_standard;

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

  // Update verification badge in middle column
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

  // Update right validation bar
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

  // Render semantic view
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

/* ==================== 5. 复制、语音、反馈与可选 LLM ==================== */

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
    showToast(`已复制${label}（纯文本无格式，可直接粘贴至 RIS/PACS）`);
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
  const comment = ($("doctorComment")?.value || "").trim();
  const current = getEffectivePlainReport();
  const lines = [
    `【ChestCT Demo 试用反馈】`,
    `病种：${diseaseLabel} | 风格：${state.styleKey === "concise" ? "精炼高年资版" : "标准规范版"}`,
    `输入短句：${$("quickInput").value.trim() || "（空）"}`
  ];
  if (comment) {
    lines.push(`\n【医生建议】\n${comment}`);
  }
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
      state.customAiOverride = {
        findings: result.findings || "",
        impression: result.impression || ""
      };
      state.manualEditsDirty = false;
      renderReport();
      showToast("AI 自由病种草稿生成成功");
    } else {
      $("editFindings").value = result.findings || current.findings;
      $("editImpression").value = result.impression || current.impression;
      state.manualEditsDirty = true;
      switchView("editable");
      showToast("AI 语境润色完成，已切至「纯文本微调」供审核");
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
    btn.title = "当前浏览器不支持 Web Speech API（建议使用 Chrome/Edge）";
    btn.addEventListener("click", () => showToast("当前浏览器不支持语音识别，建议使用 Chrome 或直接打字/粘贴"));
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
      const transcript = ev.results[0][0].transcript;
      const box = $("quickInput");
      box.value = box.value ? `${box.value}；${transcript}` : transcript;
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
  $("protocolSelect").addEventListener("change", (e) => {
    state.protocolKey = e.target.value;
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

  $("loadDemoBtn").addEventListener("click", () => {
    if (state.isNormalMode) {
      $("quickInput").value = "未见明显异常";
      showToast("当前为正常底板模式，右侧已生成「未见明显异常」报告");
      return;
    }
    const selected = getSelectedDiseases();
    if (selected.length === 0) return;

    const combinedDemo = selected.map((d) => d.demo_input).join("；\n");
    $("quickInput").value = combinedDemo;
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
    if (!state.isNormalMode) {
      setSelectedDiseases(state.selectedDiseaseIds, true);
    }
  });

  $("confirmAllNegBtn").addEventListener("click", () => {
    const selected = getSelectedDiseases();
    for (const d of selected) {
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
    const selected = getSelectedDiseases();
    for (const d of selected) {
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

  $("copyFindingsBtn").addEventListener("click", () => {
    copyText(getEffectivePlainReport().findings, "【影像所见】");
  });

  $("copyImpressionBtn").addEventListener("click", () => {
    copyText(getEffectivePlainReport().impression, "【诊断印象】");
  });

  $("copyFullReportBtn").addEventListener("click", () => {
    const r = getEffectivePlainReport();
    const full = `【检查技术】\n${r.technique}\n\n【影像所见】\n${r.findings}\n\n【诊断印象】\n${r.impression}`;
    copyText(full, "完整结构化报告");
  });

  $("llmPolishBtn").addEventListener("click", () => callLlmEndpoint("polish"));
  $("copyWechatFeedbackBtn")?.addEventListener("click", () => {
    copyText(buildFeedbackText(), "修改反馈（可直接粘贴发微信）");
  });
  $("customAiBtn").addEventListener("click", () => {
    if (!$("quickInput").value.trim()) {
      showToast("请先在输入框填写自由病种的初步判断与所见");
      return;
    }
    callLlmEndpoint("custom_disease");
  });

  // Modals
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
      const targetId = btn.getAttribute("data-close");
      if (targetId) $(targetId).close();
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
      const res = await fetch("/api/schemas");
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "Schema 加载失败");
      state.l1Base = data.l1_base;
      state.l2Diseases = data.l2_diseases;
    }

    renderProtocolAndStyleSelects();
    renderIncidentalChips();

    // Start with first disease & prefill demo
    const first = state.l2Diseases.diseases[0];
    setSelectedDiseases([first.id], true);
    $("quickInput").value = first.demo_input;
    parseQuickInput(first.demo_input);
  } catch (err) {
    showToast(`初始化失败：${err.message}`);
  }
}

bootstrap();
