# 参与共建（Contributing Guide）

欢迎影像科医师、医学信息学研究者与开源开发者共同完善 **RadDraft** 的临床知识库 Schema！

## 1. 影像科医师：零代码贡献方式（最受欢迎）

不需要会写代码，你可以通过 GitHub **Issue** 直接提交：
- **补充/修正鉴别阴性项**：指出某个病种缺少哪些临床必排的关键阴性，或哪些描述过于啰嗦。
- **建议新增高频部位或病种**：例如头颅 CT/MRI（脑出血/脑梗死/脑膜瘤）、腰椎 MRI（椎间盘突出/椎管狭窄）、上腹 CT（肝血管瘤/胆囊炎/急性阑尾炎）等。
- **反馈跨病种冲突**：发现某两个病种同时勾选时，影像所见里仍出现语义冲突或重复描述。

## 2. 开发者：新增病种 Schema 规范

1. 在 `schemas/` 中编辑对应部位的 L2 知识库 JSON（或新增新的部位 L1+L2 文件）。
2. 每个病种必须遵守以下临床红线：
   - **严禁预设编造尺寸**：未填槽位使用 `[__]mm` 占位符。
   - **鉴别阴性精准映射**：每条 `pertinent_negatives` 必须指定合法的 `target_module`（与 L1 `modules[].id` 对应），并提供 `positive_override_template` 与 `positive_impression_addition` 支持“阴转阳”联动。
   - **诊断印象纯阳性**：`impression_rules` 不包含阴性排除句，并标注 `exclude_negative_in_impression: true`。
   - **配置冲突与去重**：如新增病种与已有病种存在跨病种矛盾，请在 `conflict_rules` 与 `dedupe_topics` 中补充映射。
3. 修改完成后运行统一构建与校验脚本：
   ```bash
   python3 build_release.py
   ```
   确认脚本校验全部通过后再提交 Pull Request。
