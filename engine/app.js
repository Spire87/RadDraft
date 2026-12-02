/**
 * RadDraft v2.0 - Schema 驱动的通用放射科结构化报告与鉴别阴性工作台引擎
 * 支持：
 * - 单部位独立模式 & 全科多部位无缝切换模式（胸部 CT / 膝关节 / 头颅 / 腰椎 / 上腹部）
 * - CT / MRI 术语自适应 L1 底板融合
 * - 多病种自由合并 + 跨病种逻辑防冲突自动屏蔽 + 同主题去重
 * - 鉴别阴性显性核查与一键“阴转阳”联动
 * - 【诊断印象】严格不含阴性诊断（正常模式输出「未见明显异常」）
 * - 科研评测计时与标准化 JSONL 日志导出（对接 evaluation/evaluate_reports.py）
 */

const NORMAL_MODE_ID = "__normal__";
const STORAGE_KEY_SETTINGS = "raddraft_v2_settings";
const IS_STANDALONE = Boolean(window.__RADDRAFT_BUNDLE__);

const state = {
  registry: null,
  anatomies: {}, // anatomyId -> { l1_base, l2_diseases, meta }
  anatomyOrder: [],
  currentAnatomyId: null,

  // Per-anatomy active runtime state
  contextValues: {}, // varKey -> selected string (e.g., side, level)
  protocolKey: "",
  styleKey: "standard",
  activeCategory: "全部",
  searchQuery: "",
  highlightEnabled: true,
  includeNormalBase: false,
  activeView: "semantic",
  isNormalMode: false,
  selectedDiseaseIds: [],
  slotsByDisease: {},
  slotMultiByDisease: {}, // diseaseId -> { slotKey: string[] }
  negStates: {},
  selectedIncidentals: new Set(),
  lastAutoReport: { technique: "", findingsPlain: "", impressionPlain: "" },
  manualEditsDirty: false,
  customAiOverride: null,

  // Research telemetry state
  researchMode: false,
  timerStartMs: null,
  timerInterval: null,
  loggedCases: [],

  settings: { baseUrl: "", model: "", apiKey: "", styleSample: "" }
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

function currentPack() {
  return state.anatomies[state.currentAnatomyId] || null;
}

function getL1() { return currentPack()?.l1_base || null; }
function getL2() { return currentPack()?.l2_diseases || null; }

function applyContextVars(text) {
  let out = String(text || "");
  for (const [k, v] of Object.entries(state.contextValues)) {
    out = out.replaceAll(`{${k}}`, v);
  }
  return out;
}

function getDiseaseById(id) {
  return getL2()?.diseases.find((d) => d.id === id) || null;
}

function getSelectedDiseases() {
  if (state.isNormalMode) return [];
  return state.selectedDiseaseIds.map(getDiseaseById).filter(Boolean);
}

function getIncidentals() {
  return getL2()?.incidental_library || [];
}

/* ==================== 1. 部位切换与初始化 ==================== */

function switchAnatomy(anatomyId, autoLoadFirstDemo = true) {
  if (!state.anatomies[anatomyId]) return;
  state.currentAnatomyId = anatomyId;

  const l1 = getL1();
  const l2 = getL2();
  const meta = currentPack().meta;

  // Brand header update
  $("brandBadge").textContent = meta?.badge || l1.anatomy.slice(0, 6).toUpperCase();
  $("brandTitle").textContent = meta?.name || l1.display_name;
  $("brandTag").textContent = `Top ${l2.diseases.length} 病种`;
  $("brandSubtitle").textContent = `${l1.display_name} · 鉴别阴性核查 + 多病种无冲突融合 + 纯阳性印象`;
  $("diseaseListTitle").textContent = `${meta?.name || l1.anatomy} 常见病（Top ${l2.diseases.length} · 多选合并）`;
  document.title = `RadDraft · ${meta?.name || l1.display_name}`;

  // Context vars reset
  state.contextValues = {};
  for (const cv of (l1.context_vars || [])) {
    state.contextValues[cv.key] = cv.default || cv.options?.[0]?.key || "";
  }

  // Protocol & style defaults
  const protoKeys = Object.keys(l1.scan_protocols || {});
  state.protocolKey = l1.default_protocol || protoKeys[0] || "";
  state.styleKey = "standard";
  state.activeCategory = "全部";
  state.searchQuery = "";
  $("diseaseSearchInput").value = "";
  state.selectedIncidentals = new Set();
  state.slotsByDisease = {};
  state.slotMultiByDisease = {};
  state.negStates = {};
  state.includeNormalBase = Boolean(l1.default_include_normal_base);
  const incToggle = $("includeNormalBaseToggle");
  if (incToggle) incToggle.checked = state.includeNormalBase;
  state.customAiOverride = null;
  state.manualEditsDirty = false;

  renderAnatomyBar();
  renderContextSelectors();
  renderProtocolAndStyleSelects();
  renderComboPresets();
  renderIncidentalChips();

  const first = l2.diseases[0];
  if (first && autoLoadFirstDemo) {
    setSelectedDiseases([first.id], true);
    $("quickInput").value = first.demo_input;
    extractSlotsForDisease(first, first.demo_input);
    renderAllPanels();
  } else if (first) {
    setSelectedDiseases([first.id], true);
  } else {
    setNormalMode();
  }
}

function ensureDiseaseInitialized(diseaseId, forceClearSlots = false) {
  const disease = getDiseaseById(diseaseId);
  if (!disease) return;

  if (!state.slotsByDisease[diseaseId] || forceClearSlots) {
    const map = {};
    const multiMap = {};
    disease.positive_slots.forEach((s) => {
      map[s.key] = "";
      if (s.multi_select) multiMap[s.key] = [];
    });
    state.slotsByDisease[diseaseId] = map;
    state.slotMultiByDisease[diseaseId] = multiMap;
  }

  disease.pertinent_negatives.forEach((pn) => {
    if (!state.negStates[pn.id]) {
      // 主治模板精简原则：不存在或未勾选的阴性所见默认不输出
      state.negStates[pn.id] = {
        status: "skipped",
        customPositiveText: pn.positive_override_template
      };
    }
  });
}

function formatMultiSlotSelection(slot, items) {
  if (!items || items.length === 0) return "";
  if (items.length === 1) return items[0];

  // Smart Chinese anatomical grouping (e.g., 内侧半月板体部 + 内侧半月板后角 -> 内侧半月板体部及后角)
  const meniscusPattern = /^(内侧半月板|外侧半月板)(前角|体部|后角|前根部|后根部)$/;
  const grouped = { "内侧半月板": [], "外侧半月板": [] };
  const others = [];

  for (const it of items) {
    const m = it.match(meniscusPattern);
    if (m) {
      grouped[m[1]].push(m[2]);
    } else {
      others.push(it);
    }
  }

  const parts = [];
  for (const sideName of ["内侧半月板", "外侧半月板"]) {
    const sub = grouped[sideName];
    if (sub.length === 1) parts.push(`${sideName}${sub[0]}`);
    else if (sub.length === 2) parts.push(`${sideName}${sub[0]}及${sub[1]}`);
    else if (sub.length >= 3) parts.push(`${sideName}${sub.slice(0, -1).join("、")}及${sub[sub.length - 1]}`);
  }
  parts.push(...others);
  return parts.join("、");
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

/* ==================== 2. 跨病种冲突与去重引擎 ==================== */

function evaluateNegativesMeta(selectedDiseases) {
  const l2 = getL2();
  const conflictRules = l2?.conflict_rules || {};
  const dedupeTopics = l2?.dedupe_topics || {};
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

/* ==================== 3. 通用 Schema 驱动短句解析器 ==================== */

function detectDiseasesFromText(text) {
  const l2 = getL2();
  if (!l2) return [];
  const lower = text.toLowerCase();
  const scored = [];

  for (const d of l2.diseases) {
    let score = 0;
    for (const kw of (d.keywords || [])) {
      if (lower.includes(kw.toLowerCase())) {
        score += kw.length >= 3 ? 3 : 2;
      }
    }
    if (lower.includes(d.short_name.toLowerCase())) score += 4;
    if (score > 0) scored.push({ disease: d, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.map((s) => s.disease);
}

function extractSize(text) {
  const match = text.match(/(\d+(?:\.\d+)?(?:\s*[×xX*]\s*\d+(?:\.\d+)?)?\s*(?:mm|cm|毫米|厘米))/i);
  if (!match) return "";
  let raw = match[1].replace(/\s+/g, "");
  if (/cm|厘米/i.test(raw) && !/[×xX*]/.test(raw)) {
    const num = parseFloat(raw);
    if (!Number.isNaN(num)) return `${Math.round(num * 10)}mm`;
  }
  return raw.replace(/毫米/g, "mm");
}

function extractPrelimDx(text) {
  const match = text.match(/(?:初步)?(?:考虑|拟诊|提示|倾向于?|符合|诊断为?)([^，。；\n]+)/);
  return match && match[1] ? match[1].trim() : "";
}

function extractContextVarsFromText(text) {
  const l1 = getL1();
  if (!l1?.context_vars) return;
  let changed = false;
  for (const cv of l1.context_vars) {
    for (const opt of (cv.options || [])) {
      if (text.includes(opt.key) || (opt.match && new RegExp(opt.match, "i").test(text))) {
        state.contextValues[cv.key] = opt.key;
        const sel = $(`ctx_${cv.key}`);
        if (sel) sel.value = opt.key;
        changed = true;
        break;
      }
    }
  }
  return changed;
}

function extractSlotsForDisease(disease, clauseText) {
  ensureDiseaseInitialized(disease.id, false);
  const slotMap = state.slotsByDisease[disease.id];
  const size = extractSize(clauseText);
  const prelim = extractPrelimDx(clauseText);

  // Generic location patterns across Chest / Brain / Lumbar / Abdomen / Knee
  const locPatterns = [
    /(?:L\d\/\d|L\d-S\d|L\d-\d|L\d|S\d)(?:[、及与](?:L\d\/\d|L\d-S\d|L\d-\d|L\d|S\d))*/i,
    /(?:双肺|右肺|左肺)[上下中]叶(?:[尖后前内外背基底舌]+段)?(?:及[双左右]?肺?[上下中]?叶?[尖后前内外背基底舌]+段)?/,
    /(?:左|右|双)侧?(?:额叶|顶叶|颞叶|枕叶|基底节区?|丘脑|脑干|桥脑|小脑|半卵圆中心|放射冠|侧脑室旁|鞍区|桥小脑角区)/,
    /(?:肝左叶|肝右叶|肝尾状叶|肝[SⅠⅡⅢⅣⅤⅥⅦⅧ1-8]+段|胆囊|胆总管|肝门部|胰头|胰体|胰尾|脾脏|[左右双]侧?肾上腺)/,
    /(?:内侧|外侧)半月板(?:前角|后角|体部(?:及[前后]角)?)?/,
    /(?:胫骨外侧平台|胫骨内侧平台|胫骨双侧平台|股骨内侧髁(?:外侧面)?|股骨外侧髁|股骨远端干骺端|胫骨近端)/
  ];
  let matchedLoc = "";
  for (const pat of locPatterns) {
    const m = clauseText.match(pat);
    if (m && m[0]) { matchedLoc = m[0]; break; }
  }

  for (const slot of disease.positive_slots) {
    const key = slot.key;
    // 1. Direct prelim diagnosis
    if (key === "prelim_dx" && prelim) {
      slotMap[key] = prelim;
      continue;
    }
    // 2. Direct size slot
    if ((key === "size_mm" || key.includes("size")) && size) {
      slotMap[key] = size;
      continue;
    }
    // 3. Custom slot regex if provided in schema
    if (slot.extract_regex) {
      try {
        const m = clauseText.match(new RegExp(slot.extract_regex, "i"));
        if (m && m[0]) {
          slotMap[key] = m[0].trim();
          continue;
        }
      } catch { /* ignore invalid regex */ }
    }
    // 4. Match against slot options (multi-select or single-select)
    if (Array.isArray(slot.options) && slot.options.length > 0) {
      if (slot.multi_select) {
        if (!state.slotMultiByDisease[disease.id]) state.slotMultiByDisease[disease.id] = {};
        if (disease.demo_multi_slots && Array.isArray(disease.demo_multi_slots[key]) && clauseText === disease.demo_input) {
          const arr = [...disease.demo_multi_slots[key]];
          state.slotMultiByDisease[disease.id][key] = arr;
          slotMap[key] = formatMultiSlotSelection(slot, arr);
          continue;
        }
        const matchedList = [];
        // Expand Chinese meniscus shorthand like "内侧半月板体部及后角" or "外侧半月板前、后角"
        const expandMeniscus = (text, prefix) => {
          const re = new RegExp(`${prefix}([前体后根部、及与]+)`);
          const m = text.match(re);
          if (!m) return [];
          const out = [];
          const tail = m[1];
          if (tail.includes("前角")) out.push(`${prefix}前角`);
          if (tail.includes("体部")) out.push(`${prefix}体部`);
          if (tail.includes("后角")) out.push(`${prefix}后角`);
          if (tail.includes("前根")) out.push(`${prefix}前根部`);
          if (tail.includes("后根")) out.push(`${prefix}后根部`);
          return out;
        };
        const expanded = [
          ...expandMeniscus(clauseText, "内侧半月板"),
          ...expandMeniscus(clauseText, "外侧半月板")
        ];
        for (const opt of slot.options) {
          const core = opt.replace(/（.*?）|\(.*?\)/g, "").trim();
          if (expanded.includes(opt) || clauseText.includes(opt) || (core.length >= 2 && clauseText.includes(core))) {
            if (!matchedList.includes(opt)) matchedList.push(opt);
          }
        }
        if (matchedList.length > 0) {
          state.slotMultiByDisease[disease.id][key] = matchedList;
          slotMap[key] = formatMultiSlotSelection(slot, matchedList);
          continue;
        }
      } else {
        const sortedOpts = [...slot.options].sort((a, b) => b.length - a.length);
        let matchedOpt = "";
        for (const opt of sortedOpts) {
          const core = opt.replace(/（.*?）|\(.*?\)/g, "").trim();
          if (clauseText.includes(opt) || (core.length >= 2 && clauseText.includes(core))) {
            matchedOpt = opt;
            break;
          }
        }
        if (matchedOpt) {
          slotMap[key] = matchedOpt;
          continue;
        }
      }
    }
    // 5. Location slot fallback
    if ((key === "location" || key === "level" || key === "segment") && matchedLoc) {
      slotMap[key] = matchedLoc;
      continue;
    }
    // 6. Displacement / depth numeric snippet
    if (key === "displacement") {
      const disp = clauseText.match(/(?:塌陷|移位|分离|台阶|压缩)[^，。；]*/g);
      if (disp) {
        slotMap[key] = disp.join("，");
        continue;
      }
    }
    // 7. If demo_input itself was passed, populate descriptive slots cleanly from demo_slots if present
    if (disease.demo_slots && disease.demo_slots[key] && clauseText === disease.demo_input) {
      slotMap[key] = disease.demo_slots[key];
    }
  }
}

function parseQuickInput(text) {
  const cleaned = text.trim();
  if (!cleaned) {
    showToast("请先输入一句话初步诊断或点击「填入已选病种示例」");
    return;
  }

  extractContextVarsFromText(cleaned);

  if (/^(?:[左右双]?[膝侧]?|胸部|头颅|腰椎|上腹部)?(?:关节)?(?:ct|mri|cta|mrcp)?(?:平扫|增强)?(?:正常|未见明显异常|未见异常|无明显异常|无异常|阴性)$/i.test(cleaned)) {
    setNormalMode();
    $("parseHint").textContent = "已切换为「正常 / 未见明显异常」底板模式，可直接复制报告。";
    showToast("已切换：正常（未见明显异常）");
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
    showToast("未自动匹配到当前部位病种，请直接点击上方病种胶囊勾选");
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
  $("parseHint").textContent = `已自动匹配 ${matchedIds.length} 个病种（${names}）并提取槽位，跨病种冲突阴性已自动处理。`;
  showToast(`已匹配：${names}`);
}

/* ==================== 4. L1 × L2 无冲突融合引擎 ==================== */

function getSlotValue(disease, key) {
  const slotDef = disease.positive_slots.find((s) => s.key === key);
  const val = (state.slotsByDisease[disease.id]?.[key] || "").trim();
  if (val) return val;
  return slotDef ? slotDef.default_empty : "";
}

function buildPositiveSentence(disease) {
  let tpl = applyContextVars(disease.findings_template);
  const slotMap = state.slotsByDisease[disease.id] || {};
  for (const s of disease.positive_slots) {
    const val = getSlotValue(disease, s.key);
    tpl = tpl.replaceAll(`{${s.key}}`, val);
    // Optional conditional clause pattern: {key_clause} -> "，val" if filled else ""
    const rawVal = (slotMap[s.key] || "").trim();
    tpl = tpl.replaceAll(`{${s.key}_clause}`, rawVal ? `，${rawVal}` : "");
  }
  return tpl.replace(/，，+/g, "，").replace(/，。/g, "。").replace(/；。/g, "。");
}

function getModuleDefaultNormal(mod, modalityMode, isConcise) {
  let raw = "";
  if (modalityMode === "ct") {
    raw = (isConcise ? mod.default_normal_ct_concise : mod.default_normal_ct_standard)
      || (isConcise ? mod.default_normal_concise : mod.default_normal_standard)
      || "";
  } else {
    raw = (isConcise ? mod.default_normal_mri_concise : mod.default_normal_mri_standard)
      || (isConcise ? mod.default_normal_concise : mod.default_normal_standard)
      || "";
  }
  return applyContextVars(raw);
}

function getModuleRemainingNormal(mod, modalityMode) {
  const raw = modalityMode === "ct"
    ? (mod.remaining_normal_ct || mod.remaining_normal || mod.remaining_lung_normal || "")
    : (mod.remaining_normal_mri || mod.remaining_normal || mod.remaining_lung_normal || "");
  return applyContextVars(raw);
}

function assembleReport() {
  const l1 = getL1();
  if (!l1) return null;

  const protocol = l1.scan_protocols[state.protocolKey] || Object.values(l1.scan_protocols)[0];
  const modalityMode = protocol?.modality_mode || "ct";
  const technique = applyContextVars(protocol?.technique_text || "");
  const isConcise = state.styleKey === "concise";

  const incidentalByModule = {};
  const incidentalImpressions = [];
  for (const inc of getIncidentals()) {
    if (state.selectedIncidentals.has(inc.id)) {
      if (!incidentalByModule[inc.target_module]) incidentalByModule[inc.target_module] = [];
      incidentalByModule[inc.target_module].push(applyContextVars(inc.finding));
      incidentalImpressions.push(applyContextVars(inc.impression));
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
      const normalImp = applyContextVars(protocol?.normal_impression || l1.normal_impression_default || "未见明显异常。");
      impressionPlain = normalImp;
      impressionHtml = escapeHtml(normalImp);
    }

    return {
      technique,
      findingsHtml: findingsLinesHtml.join("\n"),
      findingsPlain: findingsLinesPlain.join("\n"),
      impressionHtml,
      impressionPlain,
      guidelineRef: `L1 标准正常底板（${protocol?.label || ""}）`,
      missingPlaceholders: [],
      unverifiedCount: 0,
      verifiedCount: 0,
      totalNegCount: 0,
      flippedCount: 0,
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
      guidelineRef: "AI 自由病种推理草稿（请医师逐条核对）",
      missingPlaceholders: (state.customAiOverride.findings + state.customAiOverride.impression).match(/\[[^\]]*__[^\]]*\]/g) || [],
      unverifiedCount: 0,
      verifiedCount: 0,
      totalNegCount: 0,
      flippedCount: 0,
      conflictSuppressedCount: 0,
      isNormalMode: false
    };
  }

  const negMeta = evaluateNegativesMeta(selectedDiseases);
  const primaryPosByModule = {};
  const moduleOverrides = {};
  const flippedByDisease = {};
  const suppressRemainingModules = new Set();
  let unverifiedCount = 0;
  let verifiedCount = 0;
  let flippedCount = 0;
  let totalActiveNegCount = 0;
  let conflictSuppressedCount = 0;

  for (const d of selectedDiseases) {
    const posSentence = buildPositiveSentence(d);
    if (!primaryPosByModule[d.primary_module]) primaryPosByModule[d.primary_module] = [];
    primaryPosByModule[d.primary_module].push(posSentence);
    if (d.suppress_remaining_normal) suppressRemainingModules.add(d.primary_module);
    flippedByDisease[d.id] = [];

    for (const pn of d.pertinent_negatives) {
      const m = negMeta[pn.id];
      if (m.conflictWith.length > 0) {
        conflictSuppressedCount += 1;
        continue;
      }
      const st = state.negStates[pn.id] || { status: "skipped", customPositiveText: pn.positive_override_template };
      if (st.status === "skipped") continue;
      if (st.status !== "flipped_pos" && m.dedupedBy) continue;

      totalActiveNegCount += 1;
      if (st.status === "unverified_neg") unverifiedCount += 1;
      if (st.status === "verified_neg") verifiedCount += 1;

      if (!moduleOverrides[pn.target_module]) moduleOverrides[pn.target_module] = [];

      if (st.status === "flipped_pos") {
        flippedCount += 1;
        const posText = applyContextVars((st.customPositiveText || pn.positive_override_template).trim());
        moduleOverrides[pn.target_module].push({ type: "flip-pos", text: posText });
        flippedByDisease[d.id].push(applyContextVars(pn.positive_impression_addition));
      } else {
        const negText = applyContextVars(isConcise ? pn.negative_text_concise : pn.negative_text_standard);
        moduleOverrides[pn.target_module].push({
          type: st.status === "verified_neg" ? "neg-verified" : "neg-unverified",
          text: negText
        });
      }
    }
  }

  // Positive flips win over generic negatives in non-primary secondary modules
  for (const modId of Object.keys(moduleOverrides)) {
    const entries = moduleOverrides[modId];
    if (entries.some((e) => e.type === "flip-pos") && !(primaryPosByModule[modId]?.length > 0)) {
      moduleOverrides[modId] = entries.filter((e) => e.type === "flip-pos");
    }
  }

  const findingsLinesHtml = [];
  const findingsLinesPlain = [];

  if (!state.includeNormalBase && l1.abnormal_opening_prefix) {
    const openText = applyContextVars(l1.abnormal_opening_prefix);
    findingsLinesPlain.push(openText);
    findingsLinesHtml.push(escapeHtml(openText));
  }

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
      if (state.includeNormalBase) {
        const rem = getModuleRemainingNormal(mod, modalityMode);
        if (rem && !suppressRemainingModules.has(mod.id)) {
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
    } else if (state.includeNormalBase) {
      const defNormal = getModuleDefaultNormal(mod, modalityMode, isConcise);
      segmentsPlain.push(defNormal);
      segmentsHtml.push(escapeHtml(defNormal));
    }

    if (segmentsPlain.length > 0) {
      findingsLinesPlain.push(segmentsPlain.join(""));
      findingsLinesHtml.push(segmentsHtml.join(""));
    }
  }

  // Strictly Positive-Only Impression (真实主治模板风格：各项末用“；”，末项用“。”，模糊化临床建议不推治疗方案)
  const rawImpEntries = [];
  const recommendations = [];
  const guidelineRefs = [];

  for (const d of selectedDiseases) {
    const impRules = d.impression_rules;
    let primaryImp = applyContextVars(impRules.primary_template).replace(/[。；;]+$/, "");
    for (const s of d.positive_slots) {
      primaryImp = primaryImp.replaceAll(`{${s.key}}`, getSlotValue(d, s.key));
    }
    const marginVal = (state.slotsByDisease[d.id]?.margin_signs || "").trim() || "高危征象";
    primaryImp = primaryImp.replaceAll("{margin_summary}", marginVal);

    const flips = flippedByDisease[d.id] || [];
    rawImpEntries.push({
      posText: primaryImp,
      flipText: flips.length > 0 ? "，" + flips.join("，").replace(/[。；;]+$/, "") : ""
    });

    if (impRules.recommendation) {
      const cleanRec = impRules.recommendation.trim();
      if (cleanRec && !recommendations.includes(cleanRec)) recommendations.push(cleanRec);
    }
    if (impRules.guideline_ref) guidelineRefs.push(impRules.guideline_ref);
  }

  for (const incImp of incidentalImpressions) {
    rawImpEntries.push({ posText: incImp.replace(/[。；;]+$/, ""), flipText: "" });
  }

  const impItemsPlain = [];
  const impItemsHtml = [];
  rawImpEntries.forEach((entry, i) => {
    const num = i + 1;
    const isLast = i === rawImpEntries.length - 1;
    const punc = isLast ? "。" : "；";
    const plain = `${num}.${entry.posText}${entry.flipText}${punc}`;
    const html = `${num}.<span class="seg-pos">${highlightPlaceholders(escapeHtml(entry.posText))}</span>` +
      (entry.flipText ? `<span class="seg-flip-pos">${highlightPlaceholders(escapeHtml(entry.flipText))}</span>` : "") + punc;
    impItemsPlain.push(plain);
    impItemsHtml.push(html);
  });

  if (recommendations.length === 1) {
    impItemsPlain.push(recommendations[0]);
    impItemsHtml.push(escapeHtml(recommendations[0]));
  } else if (recommendations.length > 1) {
    const mergedRec = "请结合临床实际及相关检查，必要时随访复查。";
    impItemsPlain.push(mergedRec);
    impItemsHtml.push(escapeHtml(mergedRec));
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
    flippedCount,
    conflictSuppressedCount,
    isNormalMode: false
  };
}

/* ==================== 5. UI 渲染层 ==================== */

function renderAnatomyBar() {
  const bar = $("anatomyBar");
  const main = $("workbenchMain");
  if (state.anatomyOrder.length <= 1) {
    bar.classList.add("hidden");
    main.classList.add("single-anatomy");
    return;
  }
  bar.classList.remove("hidden");
  main.classList.remove("single-anatomy");
  bar.innerHTML = "";
  for (const aid of state.anatomyOrder) {
    const pack = state.anatomies[aid];
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "anatomy-tab" + (aid === state.currentAnatomyId ? " active" : "");
    btn.innerHTML = `<span>${escapeHtml(pack.meta?.name || pack.l1_base.display_name)}</span><span class="anatomy-count">${pack.l2_diseases.diseases.length}</span>`;
    btn.addEventListener("click", () => switchAnatomy(aid, true));
    bar.appendChild(btn);
  }
}

function renderContextSelectors() {
  const host = $("contextSelectors");
  host.innerHTML = "";
  const l1 = getL1();
  for (const cv of (l1?.context_vars || [])) {
    const wrap = document.createElement("label");
    wrap.className = "control-group";
    wrap.title = cv.label;

    const span = document.createElement("span");
    span.className = "control-label";
    span.textContent = cv.label;

    const sel = document.createElement("select");
    sel.id = `ctx_${cv.key}`;
    sel.className = "select-compact";
    for (const opt of cv.options) {
      const o = document.createElement("option");
      o.value = opt.key;
      o.textContent = opt.label;
      sel.appendChild(o);
    }
    sel.value = state.contextValues[cv.key] || "";
    sel.addEventListener("change", (e) => {
      state.contextValues[cv.key] = e.target.value;
      state.manualEditsDirty = false;
      renderNegativesChecklist();
      renderReport();
    });

    wrap.append(span, sel);
    host.appendChild(wrap);
  }
}

function renderProtocolAndStyleSelects() {
  const l1 = getL1();
  const pSelect = $("protocolSelect");
  pSelect.innerHTML = "";
  for (const [key, val] of Object.entries(l1.scan_protocols)) {
    const opt = document.createElement("option");
    opt.value = key;
    opt.textContent = val.label;
    pSelect.appendChild(opt);
  }
  pSelect.value = state.protocolKey;

  const sSelect = $("styleSelect");
  sSelect.innerHTML = "";
  for (const [key, val] of Object.entries(l1.style_presets)) {
    const opt = document.createElement("option");
    opt.value = key;
    opt.textContent = val.label;
    sSelect.appendChild(opt);
  }
  sSelect.value = state.styleKey;
}

function renderComboPresets() {
  const container = $("comboPresets");
  container.innerHTML = "";
  const combos = getL2()?.preset_combos || [];
  for (const c of combos) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "combo-chip";
    btn.textContent = `⚡ ${c.label}`;
    btn.addEventListener("click", () => runPresetCombo(c));
    container.appendChild(btn);
  }
}

function runPresetCombo(combo) {
  if (combo.context) {
    for (const [k, v] of Object.entries(combo.context)) {
      state.contextValues[k] = v;
      const sel = $(`ctx_${k}`);
      if (sel) sel.value = v;
    }
  }
  if (combo.protocol && getL1().scan_protocols[combo.protocol]) {
    state.protocolKey = combo.protocol;
    $("protocolSelect").value = combo.protocol;
  }
  if (typeof combo.include_normal_base === "boolean") {
    state.includeNormalBase = combo.include_normal_base;
    const t = $("includeNormalBaseToggle");
    if (t) t.checked = state.includeNormalBase;
  }
  state.selectedIncidentals = new Set(combo.incidentals || []);
  renderIncidentalChips();

  setSelectedDiseases(combo.disease_ids, true);
  const selected = getSelectedDiseases();
  $("quickInput").value = selected.map((d) => d.demo_input).join("；\n");
  for (const d of selected) {
    extractSlotsForDisease(d, d.demo_input);
    const ov = combo.slot_overrides?.[d.id];
    if (ov) {
      for (const [sk, sv] of Object.entries(ov)) {
        if (Array.isArray(sv)) {
          if (!state.slotMultiByDisease[d.id]) state.slotMultiByDisease[d.id] = {};
          state.slotMultiByDisease[d.id][sk] = [...sv];
          const slotDef = d.positive_slots.find((s) => s.key === sk);
          state.slotsByDisease[d.id][sk] = formatMultiSlotSelection(slotDef, sv);
        } else {
          state.slotsByDisease[d.id][sk] = sv;
        }
      }
    }
  }
  state.manualEditsDirty = false;
  renderAllPanels();
  showToast(`已载入组合试跑：${combo.label}`);
}

function renderCategoryTabs() {
  const container = $("categoryTabs");
  container.innerHTML = "";
  const l2 = getL2();
  const categories = l2.categories || ["全部"];

  for (const cat of categories) {
    const count = cat === "全部"
      ? l2.diseases.length
      : l2.diseases.filter((d) => d.category === cat).length;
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
  const l2 = getL2();

  const countBadge = $("selectedCountBadge");
  if (countBadge) {
    countBadge.textContent = state.isNormalMode ? "正常模式" : `已选 ${state.selectedDiseaseIds.length} 个`;
  }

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
  const filtered = l2.diseases.filter((d) => {
    const matchCat = state.activeCategory === "全部" || d.category === state.activeCategory;
    if (!matchCat) return false;
    if (!q) return true;
    return (
      d.name.toLowerCase().includes(q) ||
      d.short_name.toLowerCase().includes(q) ||
      d.category.toLowerCase().includes(q) ||
      (d.keywords || []).some((kw) => kw.toLowerCase().includes(q))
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
    const modBadge = d.modality_hint ? `<span class="mod-tag">${escapeHtml(d.modality_hint)}</span>` : "";
    btn.innerHTML = `${isSelected ? "✓ " : "+ "}${escapeHtml(d.short_name)}${modBadge}`;
    btn.title = `${d.name}（${d.category}）— 点击勾选或取消合并`;
    btn.addEventListener("click", () => {
      toggleDiseaseSelection(d.id);
      const selected = getSelectedDiseases();
      if (selected.length === 0) $("parseHint").textContent = "已切换为「正常底板」模式。";
      else if (selected.length === 1) $("parseHint").textContent = `已选「${selected[0].short_name}」，可继续多选合并，或点右上角填入示例。`;
      else $("parseHint").textContent = `多病种合并：${selected.map((x) => x.short_name).join(" + ")}，已自动处理跨病种冲突与去重。`;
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
  input.placeholder = slot.placeholder || "";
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
    if (slot.multi_select) {
      if (!state.slotMultiByDisease[disease.id]) state.slotMultiByDisease[disease.id] = {};
      if (!Array.isArray(state.slotMultiByDisease[disease.id][slot.key])) {
        state.slotMultiByDisease[disease.id][slot.key] = [];
      }
      const selectedArr = state.slotMultiByDisease[disease.id][slot.key];
      for (const optText of slot.options) {
        const isChecked = selectedArr.includes(optText);
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "opt-chip" + (isChecked ? " active" : "");
        chip.textContent = (isChecked ? "✓ " : "+ ") + optText;
        chip.addEventListener("click", () => {
          const arr = state.slotMultiByDisease[disease.id][slot.key];
          const idx = arr.indexOf(optText);
          if (idx >= 0) arr.splice(idx, 1);
          else arr.push(optText);
          state.slotsByDisease[disease.id][slot.key] = formatMultiSlotSelection(slot, arr);
          state.customAiOverride = null;
          state.manualEditsDirty = false;
          renderSlotEditors();
          renderReport();
        });
        optRow.appendChild(chip);
      }
    } else {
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
    }
    card.appendChild(optRow);
  }
  return card;
}

function renderSlotEditors() {
  const container = $("slotContainer");
  container.innerHTML = "";
  if (state.isNormalMode) {
    container.innerHTML = '<div class="slot-item"><p class="helper-text" style="margin:0;">当前为<strong>正常底板模式</strong>，右侧【影像所见】已自动填充标准正常底板，【诊断印象】直接输出“未见明显异常”。</p></div>';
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
      for (const slot of disease.positive_slots) group.appendChild(createSlotCard(disease, slot));
      container.appendChild(group);
    } else {
      for (const slot of disease.positive_slots) container.appendChild(createSlotCard(disease, slot));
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
        <p class="neg-desc">当前已套用 L1 标准正常底板，【诊断印象】直接输出「未见明显异常」。</p>
      </div>`;
    return;
  }

  const selectedDiseases = getSelectedDiseases();
  const isMulti = selectedDiseases.length > 1;
  const negMeta = evaluateNegativesMeta(selectedDiseases);

  const groups = [
    { key: "differential", title: "A. 鉴别诊断排除（Differential Negatives）" },
    { key: "staging", title: "B. 分期、合并伤与并发症排除（Staging & Complications）" }
  ];

  for (const disease of selectedDiseases) {
    if (isMulti) {
      const banner = document.createElement("div");
      banner.className = "neg-disease-banner";
      banner.innerHTML = `<span>${escapeHtml(disease.name)}</span><span class="neg-intent" style="margin:0;">${escapeHtml(disease.modality_hint || disease.category)}</span>`;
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
        desc.textContent = applyContextVars(state.styleKey === "concise" ? pn.negative_text_concise : pn.negative_text_standard);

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

        const btnSkip = document.createElement("button");
        btnSkip.type = "button";
        btnSkip.className = "tri-btn" + (st.status === "skipped" ? " active-skipped" : "");
        btnSkip.textContent = "不输出";
        btnSkip.addEventListener("click", () => {
          st.status = "skipped";
          state.customAiOverride = null;
          state.manualEditsDirty = false;
          renderNegativesChecklist();
          renderReport();
        });

        const btnVerified = document.createElement("button");
        btnVerified.type = "button";
        btnVerified.className = "tri-btn" + (st.status === "verified_neg" ? " active-verified" : "");
        btnVerified.textContent = st.status === "verified_neg" ? "✓ 已写入阴性" : "✓ 写入阴性";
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

        controls.append(btnSkip, btnVerified, btnPos);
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
  } else {
    prog.textContent = `已写入 ${assembled.verifiedCount} 阴性 / ${assembled.flippedCount} 转阳`;
    prog.classList.add("complete");
  }

  const vBar = $("validationBar");
  const pills = [];
  if (assembled.isNormalMode) {
    pills.push(`<span class="val-pill ok">✓ 正常底板已就绪，可直接复制</span>`);
  } else {
    if (state.selectedDiseaseIds.length > 1) pills.push(`<span class="val-pill ok">✓ 多病种合并 (${state.selectedDiseaseIds.length})</span>`);
    if (assembled.missingPlaceholders.length > 0) pills.push(`<span class="val-pill danger">⚠ ${assembled.missingPlaceholders.length} 处未填占位符 [__]</span>`);
    else pills.push(`<span class="val-pill ok">✓ 无缺失占位符</span>`);
    pills.push(`<span class="val-pill ok">✓ 未勾选阴性不输出（主治精简）</span>`);
    if (assembled.conflictSuppressedCount > 0) pills.push(`<span class="val-pill ok">⚡ 已屏蔽 ${assembled.conflictSuppressedCount} 条冲突项</span>`);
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

/* ==================== 6. 科研评测模式（计时 + JSONL 导出） ==================== */

function formatSec(sec) {
  const m = String(Math.floor(sec / 60)).padStart(2, "0");
  const s = String(Math.floor(sec % 60)).padStart(2, "0");
  return `${m}:${s}`;
}

function startResearchTimer() {
  state.timerStartMs = Date.now();
  clearInterval(state.timerInterval);
  $("resTimerBadge").textContent = "00:00";
  state.timerInterval = setInterval(() => {
    const elapsed = (Date.now() - state.timerStartMs) / 1000;
    $("resTimerBadge").textContent = formatSec(elapsed);
  }, 500);
}

function recordResearchCase() {
  const assembled = assembleReport();
  const eff = getEffectivePlainReport();
  const durationSec = state.timerStartMs ? Number(((Date.now() - state.timerStartMs) / 1000).toFixed(1)) : 0;

  const autoLen = Math.max(1, (state.lastAutoReport.findingsPlain + state.lastAutoReport.impressionPlain).length);
  const editDiff = Math.abs((eff.findings + eff.impression).length - autoLen);
  const editRatio = Number(Math.min(1, editDiff / autoLen).toFixed(3));

  const record = {
    case_id: $("resCaseId").value.trim() || `CASE_${String(state.loggedCases.length + 1).padStart(3, "0")}`,
    center_id: $("resCenterId").value.trim() || "Center_01",
    reader_id: $("resReaderId").value.trim() || "Reader_01",
    seniority: $("resSeniority").value,
    arm: $("resArm").value,
    anatomy: state.currentAnatomyId,
    protocol: state.protocolKey,
    selected_disease_ids: state.isNormalMode ? [NORMAL_MODE_ID] : [...state.selectedDiseaseIds],
    duration_sec: durationSec,
    pn_total_active: assembled?.totalNegCount || 0,
    pn_verified_count: assembled?.verifiedCount || 0,
    pn_flipped_to_pos_count: assembled?.flippedCount || 0,
    conflict_suppressed_count: assembled?.conflictSuppressedCount || 0,
    manual_edit_ratio: editRatio,
    findings: eff.findings,
    impression: eff.impression,
    recorded_at: new Date().toISOString()
  };

  state.loggedCases.push(record);
  $("resLoggedCount").textContent = String(state.loggedCases.length);

  // Auto-increment case_id suffix
  const m = record.case_id.match(/^(.*?)(\d+)$/);
  if (m) {
    const nextNum = String(Number(m[2]) + 1).padStart(m[2].length, "0");
    $("resCaseId").value = `${m[1]}${nextNum}`;
  }
  startResearchTimer();
  showToast(`已记录 ${record.case_id}（耗时 ${durationSec}s），累计 ${state.loggedCases.length} 例`);
}

function exportResearchJsonl() {
  if (state.loggedCases.length === 0) {
    showToast("当前尚未记录评测病例，请先点击「结束并记录本例」");
    return;
  }
  const content = state.loggedCases.map((r) => JSON.stringify(r)).join("\n") + "\n";
  const blob = new Blob([content], { type: "application/x-ndjson;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `raddraft_study_${new Date().toISOString().slice(0, 10)}.jsonl`;
  a.click();
  URL.revokeObjectURL(url);
  showToast(`已导出 ${state.loggedCases.length} 例脱敏评测数据（可直接用 evaluate_reports.py 分析）`);
}

/* ==================== 7. 复制、语音、反馈与 LLM ==================== */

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
  const meta = currentPack()?.meta;
  const protoLabel = getL1()?.scan_protocols[state.protocolKey]?.label || state.protocolKey;
  const ctxStr = Object.values(state.contextValues).filter(Boolean).join("·");
  const diseaseLabel = state.isNormalMode ? "正常（未见明显异常）" : selected.map((d) => d.name).join(" + ");
  const comment = ($("doctorComment")?.value || "").trim();
  const current = getEffectivePlainReport();
  const lines = [
    `【RadDraft ${meta?.name || state.currentAnatomyId} 试用反馈】`,
    `检查：${ctxStr ? ctxStr + " · " : ""}${protoLabel} | 风格：${state.styleKey === "concise" ? "精炼高年资版" : "标准规范版"}`,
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
  try {
    const res = await fetch("/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        anatomy: state.currentAnatomyId,
        context: state.contextValues,
        disease_ids: state.isNormalMode ? [NORMAL_MODE_ID] : state.selectedDiseaseIds,
        protocol: state.protocolKey,
        style: state.styleKey,
        quick_input: $("quickInput").value.trim(),
        doctor_comment: ($("doctorComment")?.value || "").trim(),
        auto_findings: state.lastAutoReport.findingsPlain,
        edited_findings: $("editFindings").value.trim(),
        auto_impression: state.lastAutoReport.impressionPlain,
        edited_impression: $("editImpression").value.trim()
      })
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
        anatomy_name: currentPack()?.meta?.name || state.currentAnatomyId,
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

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_SETTINGS);
    if (raw) Object.assign(state.settings, JSON.parse(raw));
  } catch { /* ignore */ }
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
    if (isListening && recognition) { recognition.stop(); return; }
    recognition = new SpeechRec();
    recognition.lang = "zh-CN";
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.onstart = () => { isListening = true; btn.textContent = "⏹ 正在听写..."; };
    recognition.onresult = (ev) => {
      const t = ev.results[0][0].transcript;
      const box = $("quickInput");
      box.value = box.value ? `${box.value}；${t}` : t;
      parseQuickInput(box.value);
    };
    recognition.onerror = () => showToast("语音识别未获取有效内容");
    recognition.onend = () => { isListening = false; btn.textContent = "🎙 语音口述"; };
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

/* ==================== 8. 事件绑定与启动 ==================== */

function bindEvents() {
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

  $("includeNormalBaseToggle")?.addEventListener("change", (e) => {
    state.includeNormalBase = e.target.checked;
    state.manualEditsDirty = false;
    renderReport();
  });

  $("themeToggleBtn").addEventListener("click", () => {
    const html = document.documentElement;
    const isDark = html.getAttribute("data-theme") === "dark";
    html.setAttribute("data-theme", isDark ? "light" : "dark");
    $("themeToggleBtn").textContent = isDark ? "☾" : "☀";
  });

  $("researchModeBtn").addEventListener("click", () => {
    state.researchMode = !state.researchMode;
    $("researchBar").classList.toggle("hidden", !state.researchMode);
    $("researchModeBtn").classList.toggle("btn-violet", state.researchMode);
    $("researchModeBtn").classList.toggle("btn-ghost", !state.researchMode);
    if (state.researchMode && !state.timerStartMs) startResearchTimer();
  });

  $("resStartCaseBtn").addEventListener("click", () => {
    startResearchTimer();
    showToast(`开始计时：${$("resCaseId").value.trim()}`);
  });
  $("resRecordCaseBtn").addEventListener("click", recordResearchCase);
  $("resExportJsonlBtn").addEventListener("click", exportResearchJsonl);

  $("diseaseSearchInput").addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    renderDiseasePills();
  });

  $("loadDemoBtn").addEventListener("click", () => {
    if (state.isNormalMode) {
      $("quickInput").value = "未见明显异常";
      showToast("当前为正常底板模式");
      return;
    }
    const selected = getSelectedDiseases();
    if (!selected.length) return;
    $("quickInput").value = selected.map((d) => d.demo_input).join("；\n");
    for (const d of selected) {
      ensureDiseaseInitialized(d.id, true);
      extractSlotsForDisease(d, d.demo_input);
    }
    state.manualEditsDirty = false;
    renderAllPanels();
    showToast(`已填入 ${selected.length} 个已选病种示例`);
  });

  $("parseInputBtn").addEventListener("click", () => parseQuickInput($("quickInput").value));
  $("clearInputBtn").addEventListener("click", () => {
    $("quickInput").value = "";
    if (!state.isNormalMode) setSelectedDiseases(state.selectedDiseaseIds, true);
  });

  $("confirmAllNegBtn").addEventListener("click", () => {
    for (const d of getSelectedDiseases()) {
      for (const pn of d.pertinent_negatives) {
        if (state.negStates[pn.id]?.status !== "flipped_pos") {
          state.negStates[pn.id].status = "verified_neg";
        }
      }
    }
    state.manualEditsDirty = false;
    renderNegativesChecklist();
    renderReport();
    showToast("已将当前病种的核心鉴别阴性写入【检查所见】");
  });

  $("resetNegBtn").addEventListener("click", () => {
    for (const d of getSelectedDiseases()) {
      for (const pn of d.pertinent_negatives) {
        state.negStates[pn.id] = { status: "skipped", customPositiveText: pn.positive_override_template };
      }
    }
    state.manualEditsDirty = false;
    renderNegativesChecklist();
    renderReport();
    showToast("已清空阴性输出，仅保留阳性所见");
  });

  $("tabSemantic").addEventListener("click", () => switchView("semantic"));
  $("tabEditable").addEventListener("click", () => switchView("editable"));
  $("editFindings").addEventListener("input", () => (state.manualEditsDirty = true));
  $("editImpression").addEventListener("input", () => (state.manualEditsDirty = true));
  $("syncFromAutoBtn").addEventListener("click", () => { state.manualEditsDirty = false; renderReport(); showToast("已重新同步"); });

  $("saveFeedbackBtn").addEventListener("click", saveDoctorFeedback);
  $("copyFindingsBtn").addEventListener("click", () => copyText(getEffectivePlainReport().findings, "【影像所见】"));
  $("copyImpressionBtn").addEventListener("click", () => copyText(getEffectivePlainReport().impression, "【诊断印象】"));
  $("copyFullReportBtn").addEventListener("click", () => {
    const r = getEffectivePlainReport();
    copyText(`【检查技术】\n${r.technique}\n\n【影像所见】\n${r.findings}\n\n【诊断印象】\n${r.impression}`, "完整结构化报告");
  });
  $("llmPolishBtn").addEventListener("click", () => callLlmEndpoint("polish"));
  $("copyWechatFeedbackBtn")?.addEventListener("click", () => copyText(buildFeedbackText(), "修改反馈（发微信）"));
  $("customAiBtn").addEventListener("click", () => {
    if (!$("quickInput").value.trim()) { showToast("请先输入自由病种初步判断"); return; }
    callLlmEndpoint("custom_disease");
  });

  $("schemaModalBtn").addEventListener("click", () => {
    $("schemaJsonView").textContent = JSON.stringify(getL1(), null, 2);
    $("showL1Btn").className = "btn btn-sm btn-primary";
    $("showL2Btn").className = "btn btn-sm btn-ghost";
    $("showRegBtn").className = "btn btn-sm btn-ghost";
    $("schemaDialog").showModal();
  });
  $("showL1Btn").addEventListener("click", () => {
    $("schemaJsonView").textContent = JSON.stringify(getL1(), null, 2);
    $("showL1Btn").className = "btn btn-sm btn-primary";
    $("showL2Btn").className = "btn btn-sm btn-ghost";
    $("showRegBtn").className = "btn btn-sm btn-ghost";
  });
  $("showL2Btn").addEventListener("click", () => {
    $("schemaJsonView").textContent = JSON.stringify(getL2(), null, 2);
    $("showL2Btn").className = "btn btn-sm btn-primary";
    $("showL1Btn").className = "btn btn-sm btn-ghost";
    $("showRegBtn").className = "btn btn-sm btn-ghost";
  });
  $("showRegBtn").addEventListener("click", () => {
    $("schemaJsonView").textContent = JSON.stringify(state.registry || {}, null, 2);
    $("showRegBtn").className = "btn btn-sm btn-primary";
    $("showL1Btn").className = "btn btn-sm btn-ghost";
    $("showL2Btn").className = "btn btn-sm btn-ghost";
  });

  $("settingsModalBtn").addEventListener("click", () => $("settingsDialog").showModal());
  $("saveSettingsBtn").addEventListener("click", saveSettings);
  document.querySelectorAll(".close-modal").forEach((btn) => {
    btn.addEventListener("click", () => { const id = btn.getAttribute("data-close"); if (id) $(id).close(); });
  });
  ["schemaDialog", "settingsDialog"].forEach((id) => {
    const dlg = $(id);
    dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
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
  if (hint) hint.textContent = "离线单文件试用版：修改完文案或填写建议后，点击「一键复制修改反馈（发微信）」即可粘贴发回给开发者。";
}

async function bootstrap() {
  loadSettings();
  bindEvents();
  applyStandaloneUiAdjustments();
  try {
    if (IS_STANDALONE) {
      const bundle = window.__RADDRAFT_BUNDLE__;
      state.registry = bundle.registry || null;
      state.anatomies = bundle.anatomies || {};
      state.anatomyOrder = bundle.order || Object.keys(state.anatomies);
    } else {
      const res = await fetch("/api/v2/bundle");
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "Bundle 加载失败");
      state.registry = data.registry;
      state.anatomies = data.anatomies;
      state.anatomyOrder = data.order;
    }

    const params = new URLSearchParams(window.location.search);
    const reqAnatomy = params.get("anatomy");
    const startId = (reqAnatomy && state.anatomies[reqAnatomy]) ? reqAnatomy : state.anatomyOrder[0];
    if (startId) switchAnatomy(startId, true);
  } catch (err) {
    showToast(`初始化失败：${err.message}`);
  }
}

bootstrap();
