"""ARIES AI conversation brain: instant commands, skill loop, confirmation gates, memory, and streaming."""

from __future__ import annotations

import json
import re
from collections.abc import Iterator
from datetime import datetime
from typing import Any, Literal

from aries.config import AriesConfig, hardware_telemetry
from aries.memory import (
    format_memories_for_prompt,
    recall_memory,
    remember_fact,
    save_session,
)
from aries.router import chat, chat_stream
from aries.safety import log_action, redact
from aries.skills import (
    run_network_port_guardian,
    run_screen_context_vision,
    run_soc_threat_triage,
    run_system_health_optimizer,
    skill_result_json,
)
from aries.tools import (
    TOOLS,
    get_weather,
    lock_pc,
    open_app,
    send_ntfy,
    try_instant,
    web_search,
)

_YES = re.compile(r"^\s*(yes|yeah|yep|confirm|send|do it|go ahead|ok|okay)\b[\s.!]*$", re.I)
_NO = re.compile(r"^\s*(no|nope|cancel|stop|abort|don't)\b", re.I)

# Pending confirmation actions per conversation ID
_PENDING: dict[str, dict[str, Any]] = {}


def _system_prompt() -> str:
    base = (
        "You are ARIES AI, a concise, capable autonomous local-first AI Command Cockpit running on the user's Windows workstation. "
        "Keep spoken answers clear and direct. Use tools and pre-built skills when live data, SOC triage, memory, or PC control is needed. "
        f"Local time: {datetime.now():%A %d %B %Y, %I:%M %p}."
    )
    mem_block = format_memories_for_prompt()
    return f"{base}\n\n{mem_block}" if mem_block else base


def _execute_tool(
    cfg: AriesConfig,
    conv_id: str,
    name: str,
    args: dict[str, Any],
) -> tuple[str, str | None, dict[str, Any] | None, str | None, dict[str, Any] | None]:
    """Run a tool/skill and return (redacted_output, direct_reply, pending_info, card_type, card_payload)."""
    card_type: str | None = None
    card_payload: dict[str, Any] | None = None

    try:
        if name == "get_weather":
            out = json.dumps(get_weather(str(args.get("location") or cfg.home_city)))
        elif name == "web_search":
            out = json.dumps(web_search(str(args.get("query", ""))))
        elif name == "system_stats":
            hw = hardware_telemetry()
            out = json.dumps(hw)
            card_type = "kv"
            card_payload = hw
        elif name == "read_screen":
            res = run_screen_context_vision(cfg, str(args.get("question") or "What is on my screen?"))
            log_action(conv_id, name, args, "analyzed locally")
            return "Answered user locally from screen vision.", res.summary, None, res.card_type, res.payload
        elif name == "open_app":
            out = open_app(str(args.get("name", "")))
        elif name == "remember_fact":
            item = remember_fact(
                str(args.get("key", "")),
                str(args.get("value", "")),
                str(args.get("category") or "general"),
            )
            out = json.dumps({"saved": item.key, "value": item.value, "category": item.category})
        elif name == "recall_memory":
            out = json.dumps(recall_memory(str(args.get("query") or "")))
        elif name == "network_ports_check":
            res = run_network_port_guardian()
            out = skill_result_json(res)
            card_type = res.card_type
            card_payload = res.payload
        elif name == "top_processes":
            res = run_system_health_optimizer(int(args.get("limit") or 10))
            out = skill_result_json(res)
            card_type = res.card_type
            card_payload = res.payload
        elif name == "soc_threat_triage":
            res = run_soc_threat_triage(str(args.get("indicators") or ""))
            out = skill_result_json(res)
            card_type = res.card_type
            card_payload = res.payload
        elif name == "send_ntfy_alert":
            title = str(args.get("title", "ARIES AI Alert"))
            message = str(args.get("message", ""))
            pending_info = {"kind": "ntfy", "title": title, "message": message}
            _PENDING[conv_id] = pending_info
            prompt = f"Ready to send ntfy alert '{title}': {message}. Say 'yes' to send or 'cancel' to discard."
            return "Held for confirmation.", prompt, pending_info, None, None
        elif name == "lock_pc":
            pending_info = {"kind": "lock"}
            _PENDING[conv_id] = pending_info
            return "Held for confirmation.", "Confirm locking your PC? Say 'yes' or 'cancel'.", pending_info, None, None
        else:
            out = f"Unknown tool: {name}"
    except Exception as exc:
        out = f"Tool error: {exc}"

    safe = redact(out)
    log_action(conv_id, name, args, safe)
    return safe, None, None, card_type, card_payload


def confirm_pending(cfg: AriesConfig, conv_id: str, decision: Literal["approve", "deny"]) -> str:
    """Resolve a pending confirmation gate via HUD button or voice."""
    pending = _PENDING.pop(conv_id, None)
    if pending is None:
        return "No pending confirmation for this session."
    if decision == "deny":
        log_action(conv_id, f"denied:{pending.get('kind', 'unknown')}", pending, "Cancelled.")
        return "Cancelled."
    kind = pending.get("kind")
    if kind == "ntfy":
        res = send_ntfy(cfg, str(pending.get("title", "ARIES AI Alert")), str(pending.get("message", "")))
        log_action(conv_id, "approved:send_ntfy", pending, res)
        return res
    if kind == "lock":
        res = lock_pc()
        log_action(conv_id, "approved:lock_pc", {}, res)
        return res
    return "Unsupported pending action."


