"""AI Bot & Plugin Manager for Aries (``brain.py`` and ``/v1/aries/plugins*``).

Supports four plugin kinds stored in ``get_aries_home() / "aries-plugins.json"``:
- ``openai_bot``: External OpenAI-compatible ``/chat/completions`` AI bot/agent.
- ``a2a_bot``: External A2A agent invoked via HTTP JSON-RPC ``/a2a/tasks``.
- ``webhook_bot``: HTTP JSON bot webhook receiving ``{"message", "context", "source"}``.
- ``mcp_server``: External MCP server (HTTP Streamable or Stdio JSON-RPC transport).

Secrets (``api_key`` / ``token``) are stored in ``get_aries_home() / "cloud-keys.env"``
under ``ARIES_PLUGIN_<SLUG>_KEY``, never returned by :func:`list_plugins`, and all
plugin outputs are scrubbed through :func:`aries.safety.redact`.
"""

from __future__ import annotations

import atexit
import copy
import hashlib
import itertools
import json
import logging
import os
import queue
import re
import subprocess
import threading
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx

from aries.config import get_aries_home
from aries.safety import redact

logger = logging.getLogger(__name__)

HIDDEN = "[hidden]"
_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{1,31}$")
_VALID_KINDS = frozenset({"openai_bot", "a2a_bot", "webhook_bot", "mcp_server"})
_BOT_KINDS = frozenset({"openai_bot", "a2a_bot", "webhook_bot"})
_SENSITIVE_HEADER_RE = re.compile(
    r"(authorization|auth|token|key|secret|password|cookie)", re.I
)
_MENTION_PREFIX_RE = re.compile(
    r"^\s*@([a-z0-9][a-z0-9_-]{1,31})(?:[\s:,-]+)(.+?)\s*$",
    re.I | re.S,
)
_MAX_TOOL_NAME_LEN = 64

_LOCK = threading.Lock()
_MCP_CACHE: dict[str, dict[str, Any]] = {}

BUILTIN_TEMPLATES: list[dict[str, Any]] = [
    {
        "id": "local-coder",
        "name": "Local Ollama Coder Bot",
        "kind": "openai_bot",
        "base_url": "http://127.0.0.1:11434/v1",
        "model": "qwen2.5-coder:3b",
        "system_prompt": (
            "You are an expert software engineer. Provide concise, accurate "
            "code, debugging steps, and technical explanations."
        ),
        "description": "Local coding assistant powered by Ollama (qwen2.5-coder:3b).",
        "enabled": False,
        "builtin_template": True,
    },
    {
        "id": "local-analyst",
        "name": "Local Reasoning Bot",
        "kind": "openai_bot",
        "base_url": "http://127.0.0.1:11434/v1",
        "model": "qwen3.5:2b",
        "system_prompt": (
            "You are a focused analytical assistant. Break down complex problems "
            "clearly and return actionable answers."
        ),
        "description": "Local private analyst powered by Ollama (qwen3.5:2b).",
        "enabled": False,
        "builtin_template": True,
    },
]


# ---------------------------------------------------------------------------
# Path, validation, and secret helpers
# ---------------------------------------------------------------------------


def _plugins_file() -> Path:
    return get_aries_home() / "aries-plugins.json"


def _keys_file() -> Path:
    return get_aries_home() / "cloud-keys.env"


def _validate_slug(plugin_id: Any) -> str:
    slug = str(plugin_id or "").strip()
    if not _SLUG_RE.fullmatch(slug):
        raise ValueError(
            f"Plugin 'id' must match ^[a-z0-9][a-z0-9_-]{{1,31}}$ (got {plugin_id!r})"
        )
    return slug


def _validate_http_url(raw_url: Any, field_name: str = "url") -> str:
    url = str(raw_url or "").strip()
    if not url or any(ch.isspace() for ch in url):
        raise ValueError(f"Plugin '{field_name}' must be a valid http/https URL")
    parsed = urlsplit(url)
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc:
        raise ValueError(
            f"Plugin '{field_name}' must use http or https scheme with a host"
        )
    return url


def _secret_env_name(slug: str) -> str:
    normalized = re.sub(r"[^A-Z0-9]+", "_", slug.upper()).strip("_")
    return f"ARIES_PLUGIN_{normalized}_KEY"


def _load_env_file() -> dict[str, str]:
    path = _keys_file()
    if not path.exists():
        return {}
    out: dict[str, str] = {}
    try:
        for raw in path.read_text(encoding="utf-8-sig").splitlines():
            line = raw.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                val = v.strip()
                if len(val) >= 2 and (
                    (val.startswith('"') and val.endswith('"'))
                    or (val.startswith("'") and val.endswith("'"))
                ):
                    val = val[1:-1]
                out[k.strip()] = val
    except OSError as exc:
        logger.warning("Failed reading %s: %s", path, exc)
    return out


