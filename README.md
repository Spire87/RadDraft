# RadDraft · 放射科鉴别阴性核查与结构化报告工作台

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Zero Dependency](https://img.shields.io/badge/Dependencies-Zero-brightgreen.svg)](#快速运行)
[![Offline First](https://img.shields.io/badge/Privacy-100%25_Local_Offline-teal.svg)](#隐私与合规声明)

**RadDraft** 是一个面向影像科医师、规培医师与临床信息学研究者的**开源、纯前端零依赖结构化影像报告原型**。

不同于传统“写完所见 → 压缩印象”的摘要工具，本项目探索一种更贴近高年资临床思维的**反向扩写 + 鉴别阴性核查闭环**：

> **初步诊断 + 关键阳性征象 → 结构化影像所见（详尽鉴别阴性核查 + 跨病种防冲突） + 纯阳性规范诊断印象**

---

## 在线试玩（GitHub Pages）

开启 GitHub Pages（`Settings → Pages → Deploy from branch: main / docs`）后，即可免安装在线体验：

- **导航首页**：`https://<你的GitHub用户名>.github.io/<仓库名>/`
- **胸部 CT 工作台（Top 5 常见病）**：`https://<你的GitHub用户名>.github.io/<仓库名>/chest-ct.html`
- **膝关节 CT / MRI 工作台（15 个常见病多发病）**：`https://<你的GitHub用户名>.github.io/<仓库名>/knee-ct-mri.html`

> 也可直接下载根目录下的单文件离线版 [ChestCT_RadDraft_Demo.html](ChestCT_RadDraft_Demo.html) 与 [Knee_CT_MRI_RadDraft_Demo.html](Knee_CT_MRI_RadDraft_Demo.html)，断网双击浏览器即可运行。

---

## 核心临床设计原则

1. **Checklist-Driven 防“阴性幻觉”核查机制**  
   大语言模型直接生成报告时，极易静默编造医师尚未核阅的阴性结果（引发自动化偏见与漏诊风险）。RadDraft 将每个病种必须排除的**鉴别诊断阴性**与**分期/并发症阴性**显性列为核查清单：默认标为「待核查（琥珀色）」，经医师核阅确认后转为「已确认（绿色）」，或一键切换为 **「改为阳性」** 自动改写【影像所见】并联动写入【诊断印象】。
2. **多病种共存：L1 × L2 无冲突模块融合**  
   当患者多种疾病于一身（如 *高危肺结节 + COPD 肺气肿*，或膝关节 *ACL + 半月板 + MCL 不幸三联征*）时，引擎按 `target_module` 精准替换解剖底板、自动屏蔽跨病种自相矛盾的阴性描述，并对同主题阴性合并去重。
3. **【诊断印象】严格遵循纯阳性规范**  
   详尽的鉴别阴性描述完整保留在【影像所见】中，【诊断印象】仅输出阳性诊断、阴转阳新增发现及临床建议；仅在全阴性正常检查时输出「未见明显异常」。
4. **严禁编造测量数值**  
   凡未输入的病灶大小、塌陷深度或移位距离，一律输出红色 `[__]mm` 占位符提醒人工核实填写。

---

## 架构概览

```text
[医生一句话输入 / 多病种胶囊勾选 / 侧别与 CT·MRI 协议选择]
                          │
          ┌───────────────┴───────────────┐
          ▼                               ▼
   【L1 解剖模块底板】              【L2 病种鉴别阴性知识库】
  (chest_ct / knee_ct_mri)        (阳性槽位 / 鉴别阴性 / 阴转阳 /
                                   跨病种 conflict_rules & dedupe_topics)
          └───────────────┬───────────────┘
                          ▼
        【离线规则解析 + L1×L2 无冲突模块融合引擎】
        （可选接入本地 Ollama / OpenAI 兼容模型润色）
                          │
                          ▼
   【三栏阅片室工作台：核查清单 + 语义高亮 + 纯文本一键复制】
```

---

## 已内置临床知识库覆盖

### 1. 胸部 CT（L1 7 大模块 · Top 5 高频病种 · 25 条鉴别阴性）
- 支持 `平扫 / 平扫+增强 / 低剂量筛查 (LDCT)`、`正常（未见明显异常）` 与多病种合并。
- 病种：孤立性肺结节/早期肺癌、社区获得性肺炎、继发性肺结核、支气管扩张合并感染、COPD/肺气肿合并肺大疱。

### 2. 膝关节 CT & MRI（L1 8 大模块 · 15 个常见病 · 75 条鉴别阴性 · 38 条防冲突规则）
- 支持 `左膝 / 右膝 / 双膝` 侧别联动、`MRI 平扫 / MRI 增强 / CT 平扫+三维重建 / CT+MRI 联合` 术语自适应切换。
- 5 大分类 15 病种：
  - **运动损伤**：半月板撕裂（III 级）、前交叉韧带（ACL）撕裂、后交叉韧带（PCL）撕裂、内外侧副韧带损伤（MCL/LCL）、急性髌骨外侧脱位/MPFL 损伤、髌腱炎/Hoffa 病
  - **退变与软骨**：膝关节骨关节炎（OA）、髌骨软化症（Outerbridge）
  - **骨折创伤**：胫骨平台骨折（Schatzker）、髌骨骨折
  - **滑膜与囊肿**：腘窝囊肿（Baker 囊肿）、滑膜炎/关节腔积液、滑膜软骨瘤病/多发游离体
  - **骨缺血与肿瘤**：剥脱性骨软骨炎（OCD）/软骨下骨坏死（SONK）、膝周骨肿瘤/瘤样病变

---

## 项目目录

```text
.
├── schemas/
│   ├── chest_ct_l1_base.json            # 胸部 CT L1 底板
│   ├── chest_ct_top5_diseases.json      # 胸部 CT Top 5 病种知识库
│   ├── knee_ct_mri_l1_base.json         # 膝关节 CT/MRI L1 底板
│   └── knee_ct_mri_15_diseases.json     # 膝关节 15 常见病知识库 + 冲突/去重规则
├── web/                                 # 胸部 CT 前端源码（共享暗色/亮色样式）
├── web_knee/                            # 膝关节 CT/MRI 前端源码
├── docs/                                # GitHub Pages 静态发布目录（在线试玩门户）
├── server.py                            # Python 3 零依赖本地服务（含可选 Ollama/LLM 代理）
├── build_standalone.py                  # 打包胸部 CT 单文件离线版
├── build_knee_standalone.py             # 打包膝关节单文件离线版
├── build_release.py                     # 统一校验并重新生成所有单文件版 + docs/
├── ChestCT_RadDraft_Demo.html           # 胸部 CT 单文件离线版
└── Knee_CT_MRI_RadDraft_Demo.html       # 膝关节单文件离线版
```

---

## 快速运行

无需安装任何第三方依赖，仅需 Python 3.9+：

```bash
# 1. 启动本地开发与预览服务
python3 server.py
# 胸部 CT   -> http://127.0.0.1:8765
# 膝关节    -> http://127.0.0.1:8765/knee

# 2. 修改 schemas/ 或前端源码后，一键校验并重新生成单文件版及 docs/
python3 build_release.py
```

---

## 隐私与合规声明

- **100% 本地离线执行**：GitHub Pages 在线版及单文件 HTML 均在本地浏览器内运行，不向任何第三方服务器传输输入文本。**使用中严禁录入患者姓名、身份证号、住院号等个人隐私信息（PII）**。
- **非医疗器械声明**：本项目属于开源临床信息学原型，仅供执业影像医师、规培医师用于结构化文书排版参考、教学及科研探索，**不构成任何临床诊断或医疗决策依据**。所有正式临床报告须由具备资质的医师结合原始 DICOM 影像独立审核签发。

---

## 路线图与欢迎共建

- [x] 胸部 CT（L1 底板 + Top 5 病种 + 多病种防冲突）
- [x] 膝关节 CT/MRI（L1 8 模块 CT/MRI 自适应 + 15 常见病 + 38 条防冲突规则）
- [ ] 头颅 CT/MRI 急诊与常规（脑出血、急性脑梗死、动脉瘤、脑膜瘤等）
- [ ] 腰椎 MRI（椎间盘突出、椎管狭窄、滑脱、Modic 改变）
- [ ] 上腹部 CT/MRI 常见病种 Schema

详见 [CONTRIBUTING.md](CONTRIBUTING.md)，欢迎影像科老师提 Issue 拍砖、补充鉴别阴性清单！
