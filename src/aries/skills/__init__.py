"""Modular pre-built AI skills for ARIES AI v0.3.0."""

from __future__ import annotations

import ipaddress
import json
import re
from dataclasses import dataclass
from typing import Any

import psutil

from aries.config import AriesConfig, hardware_telemetry
from aries.tools import read_screen_local

_IP_RE = re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b")
_HASH_RE = re.compile(r"\b(?:[a-fA-F0-9]{64}|[a-fA-F0-9]{40}|[a-fA-F0-9]{32})\b")
_EVENT_ID_RE = re.compile(r"\b(?:event[_\s-]*id[:=\s]*|id[:=\s]*)?(\d{4,5})\b", re.I)

_KNOWN_EVENTS: dict[str, tuple[str, str, str]] = {
    "4624": ("Successful Logon", "T1078", "LOW"),
    "4625": ("Failed Logon Attempt", "T1110", "HIGH"),
    "4688": ("New Process Created", "T1059", "MEDIUM"),
    "4697": ("Service Installed in System", "T1543.003", "HIGH"),
    "4720": ("User Account Created", "T1136", "HIGH"),
    "1102": ("Audit Log Cleared", "T1070.001", "CRITICAL"),
    "4104": ("PowerShell Script Block Logging", "T1059.001", "MEDIUM"),
}

_SENSITIVE_PORTS: dict[int, str] = {
    21: "FTP",
    22: "SSH",
    23: "Telnet",
    135: "RPC",
    139: "NetBIOS",
    445: "SMB",
    1433: "MSSQL",
    3306: "MySQL",
    3389: "RDP",
    5432: "PostgreSQL",
    5900: "VNC",
    6379: "Redis",
}

_PROTECTED_PROCS = {"system", "system idle process", "registry", "smss.exe", "csrss.exe", "wininit.exe", "services.exe", "lsass.exe"}


@dataclass(frozen=True, slots=True)
class SkillResult:
    """Structured output returned by an ARIES AI skill."""

    summary: str
    card_type: str
    payload: dict[str, Any]


def run_soc_threat_triage(raw_input: str) -> SkillResult:
    """Parse IPs, hashes, Windows Event/Sysmon IDs, or KQL snippets and generate triage output."""
    text = raw_input.strip()
    ips = sorted(set(_IP_RE.findall(text)))
    hashes = sorted(set(_HASH_RE.findall(text)))
    raw_events = _EVENT_ID_RE.findall(text)

    ip_findings: list[dict[str, str]] = []
    highest = "LOW"
    for ip in ips:
        try:
            addr = ipaddress.ip_address(ip)
            scope = "private/internal" if addr.is_private or addr.is_loopback else "external/public"
            sev = "LOW" if addr.is_private or addr.is_loopback else "MEDIUM"
            if sev == "MEDIUM" and highest == "LOW":
                highest = "MEDIUM"
            ip_findings.append({"indicator": ip, "scope": scope, "severity": sev})
        except ValueError:
            continue

    event_findings: list[dict[str, str]] = []
    for eid in sorted(set(raw_events)):
        if eid in _KNOWN_EVENTS:
            desc, mitre, sev = _KNOWN_EVENTS[eid]
            event_findings.append({"event_id": eid, "description": desc, "mitre": mitre, "severity": sev})
            if sev == "CRITICAL":
                highest = "CRITICAL"
            elif sev == "HIGH" and highest not in {"CRITICAL"}:
                highest = "HIGH"
            elif sev == "MEDIUM" and highest == "LOW":
                highest = "MEDIUM"

    has_kql = any(kw in text.lower() for kw in ("securityevent", "deviceprocessevents", "| where", "| summarize", "signinlogs"))
    if hashes and highest == "LOW":
        highest = "MEDIUM"

    escalation = (
        f"SOC L2 Triage [{highest}]: {len(ip_findings)} IP(s), {len(hashes)} hash(es), "
        f"{len(event_findings)} mapped Windows/Sysmon event(s)."
    )
    return SkillResult(
        summary=escalation,
        card_type="triage",
        payload={
            "severity": highest,
            "ips": ip_findings,
            "hashes": [{"hash": h, "algo": "SHA256" if len(h) == 64 else "SHA1" if len(h) == 40 else "MD5"} for h in hashes],
            "events": event_findings,
            "kql_detected": has_kql,
            "recommendation": "Escalate to containment & block external IOCs if unauthorized." if highest in {"HIGH", "CRITICAL"} else "Monitor and correlate in SIEM.",
        },
    )


def run_network_port_guardian(limit: int = 25) -> SkillResult:
    """Deep-inspect active listening ports, flag external 0.0.0.0/:: bindings, and map PIDs to exe paths."""
    rows: list[dict[str, Any]] = []
    seen: set[tuple[str, int, int | None]] = set()
    flagged_count = 0

    for conn in psutil.net_connections(kind="inet"):
        if conn.status != psutil.CONN_LISTEN or not conn.laddr:
            continue
        ip = conn.laddr.ip
        port = int(conn.laddr.port)
        key = (ip, port, conn.pid)
        if key in seen:
            continue
        seen.add(key)

        proc_name = "unknown"
        exe_path = ""
        parent_name = ""
        if conn.pid:
            try:
                proc = psutil.Process(conn.pid)
                proc_name = proc.name()
                exe_path = proc.exe() or ""
                parent = proc.parent()
                if parent:
                    parent_name = parent.name()
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                proc_name = "restricted"

        is_external = ip in {"0.0.0.0", "::", "*"}
        service = _SENSITIVE_PORTS.get(port, "")
        risk = "HIGH" if (is_external and service) else "WARN" if is_external else "OK"
        if risk != "OK":
            flagged_count += 1

        rows.append(
            {
                "port": port,
                "ip": ip,
                "pid": conn.pid or 0,
                "process": proc_name,
                "parent": parent_name,
                "exe": exe_path,
                "service": service,
                "risk": risk,
            }
        )
        if len(rows) >= limit:
            break

    rows.sort(key=lambda r: (0 if r["risk"] == "HIGH" else 1 if r["risk"] == "WARN" else 2, r["port"]))
    return SkillResult(
        summary=f"Port Guardian: {len(rows)} listening socket(s) inspected, {flagged_count} external/flagged binding(s).",
        card_type="ports",
        payload={"flagged": flagged_count, "rows": rows},
    )


