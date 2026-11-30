#!/usr/bin/env python3
"""
统一打包构建脚本：
1. 生成微信可发送的单文件离线版：
   - ChestCT_RadDraft_Demo.html
   - Knee_CT_MRI_RadDraft_Demo.html
2. 同步输出 GitHub Pages 在线试玩目录（docs/）：
   - docs/chest-ct.html
   - docs/knee-ct-mri.html
3. 自动校验所有 JSON Schema 完整度与零外链依赖。

用法：
    python3 build_release.py
"""

from __future__ import annotations

import json
import shutil
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
DOCS_DIR = ROOT_DIR / "docs"

import build_standalone
import build_knee_standalone


def inject_back_link(html: str) -> str:
    """在 GitHub Pages 版本左上角品牌处增加返回导航首页入口。"""
    target = '<div class="topbar-brand">'
    replacement = (
        '<div class="topbar-brand">'
        '<a href="./index.html" class="btn btn-xs btn-ghost" '
        'style="text-decoration:none;margin-right:4px;" title="返回 Demo 导航首页">← 首页</a>'
    )
    return html.replace(target, replacement, 1)


def validate_all_schemas() -> None:
    schemas_dir = ROOT_DIR / "schemas"
    # Chest CT check
    c_l1 = json.loads((schemas_dir / "chest_ct_l1_base.json").read_text(encoding="utf-8"))
    c_l2 = json.loads((schemas_dir / "chest_ct_top5_diseases.json").read_text(encoding="utf-8"))
    c_mods = {m["id"] for m in c_l1["modules"]}
    for d in c_l2["diseases"]:
        assert d["primary_module"] in c_mods
        for pn in d["pertinent_negatives"]:
            assert pn["target_module"] in c_mods

    # Knee CT/MRI check
    k_l1 = json.loads((schemas_dir / "knee_ct_mri_l1_base.json").read_text(encoding="utf-8"))
    k_l2 = json.loads((schemas_dir / "knee_ct_mri_15_diseases.json").read_text(encoding="utf-8"))
    k_mods = {m["id"] for m in k_l1["modules"]}
    k_dis = {d["id"] for d in k_l2["diseases"]}
    k_pns = {pn["id"] for d in k_l2["diseases"] for pn in d["pertinent_negatives"]}
    for d in k_l2["diseases"]:
        assert d["primary_module"] in k_mods
        for pn in d["pertinent_negatives"]:
            assert pn["target_module"] in k_mods
    for pn_id, conflicts in k_l2["conflict_rules"].items():
        assert pn_id in k_pns
        for cid in conflicts:
            assert cid in k_dis


def main() -> None:
    validate_all_schemas()

    chest_out = build_standalone.build()
    knee_out = build_knee_standalone.build()

    DOCS_DIR.mkdir(parents=True, exist_ok=True)
    (DOCS_DIR / ".nojekyll").touch()

    chest_pages = DOCS_DIR / "chest-ct.html"
    knee_pages = DOCS_DIR / "knee-ct-mri.html"

    chest_pages.write_text(inject_back_link(chest_out.read_text(encoding="utf-8")), encoding="utf-8")
    knee_pages.write_text(inject_back_link(knee_out.read_text(encoding="utf-8")), encoding="utf-8")

    print("构建完成：")
    print(f"  - 微信离线版（胸部 CT） : {chest_out.name} ({chest_out.stat().st_size / 1024:.1f} KB)")
    print(f"  - 微信离线版（膝关节）  : {knee_out.name} ({knee_out.stat().st_size / 1024:.1f} KB)")
    print(f"  - GitHub Pages 首页     : docs/index.html")
    print(f"  - GitHub Pages 胸部 CT  : docs/chest-ct.html")
    print(f"  - GitHub Pages 膝关节   : docs/knee-ct-mri.html")


if __name__ == "__main__":
    main()