def _save_env_secret(env_key: str, secret_value: str) -> None:
    if "\n" in secret_value or "\r" in secret_value:
        raise ValueError("Secret values must not contain newlines")
    path = _keys_file()
    path.parent.mkdir(parents=True, exist_ok=True)
    lines: list[str] = []
    if path.exists():
        lines = path.read_text(encoding="utf-8-sig").splitlines()

    new_lines: list[str] = []
    replaced = False
    for line in lines:
        stripped = line.strip()
        if stripped and not stripped.startswith("#") and "=" in stripped:
            k, _ = stripped.split("=", 1)
            if k.strip() == env_key:
                new_lines.append(f"{env_key}={secret_value}")
                replaced = True
                continue
        new_lines.append(line)
    if not replaced:
        new_lines.append(f"{env_key}={secret_value}")

    path.write_text("\n".join(new_lines) + "\n", encoding="utf-8")
    os.environ[env_key] = secret_value


def _delete_env_secret(env_key: str) -> None:
    os.environ.pop(env_key, None)
    path = _keys_file()
    if not path.exists():
        return
    try:
        lines = path.read_text(encoding="utf-8-sig").splitlines()
    except OSError:
        return
    kept: list[str] = []
    removed = False
    for line in lines:
        stripped = line.strip()
        if stripped and not stripped.startswith("#") and "=" in stripped:
            k, _ = stripped.split("=", 1)
            if k.strip() == env_key:
                removed = True
                continue
        kept.append(line)
    if removed:
        text = ("\n".join(kept) + "\n") if kept else ""
        path.write_text(text, encoding="utf-8")


def _resolve_secret(plugin: dict[str, Any]) -> str:
    slug = str(plugin.get("id") or "")
    candidates: list[str] = []
    for key_field in ("api_key_env", "token_env"):
        env_name = str(plugin.get(key_field) or "").strip()
        if env_name:
            candidates.append(env_name)
    if slug:
        candidates.append(_secret_env_name(slug))

    env_file: dict[str, str] | None = None
    for env_name in candidates:
        val = os.environ.get(env_name, "").strip()
        if val:
            return val
        if env_file is None:
            env_file = _load_env_file()
        val = env_file.get(env_name, "").strip()
        if val:
            return val

    for raw_field in ("api_key", "token"):
        raw = str(plugin.get(raw_field) or "").strip()
        if raw and raw != HIDDEN:
            return raw
    return ""


def _has_secret(plugin: dict[str, Any]) -> bool:
    if _resolve_secret(plugin):
        return True
    headers = plugin.get("headers")
    if isinstance(headers, dict):
        for k, v in headers.items():
            if _SENSITIVE_HEADER_RE.search(str(k)) and str(v or "").strip():
                return True
    return False


def _sanitize_plugin(plugin: dict[str, Any]) -> dict[str, Any]:
    out = copy.deepcopy(plugin)
    has_secret = _has_secret(out)
    out.pop("api_key", None)
    out.pop("token", None)
    if isinstance(out.get("headers"), dict):
        masked_headers: dict[str, str] = {}
        for k, v in out["headers"].items():
            if _SENSITIVE_HEADER_RE.search(str(k)) and str(v or "").strip():
                masked_headers[str(k)] = HIDDEN
            else:
                masked_headers[str(k)] = str(v)
        out["headers"] = masked_headers
    out["has_secret"] = has_secret
    return out


# ---------------------------------------------------------------------------
# Manifest storage (thread-safe)
# ---------------------------------------------------------------------------


def _read_manifest_unlocked() -> list[dict[str, Any]]:
    path = _plugins_file()
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        logger.warning("Failed to read plugins manifest %s: %s", path, exc)
        return []
    if not isinstance(data, list):
        logger.warning("Plugins manifest %s is not a list; ignoring", path)
        return []
    return [dict(item) for item in data if isinstance(item, dict)]


def _write_manifest_unlocked(plugins: list[dict[str, Any]]) -> None:
    path = _plugins_file()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(plugins, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )


def _find_plugin_unlocked(
    plugins: list[dict[str, Any]], plugin_id: str
) -> dict[str, Any] | None:
    for p in plugins:
        if p.get("id") == plugin_id:
            return p
    return None


def list_plugins() -> list[dict[str, Any]]:
    """Return all configured plugins with secrets masked (``has_secret``)."""
    with _LOCK:
        plugins = _read_manifest_unlocked()
    return [_sanitize_plugin(p) for p in plugins]


def get_plugin(plugin_id: str) -> dict[str, Any] | None:
    """Return a single sanitized plugin dict by id, or ``None``."""
    with _LOCK:
        found = _find_plugin_unlocked(_read_manifest_unlocked(), plugin_id)
    return _sanitize_plugin(found) if found is not None else None