def run_screen_context_vision(cfg: AriesConfig, question: str = "Analyze what is on my screen and summarize key context.") -> SkillResult:
    """Capture active screen locally and inspect via configured vision model."""
    analysis = read_screen_local(cfg, question)
    return SkillResult(
        summary=analysis,
        card_type="vision",
        payload={"model": cfg.vision_model, "question": question, "analysis": analysis},
    )


def run_system_health_optimizer(limit: int = 10) -> SkillResult:
    """Inspect CPU, RAM, and GPU VRAM telemetry and identify memory-heavy processes."""
    hw = hardware_telemetry()
    procs: list[dict[str, Any]] = []
    bounded = max(1, min(limit, 25))
    for p in psutil.process_iter(["pid", "name", "memory_info", "cpu_percent"]):
        try:
            info = p.info
            mem = info.get("memory_info")
            rss_mb = round(mem.rss / (1024 * 1024), 1) if mem else 0.0
            name = str(info.get("name") or "unknown")
            procs.append(
                {
                    "pid": int(info.get("pid") or 0),
                    "name": name,
                    "ram_mb": rss_mb,
                    "cpu_percent": round(float(info.get("cpu_percent") or 0.0), 1),
                    "safe_to_stop": name.lower() not in _PROTECTED_PROCS and int(info.get("pid") or 0) > 4,
                }
            )
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            continue

    procs.sort(key=lambda r: float(r["ram_mb"]), reverse=True)
    top = procs[:bounded]
    ram_pct = float(hw.get("ram_percent") or 0.0)
    gpu = hw.get("gpu")
    vram_pct = 0.0
    if isinstance(gpu, dict) and gpu.get("vram_total_gb"):
        vram_pct = round((float(gpu["vram_used_gb"]) / float(gpu["vram_total_gb"])) * 100, 1)

    alerts: list[str] = []
    if ram_pct >= 85:
        alerts.append(f"High RAM pressure ({ram_pct}%)")
    if vram_pct >= 88:
        alerts.append(f"High GPU VRAM pressure ({vram_pct}%)")

    summary = (
        f"System Health: CPU {hw.get('cpu_percent')}%, RAM {hw.get('ram_used_gb')}/{hw.get('ram_total_gb')}GB ({ram_pct}%)"
        + (f", VRAM {vram_pct}%" if vram_pct else "")
        + (f" — Alerts: {', '.join(alerts)}" if alerts else " — Healthy")
    )
    return SkillResult(
        summary=summary,
        card_type="processes",
        payload={"hardware": hw, "alerts": alerts, "rows": top},
    )


def terminate_process_safe(pid: int) -> str:
    """Safely terminate a non-protected user process by PID."""
    if pid <= 4:
        raise ValueError("Cannot terminate system PID")
    proc = psutil.Process(pid)
    name = proc.name()
    if name.lower() in _PROTECTED_PROCS:
        raise ValueError(f"Process '{name}' is protected")
    proc.terminate()
    return f"Terminated {name} (PID {pid})."


SKILL_METADATA: list[dict[str, str]] = [
    {
        "id": "soc_threat_triage",
        "name": "SOC & Threat Triage",
        "prompt": "Run SOC threat triage on: 4625 failed logon from 185.220.101.4",
        "description": "Parse IPs, hashes, Windows/Sysmon IDs, and KQL snippets with MITRE mapping.",
    },
    {
        "id": "network_port_guardian",
        "name": "Network & Port Guardian",
        "prompt": "Run Network & Port Guardian to inspect listening ports and external bindings.",
        "description": "Deep-inspect listening sockets, flag 0.0.0.0 bindings, and map PIDs to exe paths.",
    },
    {
        "id": "screen_context_vision",
        "name": "Active Screen Vision",
        "prompt": "What's on my screen?",
        "description": "Capture and analyze the active screen locally using the vision model.",
    },
    {
        "id": "system_health_optimizer",
        "name": "System Health & Optimizer",
        "prompt": "Run System Health & Process Optimizer to check CPU, RAM, VRAM, and heavy processes.",
        "description": "Monitor CPU, RAM, and GTX 1650 VRAM spikes with safe process cleanup.",
    },
    {
        "id": "automated_ntfy_alert",
        "name": "Automated ntfy Alerting",
        "prompt": "Send an ntfy alert titled 'SOC Alert' with message 'Suspicious activity detected'.",
        "description": "Trigger confirmation-gated formatted mobile push alerts via ntfy.",
    },
]


def skill_result_json(res: SkillResult) -> str:
    """Serialize SkillResult summary cleanly for LLM tool output."""
    return json.dumps({"summary": res.summary, "card_type": res.card_type, "payload": res.payload}, ensure_ascii=False)
