"""Security guardrails: secret redaction, action audit log, and localhost CSRF checks."""

from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from typing import Any

from fastapi import HTTPException, Request

from aries.config import get_aries_home

_REDACT_PATTERNS = [
    (re.compile(r"\bAIza[0-9A-Za-z_-]{20,}\b"), "[REDACTED_GEMINI_KEY]"),
    (re.compile(r"\bnvapi-[0-9A-Za-z_-]{16,}\b"), "[REDACTED_NVIDIA_KEY]"),
    (re.compile(r"\bsk-or-[0-9A-Za-z_-]{16,}\b"), "[REDACTED_OPENROUTER_KEY]"),
    (re.compile(r"\bsk-[0-9A-Za-z_-]{20,}\b"), "[REDACTED_API_KEY]"),
    (re.compile(r"\bgh[pousr]_[0-9A-Za-z]{20,}\b"), "[REDACTED_GITHUB_TOKEN]"),
    (re.compile(r"\b(?:\d[ -]*?){13,19}\b"), "[REDACTED_CARD]"),
    (re.compile(r"(?i)\b(?:otp|pin|passcode|password)\s*[:=]\s*\S+"), "[REDACTED_SECRET]"),
]

_LOCAL_HOSTS = {"127.0.0.1", "localhost", "[::1]"}


def redact(text: str) -> str:
    """Scrub API keys, tokens, card numbers, and secrets before text leaves the PC."""
    out = text
    for pat, repl in _REDACT_PATTERNS:
        out = pat.sub(repl, out)
    return out


def log_action(conversation_id: str, action: str, args: dict[str, Any], result: str) -> None:
    """Append a redacted audit entry to ~/.aries/actions.jsonl."""
    entry = {
        "ts": datetime.now(timezone.utc).isoformat(),
        "conversation_id": conversation_id,
        "action": action,
        "args": {k: redact(str(v)) for k, v in args.items()},
        "result": redact(result)[:400],
    }
    log_path = get_aries_home() / "actions.jsonl"
    with log_path.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(entry, ensure_ascii=False) + "\n")


def recent_actions(limit: int = 50) -> list[dict[str, Any]]:
    """Return the latest recorded actions in reverse chronological order."""
    log_path = get_aries_home() / "actions.jsonl"
    if not log_path.exists():
        return []
    lines = log_path.read_text(encoding="utf-8", errors="replace").splitlines()
    out: list[dict[str, Any]] = []
    for raw in lines[-max(1, limit) :]:
        try:
            out.append(json.loads(raw))
        except json.JSONDecodeError:
            continue
    return list(reversed(out))


def verify_local_request(request: Request, *, json_body: bool = False) -> None:
    """Reject cross-site origins (CSRF) and non-local Host headers (DNS rebinding)."""
    host = (request.headers.get("host") or "").lower()
    host_only = host[: host.find("]") + 1] if host.startswith("[") else host.split(":")[0]
    if host_only not in _LOCAL_HOSTS:
        raise HTTPException(status_code=403, detail="Host not allowed")

    origin = request.headers.get("origin")
    if origin is not None:
        allowed_ports = {8000, 8001, *range(5173, 5183)}
        if request.url.port is not None:
            allowed_ports.add(request.url.port)
        allowed = {
            f"http://{h}:{p}"
            for h in ("127.0.0.1", "localhost")
            for p in allowed_ports
        }
        if origin.rstrip("/") not in allowed:
            raise HTTPException(status_code=403, detail="Origin not allowed")

    if json_body and not request.headers.get("content-type", "").lower().startswith("application/json"):
        raise HTTPException(status_code=415, detail="JSON Content-Type required")
