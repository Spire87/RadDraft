#!/usr/bin/env python3
"""
ChestCT RadDraft - 胸部 CT 辅助报告与鉴别阴性工作台 (本地零依赖 MVP 服务)

功能：
1. 托管 web/ 静态页面与 schemas/ JSON 知识库
2. 提供 GET /api/schemas 动态读取 L1 底板与 L2 Top 5 病种 Schema（改完 JSON 刷新即生效）
3. 提供 POST /api/llm-polish 可选代理接口（支持 Ollama 本地模型或任意 OpenAI 兼容接口，无跨域问题）
4. 提供 POST /api/feedback 本地落盘记录医生修改偏好（data/doctor_feedback.jsonl）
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
WEB_DIR = ROOT_DIR / "web"
WEB_KNEE_DIR = ROOT_DIR / "web_knee"
SCHEMAS_DIR = ROOT_DIR / "schemas"
DATA_DIR = ROOT_DIR / "data"


class RadDraftHandler(BaseHTTPRequestHandler):
    server_version = "ChestCTRadDraft/0.1"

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
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def _serve_file(self, file_path: Path) -> None:
        if not file_path.exists() or not file_path.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return
        mime_type, _ = mimetypes.guess_type(str(file_path))
        if not mime_type:
            mime_type = "application/octet-stream"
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
            self._send_json({"ok": True, "service": "ChestCT RadDraft MVP"})
            return

        if path == "/api/schemas":
            try:
                l1 = json.loads((SCHEMAS_DIR / "chest_ct_l1_base.json").read_text(encoding="utf-8"))
                l2 = json.loads((SCHEMAS_DIR / "chest_ct_top5_diseases.json").read_text(encoding="utf-8"))
                self._send_json({"ok": True, "l1_base": l1, "l2_diseases": l2})
            except Exception as exc:
                self._send_json({"ok": False, "error": f"Failed to load schemas: {exc}"}, HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        if path == "/api/knee-schemas":
            try:
                l1 = json.loads((SCHEMAS_DIR / "knee_ct_mri_l1_base.json").read_text(encoding="utf-8"))
                l2 = json.loads((SCHEMAS_DIR / "knee_ct_mri_15_diseases.json").read_text(encoding="utf-8"))
                self._send_json({"ok": True, "l1_base": l1, "l2_diseases": l2})
            except Exception as exc:
                self._send_json({"ok": False, "error": f"Failed to load knee schemas: {exc}"}, HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        if path == "/api/feedback":
            fb_file = DATA_DIR / "doctor_feedback.jsonl"
            records = []
            if fb_file.exists():
                for line in fb_file.read_text(encoding="utf-8").splitlines()[-50:]:
                    if line.strip():
                        try:
                            records.append(json.loads(line))
                        except json.JSONDecodeError:
                            pass
            self._send_json({"ok": True, "count": len(records), "records": records})
            return

        if path.startswith("/schemas/"):
            rel = path.removeprefix("/schemas/")
            target = (SCHEMAS_DIR / rel).resolve()
            if SCHEMAS_DIR.resolve() not in target.parents:
                self.send_error(HTTPStatus.FORBIDDEN)
                return
            self._serve_file(target)
            return

        if path == "/knee" or path.startswith("/knee/"):
            rel = "index.html" if path in ("/knee", "/knee/") else path.removeprefix("/knee/")
            target = (WEB_KNEE_DIR / rel).resolve()
            if WEB_KNEE_DIR.resolve() not in target.parents and target != WEB_KNEE_DIR.resolve():
                self.send_error(HTTPStatus.FORBIDDEN)
                return
            self._serve_file(target)
            return

        # Static web assets
        rel = "index.html" if path in ("", "/") else path.lstrip("/")
        target = (WEB_DIR / rel).resolve()
        if WEB_DIR.resolve() not in target.parents and target != WEB_DIR.resolve():
            self.send_error(HTTPStatus.FORBIDDEN)
            return
        self._serve_file(target)

    def do_POST(self) -> None:
        path = self.path.split("?", 1)[0]

        if path == "/api/feedback":
            try:
                payload = self._read_json_body()
                DATA_DIR.mkdir(parents=True, exist_ok=True)
                record = {
                    "saved_at": dt.datetime.now().isoformat(timespec="seconds"),
                    **payload,
                }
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
                draft_findings = str(payload.get("findings", "")).strip()
                draft_impression = str(payload.get("impression", "")).strip()
                quick_input = str(payload.get("quick_input", "")).strip()
                style_sample = str(payload.get("style_sample", "")).strip()

                if not base_url or not model:
                    self._send_json(
                        {"ok": False, "error": "请先在右上角「个人风格 & LLM 设置」中填写接口地址与模型名称。"},
                        HTTPStatus.BAD_REQUEST,
                    )
                    return

                endpoint = base_url if base_url.endswith("/chat/completions") else f"{base_url}/chat/completions"

                if mode == "custom_disease":
                    system_prompt = (
                        "你是一位三甲医院高年资胸部放射科副主任医师。根据医生提供的一句话初步诊断和阳性征象，"
                        "请严格以 JSON 格式输出结构化报告草稿，必须包含以下字段：\n"
                        '1. "findings": 完整规范的胸部CT【影像所见】文本，详尽体现阳性征象及具有鉴别诊断意义的阴性影像学描述（严禁编造医生未提及的具体毫米数，缺失数值用 [__]mm 占位）；\n'
                        '2. "impression": 编号规范的【诊断印象】与随访建议（严禁在诊断印象中写入任何阴性诊断或阴性排除句，仅输出阳性诊断及临床建议）；\n'
                        '3. "suggested_negatives": 数组，列出 4-6 条针对该初步诊断最具鉴别诊断价值或排除关键并发症的阴性核查项，'
                        '每项包含 {"intent": "鉴别目的", "text": "标准阴性影像学描述"}。\n'
                        "仅输出合法 JSON，不要包含 Markdown 代码块围栏之外的多余解释。"
                    )
                    user_prompt = f"医生初步判断与所见：{quick_input}\n"
                    if style_sample:
                        user_prompt += f"\n医生个人历史报告风格参考（请尽量贴合其用词与句式习惯）：\n{style_sample}\n"
                else:
                    system_prompt = (
                        "你是一位三甲医院高年资胸部放射科副主任医师。请在不改变任何医学事实、不删除【影像所见】中任何鉴别阴性描述、"
                        "不编造任何测量数值（保留所有 [__] 占位符）的前提下，对以下胸部 CT 报告草稿进行临床语言润色。"
                        "注意：【诊断印象】严禁加入任何阴性诊断或阴性排除表述，仅保留阳性诊断及临床建议，且与【影像所见】逻辑严格一致。\n"
                        '请仅输出合法 JSON：{"findings": "...", "impression": "..."}。'
                    )
                    user_prompt = f"【影像所见草稿】\n{draft_findings}\n\n【诊断印象草稿】\n{draft_impression}\n"
                    if style_sample:
                        user_prompt += f"\n【医生个人风格参考】\n{style_sample}\n"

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
                # Strip markdown json fences if model returned them
                if content.startswith("```"):
                    lines = content.splitlines()
                    if lines and lines[0].startswith("```"):
                        lines = lines[1:]
                    if lines and lines[-1].strip() == "```":
                        lines = lines[:-1]
                    content = "\n".join(lines).strip()

                parsed = json.loads(content)
                self._send_json({"ok": True, "result": parsed})
            except urllib.error.HTTPError as exc:
                err_body = exc.read().decode("utf-8", errors="replace")[:400]
                self._send_json({"ok": False, "error": f"LLM 接口返回 HTTP {exc.code}: {err_body}"}, HTTPStatus.BAD_GATEWAY)
            except Exception as exc:
                self._send_json({"ok": False, "error": f"LLM 调用失败: {exc}"}, HTTPStatus.BAD_GATEWAY)
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Unknown endpoint")


def main() -> None:
    parser = argparse.ArgumentParser(description="ChestCT RadDraft 本地 MVP 服务")
    parser.add_argument("--host", default="127.0.0.1", help="监听地址 (默认 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8765, help="监听端口 (默认 8765)")
    args = parser.parse_args()

    httpd = ThreadingHTTPServer((args.host, args.port), RadDraftHandler)
    print(f"ChestCT RadDraft MVP 已启动 -> http://{args.host}:{args.port}")
    print("按 Ctrl+C 停止服务。")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n服务已停止。")
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
