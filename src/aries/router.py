"""Multi-tier inference router: OmniRoute -> Direct Gemini API -> Local Ollama."""

from __future__ import annotations

import json
import logging
from collections.abc import Iterator
from typing import Any

import httpx

from aries.config import AriesConfig

logger = logging.getLogger(__name__)

_GEMINI_OPENAI_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"


def _clean_ollama_messages(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    cleaned: list[dict[str, Any]] = []
    for m in messages:
        role = m.get("role", "user")
        if role == "tool":
            cleaned.append({"role": "user", "content": f"Tool result: {m.get('content', '')}"})
        else:
            cleaned.append({"role": role, "content": m.get("content") or ""})
    return cleaned


def probe_backends(cfg: AriesConfig) -> dict[str, Any]:
    """Check live availability of OmniRoute, Gemini API key, and Ollama."""
    omni_ok = False
    try:
        r = httpx.get(f"{cfg.omniroute_url}/", timeout=2.0)
        omni_ok = r.status_code < 500
    except Exception:
        omni_ok = False

    ollama_ok = False
    ollama_models: list[str] = []
    try:
        r = httpx.get(f"{cfg.ollama_host}/api/tags", timeout=2.0)
        if r.status_code == 200:
            ollama_ok = True
            ollama_models = [m["name"] for m in r.json().get("models", [])]
    except Exception:
        ollama_ok = False

    return {
        "omniroute": {"reachable": omni_ok, "url": cfg.omniroute_url, "combo": cfg.omniroute_model},
        "gemini": {"configured": bool(cfg.gemini_api_key), "model": cfg.gemini_model},
        "ollama": {
            "reachable": ollama_ok,
            "url": cfg.ollama_host,
            "local_model": cfg.local_model,
            "vision_model": cfg.vision_model,
            "models": ollama_models,
        },
    }


def _post_openai_compat(
    url: str,
    model: str,
    messages: list[dict[str, Any]],
    *,
    tools: list[dict[str, Any]] | None = None,
    api_key: str = "",
    extra: dict[str, Any] | None = None,
    timeout: float = 45.0,
) -> dict[str, Any]:
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    payload: dict[str, Any] = {
        "model": model,
        "messages": messages,
        "max_tokens": 700,
    }
    if extra:
        payload.update(extra)
    if tools:
        payload["tools"] = tools
    r = httpx.post(url, json=payload, headers=headers, timeout=timeout)
    r.raise_for_status()
    return r.json()["choices"][0]["message"]


def _stream_openai_compat(
    url: str,
    model: str,
    messages: list[dict[str, Any]],
    *,
    tools: list[dict[str, Any]] | None = None,
    api_key: str = "",
    extra: dict[str, Any] | None = None,
    timeout: float = 45.0,
) -> Iterator[str | dict[str, Any]]:
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    payload: dict[str, Any] = {
        "model": model,
        "messages": messages,
        "max_tokens": 700,
        "stream": True,
    }
    if extra:
        payload.update(extra)
    if tools:
        payload["tools"] = tools

    content = ""
    calls: dict[int, dict[str, Any]] = {}
    with httpx.stream("POST", url, json=payload, headers=headers, timeout=timeout) as r:
        r.raise_for_status()
        for line in r.iter_lines():
            if not line.startswith("data:"):
                continue
            raw = line[5:].strip()
            if raw == "[DONE]":
                break
            chunk = json.loads(raw)
            choice = (chunk.get("choices") or [{}])[0]
            delta = choice.get("delta") or choice.get("message") or {}
            if delta.get("content"):
                content += delta["content"]
                yield delta["content"]
            for tc in delta.get("tool_calls") or []:
                slot = calls.setdefault(
                    tc.get("index", len(calls)),
                    {"id": "", "type": "function", "function": {"name": "", "arguments": ""}},
                )
                fn = tc.get("function") or {}
                slot["id"] = tc.get("id") or slot["id"]
                slot["function"]["name"] = slot["function"]["name"] or fn.get("name") or ""
                slot["function"]["arguments"] += fn.get("arguments") or ""
    yield {
        "_final_message": {
            "role": "assistant",
            "content": content,
            "tool_calls": [calls[k] for k in sorted(calls)] or None,
        }
    }


def _ollama_chat(
    cfg: AriesConfig,
    messages: list[dict[str, Any]],
    *,
    images: list[str] | None = None,
    model_override: str | None = None,
) -> dict[str, Any]:
    cleaned = _clean_ollama_messages(messages)
    if images and cleaned:
        cleaned[-1] = {**cleaned[-1], "images": images}
    payload = {
        "model": model_override or cfg.local_model,
        "messages": cleaned,
        "stream": False,
        "think": False,
        "options": {
            "num_gpu": cfg.num_gpu,
            "num_ctx": cfg.num_ctx,
            "num_predict": 700,
        },
    }
    r = httpx.post(f"{cfg.ollama_host}/api/chat", json=payload, timeout=120.0)
    r.raise_for_status()
    msg = r.json().get("message", {})
    return {"role": "assistant", "content": msg.get("content", "")}


def chat(
    cfg: AriesConfig,
    messages: list[dict[str, Any]],
    *,
    tools: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Route a completion request according to routing_mode (auto/omniroute/gemini/ollama)."""
    if cfg.routing_mode == "ollama":
        return _ollama_chat(cfg, messages)

    if cfg.routing_mode != "gemini":
        try:
            return _post_openai_compat(
                f"{cfg.omniroute_url}/v1/chat/completions",
                cfg.omniroute_model,
                messages,
                tools=tools,
                extra={"reasoning_effort": "none"},
            )
        except Exception as exc:
            logger.warning("OmniRoute failed (%s); checking direct Gemini fallback", exc)

    if cfg.gemini_api_key:
        try:
            return _post_openai_compat(
                _GEMINI_OPENAI_URL,
                cfg.gemini_model,
                messages,
                tools=tools,
                api_key=cfg.gemini_api_key,
            )
        except Exception as exc:
            logger.warning("Direct Gemini fallback failed (%s); using Ollama", exc)

    return _ollama_chat(cfg, messages)


def chat_stream(
    cfg: AriesConfig,
    messages: list[dict[str, Any]],
    *,
    tools: list[dict[str, Any]] | None = None,
):
    """Stream text deltas, then return the assembled assistant message dict."""
    if cfg.routing_mode == "ollama":
        msg = _ollama_chat(cfg, messages)
        if msg.get("content"):
            yield msg["content"]
        return msg

    sent = False
    if cfg.routing_mode != "gemini":
        try:
            for item in _stream_openai_compat(
                f"{cfg.omniroute_url}/v1/chat/completions",
                cfg.omniroute_model,
                messages,
                tools=tools,
                extra={"reasoning_effort": "none"},
            ):
                if isinstance(item, dict) and "_final_message" in item:
                    return item["_final_message"]
                sent = True
                yield item
        except Exception as exc:
            if sent:
                raise
            logger.warning("OmniRoute stream failed (%s); trying fallbacks", exc)

    if cfg.gemini_api_key:
        try:
            for item in _stream_openai_compat(
                _GEMINI_OPENAI_URL,
                cfg.gemini_model,
                messages,
                tools=tools,
                api_key=cfg.gemini_api_key,
            ):
                if isinstance(item, dict) and "_final_message" in item:
                    return item["_final_message"]
                sent = True
                yield item
        except Exception as exc:
            if sent:
                raise
            logger.warning("Direct Gemini stream failed (%s); using Ollama", exc)

    msg = _ollama_chat(cfg, messages)
    if msg.get("content"):
        yield msg["content"]
    return msg


def analyze_screen_local(cfg: AriesConfig, image_b64: str, question: str) -> str:
    """Analyze a screenshot locally using Ollama vision so screen data never leaves the PC."""
    msg = _ollama_chat(
        cfg,
        [{"role": "user", "content": question}],
        images=[image_b64],
        model_override=cfg.vision_model,
    )
    return msg.get("content", "").strip() or "I could not read anything on the screen."
