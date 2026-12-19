"""Lightweight on-demand faster-whisper word-diff worker for 100LS.

- Zero extra dependencies (Python stdlib http.server + existing asr-venv faster-whisper).
- Lazy-loads model on first /diff request (CPU int8).
- Automatically unloads model after IDLE_UNLOAD_SECONDS (default 300s) to protect host RAM.
"""

from __future__ import annotations

import gc
import json
import os
import re
import tempfile
import threading
import time
from difflib import SequenceMatcher
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

BIND_HOST = os.environ.get("WHISPER_BIND", "127.0.0.1")
BIND_PORT = int(os.environ.get("WHISPER_PORT", "8302"))
MODEL_NAME = os.environ.get("WHISPER_MODEL", "small")
IDLE_UNLOAD_SECONDS = int(os.environ.get("WHISPER_IDLE_SECONDS", "300"))

_CONTRACTIONS = {
    "don't": "do not",
    "doesn't": "does not",
    "didn't": "did not",
    "won't": "will not",
    "can't": "cannot",
    "isn't": "is not",
    "aren't": "are not",
    "wasn't": "was not",
    "weren't": "were not",
    "i'm": "i am",
    "you're": "you are",
    "we're": "we are",
    "they're": "they are",
    "it's": "it is",
    "that's": "that is",
    "there's": "there is",
    "i've": "i have",
    "we've": "we have",
    "i'll": "i will",
}

_lock = threading.Lock()
_model = None
_last_used = 0.0


def _get_model():
    global _model, _last_used
    with _lock:
        if _model is None:
            from faster_whisper import WhisperModel

            _model = WhisperModel(MODEL_NAME, device="cpu", compute_type="int8")
        _last_used = time.monotonic()
        return _model


def _reaper_loop():
    global _model
    while True:
        time.sleep(30)
        with _lock:
            if _model is not None and (time.monotonic() - _last_used) >= IDLE_UNLOAD_SECONDS:
                _model = None
                gc.collect()


def _normalize_tokens(text: str) -> list[str]:
    out: list[str] = []
    for raw in re.findall(r"[A-Za-z0-9']+", text.lower()):
        expanded = _CONTRACTIONS.get(raw, raw)
        out.extend(expanded.split())
    return out


def compute_word_diff(expected: str, transcript: str) -> dict:
    exp_raw = [w for w in expected.strip().split() if w]
    exp_norm = _normalize_tokens(expected)
    got_norm = _normalize_tokens(transcript)

    if not exp_norm:
        return {"transcript": transcript.strip(), "match_rate": 0.0, "passed": False, "words": []}

    sm = SequenceMatcher(None, exp_norm, got_norm)
    matched_flags = [False] * len(exp_norm)
    for tag, i1, i2, _j1, _j2 in sm.get_opcodes():
        if tag == "equal":
            for i in range(i1, i2):
                matched_flags[i] = True

    # Map back onto display words for frontend red highlighting
    words_out = []
    cursor = 0
    for w in exp_raw:
        wn = _normalize_tokens(w)
        if not wn:
            words_out.append({"word": w, "status": "matched"})
            continue
        ok = all(matched_flags[cursor + k] for k in range(len(wn)) if cursor + k < len(matched_flags))
        cursor += len(wn)
        words_out.append({"word": w, "status": "matched" if ok else "missed"})

    matched_count = sum(1 for x in matched_flags if x)
    rate = round(matched_count / len(exp_norm), 3)
    return {
        "transcript": transcript.strip(),
        "match_rate": rate,
        "passed": rate >= 0.85,
        "words": words_out,
    }


class Handler(BaseHTTPRequestHandler):
    def _send_json(self, code: int, payload: dict):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format, *args):
        return  # quiet

    def do_GET(self):
        if urlparse(self.path).path == "/health":
            with _lock:
                loaded = _model is not None
                idle = int(time.monotonic() - _last_used) if _last_used > 0 else -1
            self._send_json(200, {"ok": True, "model": MODEL_NAME, "model_loaded": loaded, "idle_seconds": idle})
            return
        self._send_json(404, {"error": "not found"})

    def do_POST(self):
        parsed = urlparse(self.path)
        if parsed.path != "/diff":
            self._send_json(404, {"error": "not found"})
            return

        qs = parse_qs(parsed.query)
        expected = qs.get("expected", [""])[0] or self.headers.get("X-Expected", "")
        lang = qs.get("language", ["en"])[0] or self.headers.get("X-Language", "en")

        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > 20 * 1024 * 1024:
            self._send_json(400, {"error": "invalid audio size"})
            return
        data = self.rfile.read(length)

        with tempfile.NamedTemporaryFile(suffix=".webm", delete=True) as tmp:
            tmp.write(data)
            tmp.flush()
            try:
                model = _get_model()
                segments, _ = model.transcribe(tmp.name, language=lang, beam_size=1, vad_filter=True)
                transcript = " ".join(s.text.strip() for s in segments if s.text.strip())
            except Exception as exc:
                self._send_json(500, {"error": str(exc)})
                return

        self._send_json(200, compute_word_diff(expected, transcript))


def main():
    t = threading.Thread(target=_reaper_loop, daemon=True)
    t.start()
    srv = ThreadingHTTPServer((BIND_HOST, BIND_PORT), Handler)
    print(f"100ls whisper-worker listening on http://{BIND_HOST}:{BIND_PORT} (model={MODEL_NAME}, idle={IDLE_UNLOAD_SECONDS}s)", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
