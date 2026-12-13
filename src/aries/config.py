"""Environment, paths, and laptop hardware configuration for Aries."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

import psutil


def get_aries_home() -> Path:
    """Return Aries runtime data directory (defaults to ~/.aries)."""
    override = os.environ.get("ARIES_HOME", "").strip()
    home = Path(override).expanduser() if override else Path.home() / ".aries"
    home.mkdir(parents=True, exist_ok=True)
    return home


def _parse_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for raw in path.read_text(encoding="utf-8-sig").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        val = val.strip().strip('"').strip("'")
        if val:
            values[key.strip()] = val
    return values


def load_env(project_root: Path | None = None) -> dict[str, str]:
    """Load configuration from ~/.aries/cloud-keys.env and project .env without overwriting active env vars."""
    merged: dict[str, str] = {}
    candidates = [get_aries_home() / "cloud-keys.env"]
    if project_root is not None:
        candidates.append(project_root / ".env")
    else:
        candidates.append(Path.cwd() / ".env")
    for candidate in candidates:
        for k, v in _parse_env_file(candidate).items():
            merged[k] = v
            os.environ.setdefault(k, v)
    return merged


@dataclass(frozen=True)
class AriesConfig:
    omniroute_url: str
    omniroute_model: str
    gemini_api_key: str
    gemini_model: str
    ollama_host: str
    local_model: str
    vision_model: str
    num_gpu: int
    num_ctx: int
    stt_model: str
    host: str
    port: int
    hud_port: int
    creator: str
    home_city: str
    ntfy_base_url: str
    ntfy_topic: str
    routing_mode: str = "auto"


def load_config(project_root: Path | None = None) -> AriesConfig:
    """Build immutable runtime configuration after loading env files and saved settings."""
    from aries.settings import load_settings

    load_env(project_root)
    saved = load_settings()
    return AriesConfig(
        omniroute_url=os.environ.get("OMNIROUTE_URL", "http://127.0.0.1:20128").rstrip("/"),
        omniroute_model=os.environ.get("OMNIROUTE_MODEL", saved.omniroute_model).strip(),
        gemini_api_key=(
            os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or ""
        ).strip(),
        gemini_model=os.environ.get("GEMINI_MODEL", saved.gemini_model).strip(),
        ollama_host=os.environ.get("OLLAMA_HOST", "http://127.0.0.1:11434").rstrip("/"),
        local_model=os.environ.get("ARIES_LOCAL_MODEL", saved.local_model).strip(),
        vision_model=os.environ.get("ARIES_VISION_MODEL", saved.vision_model).strip(),
        num_gpu=int(os.environ.get("ARIES_NUM_GPU", "999")),
        num_ctx=int(os.environ.get("ARIES_NUM_CTX", "8192")),
        stt_model=os.environ.get("ARIES_STT_MODEL", "base.en").strip(),
        host=os.environ.get("ARIES_HOST", "127.0.0.1").strip(),
        port=int(os.environ.get("ARIES_PORT", "8000")),
        hud_port=int(os.environ.get("ARIES_HUD_PORT", "5173")),
        creator=os.environ.get("ARIES_CREATOR", "Muhammed Muffasil").strip(),
        home_city=saved.home_city or os.environ.get("ARIES_HOME_CITY", "Hyderabad").strip(),
        ntfy_base_url=os.environ.get("NTFY_BASE_URL", "https://ntfy.sh").rstrip("/"),
        ntfy_topic=saved.ntfy_topic or os.environ.get("NTFY_TOPIC", "").strip(),
        routing_mode=saved.routing_mode,
    )


def hardware_telemetry() -> dict[str, object]:
    """Collect real-time CPU, RAM, and NVIDIA GPU metrics for Aries telemetry & tuning."""
    mem = psutil.virtual_memory()
    info: dict[str, object] = {
        "cpu_cores": psutil.cpu_count(logical=False) or 1,
        "cpu_threads": psutil.cpu_count(logical=True) or 1,
        "cpu_percent": psutil.cpu_percent(interval=0.1),
        "ram_total_gb": round(mem.total / (1024**3), 2),
        "ram_used_gb": round(mem.used / (1024**3), 2),
        "ram_percent": mem.percent,
        "gpu": None,
    }
    try:
        import pynvml

        pynvml.nvmlInit()
        handle = pynvml.nvmlDeviceGetHandleByIndex(0)
        name = pynvml.nvmlDeviceGetName(handle)
        if isinstance(name, bytes):
            name = name.decode("utf-8", "replace")
        mem_info = pynvml.nvmlDeviceGetMemoryInfo(handle)
        util = pynvml.nvmlDeviceGetUtilizationRates(handle)
        info["gpu"] = {
            "name": name,
            "vram_total_gb": round(mem_info.total / (1024**3), 2),
            "vram_used_gb": round(mem_info.used / (1024**3), 2),
            "utilization_percent": util.gpu,
        }
        pynvml.nvmlShutdown()
    except Exception:
        pass
    return info
