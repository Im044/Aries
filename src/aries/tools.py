"""Local tools, instant Windows commands, local screen vision, and ntfy alerts."""

from __future__ import annotations

import base64
import ctypes
import io
import json
import os
import re
import subprocess
from datetime import datetime
from typing import Any

import httpx
import psutil

from aries.config import AriesConfig, hardware_telemetry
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
            "description": "Search the web for current facts, news, or documentation.",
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
            "name": "remember_fact",
            "description": "Save a persistent fact or user preference to Aries local memory.",
            "parameters": {
                "type": "object",
                "properties": {
                    "key": {"type": "string"},
                    "value": {"type": "string"},
                    "category": {"type": "string"},
                },
                "required": ["key", "value"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "recall_memory",
            "description": "Search or list persistent facts saved in Aries local memory.",
            "parameters": {
                "type": "object",
                "properties": {"query": {"type": "string"}},
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "network_ports_check",
            "description": "List active listening TCP/UDP network ports and owning PIDs on this machine.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "top_processes",
            "description": "List top local processes by memory/CPU usage for infrastructure or SOC triage.",
            "parameters": {
                "type": "object",
                "properties": {"limit": {"type": "integer"}},
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "soc_threat_triage",
            "description": "Parse suspicious IPs, hashes, Windows Event/Sysmon IDs, or KQL snippets and generate a structured SOC incident triage summary.",
            "parameters": {
                "type": "object",
                "properties": {"indicators": {"type": "string"}},
                "required": ["indicators"],
            },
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


def web_search(query: str, max_results: int = 5) -> list[dict[str, str]]:
    """Run a web search via DuckDuckGo (`ddgs`)."""
    from ddgs import DDGS

    with DDGS() as ddgs:
        hits = list(ddgs.text(query, max_results=max_results))
    return [
        {
            "title": str(h.get("title", "")),
            "href": str(h.get("href", "")),
            "body": str(h.get("body", ""))[:300],
        }
        for h in hits
    ]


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


def network_ports_check(limit: int = 20) -> list[dict[str, object]]:
    """Inspect active listening inet sockets for local infrastructure/SOC triage."""
    rows: list[dict[str, object]] = []
    seen: set[tuple[str, int, int | None]] = set()
    for conn in psutil.net_connections(kind="inet"):
        if conn.status != psutil.CONN_LISTEN or not conn.laddr:
            continue
        ip = conn.laddr.ip
        port = conn.laddr.port
        key = (ip, port, conn.pid)
        if key in seen:
            continue
        seen.add(key)
        proc_name = ""
        if conn.pid:
            try:
                proc_name = psutil.Process(conn.pid).name()
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                proc_name = "restricted"
        rows.append({"ip": ip, "port": port, "pid": conn.pid, "process": proc_name})
        if len(rows) >= limit:
            break
    return sorted(rows, key=lambda r: int(r["port"] or 0))


def top_processes(limit: int = 8) -> list[dict[str, object]]:
    """Return top processes sorted by RSS memory (MB)."""
    procs: list[dict[str, object]] = []
    bounded = max(1, min(limit, 20))
    for p in psutil.process_iter(["pid", "name", "memory_info", "cpu_percent"]):
        try:
            info = p.info
            mem = info.get("memory_info")
            rss_mb = round(mem.rss / (1024 * 1024), 1) if mem else 0.0
            procs.append(
                {
                    "pid": info.get("pid"),
                    "name": info.get("name") or "unknown",
                    "ram_mb": rss_mb,
                    "cpu_percent": info.get("cpu_percent") or 0.0,
                }
            )
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            continue
    procs.sort(key=lambda r: float(r["ram_mb"] or 0.0), reverse=True)
    return procs[:bounded]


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
