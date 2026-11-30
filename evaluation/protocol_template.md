# 多中心放射科结构化报告对照评估研究方案模板（Protocol Template）

## 1. 研究标题（建议）
**基于结构化知识约束与鉴别阴性核查清单的放射科报告辅助框架：一项多中心、随机交叉对照模拟临床评测研究**  
*(Checklist-Driven Structured Radiology Reporting with Guarded Pertinent Negatives: A Multicenter Randomized Crossover Evaluation)*

## 2. 研究设计与分组
采用 **3 臂随机交叉对照设计（3-Arm Randomized Crossover Design）**，覆盖 2–3 家医院中心（如三甲教学医院 + 二级综合医院），按医师年资分层招募阅片医师（规培/低年资住院医、主治医师、副高及以上）：

| 分组 | 干预方式 | 评测目的 |
| :--- | :--- | :--- |
| **Arm A（传统对照组）** | 传统手工书写 / 医院常规静态 RIS 模板 | 基线耗时、基线鉴别阴性覆盖率与退单率 |
| **Arm B（纯通用大模型组）** | 通用 LLM 直接根据医生短句生成报告草稿（无核查清单与冲突规则） | 量化自由生成模型的**阴性幻觉率**与**多病种逻辑矛盾率** |
| **Arm C（RadDraft 实验组）** | L1×L2 知识约束 + 鉴别阴性显性核查清单 + 跨病种冲突自动屏蔽 | 验证在提升效率的同时，是否显著提高鉴别阴性覆盖率并压低阴性幻觉与逻辑矛盾 |

> **洗脱期与盲法**：同一脱敏病例在不同组别间间隔 ≥ 2 周洗脱期；所有生成的最终报告去除来源标识后，交由 **2 名高年资主任/副主任医师** 独立双盲打分（Likert 1–5 分制），分歧 ≥ 2 分时由第 3 位仲裁专家裁定。

## 3. 核心评测指标（由 `evaluate_reports.py` 自动计算）
1. **主要效率指标**：单份报告起草与审核总耗时（秒，中位数 [IQR] 与均值±SD，配对 Wilcoxon 检验）。
2. **主要完整性指标**：**关键鉴别阴性覆盖率（Pertinent Negative Coverage / Recall）**——采用否定语境敏感解析，核实报告【影像所见】对金标准必查阴性项的覆盖比例。
3. **主要安全性指标（核心学术亮点）**：
   - **假阴性幻觉率（False-Negative Hallucination Rate）**：在预设含隐匿阳性合并伤的“陷阱病例”中，报告错误写入“未见该合并伤”的比例（直接衡量自动化偏见）。
   - **报告逻辑矛盾率（Internal Contradiction Rate）**：多病种共存时【影像所见】内出现自相矛盾句的比例。
   - **诊断印象规范违例率（Negative-in-Impression Rate）**：异常病例【诊断印象】中违规混入阴性排除诊断的比例。
   - **未填占位符遗漏率（Unfilled Placeholder Rate）**：签发前遗留 `[__]` 占位符的比例。
4. **专家盲评质量指标**：准确性、鉴别完整性、临床可读性（1–5 分）及两位盲评专家的 **加权 Cohen's Kappa** 一致性。

## 4. 数据采集与一键运行
1. 在 RadDraft 工作台顶部点击 **「🔬 科研模式」**，填写脱敏 `Center ID`、`Reader ID`、年资与组别，逐例计时记录并点击 **「⬇ 导出评测 JSONL」**。
2. 运行零依赖评测脚本生成论文级统计表与明细 CSV：

```bash
python3 evaluation/evaluate_reports.py \
  --study evaluation/sample_multicenter_data.jsonl \
  --gold evaluation/sample_gold_standards.json \
  --outdir evaluation/output
```

## 5. 伦理与数据脱敏要求
* 所有病例在进入评测前须经严格去标识化（去除姓名、ID、检查日期、医院标识及任何可追溯 PII），仅保留脱敏影像征象与匿名 `case_id`。
* 开展真实医院数据研究前须通过各参与中心伦理委员会（IRB）审查或豁免审批。
