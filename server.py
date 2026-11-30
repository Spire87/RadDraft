#!/usr/bin/env python3
"""
RadDraft v2.0 - 统一放射科结构化报告与鉴别阴性工作台本地服务（零第三方依赖）

路由：
- GET  /                  -> v2.0 全科 5 合 1 工作台（顶部自由切换 5 大部位 × Top 15 = 75 病种）
- GET  /engine/*          -> 统一前端引擎静态资源
- GET  /api/v2/bundle     -> 动态加载 registry.json 与全部 5 个就绪部位的 L1/L2 Schema
- GET  /api/health        -> 健康检查
- POST /api/feedback      -> 本地落盘医生微调偏好（data/doctor_feedback.jsonl）
- POST /api/llm-polish    -> 可选本地 Ollama / OpenAI 兼容 LLM 润色与自由病种代理
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import mimetypes
import sys
import urllib.error
import urllib.request
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
ENGINE_DIR = ROOT_DIR / "engine"
SCHEMAS_DIR = ROOT_DIR / "schemas"
DATA_DIR = ROOT_DIR / "data"


def load_v2_bundle() -> dict:
    registry = json.loads((SCHEMAS_DIR / "registry.json").read_text(encoding="utf-8"))
    anatomies = {}
    order = []
    # Preferred clinical display order for P0 anatomies
    preferred_order = ["chest_ct", "knee_ct_mri", "brain_ct_mri", "lumbar_mri", "upper_abdomen_ct_mri"]
    unit_meta = {}
    for sys_item in registry.get("systems", []):
        for unit in sys_item.get("units", []):
            if unit.get("status") == "ready" and unit.get("schema_dir"):
                unit_meta[unit["id"]] = {**unit, "system_name": sys_item["name"]}

    ordered_ids = [uid for uid in preferred_order if uid in unit_meta] + [
        uid for uid in unit_meta if uid not in preferred_order
    ]

    for uid in ordered_ids:
        meta = unit_meta[uid]
        sdir = SCHEMAS_DIR / meta["schema_dir"]
        l1 = json.loads((sdir / "l1_base.json").read_text(encoding="utf-8"))
        l2 = json.loads((sdir / "l2_diseases.json").read_text(encoding="utf-8"))
        anatomies[uid] = {"l1_base": l1, "l2_diseases": l2, "meta": meta}
        order.append(uid)

    return {"ok": True, "registry": registry, "anatomies": anatomies, "order": order}


class RadDraftHandler(BaseHTTPRequestHandler):
    server_version = "RadDraft/2.0"

    def log_message(self, format: str, *args) -> None:
        timestamp = dt.datetime.now().strftime("%H:%M:%S")
        sys.stderr.write(f"[{timestamp}] {self.address_string()} - {format % args}\n")

    def _send_json(self, payload: dict, status: int = HTTPStatus.OK) -> None:
        body = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > 2_000_000:
            raise ValueError("Invalid request body length")
        return json.loads(self.rfile.read(length).decode("utf-8"))

    def _serve_file(self, file_path: Path) -> None:
        if not file_path.exists() or not file_path.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return
        mime_type, _ = mimetypes.guess_type(str(file_path))
        mime_type = mime_type or "application/octet-stream"
        if mime_type.startswith("text/") or mime_type in ("application/javascript", "application/json"):
            mime_type = f"{mime_type}; charset=utf-8"
        data = file_path.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", mime_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        path = self.path.split("?", 1)[0]

        if path == "/api/health":
            self._send_json({"ok": True, "service": "RadDraft v2.0", "anatomies": 5, "diseases": 75})
            return

        if path == "/api/v2/bundle":
            try:
                self._send_json(load_v2_bundle())
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        if path in ("", "/"):
            self._serve_file(ENGINE_DIR / "index.html")
            return

        if path.startswith("/engine/"):
            rel = path.removeprefix("/engine/")
            target = (ENGINE_DIR / rel).resolve()
            if ENGINE_DIR.resolve() not in target.parents and target != ENGINE_DIR.resolve():
                self.send_error(HTTPStatus.FORBIDDEN)
                return
            self._serve_file(target)
            return

        # Convenience routes for individual anatomies
        short_routes = {
            "/chest": "chest_ct",
            "/knee": "knee_ct_mri",
            "/brain": "brain_ct_mri",
            "/lumbar": "lumbar_mri",
            "/abdomen": "upper_abdomen_ct_mri",
        }
        if path in short_routes:
            self.send_response(HTTPStatus.FOUND)
            self.send_header("Location", f"/?anatomy={short_routes[path]}")
            self.end_headers()
            return

        self.send_error(HTTPStatus.NOT_FOUND)

    def do_POST(self) -> None:
        path = self.path.split("?", 1)[0]

        if path == "/api/feedback":
            try:
                payload = self._read_json_body()
                DATA_DIR.mkdir(parents=True, exist_ok=True)
                record = {"saved_at": dt.datetime.now().isoformat(timespec="seconds"), **payload}
                fb_file = DATA_DIR / "doctor_feedback.jsonl"
                with fb_file.open("a", encoding="utf-8") as f:
                    f.write(json.dumps(record, ensure_ascii=False) + "\n")
                self._send_json({"ok": True, "saved_to": str(fb_file.relative_to(ROOT_DIR))})
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
            return

        if path == "/api/llm-polish":
            try:
                payload = self._read_json_body()
                base_url = str(payload.get("base_url", "")).strip().rstrip("/")
                api_key = str(payload.get("api_key", "")).strip()
                model = str(payload.get("model", "")).strip()
                mode = str(payload.get("mode", "polish")).strip()
                anatomy_name = str(payload.get("anatomy_name", "影像")).strip()
                draft_findings = str(payload.get("findings", "")).strip()
                draft_impression = str(payload.get("impression", "")).strip()
                quick_input = str(payload.get("quick_input", "")).strip()
                style_sample = str(payload.get("style_sample", "")).strip()

                if not base_url or not model:
                    self._send_json({"ok": False, "error": "请先在右上角「LLM」配置接口地址与模型名称。"}, HTTPStatus.BAD_REQUEST)
                    return

                endpoint = base_url if base_url.endswith("/chat/completions") else f"{base_url}/chat/completions"

                if mode == "custom_disease":
                    system_prompt = (
                        f"你是一位三甲医院高年资{anatomy_name}放射科副主任医师。请严格以 JSON 格式输出结构化报告草稿：\n"
                        '1. "findings": 完整规范的【影像所见】文本，详尽包含阳性征象及具有鉴别诊断意义的阴性描述（缺失数值一律用 [__]mm 占位）；\n'
                        '2. "impression": 编号规范的【诊断印象】与临床建议（严禁在诊断印象中写入任何阴性诊断或阴性排除句！）；\n'
                        "仅输出合法 JSON。"
                    )
                    user_prompt = f"医生初步判断与所见：{quick_input}\n"
                    if style_sample:
                        user_prompt += f"\n医生个人风格参考：\n{style_sample}\n"
                else:
                    system_prompt = (
                        f"你是一位三甲医院高年资{anatomy_name}放射科副主任医师。在不改变医学事实、不删除【影像所见】鉴别阴性、"
                        "不编造测量数值（保留 [__] 占位符）的前提下润色以下报告；"
                        "注意：【诊断印象】严禁加入任何阴性诊断，仅输出合法 JSON：{\"findings\": \"...\", \"impression\": \"...\"}。"
                    )
                    user_prompt = f"【影像所见】\n{draft_findings}\n\n【诊断印象】\n{draft_impression}\n"
                    if style_sample:
                        user_prompt += f"\n【医生风格参考】\n{style_sample}\n"

                req_body = json.dumps(
                    {
                        "model": model,
                        "temperature": 0.2,
                        "messages": [
                            {"role": "system", "content": system_prompt},
                            {"role": "user", "content": user_prompt},
                        ],
                    },
                    ensure_ascii=False,
                ).encode("utf-8")
                headers = {"Content-Type": "application/json"}
                if api_key:
                    headers["Authorization"] = f"Bearer {api_key}"

                req = urllib.request.Request(endpoint, data=req_body, headers=headers, method="POST")
                with urllib.request.urlopen(req, timeout=60) as resp:
                    resp_data = json.loads(resp.read().decode("utf-8"))

                content = resp_data["choices"][0]["message"]["content"].strip()
                if content.startswith("```"):
                    lines = content.splitlines()
                    if lines and lines[0].startswith("```"):
                        lines = lines[1:]
                    if lines and lines[-1].strip() == "```":
                        lines = lines[:-1]
                    content = "\n".join(lines).strip()

                self._send_json({"ok": True, "result": json.loads(content)})
            except urllib.error.HTTPError as exc:
                err_body = exc.read().decode("utf-8", errors="replace")[:400]
                self._send_json({"ok": False, "error": f"LLM HTTP {exc.code}: {err_body}"}, HTTPStatus.BAD_GATEWAY)
            except Exception as exc:
                self._send_json({"ok": False, "error": f"LLM 调用失败: {exc}"}, HTTPStatus.BAD_GATEWAY)
            return

        self.send_error(HTTPStatus.NOT_FOUND)


def main() -> None:
    parser = argparse.ArgumentParser(description="RadDraft v2.0 本地工作台服务")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()

    httpd = ThreadingHTTPServer((args.host, args.port), RadDraftHandler)
    print(f"RadDraft v2.0 已启动 -> http://{args.host}:{args.port} (覆盖 5 大部位 × Top 15 = 75 病种)")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n服务已停止。")
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
