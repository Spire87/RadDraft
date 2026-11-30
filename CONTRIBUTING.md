# 贡献指南 (Contributing to RadDraft)

非常欢迎一线影像科医师、规培医师、医学信息学研究者与开发者共同完善 RadDraft 的临床知识库 Schema！

## 医学医师最直接的贡献方式（无需会写代码）

你可以直接通过 GitHub **Issue** 提出以下任一建议：
1. **补充遗漏的关键鉴别阴性（Pertinent Negatives）**：例如某病种还应常规排除哪项关键鉴别诊断或急诊并发症。
2. **优化报告措辞**：贴合国内三甲医院放射科习惯，修正冗余或生硬表述。
3. **提议新部位 / 新病种**：如头颅 CT/MRI、腰椎 MRI、上腹部增强 CT 等高频部位。

## 开发者 / Schema 贡献规范

所有知识库均存放在 `schemas/` 目录下：
- **L1 底板 Schema**：按解剖模块拆分，每个模块具有唯一 `id`，支持平扫/增强或 CT/MRI 术语切换。
- **L2 病种 Schema**：
  - 每条 `pertinent_negatives` 必须绑定到 L1 中合法的 `target_module`，避免模块融合时出现矛盾。
  - 必须提供 `negative_text_standard`（标准版）、`negative_text_concise`（精炼版）以及 `positive_override_template`（阴转阳改写句）和 `positive_impression_addition`。
  - **【诊断印象】严格不写入阴性诊断**（`exclude_negative_in_impression: true`），鉴别阴性仅详尽写入【影像所见】。
  - 若新病种与其他病种存在逻辑冲突，请在 `conflict_rules` 中声明冲突屏蔽关系。

修改完 Schema 后，请运行以下命令执行自动校验并重新生成单文件离线版与 `docs/` 页面：

```bash
python3 build_release.py
```

## 隐私红线

提交 Issue、PR 或示范病例时，**严禁包含任何真实患者的姓名、性别年龄组合身份信息、住院号、检查号、医院名称或原始 DICOM 图像**，请一律使用虚构或完全脱敏的医学征象示例。
