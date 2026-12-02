#!/usr/bin/env python3
"""
RadDraft v2.1 统一校验与多形态发布构建脚本：
1. 全面校验全部 5 大部位 × Top 15 = 75 个病种、精简核心鉴别阴性（每病种 2–3 条）、跨病种防冲突/去重规则，
   以及「临床建议非处方化（不含治疗/手术/用药方案）」合规扫描；
2. 生成 1 份全科 5 合 1 离线单文件（RadDraft_AllInOne_Demo.html）；
3. 生成 5 份分部位独立离线单文件（方便微信定向发给不同亚专业医生）：
   - ChestCT_RadDraft_Demo.html
   - Knee_CT_MRI_RadDraft_Demo.html
   - Brain_CT_MRI_RadDraft_Demo.html
   - Lumbar_MRI_RadDraft_Demo.html
   - UpperAbdomen_CT_MRI_RadDraft_Demo.html
4. 同步生成 GitHub Pages 静态发布目录（docs/）。

用法：
    python3 build_release.py
"""

from __future__ import annotations

import json
import re
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
ENGINE_DIR = ROOT_DIR / "engine"
SCHEMAS_DIR = ROOT_DIR / "schemas"
DOCS_DIR = ROOT_DIR / "docs"

PREFERRED_ORDER = [
    "chest_ct",
    "knee_ct_mri",
    "brain_ct_mri",
    "lumbar_mri",
    "upper_abdomen_ct_mri",
]


FORBIDDEN_TREATMENT_TERMS = [
    "手术", "切除", "内固定", "抗感染", "祛痰", "抗凝", "溶栓", "放疗", "化疗",
    "消融", "TACE", "引流", "活检", "支具", "戒烟", "锻炼", "补液", "禁食",
    "卧床", "减压", "制动", "理疗", "止痛", "抗结核", "降颅压", "微骨折",
    "缝合", "重建", "置换", "石膏", "取石", "ERCP", "TEVAR", "PVP", "PKP",
    "用药", "治疗", "诊治", "干预", "抗生素", "糖皮质激素", "抗癫痫", "甘露醇",
    "护肝", "抗病毒", "保胆", "穿刺",
]


def safe_inline_script(content: str) -> str:
    return content.replace("</script>", "<\\/script>")


def load_and_validate_all() -> tuple[dict, dict, list[str]]:
    registry = json.loads((SCHEMAS_DIR / "registry.json").read_text(encoding="utf-8"))
    unit_meta = {}
    for sys_item in registry["systems"]:
        for unit in sys_item["units"]:
            if unit.get("status") == "ready" and unit.get("schema_dir"):
                unit_meta[unit["id"]] = {**unit, "system_name": sys_item["name"]}

    order = [uid for uid in PREFERRED_ORDER if uid in unit_meta] + [
        uid for uid in unit_meta if uid not in PREFERRED_ORDER
    ]

    anatomies = {}
    total_diseases = 0
    total_pns = 0
    total_conflicts = 0

    for uid in order:
        meta = unit_meta[uid]
        sdir = SCHEMAS_DIR / meta["schema_dir"]
        l1 = json.loads((sdir / "l1_base.json").read_text(encoding="utf-8"))
        l2 = json.loads((sdir / "l2_diseases.json").read_text(encoding="utf-8"))

        mod_ids = {m["id"] for m in l1["modules"]}
        ctx_keys = {cv["key"] for cv in l1.get("context_vars", [])}
        dis_ids = {d["id"] for d in l2["diseases"]}
        pn_ids = {pn["id"] for d in l2["diseases"] for pn in d["pertinent_negatives"]}

        assert len(l2["diseases"]) == 15, f"{uid}: expected 15 diseases, got {len(l2['diseases'])}"

        for d in l2["diseases"]:
            assert d["primary_module"] in mod_ids, f"{uid}/{d['id']}: bad primary_module"
            assert 2 <= len(d["pertinent_negatives"]) <= 3, (
                f"{uid}/{d['id']}: expected 2-3 concise core PNs, got {len(d['pertinent_negatives'])}"
            )
            assert d["impression_rules"].get("exclude_negative_in_impression") is True, f"{uid}/{d['id']}: missing exclude_negative_in_impression"
            rec_text = d["impression_rules"].get("recommendation", "")
            for bad_term in FORBIDDEN_TREATMENT_TERMS:
                assert bad_term not in rec_text, (
                    f"{uid}/{d['id']}: recommendation contains prescriptive treatment term '{bad_term}': {rec_text}"
                )

            allowed_keys = set(ctx_keys) | {"margin_summary"}
            for s in d["positive_slots"]:
                allowed_keys.add(s["key"])
                allowed_keys.add(f"{s['key']}_clause")

            for tpl in (d["findings_template"], d["impression_rules"]["primary_template"]):
                for key in re.findall(r"\{([a-z0-9_]+)\}", tpl):
                    assert key in allowed_keys, f"{uid}/{d['id']}: undefined template key {{{key}}}"

            for pn in d["pertinent_negatives"]:
                assert pn["target_module"] in mod_ids, f"{uid}/{pn['id']}: bad target_module"

        for pid, cids in l2.get("conflict_rules", {}).items():
            assert pid in pn_ids, f"{uid}: unknown conflict pn {pid}"
            for cid in cids:
                assert cid in dis_ids, f"{uid}: unknown conflict disease {cid}"

        for pid in l2.get("dedupe_topics", {}):
            assert pid in pn_ids, f"{uid}: unknown dedupe pn {pid}"

        for inc in l2.get("incidental_library", []):
            assert inc["target_module"] in mod_ids, f"{uid}: bad incidental module {inc['id']}"

        for combo in l2.get("preset_combos", []):
            for cid in combo["disease_ids"]:
                assert cid in dis_ids, f"{uid}: bad preset combo disease {cid}"

        total_diseases += len(dis_ids)
        total_pns += len(pn_ids)
        total_conflicts += len(l2.get("conflict_rules", {}))
        anatomies[uid] = {"l1_base": l1, "l2_diseases": l2, "meta": meta}

    print(
        f"Schema 全量校验 PASS：{len(order)} 大部位 | {total_diseases} 个高频病种 | "
        f"{total_pns} 条临床鉴别阴性 | {total_conflicts} 条跨病种防冲突规则"
    )
    return registry, anatomies, order


