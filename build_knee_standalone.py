#!/usr/bin/env python3
"""
将膝关节 CT / MRI 辅助报告 Demo（15 个常见病多发病）打包为单个离线 HTML 文件：
Knee_CT_MRI_RadDraft_Demo.html

用法：
    python3 build_knee_standalone.py
"""

from __future__ import annotations

import json
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
WEB_DIR = ROOT_DIR / "web"
WEB_KNEE_DIR = ROOT_DIR / "web_knee"
SCHEMAS_DIR = ROOT_DIR / "schemas"
OUTPUT_FILE = ROOT_DIR / "Knee_CT_MRI_RadDraft_Demo.html"


def safe_inline_script(content: str) -> str:
    return content.replace("</script>", "<\\/script>")


def build() -> Path:
    html = (WEB_KNEE_DIR / "index.html").read_text(encoding="utf-8")
    css = (WEB_DIR / "styles.css").read_text(encoding="utf-8")
    js = (WEB_KNEE_DIR / "app.js").read_text(encoding="utf-8")

    l1_base = json.loads((SCHEMAS_DIR / "knee_ct_mri_l1_base.json").read_text(encoding="utf-8"))
    l2_diseases = json.loads((SCHEMAS_DIR / "knee_ct_mri_15_diseases.json").read_text(encoding="utf-8"))

    embedded_schemas = json.dumps(
        {"l1_base": l1_base, "l2_diseases": l2_diseases},
        ensure_ascii=False,
    )

    css_tag = '<link rel="stylesheet" href="/styles.css" />'
    js_tag = '<script src="/knee/app.js"></script>'

    if css_tag not in html:
        raise RuntimeError(f"Expected tag not found: {css_tag}")
    if js_tag not in html:
        raise RuntimeError(f"Expected tag not found: {js_tag}")

    inline_style = f"<style>\n{css}\n</style>"
    inline_script = (
        "<script>\n"
        f"window.__STANDALONE_SCHEMAS__ = {safe_inline_script(embedded_schemas)};\n"
        "</script>\n"
        "<script>\n"
        f"{safe_inline_script(js)}\n"
        "</script>"
    )

    standalone_html = html.replace(css_tag, inline_style, 1).replace(js_tag, inline_script, 1)
    OUTPUT_FILE.write_text(standalone_html, encoding="utf-8")
    return OUTPUT_FILE


if __name__ == "__main__":
    out = build()
    size_kb = out.stat().st_size / 1024
    print(f"膝关节单文件离线版打包成功：{out} ({size_kb:.1f} KB)")
