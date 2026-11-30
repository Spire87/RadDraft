

# RadDraft · 放射科鉴别阴性核查与结构化报告工作台

> **Checklist-Driven Radiology Structured Reporting & Pertinent Negatives Workbench**  
> 面向影像科医师与规培医师的开源原型：从 **「初步诊断 + 关键阳性征象」** 出发，基于 **L1 解剖模块底板 × L2 病种鉴别阴性知识库 Schema**，快速生成详尽无冲突的【影像所见】与纯阳性【诊断印象】。

[![License: MIT](https://img.shields.io/badge/License-MIT-38bdf8.svg)](./LICENSE)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero%20(Pure%20HTML%2FJS%20%2B%20Python3)-10b981.svg)](#快速启动)
[![Offline First](https://img.shields.io/badge/Privacy-100%25%20Offline%20%2F%20Zero%20Upload-f59e0b.svg)](#合规与隐私声明)

---

## 演示录屏（Demo）
https://github.com/user-attachments/assets/1faaa0c0-bd10-4e4d-a036-1ca264f41514

<img width="1485" height="808" alt="Screenshot 2026-11-30 at 11 14 09" src="https://github.com/user-attachments/assets/5110790e-5008-4e44-86cd-96e9d9245814" />

## 在线试玩（GitHub Pages）

- **Demo 导航首页**：https://spire87.github.io/RadDraft/
- **胸部 CT 工作台（Top 5 常见病）**：https://spire87.github.io/RadDraft/chest-ct.html
- **膝关节 CT / MRI 工作台（15 常见病）**：https://spire87.github.io/RadDraft/knee-ct-mri.html

> 也可直接下载根目录下的单文件离线版 `ChestCT_RadDraft_Demo.html` 或 `Knee_CT_MRI_RadDraft_Demo.html`，**双击浏览器即可在断网环境下完整运行**。

---

## 为什么做 RadDraft？（核心临床痛点与设计机制）

在日常放射科报告书写中，通用大模型或传统静态宏模板普遍存在 **4 个痛点**：
1. **阴性幻觉与自动化偏见（Negative Hallucination）**：AI 静默写上“未见出血 / 未见游离气体 / 纵隔未见肿大淋巴结”，极易导致漏诊与医疗风险。
2. **遗漏关键鉴别阴性（Pertinent Negatives）**：年轻/规培医师常漏写用于排除鉴别诊断或急诊并发症的关键阴性描述。
3. **多病种共存自相矛盾**：手工拼接多个静态模板时，极易出现“前面刚写 16mm 肺结节，后面底板仍残留双肺未见异常”的逻辑冲突。
4. **诊断印象冗余**：把大量阴性排除句堆进【诊断印象】，不符合国内放射科规范。

### RadDraft 的 4 层解决方案架构

```text
[医师极简输入: 侧别/协议 + 初步诊断短句或病种多选]
                        │
        ┌───────────────┴───────────────┐
        ▼                               ▼
【L1 标准解剖底板库】             【L2 病种与鉴别阴性知识库 Schema】
(按解剖模块拆分，支持 CT/MRI 切换)  (阳性槽位 / 鉴别阴性 / 阴转阳模板 / 跨病种冲突规则)
        └───────────────┬───────────────┘
                        ▼
             【L3 无冲突模块融合引擎】
   (定向模块替换 + 跨病种冲突自动屏蔽 + 同主题阴性去重 + 缺失数值 [__] 占位)
                        │
                        ▼
          【L4 防漏诊核查工作台 (Human-in-the-loop)】
   (高亮待核查阴性 + 一键阴转阳联动 + 纯阳性诊断印象 + 一键无格式复制)
```

---

## 当前已覆盖部位与病种清单

### 1. 胸部 CT（L1 7 大解剖模块 · Top 5 高频病种 · 25 条鉴别阴性）
- 支持扫描协议：`平扫` / `平扫+增强` / `低剂量筛查 (LDCT)` 及 `正常（未见明显异常）` 模式
- 覆盖病种：
  1. 孤立性肺结节 / 拟诊早期肺癌
  2. 社区获得性肺炎 / 肺部感染
  3. 肺结核（继发性 / 活动性待排）
  4. 支气管扩张合并感染
  5. COPD / 肺气肿合并肺大疱

### 2. 膝关节 CT / MRI（L1 8 大解剖模块 · 15 个常见病多发病 · 75 条鉴别阴性 · 38 条跨病种冲突规则）
- 支持侧别联动：`右膝 / 左膝 / 双膝`
- 支持检查协议：`MRI 平扫` / `MRI 增强` / `CT 平扫+三维重建` / `CT+MRI 联合`（**自动切换 CT 与 MRI 规范底板术语**）
- 内置快捷多病种试跑：`不幸三联征（ACL + 半月板 + MCL）`、`骨关节炎 + 腘窝囊肿`、`CT 胫骨平台骨折`
- 覆盖 15 个高频病种：
  - **运动损伤**：半月板撕裂（III 级）、前交叉韧带（ACL）撕裂、后交叉韧带（PCL）撕裂、内/外侧副韧带损伤（MCL/LCL）、急性髌骨外侧脱位 / MPFL 损伤、髌腱炎（跳跃膝）/ Hoffa 病
  - **退变与软骨**：膝关节骨关节炎（OA）、髌骨软化症（Outerbridge 分级）
  - **骨折创伤**：胫骨平台骨折（Schatzker 分型）、髌骨骨折
  - **滑膜与囊肿**：腘窝囊肿（Baker 囊肿）、滑膜炎 / 关节腔积液、滑膜软骨瘤病 / 多发游离体
  - **骨缺血与肿瘤**：剥脱性骨软骨炎（OCD）/ 软骨下骨坏死（SONK）、膝周骨肿瘤 / 瘤样病变

---

## 项目目录结构

```text
.
├── schemas/
│   ├── chest_ct_l1_base.json           # 胸部 CT L1 标准底板
│   ├── chest_ct_top5_diseases.json     # 胸部 CT Top 5 病种与鉴别阴性 Schema
│   ├── knee_ct_mri_l1_base.json        # 膝关节 CT/MRI L1 标准底板（术语自适应）
│   └── knee_ct_mri_15_diseases.json    # 膝关节 15 常见病与防冲突规则 Schema
├── web/                                # 胸部 CT 工作台前端（零框架原生 HTML/CSS/JS）
├── web_knee/                           # 膝关节 CT/MRI 工作台前端
├── docs/                               # GitHub Pages 静态发布目录（含导航首页与在线试玩）
├── server.py                           # Python 3 零依赖本地服务（支持可选 Ollama / OpenAI LLM 润色代理）
├── build_standalone.py                 # 胸部 CT 单文件离线版打包脚本
├── build_knee_standalone.py            # 膝关节单文件离线版打包脚本
├── build_release.py                    # 一键校验全部 Schema 并构建离线版 + docs/ 页面
├── CONTRIBUTING.md                     # 医师与开发者 Schema 贡献指南
└── LICENSE                             # MIT 开源协议
```

---

## 快速启动

### 方式一：双击离线单文件（零安装、零命令行）
直接下载并用 Chrome / Edge / Safari 双击打开：
- `ChestCT_RadDraft_Demo.html`
- `Knee_CT_MRI_RadDraft_Demo.html`

### 方式二：本地启动开发服务（仅需 Python 3，零第三方依赖）
```bash
python3 server.py --port 8765
```
- 胸部 CT 工作台：`http://127.0.0.1:8765/`
- 膝关节 CT / MRI 工作台：`http://127.0.0.1:8765/knee`
- （可选）在页面右上角「风格 & LLM」中配置本地 Ollama（如 `http://localhost:11434/v1`）或兼容 OpenAI 接口，可启用自由病种扩写与个人风格润色。

### 修改 Schema 后一键重新打包
```bash
python3 build_release.py
```

---

## 路线图（Roadmap）

- [x] 胸部 CT（L1 7 模块 + Top 5 病种）离线工作台
- [x] 膝关节 CT / MRI（L1 8 模块 + 15 病种 + 跨病种冲突自动屏蔽）离线工作台
- [ ] 头颅 CT / MRI（脑卒中、脑出血、占位等急诊与常规高频病种）
- [ ] 腰椎 MRI（椎间盘突出、椎管狭窄、滑脱、终板炎等）
- [ ] 上腹部 CT / MRI（肝囊肿/血管瘤/HCC、胆囊炎、胰腺炎等）
- [ ] 面向临床研究的多中心对照评估脚本（报告耗时、鉴别阴性覆盖率与逻辑冲突率评测）

---

## 合规与隐私声明

> **重要提示**：
> 1. 本项目为纯本地浏览器运行的开源原型工具，**默认不连接外网、不向任何远程服务器发送数据**。
> 2. 使用时请**严格脱敏，切勿输入患者姓名、身份证号、住院号、检查号等任何个人身份信息（PII）**。
> 3. 本项目生成的结构化文本仅供医学专业人员用于文书排版辅助、规培教学及医学信息学研究，**不构成医疗诊断设备或临床诊疗建议**；所有临床报告均须由具备执业资格的放射科医师结合原始影像独立审核并承担最终签发责任。