def _handle_pending(cfg: AriesConfig, conv_id: str, last_user: str) -> str | None:
    if conv_id not in _PENDING:
        return None
    if _YES.match(last_user):
        return confirm_pending(cfg, conv_id, "approve")
    if _NO.match(last_user):
        return confirm_pending(cfg, conv_id, "deny")
    _PENDING.pop(conv_id, None)
    return None


def _persist_turn(conv_id: str, messages: list[dict[str, Any]], assistant_text: str) -> None:
    if not assistant_text.strip():
        return
    history = [*messages, {"role": "assistant", "content": assistant_text}]
    save_session(conv_id, history)


def reply_events(cfg: AriesConfig, conv_id: str, messages: list[dict[str, Any]]) -> Iterator[dict[str, Any]]:
    """Stream structured events (tokens, tool_start/tool_end with card payloads, confirmation, done)."""
    last_user = next((str(m.get("content") or "") for m in reversed(messages) if m.get("role") == "user"), "")

    pending_res = _handle_pending(cfg, conv_id, last_user)
    if pending_res is not None:
        yield {"type": "token", "text": pending_res}
        _persist_turn(conv_id, messages, pending_res)
        yield {"type": "done", "text": pending_res, "confirmation_pending": False, "session_id": conv_id}
        return

    instant = try_instant(cfg, last_user)
    if instant is not None:
        log_action(conv_id, "instant", {"said": last_user}, instant)
        yield {"type": "token", "text": instant}
        _persist_turn(conv_id, messages, instant)
        yield {"type": "done", "text": instant, "confirmation_pending": False, "session_id": conv_id}
        return

    sanitized = [{**m, "content": redact(str(m.get("content") or ""))} for m in messages]
    convo: list[dict[str, Any]] = [{"role": "system", "content": _system_prompt()}, *sanitized]
    accumulated = ""

    for _ in range(6):
        gen = chat_stream(cfg, convo, tools=TOOLS)
        msg: dict[str, Any] = {}
        try:
            while True:
                delta = next(gen)
                if isinstance(delta, str) and delta:
                    accumulated += delta
                    yield {"type": "token", "text": delta}
        except StopIteration as stop:
            msg = stop.value or {}

        calls = msg.get("tool_calls") or []
        if not calls:
            _persist_turn(conv_id, messages, accumulated)
            yield {"type": "done", "text": accumulated, "confirmation_pending": conv_id in _PENDING, "session_id": conv_id}
            return

        convo.append({"role": "assistant", "content": msg.get("content") or "", "tool_calls": calls})
        for call in calls:
            fn = call.get("function", {})
            tool_name = str(fn.get("name", ""))
            try:
                args = json.loads(fn.get("arguments") or "{}")
            except json.JSONDecodeError:
                args = {}
            yield {"type": "tool_start", "name": tool_name, "args": {k: redact(str(v)) for k, v in args.items()}}
            tool_out, direct, pending_info, card_type, card_payload = _execute_tool(cfg, conv_id, tool_name, args)
            yield {
                "type": "tool_end",
                "name": tool_name,
                "summary": tool_out[:180],
                "card_type": card_type,
                "payload": card_payload,
            }
            if direct is not None:
                accumulated = direct
                if pending_info is not None:
                    yield {"type": "confirmation", "kind": pending_info["kind"], "prompt": direct}
                else:
                    yield {"type": "token", "text": direct}
                _persist_turn(conv_id, messages, accumulated)
                yield {
                    "type": "done",
                    "text": accumulated,
                    "confirmation_pending": conv_id in _PENDING,
                    "session_id": conv_id,
                }
                return
            convo.append({"role": "tool", "tool_call_id": call.get("id", ""), "content": tool_out})

    final = chat(cfg, convo)
    final_text = str(final.get("content") or "")
    if final_text:
        accumulated += final_text
        yield {"type": "token", "text": final_text}
    _persist_turn(conv_id, messages, accumulated)
    yield {"type": "done", "text": accumulated, "confirmation_pending": conv_id in _PENDING, "session_id": conv_id}


def reply_stream(cfg: AriesConfig, conv_id: str, messages: list[dict[str, Any]]) -> Iterator[str]:
    """Answer a conversation turn, yielding plain text chunks."""
    for event in reply_events(cfg, conv_id, messages):
        etype = event.get("type")
        if etype == "token":
            yield str(event.get("text") or "")
        elif etype == "confirmation":
            yield str(event.get("prompt") or "")


def reply(cfg: AriesConfig, conv_id: str, messages: list[dict[str, Any]]) -> tuple[str, bool]:
    """Non-streaming reply helper returning (text, confirmation_pending)."""
    text = "".join(reply_stream(cfg, conv_id, messages)).strip()
    return text, conv_id in _PENDING
