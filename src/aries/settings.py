"""Persistent runtime settings store for Aries (~/.aries/settings.json)."""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Literal

from aries.config import get_aries_home

RoutingMode = Literal["auto", "omniroute", "gemini", "ollama"]
PhysicsMode = Literal["gravity", "sand", "orbit"]


@dataclass(frozen=True, slots=True)
class AriesSettings:
    """User-configurable runtime preferences persisted to ~/.aries/settings.json."""

    routing_mode: RoutingMode = "auto"
    omniroute_model: str = "ultron-free"
    gemini_model: str = "gemini-2.5-flash"
    local_model: str = "qwen3.5:2b"
    vision_model: str = "qwen3.5:2b"
    home_city: str = "Hyderabad"
    voice_enabled: bool = True
    physics_mode: PhysicsMode = "gravity"
    ntfy_topic: str = ""


def _settings_path() -> Path:
    return get_aries_home() / "settings.json"


def load_settings() -> AriesSettings:
    """Load persisted Aries settings, falling back to defaults for missing/invalid fields."""
    path = _settings_path()
    if not path.is_file():
        return AriesSettings()
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            return AriesSettings()
    except (json.JSONDecodeError, OSError):
        return AriesSettings()

    routing = raw.get("routing_mode", "auto")
    if routing not in {"auto", "omniroute", "gemini", "ollama"}:
        routing = "auto"
    physics = raw.get("physics_mode", "gravity")
    if physics not in {"gravity", "sand", "orbit"}:
        physics = "gravity"

    return AriesSettings(
        routing_mode=routing,
        omniroute_model=str(raw.get("omniroute_model") or "ultron-free").strip(),
        gemini_model=str(raw.get("gemini_model") or "gemini-2.5-flash").strip(),
        local_model=str(raw.get("local_model") or "qwen3.5:2b").strip(),
        vision_model=str(raw.get("vision_model") or "qwen3.5:2b").strip(),
        home_city=str(raw.get("home_city") or "Hyderabad").strip(),
        voice_enabled=bool(raw.get("voice_enabled", True)),
        physics_mode=physics,
        ntfy_topic=str(raw.get("ntfy_topic") or "").strip(),
    )


def save_settings(updates: dict[str, object]) -> AriesSettings:
    """Merge and persist settings updates to ~/.aries/settings.json."""
    current = asdict(load_settings())
    for key in ("omniroute_model", "gemini_model", "local_model", "vision_model", "home_city", "ntfy_topic"):
        if key in updates and isinstance(updates[key], str):
            current[key] = updates[key].strip()
    if "voice_enabled" in updates and isinstance(updates["voice_enabled"], bool):
        current["voice_enabled"] = updates["voice_enabled"]
    if updates.get("routing_mode") in {"auto", "omniroute", "gemini", "ollama"}:
        current["routing_mode"] = updates["routing_mode"]
    if updates.get("physics_mode") in {"gravity", "sand", "orbit"}:
        current["physics_mode"] = updates["physics_mode"]

    _settings_path().write_text(json.dumps(current, indent=2, ensure_ascii=False), encoding="utf-8")
    return load_settings()