def upsert_plugin(data: dict[str, Any]) -> dict[str, Any]:
    """Validate and create or update a plugin manifest entry.

    Raw ``api_key`` or ``token`` values are written to ``cloud-keys.env`` under
    ``ARIES_PLUGIN_<SLUG>_KEY`` (and ``os.environ``), never persisted to JSON.
    """
    if not isinstance(data, dict):
        raise ValueError("Plugin payload must be a JSON object")

    slug = _validate_slug(data.get("id"))
    kind = str(data.get("kind") or "").strip()
    if kind not in _VALID_KINDS:
        raise ValueError(
            f"Unsupported plugin kind {kind!r}; expected one of {sorted(_VALID_KINDS)}"
        )

    name = str(data.get("name") or slug).strip() or slug
    description = str(data.get("description") or "").strip()
    enabled = bool(data.get("enabled", True))

    with _LOCK:
        plugins = _read_manifest_unlocked()
        existing = _find_plugin_unlocked(plugins, slug) or {}

        record: dict[str, Any] = {
            "id": slug,
            "name": name,
            "kind": kind,
            "description": description,
            "enabled": enabled,
        }

        if kind == "openai_bot":
            base_url = _validate_http_url(data.get("base_url"), "base_url")
            model = str(data.get("model") or "").strip()
            if not model:
                raise ValueError("openai_bot requires a non-empty 'model'")
            record["base_url"] = base_url
            record["model"] = model
            if data.get("system_prompt") is not None:
                sys_prompt = str(data.get("system_prompt") or "").strip()
                if sys_prompt:
                    record["system_prompt"] = sys_prompt
            elif existing.get("system_prompt") and "system_prompt" not in data:
                record["system_prompt"] = str(existing["system_prompt"])
            env_name = str(
                data.get("api_key_env") or existing.get("api_key_env") or ""
            ).strip()
            if env_name:
                record["api_key_env"] = env_name

        elif kind == "a2a_bot":
            record["url"] = _validate_http_url(data.get("url"), "url")
            env_name = str(
                data.get("token_env") or existing.get("token_env") or ""
            ).strip()
            if env_name:
                record["token_env"] = env_name

        elif kind == "webhook_bot":
            record["url"] = _validate_http_url(data.get("url"), "url")
            raw_headers = data.get("headers")
            if raw_headers is not None:
                if not isinstance(raw_headers, dict):
                    raise ValueError("webhook_bot 'headers' must be an object")
                existing_headers = (
                    existing.get("headers")
                    if isinstance(existing.get("headers"), dict)
                    else {}
                )
                clean_headers: dict[str, str] = {}
                for k, v in raw_headers.items():
                    hk = str(k).strip()
                    hv = str(v)
                    if not hk or "\n" in hk or "\r" in hk or "\n" in hv or "\r" in hv:
                        raise ValueError("Invalid header name or value")
                    if hv == HIDDEN and hk in existing_headers:
                        hv = str(existing_headers[hk])
                    clean_headers[hk] = hv
                if clean_headers:
                    record["headers"] = clean_headers
            elif isinstance(existing.get("headers"), dict) and existing["headers"]:
                record["headers"] = dict(existing["headers"])

            env_name = str(
                data.get("token_env") or existing.get("token_env") or ""
            ).strip()
            if env_name:
                record["token_env"] = env_name

        elif kind == "mcp_server":
            raw_url = str(data.get("url") or "").strip()
            raw_cmd = str(data.get("command") or "").strip()
            if raw_url:
                record["url"] = _validate_http_url(raw_url, "url")
            elif raw_cmd:
                if "\n" in raw_cmd or "\r" in raw_cmd:
                    raise ValueError("Invalid MCP command")
                raw_args = data.get("args") or []
                if not isinstance(raw_args, list) or not all(
                    isinstance(a, str) for a in raw_args
                ):
                    raise ValueError("mcp_server 'args' must be a list of strings")
                record["command"] = raw_cmd
                record["args"] = list(raw_args)
            else:
                raise ValueError("mcp_server requires either 'url' or 'command'")

            env_name = str(
                data.get("token_env") or existing.get("token_env") or ""
            ).strip()
            if env_name:
                record["token_env"] = env_name
            for list_field in ("include_tools", "exclude_tools"):
                vals = data.get(list_field)
                if isinstance(vals, list):
                    cleaned = [str(x).strip() for x in vals if str(x).strip()]
                    if cleaned:
                        record[list_field] = cleaned

        if data.get("timeout") is not None:
            timeout = float(data["timeout"])
            if timeout <= 0:
                raise ValueError("Plugin 'timeout' must be positive")
            record["timeout"] = timeout
        elif existing.get("timeout") is not None:
            record["timeout"] = float(existing["timeout"])

        plugin_env_key = _secret_env_name(slug)
        raw_secret = data.get("api_key")
        if raw_secret is None or str(raw_secret).strip() in ("", HIDDEN):
            raw_secret = data.get("token")
        secret_str = str(raw_secret or "").strip()

        if secret_str and secret_str != HIDDEN:
            _save_env_secret(plugin_env_key, secret_str)
            if kind == "openai_bot":
                record["api_key_env"] = plugin_env_key
            elif kind in ("a2a_bot", "webhook_bot", "mcp_server"):
                record["token_env"] = plugin_env_key
        elif data.get("clear_secret"):
            _delete_env_secret(plugin_env_key)
            if record.get("api_key_env") == plugin_env_key:
                record.pop("api_key_env", None)
            if record.get("token_env") == plugin_env_key:
                record.pop("token_env", None)

        updated = [p for p in plugins if p.get("id") != slug]
        updated.append(record)
        _write_manifest_unlocked(updated)
        _invalidate_mcp_cache_unlocked(slug)

    return _sanitize_plugin(record)


