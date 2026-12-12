"""AI-powered contextual word translation and dialogue line analysis (Gemini + OpenAI-compatible)."""
from __future__ import annotations

import hashlib
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from typing import Annotated, Any

from dotenv import load_dotenv
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from .auth import browser_id, private_session, same_origin
from .database import BACKEND_DIR

router = APIRouter(prefix="/api/ai", tags=["ai"])
PrivateSession = Annotated[bytes, Depends(private_session)]

DEFAULT_GEMINI_MODEL = "gemini-2.5-flash"
GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"


class AnalyzeRequest(BaseModel):
    word: Annotated[str, Field(min_length=1, max_length=160)]
    context: Annotated[str, Field(max_length=1000)] = ""
    target_language: Annotated[str, Field(min_length=2, max_length=16)] = "ru"
    force: bool = False


def _ai_settings() -> dict[str, Any]:
    load_dotenv(BACKEND_DIR.parent / ".env", interpolate=False, override=False)
    gemini_key = os.getenv("GEMINI_API_KEY", "").strip()
    generic_key = os.getenv("AI_API_KEY", "").strip()
    base_url = os.getenv("AI_BASE_URL", "").strip().rstrip("/")
    provider = os.getenv("AI_PROVIDER", "").strip().lower()
    if not provider:
        provider = "openai" if (base_url and not gemini_key) else "gemini"
    model = (
        os.getenv("GEMINI_MODEL", "").strip()
        or os.getenv("AI_MODEL", "").strip()
        or DEFAULT_GEMINI_MODEL
    )
    api_key = gemini_key if provider == "gemini" else (generic_key or gemini_key)
    try:
        timeout = max(5.0, min(90.0, float(os.getenv("AI_TIMEOUT_SECONDS", "25"))))
    except ValueError:
        timeout = 25.0
    try:
        temperature = max(0.0, min(1.0, float(os.getenv("AI_TEMPERATURE", "0.2"))))
    except ValueError:
        temperature = 0.2
    return {
        "provider": provider,
        "api_key": api_key,
        "base_url": base_url,
        "model": model,
        "timeout": timeout,
        "temperature": temperature,
    }


def _build_prompts(word: str, context: str, target_language: str) -> tuple[str, str]:
    lang_label = "Russian" if target_language.lower().startswith("ru") else target_language
    system_prompt = (
        f"You are an expert English tutor helping a student learn English from films and videos. "
        f"Explain the selected word or phrase in {lang_label} based strictly on how it is used in the given dialogue line. "
        f"Return ONLY valid JSON with these exact string fields:\n"
        f"- translation: concise, natural translation of the selected word/phrase in THIS specific context\n"
        f"- base_form: dictionary/lemma form (e.g. 'wear' for 'wearing', 'take off' for 'took off')\n"
        f"- part_of_speech: short label in {lang_label} (e.g. 'глагол', 'фразовый глагол', 'идиома', 'существительное')\n"
        f"- explanation: 1-2 short sentences in {lang_label} explaining the nuance, idiom, slang, or grammar in this line\n"
        f"- context_translation: natural translation of the entire dialogue line into {lang_label}\n"
        f"- example: one short everyday English example sentence with its {lang_label} translation in parentheses\n"
        f"Keep answers concise, clear, and practical. Do not wrap JSON in markdown fences."
    )
    user_prompt = f"Selected word/phrase: {word}\nDialogue line: {context or word}"
    return system_prompt, user_prompt


def _extract_json_object(raw_text: str) -> dict[str, str]:
    text = raw_text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        match = re.search(r"\{.*\}", text, re.S)
        if not match:
            raise HTTPException(502, "ИИ вернул ответ в некорректном формате. Попробуйте ещё раз.") from None
        try:
            parsed = json.loads(match.group(0))
        except json.JSONDecodeError:
            raise HTTPException(502, "ИИ вернул ответ в некорректном формате. Попробуйте ещё раз.") from None
    if not isinstance(parsed, dict):
        raise HTTPException(502, "ИИ вернул неожиданный формат ответа.")
    fields = ("translation", "base_form", "part_of_speech", "explanation", "context_translation", "example")
    return {field: str(parsed.get(field) or "").strip()[:800] for field in fields}


def _call_gemini(settings: dict[str, Any], system_prompt: str, user_prompt: str) -> dict[str, str]:
    url = GEMINI_ENDPOINT.format(model=urllib.parse.quote(settings["model"], safe=".-_"))
    payload = {
        "systemInstruction": {"parts": [{"text": system_prompt}]},
        "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
        "generationConfig": {
            "temperature": settings["temperature"],
            "responseMimeType": "application/json",
        },
    }
    request = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": settings["api_key"],
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=settings["timeout"]) as response:
            data = json.loads(response.read().decode("utf-8", errors="replace"))
    except urllib.error.HTTPError as error:
        body = ""
        try:
            body = error.read().decode("utf-8", errors="replace")
        except Exception:
            pass
        if error.code in (401, 403):
            raise HTTPException(502, "Неверный или заблокированный GEMINI_API_KEY. Проверьте ключ в файле .env.") from None
        if error.code == 404:
            raise HTTPException(502, f"Модель Gemini «{settings['model']}» не найдена. Проверьте GEMINI_MODEL в .env.") from None
        if error.code == 429:
            raise HTTPException(429, "Превышен лимит запросов Gemini API. Подождите немного и попробуйте снова.") from None
        detail = ""
        try:
            detail = str((json.loads(body).get("error") or {}).get("message") or "")[:200]
        except Exception:
            pass
        raise HTTPException(502, detail or f"Ошибка Gemini API (HTTP {error.code}).") from None
    except urllib.error.URLError:
        raise HTTPException(504, "Не удалось подключиться к Gemini API. Проверьте интернет или VPN/прокси.") from None
    except TimeoutError:
        raise HTTPException(504, "Превышено время ожидания ответа от Gemini API.") from None

    candidates = data.get("candidates") or []
    parts = ((candidates[0].get("content") or {}).get("parts") or []) if candidates else []
    raw_text = "".join(str(part.get("text") or "") for part in parts if isinstance(part, dict)).strip()
    if not raw_text:
        raise HTTPException(502, "Gemini не вернул текст разбора для этой фразы.")
    return _extract_json_object(raw_text)


