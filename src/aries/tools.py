"""Local tools, laptop diagnostics, instant Windows commands, local screen vision, and ntfy alerts."""

from __future__ import annotations

import base64
import ctypes
import io
import json
import os
import platform
import re
import shutil
import socket
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from concurrent.futures import TimeoutError as FuturesTimeout
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx

from aries.config import AriesConfig, get_aries_home, hardware_telemetry
from aries.router import analyze_screen_local

TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "get_weather",
            "description": "Get live current weather for a city.",
            "parameters": {
                "type": "object",
                "properties": {"location": {"type": "string"}},
                "required": ["location"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "web_search",
            "description": "Search the web for current facts, news, prices, or documentation.",
            "parameters": {
                "type": "object",
                "properties": {"query": {"type": "string"}},
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "system_stats",
            "description": "Get live CPU, RAM, and NVIDIA GPU telemetry for this laptop.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "scan_laptop",
            "description": (
                "Scan this laptop for OS/hardware specs, CPU/RAM/GPU/disk usage, battery status, "
                "top memory processes, startup apps, temp file bloat, recent Windows system errors, "
                "and Aries service health."
            ),
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_screen",
            "description": "Describe what is currently on the user's screen locally using Ollama vision.",
            "parameters": {
                "type": "object",
                "properties": {"question": {"type": "string"}},
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "open_app",
            "description": "Open a desktop application (notepad, calculator, terminal, explorer, edge, chrome, vscode).",
            "parameters": {
                "type": "object",
                "properties": {"name": {"type": "string"}},
                "required": ["name"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "send_ntfy_alert",
            "description": "Send a push alert to the user's phone via ntfy (requires confirmation).",
            "parameters": {
                "type": "object",
                "properties": {
                    "title": {"type": "string"},
                    "message": {"type": "string"},
                },
                "required": ["title", "message"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "lock_pc",
            "description": "Lock the Windows workstation (requires confirmation).",
            "parameters": {"type": "object", "properties": {}},
        },
    },
]

_APP_ALIASES: dict[str, list[str]] = {
    "notepad": ["notepad.exe"],
    "calculator": ["calc.exe"],
    "calc": ["calc.exe"],
    "terminal": ["wt.exe"],
    "cmd": ["cmd.exe"],
    "powershell": ["powershell.exe"],
    "explorer": ["explorer.exe"],
    "edge": ["msedge.exe"],
    "chrome": ["chrome.exe"],
    "vscode": ["code"],
}

_MEDIA_VK = {
    "mute": 0xAD,
    "volume_down": 0xAE,
    "volume_up": 0xAF,
    "next": 0xB0,
    "previous": 0xB1,
    "play_pause": 0xB3,
}

_SEARCH_ENGINES = ("yandex", "yahoo", "google", "bing", "auto")


def media_key(action: str) -> str:
    """Send a Windows media or volume virtual key press."""
    vk = _MEDIA_VK.get(action)
    if vk is None:
        return f"Unsupported media action: {action}"
    if os.name == "nt":
        user32 = ctypes.windll.user32
        user32.keybd_event(vk, 0, 0, 0)
        user32.keybd_event(vk, 0, 2, 0)
    return f"Executed media action: {action}."


def open_app(name: str) -> str:
    """Launch an allowlisted Windows application."""
    cmd = _APP_ALIASES.get(name.strip().lower())
    if not cmd:
        return f"Unknown or non-allowlisted app '{name}'."
    subprocess.Popen(cmd, shell=False)
    return f"Opened {name}."


def lock_pc() -> str:
    """Lock the Windows workstation."""
    if os.name == "nt":
        ctypes.windll.user32.LockWorkStation()
    return "Locked your PC."


def get_weather(location: str) -> dict[str, Any]:
    """Fetch current weather from Open-Meteo geocoding + forecast APIs."""
    geo = httpx.get(
        "https://geocoding-api.open-meteo.com/v1/search",
        params={"name": location, "count": 1},
        timeout=10.0,
    )
    geo.raise_for_status()
    results = geo.json().get("results") or []
    if not results:
        return {"error": f"Location '{location}' not found"}
    place = results[0]
    wx = httpx.get(
        "https://api.open-meteo.com/v1/forecast",
        params={
            "latitude": place["latitude"],
            "longitude": place["longitude"],
            "current": "temperature_2m,relative_humidity_2m,wind_speed_10m",
        },
        timeout=10.0,
    )
    wx.raise_for_status()
    cur = wx.json().get("current", {})
    return {
        "location": f"{place.get('name')}, {place.get('country', '')}".strip(", "),
        "temperature_c": cur.get("temperature_2m"),
        "humidity_pct": cur.get("relative_humidity_2m"),
        "wind_kmh": cur.get("wind_speed_10m"),
    }


def normalize_search_query(raw: str | dict[str, Any] | None) -> str:
    """Normalize query text from a string or tool arguments mapping."""
    if isinstance(raw, dict):
        val = raw.get("query") or raw.get("question") or raw.get("q") or raw.get("search") or ""
        return str(val).strip()[:200]
    return str(raw or "").strip()[:200]


def _format_search_hits(hits: Any) -> list[dict[str, str]]:
    return [
        {
            "title": str(h.get("title", "")),
            "href": str(h.get("href", "")),
            "body": str(h.get("body", ""))[:300],
        }
        for h in (hits or [])
        if isinstance(h, dict)
    ]


def web_search(query: str | dict[str, Any], max_results: int = 5) -> list[dict[str, str]]:
    """Run a web search via DuckDuckGo (`ddgs`) across free search backends."""
    from ddgs import DDGS

    clean_query = normalize_search_query(query)
    if not clean_query:
        return []

    def _run_backend(be: str) -> list[dict[str, Any]]:
        with DDGS() as ddgs:
            try:
                return list(ddgs.text(clean_query, max_results=max_results, backend=be))
            except TypeError:
                return list(ddgs.text(clean_query, max_results=max_results))

    pool = ThreadPoolExecutor(max_workers=len(_SEARCH_ENGINES))
    jobs = [pool.submit(_run_backend, be) for be in _SEARCH_ENGINES]
    try:
        for job in as_completed(jobs, timeout=12):
            try:
                hits = job.result()
            except Exception:
                continue
            if hits:
                return _format_search_hits(hits)
    except FuturesTimeout:
        pass
    finally:
        pool.shutdown(wait=False, cancel_futures=True)
    return []


def _dir_size(path: Path, older_than: float) -> tuple[int, int]:
    size = count = 0
    for root, _dirs, files in os.walk(path):
        for f in files:
            try:
                st = os.stat(os.path.join(root, f))
                if st.st_mtime < older_than:
                    size += st.st_size
                    count += 1
            except OSError:
                pass
    return size, count


def _temp_dirs() -> list[Path]:
    dirs = [Path(os.environ.get("TEMP", "")), Path(r"C:\Windows\Temp")]
    return [d for d in dict.fromkeys(dirs) if str(d) and d.exists()]


_RUN_KEYS = [
    ("HKCU", r"Software\Microsoft\Windows\CurrentVersion\Run"),
    ("HKLM", r"Software\Microsoft\Windows\CurrentVersion\Run"),
]
_APPROVED = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"


def _startup_entries() -> list[dict[str, Any]]:
    if os.name != "nt":
        return []
    import winreg

    out: list[dict[str, Any]] = []
    for hive_name, key in _RUN_KEYS:
        hive = (
            winreg.HKEY_CURRENT_USER
            if hive_name == "HKCU"
            else winreg.HKEY_LOCAL_MACHINE
        )
        try:
            with winreg.OpenKey(hive, key) as k:
                i = 0
                while True:
                    try:
                        name, _cmd, _ = winreg.EnumValue(k, i)
                    except OSError:
                        break
                    i += 1
                    enabled = True
                    try:
                        with winreg.OpenKey(hive, _APPROVED) as a:
                            enabled = winreg.QueryValueEx(a, name)[0][0] != 3
                    except OSError:
                        pass
                    out.append({"name": name, "enabled": enabled, "scope": hive_name})
        except OSError:
            pass
    return out


def _port_up(port: int) -> bool:
    for host in ("127.0.0.1", "localhost"):
        try:
            socket.create_connection((host, port), 0.3).close()
            return True
        except OSError:
            pass
    return False


def _recent_windows_errors(limit: int = 5) -> list[dict[str, str]]:
    if os.name != "nt":
        return []
    try:
        proc = subprocess.run(
            [
                "wevtutil",
                "qe",
                "System",
                "/q:*[System[Level=2]]",
                f"/c:{limit}",
                "/rd:true",
                "/f:text",
            ],
            capture_output=True,
            text=True,
            timeout=4,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if proc.returncode != 0 or not proc.stdout.strip():
            return []
    except (OSError, subprocess.TimeoutExpired):
        return []

    events: list[dict[str, str]] = []
    cur: dict[str, str] = {}
    in_desc = False
    desc_lines: list[str] = []

    def _flush() -> None:
        if cur:
            if desc_lines:
                cur["message"] = " ".join(desc_lines).strip()[:200]
            events.append(cur.copy())

    for raw in proc.stdout.splitlines():
        line = raw.strip()
        if line.startswith("Event["):
            _flush()
            cur = {}
            in_desc = False
            desc_lines = []
            continue
        if in_desc:
            if line:
                desc_lines.append(line)
            continue
        if line.startswith("Source:"):
            cur["source"] = line.split(":", 1)[1].strip()
        elif line.startswith("Date:"):
            cur["date"] = line.split(":", 1)[1].strip()
        elif line.startswith("Event ID:"):
            cur["event_id"] = line.split(":", 1)[1].strip()
        elif line.startswith("Description:"):
            in_desc = True
            tail = line.split(":", 1)[1].strip()
            if tail:
                desc_lines.append(tail)
    _flush()
    return events[:limit]


def _cloud_key_status() -> dict[str, bool]:
    env_vals = dict(os.environ)
    try:
        env_file = get_aries_home() / "cloud-keys.env"
        if env_file.exists():
            for raw in env_file.read_text(encoding="utf-8-sig").splitlines():
                line = raw.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    val = v.strip().strip("\"'")
                    if val and not env_vals.get(k.strip()):
                        env_vals[k.strip()] = val
    except OSError:
        pass
    return {
        "groq": bool(env_vals.get("GROQ_API_KEY", "").strip()),
        "gemini": bool(
            env_vals.get("GEMINI_API_KEY", "").strip()
            or env_vals.get("GOOGLE_API_KEY", "").strip()
        ),
        "cerebras": bool(env_vals.get("CEREBRAS_API_KEY", "").strip()),
        "openrouter": bool(env_vals.get("OPENROUTER_API_KEY", "").strip()),
        "nvidia": bool(env_vals.get("NVIDIA_API_KEY", "").strip()),
        "mistral": bool(env_vals.get("MISTRAL_API_KEY", "").strip()),
        "custom": bool(env_vals.get("ARIES_CUSTOM_API_KEY", "").strip()),
    }


def scan_laptop() -> dict[str, Any]:
    """Run comprehensive local laptop diagnostics without leaking secrets."""
    import psutil

    drive = "C:\\" if Path("C:\\").exists() else Path.home().anchor or "/"
    disk = shutil.disk_usage(drive)
    hw = hardware_telemetry()
    mem = psutil.virtual_memory()
    bat = None
    try:
        raw_bat = psutil.sensors_battery()
        if raw_bat is not None:
            bat = {
                "percent": round(raw_bat.percent, 1),
                "plugged_in": bool(raw_bat.power_plugged),
                "secs_left": (
                    raw_bat.secsleft if raw_bat.secsleft not in (-1, -2) else None
                ),
            }
    except (NotImplementedError, OSError, AttributeError):
        bat = None

    heavy: dict[str, float] = {}
    for p in psutil.process_iter(["name", "memory_info"]):
        try:
            n = (p.info["name"] or "?").removesuffix(".exe")
            heavy[n] = heavy.get(n, 0.0) + p.info["memory_info"].rss / 2**20
        except (psutil.Error, AttributeError):
            pass
    top5 = sorted(heavy.items(), key=lambda kv: -kv[1])[:5]

    startup = _startup_entries()
    cutoff = time.time() - 86400
    temp_bytes = temp_count = 0
    for d in _temp_dirs():
        s, c = _dir_size(d, cutoff)
        temp_bytes += s
        temp_count += c

    return {
        "os": {
            "system": platform.system(),
            "release": platform.release(),
            "version": platform.version(),
            "machine": platform.machine(),
        },
        "cpu": {
            "cores_physical": hw.get("cpu_cores"),
            "cores_logical": hw.get("cpu_threads"),
            "usage_pct": hw.get("cpu_percent"),
        },
        "ram": {
            "total_gb": round(mem.total / 2**30, 1),
            "used_gb": round(mem.used / 2**30, 1),
            "free_gb": round(mem.available / 2**30, 1),
            "used_pct": mem.percent,
        },
        "gpu": hw.get("gpu"),
        "disk_c": {
            "total_gb": round(disk.total / 2**30, 1),
            "free_gb": round(disk.free / 2**30, 1),
            "used_pct": round(disk.used / disk.total * 100, 1) if disk.total else 0.0,
        },
        "battery": bat,
        "top_memory_processes": [{"app": n, "ram_mb": round(m)} for n, m in top5],
        "startup_apps": {
            "total": len(startup),
            "enabled": sum(1 for e in startup if e["enabled"]),
            "disabled": sum(1 for e in startup if not e["enabled"]),
        },
        "temp_bloat": {
            "old_files_count": temp_count,
            "old_files_mb": round(temp_bytes / 2**20, 1),
        },
        "recent_system_errors": _recent_windows_errors(5),
        "aries_health": {
            "ports": {
                "aries_api_8000": _port_up(8000),
                "omniroute_20128": _port_up(20128),
                "ollama_11434": _port_up(11434),
            },
            "cloud_keys_configured": _cloud_key_status(),
        },
    }


def read_screen_local(cfg: AriesConfig, question: str = "What is on my screen?") -> str:
    """Capture the primary screen in memory and inspect locally with Ollama vision."""
    from PIL import ImageGrab

    img = ImageGrab.grab()
    img.thumbnail((1280, 720))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return analyze_screen_local(cfg, b64, question)


def send_ntfy(cfg: AriesConfig, title: str, message: str) -> str:
    """Send a push notification to the configured ntfy topic."""
    if not cfg.ntfy_topic:
        raise RuntimeError("NTFY_TOPIC is not configured in .env or ~/.aries/cloud-keys.env")
    url = f"{cfg.ntfy_base_url}/{cfg.ntfy_topic}"
    r = httpx.post(
        url,
        content=message.encode("utf-8"),
        headers={"Title": title, "Tags": "robot"},
        timeout=15.0,
    )
    r.raise_for_status()
    return f"Sent ntfy alert (HTTP {r.status_code})."


_FILLER = re.compile(
    r"^\W*((hey|ok|okay)\s+)?(aries\W+)?(please\s+|can you\s+|could you\s+)?|\W*(please|aries|sir)?\W*$",
    re.I,
)

_INSTANT_RULES: list[tuple[re.Pattern[str], Any]] = [
    (
        re.compile(r"(what('?s| is) the |what )?time( is it)?( now)?", re.I),
        lambda _m, _cfg: f"It's {datetime.now():%I:%M %p}.".replace(" 0", " "),
    ),
    (
        re.compile(r"(what('?s| is) (the )?|what )(date|day)( is it| today)?|today'?s date", re.I),
        lambda _m, _cfg: f"Today is {datetime.now():%A, %d %B %Y}.",
    ),
    (
        re.compile(r"(turn )?(the )?volume up|(increase|raise) (the )?volume", re.I),
        lambda _m, _cfg: media_key("volume_up"),
    ),
    (
        re.compile(r"(turn )?(the )?volume down|(decrease|lower|reduce) (the )?volume", re.I),
        lambda _m, _cfg: media_key("volume_down"),
    ),
    (
        re.compile(r"(un)?mute( the)?( sound| audio| volume)?", re.I),
        lambda _m, _cfg: media_key("mute"),
    ),
    (
        re.compile(r"(pause|play|resume)( the)?( music| song| video| media)?", re.I),
        lambda _m, _cfg: media_key("play_pause"),
    ),
    (
        re.compile(r"(next|skip)( the)?( song| track| video)?", re.I),
        lambda _m, _cfg: media_key("next"),
    ),
    (
        re.compile(r"(previous|last)( song| track| video)", re.I),
        lambda _m, _cfg: media_key("previous"),
    ),
    (
        re.compile(r"(system|laptop|gpu|hardware) (stats|status|telemetry)", re.I),
        lambda _m, _cfg: json.dumps(hardware_telemetry()),
    ),
]


def try_instant(cfg: AriesConfig, said: str) -> str | None:
    """Execute instant local commands without incurring any model call."""
    cleaned = _FILLER.sub("", said.strip())
    for pat, handler in _INSTANT_RULES:
        m = pat.fullmatch(cleaned)
        if m:
            return handler(m, cfg)
    return None