def delete_plugin(plugin_id: str) -> bool:
    """Delete a plugin by id, closing its MCP cache and removing its secret."""
    slug = str(plugin_id or "").strip()
    if not slug:
        return False
    with _LOCK:
        plugins = _read_manifest_unlocked()
        kept = [p for p in plugins if p.get("id") != slug]
        if len(kept) == len(plugins):
            return False
        _write_manifest_unlocked(kept)
        _invalidate_mcp_cache_unlocked(slug)
        _delete_env_secret(_secret_env_name(slug))
    return True


# ---------------------------------------------------------------------------
# Lightweight MCP JSON-RPC Client (HTTP Streamable & Stdio)
# ---------------------------------------------------------------------------


class _HTTPMCPTransport:
    """Streamable HTTP JSON-RPC transport using httpx."""

    def __init__(self, url: str, token: str | None = None, timeout: float = 30.0) -> None:
        self._url = url
        self._token = token
        self._session_id: str | None = None
        self._timeout = timeout

    def _headers(self) -> dict[str, str]:
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        }
        if self._token:
            headers["Authorization"] = f"Bearer {self._token}"
        if self._session_id:
            headers["Mcp-Session-Id"] = self._session_id
        return headers

    def send(self, payload: dict[str, Any]) -> dict[str, Any]:
        resp = httpx.post(
            self._url,
            json=payload,
            headers=self._headers(),
            timeout=self._timeout,
        )
        resp.raise_for_status()
        sid = resp.headers.get("mcp-session-id")
        if sid:
            self._session_id = sid
        ct = resp.headers.get("content-type", "")
        text = resp.text
        if "text/event-stream" in ct or text.lstrip().startswith("event:"):
            last_data = ""
            for line in text.splitlines():
                if line.startswith("data:"):
                    last_data = line[5:].strip()
            if not last_data:
                raise RuntimeError("MCP SSE response contained no data payload")
            return json.loads(last_data)
        return resp.json()

    def notify(self, payload: dict[str, Any]) -> None:
        resp = httpx.post(
            self._url,
            json=payload,
            headers=self._headers(),
            timeout=self._timeout,
        )
        resp.raise_for_status()
        sid = resp.headers.get("mcp-session-id")
        if sid:
            self._session_id = sid

    def close(self) -> None:
        return None


