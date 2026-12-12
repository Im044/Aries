"""Aries conversation brain: instant commands, tool loop, confirmation gates, and streaming."""

from __future__ import annotations

import json
import re
from collections.abc import Iterator
from datetime import datetime
from typing import Any

from aries.config import AriesConfig, hardware_telemetry
from aries.router import chat, chat_stream
from aries.safety import log_action, redact
from aries.tools import (
    TOOLS,
    get_weather,
    lock_pc,
    open_app,
    read_screen_local,
    send_ntfy,
    try_instant,
    web_search,
)

_YES = re.compile(r"^\s*(yes|yeah|yep|confirm|send|do it|go ahead|ok|okay)\b[\s.!]*$", re.I)
_NO = re.compile(r"^\s*(no|nope|cancel|stop|abort|don't)\b", re.I)

# Pending confirmation actions per conversation ID
_PENDING: dict[str, dict[str, Any]] = {}


def _system_prompt() -> str:
    return (
        "You are Aries, a concise, capable local-first voice AI assistant running on the user's Windows laptop. "
        "Keep spoken answers clear and direct. Use tools when live data or PC control is needed. "
        f"Local time: {datetime.now():%A %d %B %Y, %I:%M %p}."
    )


def _execute_tool(cfg: AriesConfig, conv_id: str, name: str, args: dict[str, Any]) -> tuple[str, str | None]:
    """Run a tool and return (redacted_tool_output, optional_direct_user_reply)."""
    try:
        if name == "get_weather":
            out = json.dumps(get_weather(str(args.get("location") or cfg.home_city)))
        elif name == "web_search":
            out = json.dumps(web_search(str(args.get("query", ""))))
        elif name == "system_stats":
            out = json.dumps(hardware_telemetry())
        elif name == "read_screen":
            direct = read_screen_local(cfg, str(args.get("question") or "What is on my screen?"))
            log_action(conv_id, name, args, "analyzed locally")
            return "Answered user locally from screen vision.", direct
        elif name == "open_app":
            out = open_app(str(args.get("name", "")))
        elif name == "send_ntfy_alert":
            title = str(args.get("title", "Aries Alert"))
            message = str(args.get("message", ""))
            _PENDING[conv_id] = {"kind": "ntfy", "title": title, "message": message}
            out = "Held for confirmation."
            return out, f"Ready to send ntfy alert '{title}': {message}. Say 'yes' to send or 'cancel' to discard."
        elif name == "lock_pc":
            _PENDING[conv_id] = {"kind": "lock"}
            return "Held for confirmation.", "Confirm locking your PC? Say 'yes' or 'cancel'."
        else:
            out = f"Unknown tool: {name}"
    except Exception as exc:
        out = f"Tool error: {exc}"

    safe = redact(out)
    log_action(conv_id, name, args, safe)
    return safe, None


def _handle_pending(cfg: AriesConfig, conv_id: str, last_user: str) -> str | None:
    pending = _PENDING.pop(conv_id, None)
    if pending is None:
        return None
    if _YES.match(last_user):
        if pending["kind"] == "ntfy":
            res = send_ntfy(cfg, pending["title"], pending["message"])
            log_action(conv_id, "approved:send_ntfy", pending, res)
            return res
        if pending["kind"] == "lock":
            res = lock_pc()
            log_action(conv_id, "approved:lock_pc", {}, res)
            return res
    if _NO.match(last_user):
        return "Cancelled."
    return None


def reply_stream(cfg: AriesConfig, conv_id: str, messages: list[dict[str, Any]]) -> Iterator[str]:
    """Answer a conversation turn, yielding text chunks."""
    last_user = next((str(m.get("content") or "") for m in reversed(messages) if m.get("role") == "user"), "")

    pending_res = _handle_pending(cfg, conv_id, last_user)
    if pending_res is not None:
        yield pending_res
        return

    instant = try_instant(cfg, last_user)
    if instant is not None:
        log_action(conv_id, "instant", {"said": last_user}, instant)
        yield instant
        return

    sanitized = [
        {**m, "content": redact(str(m.get("content") or ""))}
        for m in messages
    ]
    convo: list[dict[str, Any]] = [{"role": "system", "content": _system_prompt()}, *sanitized]

    for _ in range(6):
        gen = chat_stream(cfg, convo, tools=TOOLS)
        msg: dict[str, Any] = {}
        try:
            while True:
                delta = next(gen)
                if isinstance(delta, str) and delta:
                    yield delta
        except StopIteration as stop:
            msg = stop.value or {}

        calls = msg.get("tool_calls") or []
        if not calls:
            return

        convo.append({"role": "assistant", "content": msg.get("content") or "", "tool_calls": calls})
        for call in calls:
            fn = call.get("function", {})
            try:
                args = json.loads(fn.get("arguments") or "{}")
            except json.JSONDecodeError:
                args = {}
            tool_out, direct = _execute_tool(cfg, conv_id, fn.get("name", ""), args)
            if direct is not None:
                yield direct
                return
            convo.append({"role": "tool", "tool_call_id": call.get("id", ""), "content": tool_out})

    final = chat(cfg, convo)
    if final.get("content"):
        yield final["content"]


def reply(cfg: AriesConfig, conv_id: str, messages: list[dict[str, Any]]) -> tuple[str, bool]:
    """Non-streaming reply helper returning (text, confirmation_pending)."""
    text = "".join(reply_stream(cfg, conv_id, messages)).strip()
    return text, conv_id in _PENDING