def _call_openai_compatible(settings: dict[str, Any], system_prompt: str, user_prompt: str) -> dict[str, str]:
    base_url = settings["base_url"] or "https://generativelanguage.googleapis.com/v1beta/openai"
    url = base_url + "/chat/completions"
    payload = {
        "model": settings["model"],
        "temperature": settings["temperature"],
        "response_format": {"type": "json_object"},
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
    }
    headers = {"Content-Type": "application/json"}
    if settings["api_key"]:
        headers["Authorization"] = f"Bearer {settings['api_key']}"
    request = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=settings["timeout"]) as response:
            data = json.loads(response.read().decode("utf-8", errors="replace"))
    except urllib.error.HTTPError as error:
        if error.code in (401, 403):
            raise HTTPException(502, "Неверный API-ключ ИИ. Проверьте настройки в .env.") from None
        if error.code == 429:
            raise HTTPException(429, "Превышен лимит запросов к ИИ. Попробуйте позже.") from None
        raise HTTPException(502, f"Ошибка AI API (HTTP {error.code}).") from None
    except (urllib.error.URLError, TimeoutError):
        raise HTTPException(504, "Не удалось получить ответ от сервера ИИ.") from None

    choices = data.get("choices") or []
    raw_text = str(((choices[0].get("message") or {}).get("content") or "") if choices else "").strip()
    if not raw_text:
        raise HTTPException(502, "Сервер ИИ вернул пустой ответ.")
    return _extract_json_object(raw_text)


def _analyze_sync(request: Request, payload: AnalyzeRequest) -> dict[str, Any]:
    word = payload.word.strip()
    context = payload.context.strip()
    target_lang = payload.target_language.strip().lower() or "ru"
    if not word or "\x00" in word or "\x00" in context:
        raise HTTPException(422, "Некорректный текст для разбора.")

    expr_norm = re.sub(r"\s+", " ", word.lower())
    context_norm = re.sub(r"\s+", " ", (context or word).lower())
    context_hash = hashlib.sha256(context_norm.encode("utf-8")).hexdigest()

    database = request.app.state.database
    if database is not None and not payload.force:
        try:
            with database.connection() as connection:
                row = connection.execute("""
                    SELECT result, model FROM ai_phrase_cache
                    WHERE expression_norm = %s AND context_hash = %s AND target_language = %s
                """, (expr_norm, context_hash, target_lang)).fetchone()
            if row and isinstance(row["result"], dict):
                return {**row["result"], "cached": True, "model": row["model"]}
        except HTTPException:
            pass
        except Exception:
            pass

    settings = _ai_settings()
    if settings["provider"] == "gemini" and not settings["api_key"]:
        raise HTTPException(
            503,
            "ИИ-разбор не настроен: добавьте GEMINI_API_KEY в файл .env и перезапустите сервер.",
        )

    system_prompt, user_prompt = _build_prompts(word, context, target_lang)
    if settings["provider"] == "openai":
        result = _call_openai_compatible(settings, system_prompt, user_prompt)
    else:
        result = _call_gemini(settings, system_prompt, user_prompt)

    if database is not None:
        try:
            with database.connection() as connection:
                connection.execute("""
                    INSERT INTO ai_phrase_cache (expression_norm, context_hash, target_language, model, result)
                    VALUES (%s, %s, %s, %s, %s::jsonb)
                    ON CONFLICT (expression_norm, context_hash, target_language) DO UPDATE SET
                        model = excluded.model, result = excluded.result, created_at = now()
                """, (expr_norm, context_hash, target_lang, settings["model"], json.dumps(result, ensure_ascii=False)))
        except Exception:
            pass

    return {**result, "cached": False, "model": settings["model"]}


@router.get("/config")
def ai_config():
    settings = _ai_settings()
    configured = bool(settings["api_key"]) or (settings["provider"] == "openai" and bool(settings["base_url"]))
    return JSONResponse({
        "configured": configured,
        "provider": settings["provider"],
        "model": settings["model"],
    }, headers={"Cache-Control": "no-store"})


@router.post("/analyze", dependencies=[Depends(same_origin)])
async def analyze_phrase(
    payload: AnalyzeRequest,
    request: Request,
    _key: Annotated[Any, Depends(browser_id)],
    _token: PrivateSession,
):
    result = await run_in_threadpool(_analyze_sync, request, payload)
    return JSONResponse(result, headers={"Cache-Control": "no-store"})