class _StdioMCPTransport:
    """JSON-RPC over stdin/stdout subprocess transport."""

    _EOF = object()

    def __init__(self, command: list[str], timeout: float = 60.0) -> None:
        self._command = command
        self._timeout = timeout
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._queue: queue.Queue[Any] = queue.Queue(maxsize=512)
        self._proc = subprocess.Popen(
            command,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        self._reader = threading.Thread(target=self._read_stdout, daemon=True)
        self._reader.start()
        self._stderr = threading.Thread(target=self._drain_stderr, daemon=True)
        self._stderr.start()

    def _read_stdout(self) -> None:
        stdout = self._proc.stdout
        if stdout is None:
            return
        try:
            while not self._stop.is_set():
                line = stdout.readline()
                if not line:
                    break
                self._queue.put(line)
        finally:
            try:
                self._queue.put_nowait(self._EOF)
            except queue.Full:
                pass

    def _drain_stderr(self) -> None:
        if self._proc.stderr is None:
            return
        for line in self._proc.stderr:
            if self._stop.is_set():
                break
            if line.strip():
                logger.debug("[%s stderr] %s", self._command[0], line.strip())

    def send(self, payload: dict[str, Any]) -> dict[str, Any]:
        req_id = payload.get("id")
        with self._lock:
            if self._proc.stdin is None or self._proc.stdout is None:
                raise RuntimeError("MCP stdio process is not running")
            self._proc.stdin.write(json.dumps(payload) + "\n")
            self._proc.stdin.flush()
            deadline = time.monotonic() + self._timeout
            while True:
                rem = deadline - time.monotonic()
                if rem <= 0:
                    raise RuntimeError(f"Timed out waiting for MCP response id {req_id!r}")
                try:
                    item = self._queue.get(timeout=rem)
                except queue.Empty as exc:
                    raise RuntimeError(f"Timed out waiting for MCP response id {req_id!r}") from exc
                if item is self._EOF:
                    raise RuntimeError("MCP subprocess closed stdout")
                raw = str(item).strip()
                if not raw:
                    continue
                try:
                    parsed = json.loads(raw)
                except ValueError:
                    continue
                if isinstance(parsed, dict) and parsed.get("id") == req_id:
                    return parsed

    def notify(self, payload: dict[str, Any]) -> None:
        with self._lock:
            if self._proc.stdin is None:
                raise RuntimeError("MCP stdio process is not running")
            self._proc.stdin.write(json.dumps(payload) + "\n")
            self._proc.stdin.flush()

    def close(self) -> None:
        self._stop.set()
        try:
            self._proc.terminate()
            self._proc.wait(timeout=3)
        except Exception:
            try:
                self._proc.kill()
            except Exception:
                pass


class _MCPClient:
    def __init__(self, transport: _HTTPMCPTransport | _StdioMCPTransport) -> None:
        self._transport = transport
        self._ids = itertools.count(1)
        self._lock = threading.RLock()

    def _request(self, method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        with self._lock:
            payload = {
                "jsonrpc": "2.0",
                "id": next(self._ids),
                "method": method,
                "params": params or {},
            }
            resp = self._transport.send(payload)
        if resp.get("error"):
            err = resp["error"]
            raise RuntimeError(f"MCP error {err.get('code', -1)}: {err.get('message', err)}")
        return resp.get("result") or {}

    def initialize(self) -> None:
        self._request(
            "initialize",
            {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": {"name": "aries", "version": "0.1.0"},
            },
        )
        with self._lock:
            self._transport.notify(
                {"jsonrpc": "2.0", "method": "notifications/initialized", "params": {}}
            )

    def list_tools(self) -> list[dict[str, Any]]:
        result = self._request("tools/list")
        tools = result.get("tools") or []
        return [t for t in tools if isinstance(t, dict) and t.get("name")]

    def call_tool(self, name: str, arguments: dict[str, Any]) -> tuple[bool, str]:
        result = self._request("tools/call", {"name": name, "arguments": arguments})
        is_error = bool(result.get("isError", False))
        content = result.get("content")
        parts: list[str] = []
        if isinstance(content, list):
            for item in content:
                if isinstance(item, dict):
                    if item.get("text") is not None:
                        parts.append(str(item["text"]))
                    else:
                        parts.append(json.dumps(item, ensure_ascii=False))
                else:
                    parts.append(str(item))
        elif content is not None:
            parts.append(str(content))
        return (not is_error), "\n".join(parts).strip()

    def close(self) -> None:
        self._transport.close()


def _mcp_config_signature(plugin: dict[str, Any]) -> str:
    key_parts = {
        "url": plugin.get("url", ""),
        "command": plugin.get("command", ""),
        "args": plugin.get("args", []),
        "token_env": plugin.get("token_env", ""),
        "include_tools": plugin.get("include_tools", []),
        "exclude_tools": plugin.get("exclude_tools", []),
    }
    return json.dumps(key_parts, sort_keys=True)


def _close_mcp_entry(entry: dict[str, Any]) -> None:
    client = entry.get("client")
    if client is not None:
        try:
            client.close()
        except Exception:
            logger.debug("Failed closing MCP client", exc_info=True)


def _invalidate_mcp_cache_unlocked(plugin_id: str) -> None:
    entry = _MCP_CACHE.pop(plugin_id, None)
    if entry is not None:
        _close_mcp_entry(entry)


def _close_all_mcp_clients() -> None:
    with _LOCK:
        entries = list(_MCP_CACHE.values())
        _MCP_CACHE.clear()
    for entry in entries:
        _close_mcp_entry(entry)


atexit.register(_close_all_mcp_clients)


def _mcp_tool_name(slug: str, raw_name: str) -> str:
    sanitized = re.sub(r"[^a-zA-Z0-9_-]", "_", raw_name).strip("_") or "tool"
    prefix = f"mcp_{slug}__"
    candidate = f"{prefix}{sanitized}"
    if len(candidate) <= _MAX_TOOL_NAME_LEN:
        return candidate
    digest = hashlib.sha1(raw_name.encode("utf-8")).hexdigest()[:6]
    keep = _MAX_TOOL_NAME_LEN - len(prefix) - 1 - len(digest)
    truncated = sanitized[: max(1, keep)].rstrip("_")
    return f"{prefix}{truncated}_{digest}"


def _connect_mcp_client(plugin: dict[str, Any]) -> tuple[_MCPClient, list[dict[str, Any]]]:
    url = plugin.get("url")
    command = plugin.get("command")
    token = _resolve_secret(plugin) or None
    timeout = float(plugin.get("timeout") or 30.0)

    if url:
        transport: _HTTPMCPTransport | _StdioMCPTransport = _HTTPMCPTransport(
            str(url), token=token, timeout=timeout
        )
    elif command:
        args = [str(a) for a in (plugin.get("args") or [])]
        transport = _StdioMCPTransport([str(command), *args], timeout=timeout)
    else:
        raise ValueError(f"MCP plugin '{plugin.get('id')}' has no url or command")

    client = _MCPClient(transport)
    try:
        client.initialize()
        tools = client.list_tools()
    except Exception:
        client.close()
        raise

    include_tools = set(plugin.get("include_tools") or [])
    exclude_tools = set(plugin.get("exclude_tools") or [])
    if include_tools:
        tools = [t for t in tools if t["name"] in include_tools]
    if exclude_tools:
        tools = [t for t in tools if t["name"] not in exclude_tools]
    return client, tools


def _get_or_discover_mcp(
    plugin: dict[str, Any], *, force_refresh: bool = False
) -> dict[str, Any]:
    slug = str(plugin["id"])
    sig = _mcp_config_signature(plugin)

    with _LOCK:
        cached = _MCP_CACHE.get(slug)
        if not force_refresh and cached is not None and cached.get("sig") == sig:
            return cached
        if cached is not None:
            _invalidate_mcp_cache_unlocked(slug)

    client, raw_tools = _connect_mcp_client(plugin)
    by_exposed: dict[str, dict[str, Any]] = {}
    used_names: set[str] = set()
    exposed_list: list[tuple[str, dict[str, Any]]] = []
    for spec in raw_tools:
        exposed = _mcp_tool_name(slug, spec["name"])
        if exposed in used_names:
            digest = hashlib.sha1(
                f"{spec['name']}:{len(used_names)}".encode("utf-8")
            ).hexdigest()[:6]
            prefix = f"mcp_{slug}__"
            keep = _MAX_TOOL_NAME_LEN - len(prefix) - 1 - len(digest)
            trimmed = exposed[len(prefix) : len(prefix) + max(1, keep)]
            exposed = f"{prefix}{trimmed}_{digest}"
        used_names.add(exposed)
        by_exposed[exposed] = spec
        exposed_list.append((exposed, spec))

    entry: dict[str, Any] = {
        "sig": sig,
        "client": client,
        "specs": raw_tools,
        "exposed": exposed_list,
        "by_exposed": by_exposed,
    }
    with _LOCK:
        prev = _MCP_CACHE.get(slug)
        if prev is not None:
            _close_mcp_entry(prev)
        _MCP_CACHE[slug] = entry
    return entry


def _run_mcp_tool(
    plugin: dict[str, Any], exposed_name: str, args: dict[str, Any]
) -> str | None:
    slug = str(plugin["id"])
    try:
        entry = _get_or_discover_mcp(plugin)
    except Exception as exc:
        logger.warning("MCP server '%s' unreachable during tool call: %s", slug, exc)
        return f"MCP server '{slug}' is unreachable: {exc}"

    spec = entry["by_exposed"].get(exposed_name)
    if spec is None:
        return None

    try:
        ok, content = entry["client"].call_tool(spec["name"], args)
    except Exception as exc:
        # Retry once with a fresh connection if cached session dropped.
        try:
            entry = _get_or_discover_mcp(plugin, force_refresh=True)
            spec = entry["by_exposed"].get(exposed_name)
            if spec is None:
                return None
            ok, content = entry["client"].call_tool(spec["name"], args)
        except Exception as retry_exc:
            return f"MCP server '{slug}' tool '{exposed_name}' failed: {retry_exc or exc}"

    return content or (
        f"MCP tool '{spec['name']}' completed."
        if ok
        else f"MCP tool '{spec['name']}' failed."
    )


# ---------------------------------------------------------------------------
# Bot invocation backends
# ---------------------------------------------------------------------------


def _call_openai_bot(plugin: dict[str, Any], prompt: str, context: str = "") -> str:
    base_url = str(plugin["base_url"]).rstrip("/")
    endpoint = (
        base_url
        if base_url.endswith("/chat/completions")
        else f"{base_url}/chat/completions"
    )
    messages: list[dict[str, str]] = []
    system_prompt = str(plugin.get("system_prompt") or "").strip()
    if system_prompt:
        messages.append({"role": "system", "content": system_prompt})
    user_content = f"{prompt}\n\nContext:\n{context}" if context else prompt
    messages.append({"role": "user", "content": user_content})

    headers = {"Content-Type": "application/json"}
    secret = _resolve_secret(plugin)
    if secret:
        headers["Authorization"] = f"Bearer {secret}"

    timeout = float(plugin.get("timeout") or 60.0)
    resp = httpx.post(
        endpoint,
        json={"model": plugin["model"], "messages": messages, "stream": False},
        headers=headers,
        timeout=timeout,
    )
    resp.raise_for_status()
    data = resp.json()
    choices = data.get("choices") or []
    if not choices:
        raise RuntimeError("OpenAI-compatible bot returned no choices")
    msg = choices[0].get("message") or {}
    content = msg.get("content", "")
    if isinstance(content, list):
        content = "".join(p.get("text", "") for p in content if isinstance(p, dict))
    text = str(content or "").strip()
    return text or "(empty response)"


def _call_a2a_bot(plugin: dict[str, Any], prompt: str, context: str = "") -> str:
    base_url = str(plugin["url"]).rstrip("/")
    timeout = float(plugin.get("timeout") or 30.0)
    full_prompt = f"{prompt}\n\nContext:\n{context}" if context else prompt

    headers = {"Content-Type": "application/json"}
    secret = _resolve_secret(plugin)
    if secret:
        headers["Authorization"] = f"Bearer {secret}"

    payload = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tasks/send",
        "params": {
            "message": {
                "role": "user",
                "parts": [{"text": full_prompt}],
            }
        },
    }
    resp = httpx.post(
        f"{base_url}/a2a/tasks",
        json=payload,
        headers=headers,
        timeout=timeout,
    )
    resp.raise_for_status()
    data = resp.json()
    if data.get("error"):
        err = data["error"]
        raise RuntimeError(f"A2A error: {err.get('message', err)}")
    result = data.get("result") or {}
    output_text = str(result.get("output") or "").strip()
    if output_text:
        return output_text
    history = result.get("history") or []
    for item in reversed(history):
        if isinstance(item, dict) and item.get("text"):
            return str(item["text"]).strip()
    task_id = result.get("id", "")
    state = result.get("state", "unknown")
    return f"A2A task {task_id} finished with state '{state}'."


def _call_webhook_bot(plugin: dict[str, Any], prompt: str, context: str = "") -> str:
    headers: dict[str, str] = {"Content-Type": "application/json"}
    raw_headers = plugin.get("headers")
    if isinstance(raw_headers, dict):
        for k, v in raw_headers.items():
            headers[str(k)] = str(v)

    secret = _resolve_secret(plugin)
    if secret and not any(k.lower() == "authorization" for k in headers):
        headers["Authorization"] = f"Bearer {secret}"

    timeout = float(plugin.get("timeout") or 30.0)
    resp = httpx.post(
        str(plugin["url"]),
        json={"message": prompt, "context": context, "source": "aries"},
        headers=headers,
        timeout=timeout,
    )
    resp.raise_for_status()
    try:
        data = resp.json()
    except ValueError:
        return resp.text.strip() or "(empty response)"

    if isinstance(data, dict):
        for key in ("reply", "text", "response", "output", "message"):
            val = data.get(key)
            if val is not None and str(val).strip():
                return (
                    str(val).strip()
                    if isinstance(val, (str, int, float, bool))
                    else json.dumps(val, ensure_ascii=False)
                )
    return json.dumps(data, ensure_ascii=False)


def _invoke_bot_plugin(plugin: dict[str, Any], prompt: str, context: str = "") -> str:
    kind = plugin.get("kind")
    if kind == "openai_bot":
        return _call_openai_bot(plugin, prompt, context)
    if kind == "a2a_bot":
        return _call_a2a_bot(plugin, prompt, context)
    if kind == "webhook_bot":
        return _call_webhook_bot(plugin, prompt, context)
    raise ValueError(f"Plugin '{plugin.get('id')}' of kind '{kind}' is not a bot")


# ---------------------------------------------------------------------------
# Tool generation, execution, direct mentions, and testing
# ---------------------------------------------------------------------------


def plugin_tools() -> list[dict[str, Any]]:
    """Return OpenAI tool definitions for all enabled plugins."""
    with _LOCK:
        plugins = [p for p in _read_manifest_unlocked() if p.get("enabled", True)]

    tools: list[dict[str, Any]] = []
    seen_names: set[str] = set()

    for plugin in plugins:
        slug = str(plugin.get("id") or "").strip()
        kind = str(plugin.get("kind") or "").strip()
        name = str(plugin.get("name") or slug).strip()
        if not slug:
            continue

        if kind in _BOT_KINDS:
            tool_name = f"bot_{slug}"
            if tool_name in seen_names:
                continue
            seen_names.add(tool_name)
            desc = str(plugin.get("description") or kind).strip()
            tools.append(
                {
                    "type": "function",
                    "function": {
                        "name": tool_name,
                        "description": f"Ask the '{name}' AI bot plugin: {desc}",
                        "parameters": {
                            "type": "object",
                            "properties": {
                                "prompt": {"type": "string"},
                                "context": {"type": "string"},
                            },
                            "required": ["prompt"],
                        },
                    },
                }
            )
        elif kind == "mcp_server":
            try:
                entry = _get_or_discover_mcp(plugin)
            except Exception as exc:
                logger.warning("Skipping unreachable MCP plugin '%s': %s", slug, exc)
                continue
            for exposed_name, spec in entry["exposed"]:
                if exposed_name in seen_names:
                    continue
                seen_names.add(exposed_name)
                tools.append(
                    {
                        "type": "function",
                        "function": {
                            "name": exposed_name,
                            "description": spec.get("description")
                            or f"MCP tool '{spec['name']}' from '{name}'",
                            "parameters": spec.get("inputSchema")
                            or {"type": "object", "properties": {}},
                        },
                    }
                )

    return tools


def run_plugin_tool(
    name: str, args: dict[str, Any] | None = None, said: str = ""
) -> str | None:
    """Execute ``bot_<slug>`` or ``mcp_<slug>__<tool>``.

    Returns ``None`` if ``name`` does not correspond to an enabled plugin tool.
    All returned strings are passed through :func:`aries.safety.redact`.
    """
    call_args = args if isinstance(args, dict) else {}

    if name.startswith("bot_"):
        slug = name[len("bot_") :]
        with _LOCK:
            plugin = _find_plugin_unlocked(_read_manifest_unlocked(), slug)
        if not plugin or not plugin.get("enabled", True):
            return None
        if plugin.get("kind") not in _BOT_KINDS:
            return None

        prompt = str(call_args.get("prompt") or said or "").strip()
        context = str(call_args.get("context") or "").strip()
        if not prompt:
            return redact("No prompt provided for bot plugin.")
        try:
            reply_text = _invoke_bot_plugin(plugin, prompt, context)
            return redact(reply_text)
        except Exception as exc:
            logger.warning("Bot plugin '%s' failed: %s", slug, exc)
            return redact(f"Plugin '{slug}' failed: {exc}")

    if name.startswith("mcp_") and "__" in name[4:]:
        slug, _ = name[4:].split("__", 1)
        with _LOCK:
            plugin = _find_plugin_unlocked(_read_manifest_unlocked(), slug)
        if not plugin or not plugin.get("enabled", True):
            return None
        if plugin.get("kind") != "mcp_server":
            return None
        result = _run_mcp_tool(plugin, name, call_args)
        return redact(result) if result is not None else None

    return None


def try_direct_bot_mention(text: str) -> tuple[str, str] | None:
    """Handle explicit ``@<slug> <prompt>`` or ``ask <bot_name> to <prompt>``.

    Returns ``(bot_name, reply)`` when an enabled bot plugin matches, else ``None``.
    """
    raw = str(text or "").strip()
    if not raw:
        return None

    with _LOCK:
        bots = [
            p
            for p in _read_manifest_unlocked()
            if p.get("enabled", True) and p.get("kind") in _BOT_KINDS
        ]
    if not bots:
        return None

    by_slug = {str(p["id"]).lower(): p for p in bots}

    m = _MENTION_PREFIX_RE.match(raw)
    if m:
        slug = m.group(1).lower()
        prompt = m.group(2).strip()
        plugin = by_slug.get(slug)
        if plugin is not None and prompt:
            return _dispatch_direct_mention(plugin, prompt)

    for plugin in sorted(bots, key=lambda p: len(str(p.get("name", ""))), reverse=True):
        slug = str(plugin["id"])
        bot_name = str(plugin.get("name") or slug).strip()
        targets = [re.escape(bot_name)]
        if slug.lower() != bot_name.lower():
            targets.append(re.escape(slug))
        pat = re.compile(
            r"^\s*(?:(?:hey|ok|okay)\s+)?(?:aries[\s,]+)?(?:please\s+)?"
            rf"ask\s+(?:the\s+)?(?:{'|'.join(targets)})\s+(?:to|about|:)\s+(.+?)\s*$",
            re.I | re.S,
        )
        match = pat.match(raw)
        if match:
            prompt = match.group(1).strip()
            if prompt:
                return _dispatch_direct_mention(plugin, prompt)

    return None


def _dispatch_direct_mention(plugin: dict[str, Any], prompt: str) -> tuple[str, str]:
    bot_name = str(plugin.get("name") or plugin["id"])
    try:
        reply_text = _invoke_bot_plugin(plugin, prompt, context="")
        return bot_name, redact(reply_text)
    except Exception as exc:
        logger.warning("Direct bot mention '%s' failed: %s", plugin["id"], exc)
        return bot_name, redact(f"Sorry, '{bot_name}' failed to respond: {exc}")


def test_plugin(plugin_id: str) -> dict[str, Any]:
    """Test plugin reachability / MCP tool discovery or bot round-trip."""
    with _LOCK:
        plugin = _find_plugin_unlocked(_read_manifest_unlocked(), plugin_id)
    if plugin is None:
        return {
            "ok": False,
            "latency_ms": 0.0,
            "detail": f"Plugin '{plugin_id}' not found.",
        }

    t0 = time.monotonic()
    kind = plugin.get("kind")

    if kind == "mcp_server":
        try:
            entry = _get_or_discover_mcp(plugin, force_refresh=True)
            latency_ms = round((time.monotonic() - t0) * 1000, 1)
            discovered = [spec["name"] for spec in entry["specs"]]
            return {
                "ok": True,
                "latency_ms": latency_ms,
                "detail": f"Connected; discovered {len(discovered)} tool(s).",
                "discovered_tools": discovered,
            }
        except Exception as exc:
            latency_ms = round((time.monotonic() - t0) * 1000, 1)
            return {
                "ok": False,
                "latency_ms": latency_ms,
                "detail": redact(str(exc)),
                "discovered_tools": [],
            }

    try:
        reply_text = _invoke_bot_plugin(plugin, "Reply with OK", context="")
        latency_ms = round((time.monotonic() - t0) * 1000, 1)
        return {
            "ok": True,
            "latency_ms": latency_ms,
            "detail": redact(reply_text[:300]),
        }
    except Exception as exc:
        latency_ms = round((time.monotonic() - t0) * 1000, 1)
        return {
            "ok": False,
            "latency_ms": latency_ms,
            "detail": redact(str(exc)),
        }


__all__ = [
    "BUILTIN_TEMPLATES",
    "delete_plugin",
    "get_plugin",
    "list_plugins",
    "plugin_tools",
    "run_plugin_tool",
    "test_plugin",
    "try_direct_bot_mention",
    "upsert_plugin",
]
