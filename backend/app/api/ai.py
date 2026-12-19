"""Lightweight AI endpoints: local Whisper word-diff proxy + configurable OpenAI-compatible explainer."""

import json
import urllib.error
import urllib.parse
import urllib.request

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel

from ..config import get_settings
from ..models import User
from ..security import get_current_user

router = APIRouter(prefix="/ai", tags=["ai"])


class ExplainIn(BaseModel):
    text: str
    mode: str = "grammar"  # "grammar" | "tech_context"
    context: str = ""


class ExplainOut(BaseModel):
    configured: bool
    mode: str
    explanation: str


@router.post("/shadow-diff")
async def shadow_diff(
    audio: UploadFile = File(...),
    expected: str = Form(...),
    language: str = Form("en"),
    user: User = Depends(get_current_user),
):
    settings = get_settings()
    data = await audio.read()
    if not data:
        raise HTTPException(400, "empty audio")

    qs = urllib.parse.urlencode({"expected": expected, "language": language})
    url = f"{settings.whisper_worker_url.rstrip('/')}/diff?{qs}"
    req = urllib.request.Request(
        url,
        data=data,
        method="POST",
        headers={"Content-Type": "application/octet-stream"},
    )
    try:
        with urllib.request.urlopen(req, timeout=45) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.URLError as exc:
        raise HTTPException(503, f"Whisper worker unavailable: {exc}")


@router.post("/explain", response_model=ExplainOut)
def explain_text(body: ExplainIn, user: User = Depends(get_current_user)):
    settings = get_settings()
    if not settings.llm_api_key or not settings.llm_base_url:
        return ExplainOut(
            configured=False,
            mode=body.mode,
            explanation="尚未配置 LLM_BASE_URL / LLM_API_KEY（请在服务器 .env 中填入 OpenAI 兼容接口即可启用句法拆解与技术语境释义）。",
        )

    if body.mode == "tech_context":
        sys_prompt = "你是一位精通 Aruba/FortiGate/F5 网络工程与英语教学的导师。请用初中生能懂的中文，简洁解释该英文词/句在网络技术文档中的准确含义和常见搭配。"
    else:
        sys_prompt = "你是一位耐心务实的英语老师。学习者目前初中英语水平（A2）。请用简洁中文拆解这句话的主干结构、时态和最值得记住的 1-2 个固定搭配。"

    user_msg = f"目标文本：{body.text}"
    if body.context.strip():
        user_msg += f"\n所在语境：{body.context.strip()}"

    payload = json.dumps(
        {
            "model": settings.llm_model,
            "messages": [
                {"role": "system", "content": sys_prompt},
                {"role": "user", "content": user_msg},
            ],
            "temperature": 0.3,
        }
    ).encode("utf-8")

    endpoint = settings.llm_base_url.rstrip("/") + "/chat/completions"
    req = urllib.request.Request(
        endpoint,
        data=payload,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {settings.llm_api_key}",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            obj = json.loads(resp.read().decode("utf-8"))
            text = obj["choices"][0]["message"]["content"].strip()
            return ExplainOut(configured=True, mode=body.mode, explanation=text)
    except Exception as exc:
        raise HTTPException(502, f"LLM request failed: {exc}")
