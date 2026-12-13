"""Persistent local memory vault and multi-session chat store for Aries."""

from __future__ import annotations

import json
import re
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path

from aries.config import get_aries_home
from aries.safety import redact

_SESSION_ID_RE = re.compile(r"[^a-zA-Z0-9_-]")


@dataclass(frozen=True, slots=True)
class MemoryItem:
    """Single remembered fact stored in ~/.aries/memory.json."""

    key: str
    value: str
    category: str
    updated_at: str


@dataclass(frozen=True, slots=True)
class SessionSummary:
    """Metadata summary for a persisted conversation session."""

    id: str
    title: str
    updated_at: str
    message_count: int


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _memory_path() -> Path:
    return get_aries_home() / "memory.json"


def _sessions_dir() -> Path:
    path = get_aries_home() / "sessions"
    path.mkdir(parents=True, exist_ok=True)
    return path


def sanitize_session_id(session_id: str) -> str:
    """Normalize a session ID to safe filesystem characters."""
    cleaned = _SESSION_ID_RE.sub("-", session_id.strip())[:64].strip("-")
    return cleaned or "hud"


def _load_raw_memories() -> list[dict[str, str]]:
    path = _memory_path()
    if not path.is_file():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except (json.JSONDecodeError, OSError):
        return []


def _save_raw_memories(items: list[dict[str, str]]) -> None:
    path = _memory_path()
    path.write_text(json.dumps(items, indent=2, ensure_ascii=False), encoding="utf-8")


def list_memories() -> list[dict[str, str]]:
    """Return all saved memories sorted by most recently updated."""
    items = _load_raw_memories()
    return sorted(items, key=lambda x: str(x.get("updated_at", "")), reverse=True)


def remember_fact(key: str, value: str, category: str = "general") -> MemoryItem:
    """Save or update a redacted persistent fact in ~/.aries/memory.json."""
    clean_key = redact(key.strip())[:80]
    clean_val = redact(value.strip())[:500]
    clean_cat = (category.strip().lower() or "general")[:32]
    if not clean_key:
        raise ValueError("Memory key cannot be empty")

    item = MemoryItem(
        key=clean_key,
        value=clean_val,
        category=clean_cat,
        updated_at=_now_iso(),
    )
    items = [m for m in _load_raw_memories() if str(m.get("key", "")).lower() != clean_key.lower()]
    items.append(asdict(item))
    _save_raw_memories(items)
    return item


def recall_memory(query: str = "") -> list[dict[str, str]]:
    """Search saved memories by substring across key, value, or category."""
    items = list_memories()
    q = query.strip().lower()
    if not q:
        return items[:12]
    tokens = [t for t in q.split() if t]
    matched = [
        m
        for m in items
        if any(
            tok in f"{m.get('key', '')} {m.get('value', '')} {m.get('category', '')}".lower()
            for tok in tokens
        )
    ]
    return matched[:12]


def forget_fact(key: str) -> bool:
    """Remove a remembered fact by key. Returns True if removed."""
    items = _load_raw_memories()
    kept = [m for m in items if str(m.get("key", "")).lower() != key.strip().lower()]
    if len(kept) == len(items):
        return False
    _save_raw_memories(kept)
    return True


def format_memories_for_prompt(limit: int = 8) -> str:
    """Render top memories as a compact system-prompt block."""
    items = list_memories()[:limit]
    if not items:
        return ""
    lines = [f"- [{m.get('category', 'general')}] {m.get('key', '')}: {m.get('value', '')}" for m in items]
    return "Remembered user context:\n" + "\n".join(lines)


def _session_path(session_id: str) -> Path:
    return _sessions_dir() / f"{sanitize_session_id(session_id)}.json"


def _derive_title(messages: list[dict[str, object]]) -> str:
    for msg in messages:
        if msg.get("role") == "user":
            text = redact(str(msg.get("content") or "")).strip().splitlines()[0]
            if text:
                return text[:48] + ("..." if len(text) > 48 else "")
    return "New Session"


def save_session(session_id: str, messages: list[dict[str, object]], title: str | None = None) -> SessionSummary:
    """Persist a conversation session to ~/.aries/sessions/<id>.json."""
    safe_id = sanitize_session_id(session_id)
    cleaned_msgs: list[dict[str, str]] = []
    for m in messages[-80:]:
        role = str(m.get("role", "user"))
        if role not in {"user", "assistant"}:
            continue
        cleaned_msgs.append({"role": role, "content": redact(str(m.get("content") or ""))})

    now = _now_iso()
    derived = title.strip()[:60] if title and title.strip() else _derive_title(messages)
    payload = {
        "id": safe_id,
        "title": derived,
        "updated_at": now,
        "messages": cleaned_msgs,
    }
    _session_path(safe_id).write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    return SessionSummary(
        id=safe_id,
        title=derived,
        updated_at=now,
        message_count=len(cleaned_msgs),
    )


def get_session(session_id: str) -> dict[str, object] | None:
    """Load a persisted conversation session or return None if missing."""
    path = _session_path(session_id)
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except (json.JSONDecodeError, OSError):
        return None


def list_sessions() -> list[dict[str, object]]:
    """List saved conversation sessions sorted by most recently updated."""
    out: list[dict[str, object]] = []
    for path in _sessions_dir().glob("*.json"):
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            msgs = data.get("messages") or []
            out.append(
                {
                    "id": str(data.get("id") or path.stem),
                    "title": str(data.get("title") or "Session"),
                    "updated_at": str(data.get("updated_at") or ""),
                    "message_count": len(msgs) if isinstance(msgs, list) else 0,
                }
            )
        except (json.JSONDecodeError, OSError):
            continue
    return sorted(out, key=lambda s: str(s.get("updated_at", "")), reverse=True)


def delete_session(session_id: str) -> bool:
    """Delete a persisted session file. Returns True if deleted."""
    path = _session_path(session_id)
    if not path.is_file():
        return False
    path.unlink()
    return True