def render_standalone_html(bundle: dict, add_pages_back_link: bool = False) -> str:
    html = (ENGINE_DIR / "index.html").read_text(encoding="utf-8")
    css = (ENGINE_DIR / "styles.css").read_text(encoding="utf-8")
    js = (ENGINE_DIR / "app.js").read_text(encoding="utf-8")

    css_tag = '<link rel="stylesheet" href="/engine/styles.css" />'
    js_tag = '<script src="/engine/app.js"></script>'
    assert css_tag in html and js_tag in html

    embedded = json.dumps(bundle, ensure_ascii=False)
    inline_style = f"<style>\n{css}\n</style>"
    inline_script = (
        "<script>\n"
        f"window.__RADDRAFT_BUNDLE__ = {safe_inline_script(embedded)};\n"
        "</script>\n"
        "<script>\n"
        f"{safe_inline_script(js)}\n"
        "</script>"
    )

    out = html.replace(css_tag, inline_style, 1).replace(js_tag, inline_script, 1)

    if add_pages_back_link:
        target = '<div class="topbar-brand">'
        replacement = (
            '<div class="topbar-brand">'
            '<a href="./index.html" class="btn btn-xs btn-ghost" '
            'style="text-decoration:none;margin-right:4px;" title="返回 Demo 导航首页">← 首页</a>'
        )
        out = out.replace(target, replacement, 1)

    return out


def main() -> None:
    registry, anatomies, order = load_and_validate_all()
    DOCS_DIR.mkdir(parents=True, exist_ok=True)
    (DOCS_DIR / ".nojekyll").touch()

    # 1. All-in-One 5-anatomy offline HTML + GitHub Pages version
    all_bundle = {"registry": registry, "anatomies": anatomies, "order": order}
    all_out = ROOT_DIR / "RadDraft_AllInOne_Demo.html"
    all_out.write_text(render_standalone_html(all_bundle, add_pages_back_link=False), encoding="utf-8")
    (DOCS_DIR / "all-in-one.html").write_text(
        render_standalone_html(all_bundle, add_pages_back_link=True), encoding="utf-8"
    )
    print(f"  [全科 5 合 1] {all_out.name} ({all_out.stat().st_size / 1024:.1f} KB) + docs/all-in-one.html")

    # 2. Per-anatomy standalone HTMLs + GitHub Pages files
    for uid in order:
        pack = anatomies[uid]
        meta = pack["meta"]
        single_bundle = {"registry": registry, "anatomies": {uid: pack}, "order": [uid]}

        standalone_path = ROOT_DIR / meta["standalone_file"]
        standalone_path.write_text(
            render_standalone_html(single_bundle, add_pages_back_link=False), encoding="utf-8"
        )

        pages_path = DOCS_DIR / meta["pages_file"]
        pages_path.write_text(
            render_standalone_html(single_bundle, add_pages_back_link=True), encoding="utf-8"
        )

        print(f"  [{meta['name']}] {standalone_path.name} ({standalone_path.stat().st_size / 1024:.1f} KB) + docs/{meta['pages_file']}")


if __name__ == "__main__":
    main()
