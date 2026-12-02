# RadDraft v2.1 · 全科放射科鉴别阴性核查与结构化报告工作台

> **Checklist-Driven Structured Radiology Reporting & Pertinent Negatives Workbench**  
> 面向影像科医师与规培医师的开源原型：参考真实放射科主治医师诊断模板，基于 **L1 解剖模块底板 × L2 病种精简核心鉴别知识库 Schema**，覆盖 **5 大高频部位 × Top 15 常见多发病（共 75 病种、192 条精简核心鉴别项、88 条跨病种防冲突规则）**，配套**多中心临床对照研究自动化评估脚本**。

[![License: MIT](https://img.shields.io/badge/License-MIT-38bdf8.svg)](./LICENSE)
[![Coverage: 5 Anatomies / 75 Diseases](https://img.shields.io/badge/Coverage-5%20Anatomies%20%7C%2075%20Diseases%20%7C%20192%20Core%20Checks-10b981.svg)](#已覆盖核心部位与-top-15-病种矩阵)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero%20(Pure%20HTML%2FJS%20%2B%20Python3)-a78bfa.svg)](#快速启动与一键打包)

---

## 演示录屏（Demo）
https://github.com/user-attachments/assets/1faaa0c0-bd10-4e4d-a036-1ca264f41514

<img width="1485" height="808" alt="Screenshot 2026-11-30 at 11 14 09" src="https://github.com/user-attachments/assets/5110790e-5008-4e44-86cd-96e9d9245814" />

## 在线试玩（GitHub Pages）

- **门户首页**：https://spire87.github.io/RadDraft/
- **全科 5 合 1 工作台（75 病种一键切换）**：https://spire87.github.io/RadDraft/all-in-one.html
- **分部位独立在线试玩**：
  - 胸部 CT（Top 15）：https://spire87.github.io/RadDraft/chest-ct.html
  - 膝关节 CT / MRI（Top 15）：https://spire87.github.io/RadDraft/knee-ct-mri.html
  - 头颅 CT / MRI（Top 15）：https://spire87.github.io/RadDraft/brain-ct-mri.html
  - 腰椎 MRI（Top 15）：https://spire87.github.io/RadDraft/lumbar-mri.html
  - 上腹部 CT / MRI（Top 15）：https://spire87.github.io/RadDraft/upper-abdomen.html

> 根目录同步提供 **1 份全科单文件离线版**（`RadDraft_AllInOne_Demo.html`）与 **5 份分部位单文件离线版**，微信发送后双击浏览器即可在断网环境下完整运行。

---

## 核心临床机制（紧贴放射科主治医师真实模板）

1. **精简核心鉴别核查 + 默认不输出未选阴性**：每个病种精简至 **2–3 条高价值核心鉴别/急诊排除项**；参考主治医师真实模板，**不存在或未勾选的阴性所见默认直接不输出**，按需一键勾选「写入阴性」或「改为阳性」，也可在所见顶部按需开启「附带其余正常部位」。
2. **精细解剖部位多选 + 多病种无冲突融合**：膝关节半月板支持 **内侧/外侧 × 前角/体部/后角 + 盘状半月板** 精细自由多选并自动合并自然中文表述（如 `内侧半月板体部及后角`），腰椎支持多节段快选；多病种共存时内置 **88 条跨病种防冲突规则** 自动屏蔽矛盾项。
3. **纯阳性诊断印象 + 模糊化合规临床建议**：【检查提示 / 诊断印象】严格不含阴性诊断（采用主治 RIS `1.xxx；2.xxx。` 排版）；所有 75 个病种的临床建议均做**非处方化模糊处理**（仅建议结合临床实际、相关实验室检查或随访复查，构建脚本自动拦截任何具体手术/用药/治疗方案字样）。
4. **CT / MRI 术语自适应 & 内置科研评测模式**：同一部位切换 CT/MRI 协议时 L1 底板术语自动切换；顶部支持开启 **「🔬 科研模式」**，自动采集脱敏病例耗时与核查日志并导出 `JSONL` 对接多中心评测脚本。

---

## 已覆盖核心部位与 Top 15 病种矩阵（P0 · 75 病种）

| 核心部位 | L1 模块 | 覆盖模态与维度 | Top 15 高频常见病与急诊病种 |
| :--- | :---: | :--- | :--- |
| **胸部 CT** | 7 模块 | 平扫 / 增强 / LDCT / CTPA | 孤立肺结节(早期肺癌)、中央型肺癌、肺转移瘤、肺炎、肺结核、肺脓肿、肺真菌感染、支扩、COPD/肺大疱、间质性肺病(ILD)、气胸、胸腔积液、肺动脉栓塞(PE)、纵隔占位、主动脉夹层 |
| **膝关节 CT / MRI** | 8 模块 | MRI / CT 三维 / 联合 · 左右侧别 | 半月板撕裂、ACL 撕裂、PCL 撕裂、MCL/LCL 损伤、髌骨脱位/MPFL、髌腱炎/Hoffa、骨关节炎(OA)、髌骨软化、胫骨平台骨折、髌骨骨折、腘窝囊肿、滑膜炎/积液、滑膜软骨瘤病、OCD/SONK、膝周骨肿瘤 |
| **头颅 CT / MRI** | 8 模块 | 急诊 CT / CTA / MRI+DWI / 增强 | 急性脑梗死、急性脑出血、SAH、硬膜外/下血肿、脑静脉窦血栓(CVST)、腔梗/脑小血管病(Fazekas)、脑萎缩/脑积水(iNPH)、动脉瘤/AVM、脑膜瘤、胶质瘤、脑转移瘤、垂体瘤、脑脓肿、颅骨骨折/脑挫裂伤、蛛网膜囊肿 |
| **腰椎 MRI（含 CT）** | 7 模块 | MRI 平扫 / 增强 / CT · 节段快选 | 椎间盘突出、椎管狭窄、腰椎滑脱(Meyerding)、终板炎(Modic)、纤维环撕裂(HIZ)、骨质疏松压缩骨折(OVCF)、爆裂骨折、许莫氏结节、化脓性脊柱炎、脊柱结核(Pott)、强直性脊柱炎、椎体转移瘤、椎体血管瘤、神经鞘瘤/脊膜瘤、骶管/滑膜囊肿 |
| **上腹部 CT / MRI** | 8 模块 | CT 三期增强 / 平扫 / MRI+MRCP | 肝细胞癌(HCC/LI-RADS)、肝血管瘤、肝转移瘤、肝囊肿、肝硬化/门脉高压、脂肪肝、肝脓肿、FNH、胆囊炎/结石、胆总管结石、胆管细胞癌(ICC)、急性胰腺炎(CTSI)、胰腺癌(PDAC 血管可切除性)、胰腺囊性病变(IPMN)、肾上腺腺瘤 |

---

## 多中心临床对照评估套件（`evaluation/`）

零第三方依赖 Python 3 评测工具，面向多中心 3 臂交叉对照研究（`Arm A 传统手工` vs `Arm B 纯通用大模型` vs `Arm C RadDraft`）：
* 自动计算：**报告耗时（均值±SD、中位数[IQR]、配对 Wilcoxon 检验 p 值）**、**否定语境敏感的鉴别阴性覆盖率**、**假阴性幻觉率（陷阱病例检出）**、**逻辑自相矛盾率**、**印象混入阴性率**、**专家 Likert 评分与二次加权 Cohen's Kappa**。
* 一键运行附带模拟多中心数据验证（生成论文级 Table 1–4 Markdown 表与明细 CSV）：

```bash
python3 evaluation/evaluate_reports.py \
  --study evaluation/sample_multicenter_data.jsonl \
  --gold evaluation/sample_gold_standards.json \
  --outdir evaluation/output
```

---

## 全身 7 大亚专业 / 25 单元路线图（`schemas/registry.json` 原生预留）

- [x] **P0 核心 5 部位（已上线，共 75 病种）**：胸部 CT、膝关节 CT/MRI、头颅 CT/MRI、腰椎 MRI、上腹部 CT/MRI
- [x] **临床对照研究评估脚本（已上线）**：耗时、否定敏感阴性覆盖率、假阴性幻觉率、逻辑矛盾率、Wilcoxon 检验与 Weighted Kappa
- [ ] **P1 高频扩展（10 单元）**：心脏冠脉 CTA（CAD-RADS 2.0）、下腹/全腹急腹症 CT、肩关节 MRI/CT、髋关节/骨盆/骶髂关节、踝关节与足部、颈部（甲状腺/咽喉/淋巴结）、颈椎 MRI/CT、泌尿系 CTU、女性盆腔（O-RADS）、男性前列腺（PI-RADS）、乳腺（BI-RADS）
- [ ] **P2 专科进阶（10 单元）**：肘/腕/手小关节、五官科（鼻窦/眼眶/颞骨）、垂体鞍区专科、胸椎、心脏 CMR、直肠癌/肛瘘 MRI、长骨软组织肿瘤、外周血管 CTA / DR

---

## 快速启动与一键打包

```bash
# 1. 启动本地开发与全科 5 合 1 预览服务（Python 3 零依赖）
python3 server.py --port 8765

# 2. 修改任意部位 JSON Schema 后，一键全量校验并构建 6 份离线单文件 + docs/ 页面
python3 build_release.py
```

---

## 合规与隐私声明

> 1. 本项目默认**纯浏览器本地离线运行，零数据上传服务器**；使用时请严格脱敏，**严禁输入任何患者个人身份信息（PII）**。
> 2. 生成文本仅供医学专业人员用于文书排版辅助、规培教学及临床信息学研究，**不构成医疗诊断设备或诊疗建议**；所有临床报告均须由执业放射科医师独立审核签发。
