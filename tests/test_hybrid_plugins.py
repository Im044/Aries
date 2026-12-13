"""Tests for Aries Hybrid Brain router, AI Bot & MCP Plugins, scan_laptop, brain prefetch, and server endpoints."""

from __future__ import annotations

import json
import os
import sqlite3
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from aries import brain, hybrid, plugins, tools
from aries.config import AriesConfig
from aries.server import create_app


def _test_cfg() -> AriesConfig:
    return AriesConfig(
        omniroute_url="http://127.0.0.1:20128",
        omniroute_model="ultron-free",
        gemini_api_key="",
        gemini_model="gemini-2.5-flash",
        ollama_host="http://127.0.0.1:11434",
        local_model="qwen3.5:2b",
        vision_model="qwen3.5:2b",
        num_gpu=999,
        num_ctx=8192,
        stt_model="base.en",
        host="127.0.0.1",
        port=8000,
        hud_port=5173,
        creator="Muhammed Muffasil",
        home_city="Hyderabad",
        ntfy_base_url="https://ntfy.sh",
        ntfy_topic="test-topic",
    )


@pytest.fixture(autouse=True)
def _isolated_aries_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("ARIES_HOME", str(tmp_path))
    monkeypatch.setattr(hybrid, "get_aries_home", lambda: tmp_path)
    monkeypatch.setattr(plugins, "get_aries_home", lambda: tmp_path)
    monkeypatch.setattr(tools, "get_aries_home", lambda: tmp_path)
    monkeypatch.setattr(hybrid, "_omniroute_sqlite_paths", lambda: [])
    for k in (
        "GROQ_API_KEY",
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "CEREBRAS_API_KEY",
        "OPENROUTER_API_KEY",
        "NVIDIA_API_KEY",
        "MISTRAL_API_KEY",
        "ARIES_CUSTOM_API_KEY",
        "ARIES_BOT_TOKEN",
    ):
        monkeypatch.delenv(k, raising=False)
    for k in list(os.environ):
        if k.startswith("ARIES_PLUGIN_"):
            monkeypatch.delenv(k, raising=False)
    hybrid._COOLDOWN.clear()
    hybrid._LAST_LATENCY_MS.clear()
    hybrid._LAST_ERROR.clear()
    hybrid._LAST_SERVED = None
    plugins._MCP_CACHE.clear()
    brain._PENDING.clear()
    yield
    plugins._MCP_CACHE.clear()
    brain._PENDING.clear()


def test_is_private_query() -> None:
    assert hybrid.is_private_query("check my email inbox")
    assert hybrid.is_private_query("scan my laptop for errors")
    assert hybrid.is_private_query("what is on my screen right now")
    assert hybrid.is_private_query("remember my wifi password")
    assert not hybrid.is_private_query("What is the capital of France?")
    assert not hybrid.is_private_query("Latest world news headlines today")


def test_update_hybrid_config_preserves_env_and_hides_secrets(tmp_path: Path) -> None:
    env_file = tmp_path / "cloud-keys.env"
    env_file.write_text(
        "# Keep comments\nNTFY_TOPIC=aries-alerts\nGROQ_API_KEY=old-key\n",
        encoding="utf-8",
    )

    status = hybrid.update_hybrid_config(
        {
            "mode": "cloud_first",
            "local_model": "qwen3.5:4b",
            "privacy_local": True,
            "zero_key_cloud": False,
            "custom_base_url": "https://api.example.com/v1",
            "custom_model": "free-model",
            "api_keys": {"groq": "gsk-secret-12345678", "gemini": "AIza-test-secret-key-99999999"},
        }
    )

    assert status["mode"] == "cloud_first"
    assert status["local_model"] == "qwen3.5:4b"
    assert status["zero_key_cloud"] is False
    assert os.environ["GROQ_API_KEY"] == "gsk-secret-12345678"

    raw_env = env_file.read_text(encoding="utf-8")
    assert "# Keep comments" in raw_env
    assert "NTFY_TOPIC=aries-alerts" in raw_env
    assert "GROQ_API_KEY=gsk-secret-12345678" in raw_env

    status_json = json.dumps(status)
    assert "gsk-secret-12345678" not in status_json
    assert "AIza-test-secret-key-99999999" not in status_json

    groq_entry = next(p for p in status["providers"] if p["id"] == "groq")
    assert groq_entry["configured"] is True

    cleared = hybrid.update_hybrid_config({"api_keys": {"groq": ""}})
    assert "GROQ_API_KEY" not in os.environ
    assert "GROQ_API_KEY=" not in env_file.read_text(encoding="utf-8")
    groq_cleared = next(p for p in cleared["providers"] if p["id"] == "groq")
    assert groq_cleared["configured"] is False


def test_omniroute_has_cloud_sqlite(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    db_file = tmp_path / "storage.sqlite"
    conn = sqlite3.connect(db_file)
    conn.execute(
        "CREATE TABLE provider_connections "
        "(id TEXT PRIMARY KEY, provider TEXT NOT NULL, is_active INTEGER DEFAULT 1)"
    )
    conn.execute("INSERT INTO provider_connections VALUES ('1', 'ollama-local', 1)")
    conn.commit()
    conn.close()

    monkeypatch.setattr(hybrid, "_omniroute_sqlite_paths", lambda: [db_file])
    monkeypatch.setattr(hybrid, "_tcp_open", lambda *a, **kw: False)
    assert hybrid.omniroute_has_cloud() is False

    conn = sqlite3.connect(db_file)
    conn.execute("INSERT INTO provider_connections VALUES ('2', 'groq', 1)")
    conn.commit()
    conn.close()
    assert hybrid.omniroute_has_cloud() is True


def test_private_query_skips_pollinations_and_runs_ollama(monkeypatch: pytest.MonkeyPatch) -> None:
    called_urls: list[str] = []

    def fake_post(url, json=None, headers=None, timeout=None):
        called_urls.append(url)
        return httpx.Response(
            200,
            json={
                "message": {
                    "role": "assistant",
                    "content": "<think>secret</think>Local answer.",
                    "tool_calls": [
                        {"function": {"name": "scan_laptop", "arguments": {"verbose": True}}}
                    ],
                }
            },
            request=httpx.Request("POST", url),
        )

    monkeypatch.setattr(hybrid.httpx, "post", fake_post)
    monkeypatch.setattr(hybrid, "omniroute_has_cloud", lambda: False)

    msg, label = hybrid.chat_complete(
        [{"role": "user", "content": "scan my laptop"}],
        tools=[{"type": "function", "function": {"name": "scan_laptop"}}],
        is_private=True,
    )

    assert len(called_urls) == 1
    assert called_urls[0].endswith("/api/chat")
    assert label.startswith("ollama:")
    assert msg["content"] == "Local answer."
    assert msg["tool_calls"][0]["function"]["name"] == "scan_laptop"
    assert msg["tool_calls"][0]["function"]["arguments"] == '{"verbose": true}'


def test_cooldown_and_pollinations_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GROQ_API_KEY", "gsk-test-key")
    monkeypatch.setattr(hybrid, "omniroute_has_cloud", lambda: False)
    calls: list[str] = []

    def fake_post(url, json=None, headers=None, timeout=None):
        calls.append(url)
        if "groq.com" in url:
            return httpx.Response(429, json={"error": "rate limited"}, request=httpx.Request("POST", url))
        if "pollinations.ai" in url:
            return httpx.Response(
                200,
                json={"choices": [{"message": {"role": "assistant", "content": "Pollinations OK"}}]},
                request=httpx.Request("POST", url),
            )
        raise AssertionError(f"Unexpected URL {url}")

    monkeypatch.setattr(hybrid.httpx, "post", fake_post)

    msg, label = hybrid.chat_complete([{"role": "user", "content": "Tell me a fun fact"}])
    assert msg["content"] == "Pollinations OK"
    assert label == "pollinations:openai"
    assert "groq" in hybrid._COOLDOWN

    calls.clear()
    msg2, _ = hybrid.chat_complete([{"role": "user", "content": "Another fun fact"}])
    assert msg2["content"] == "Pollinations OK"
    assert all("groq.com" not in u for u in calls)


def test_local_only_streams_and_strips_think(monkeypatch: pytest.MonkeyPatch) -> None:
    hybrid.update_hybrid_config({"mode": "local_only"})
    captured_body: dict = {}

    class FakeStreamResp:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def raise_for_status(self):
            pass

        def iter_lines(self):
            yield json.dumps({"message": {"content": "<thi"}})
            yield json.dumps({"message": {"content": "nk>hidden</think>Hello"}})
            yield json.dumps({"message": {"content": " world"}})
            yield json.dumps(
                {
                    "message": {
                        "content": "",
                        "tool_calls": [{"function": {"name": "system_stats", "arguments": {"x": 1}}}],
                    },
                    "done": True,
                }
            )

    def fake_stream(method, url, json=None, headers=None, timeout=None):
        captured_body.update(json or {})
        return FakeStreamResp()

    monkeypatch.setattr(hybrid.httpx, "stream", fake_stream)

    gen = hybrid.chat_stream(
        [{"role": "user", "content": "hi"}],
        tools=[{"type": "function", "function": {"name": "system_stats"}}],
        max_tokens=300,
    )
    chunks: list[tuple[str, str]] = []
    while True:
        try:
            chunks.append(next(gen))
        except StopIteration as stop:
            final_msg, final_label = stop.value
            break

    assert "".join(d for d, _ in chunks) == "Hello world"
    assert final_label.startswith("ollama:")
    assert final_msg["content"] == "Hello world"
    assert final_msg["tool_calls"][0]["function"]["arguments"] == '{"x": 1}'
    assert captured_body["think"] is False
    assert captured_body["keep_alive"] == "10m"
    assert captured_body["options"] == {"num_ctx": 8192, "num_predict": 300}


def test_plugins_crud_bots_mcp_and_direct_mention(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    saved = plugins.upsert_plugin(
        {
            "id": "coder",
            "name": "Local Coder",
            "kind": "openai_bot",
            "base_url": "http://127.0.0.1:11434/v1",
            "model": "qwen2.5-coder:3b",
            "api_key": "sk-plugin-secret-1234567890",
            "description": "Coding helper",
        }
    )
    assert saved["has_secret"] is True
    assert "api_key" not in saved
    assert os.environ["ARIES_PLUGIN_CODER_KEY"] == "sk-plugin-secret-1234567890"
    assert "sk-plugin-secret-1234567890" not in (tmp_path / "aries-plugins.json").read_text(encoding="utf-8")

    # Add webhook_bot & a2a_bot & mcp_server
    plugins.upsert_plugin(
        {"id": "hooky", "name": "Hooky", "kind": "webhook_bot", "url": "http://127.0.0.1:9001/hook"}
    )
    plugins.upsert_plugin(
        {"id": "a2a-peer", "name": "Peer Agent", "kind": "a2a_bot", "url": "http://127.0.0.1:9002"}
    )
    plugins.upsert_plugin(
        {"id": "docs-mcp", "name": "Docs MCP", "kind": "mcp_server", "url": "http://127.0.0.1:9003/mcp"}
    )

    def fake_post(url, json=None, headers=None, timeout=None):
        if url.endswith("/chat/completions"):
            return httpx.Response(
                200,
                json={"choices": [{"message": {"content": "def add(a, b): return a + b"}}]},
                request=httpx.Request("POST", url),
            )
        if url.endswith("/hook"):
            assert json["source"] == "aries"
            return httpx.Response(200, json={"reply": "webhook ok"}, request=httpx.Request("POST", url))
        if url.endswith("/a2a/tasks"):
            return httpx.Response(
                200,
                json={"jsonrpc": "2.0", "id": 1, "result": {"id": "t1", "state": "completed", "output": "a2a ok"}},
                request=httpx.Request("POST", url),
            )
        if url.endswith("/mcp"):
            method = (json or {}).get("method")
            if method == "initialize":
                return httpx.Response(200, json={"jsonrpc": "2.0", "id": json["id"], "result": {"capabilities": {}}}, request=httpx.Request("POST", url))
            if method == "notifications/initialized":
                return httpx.Response(202, text="", request=httpx.Request("POST", url))
            if method == "tools/list":
                return httpx.Response(
                    200,
                    json={
                        "jsonrpc": "2.0",
                        "id": json["id"],
                        "result": {
                            "tools": [
                                {"name": "search_docs", "description": "Search docs", "inputSchema": {"type": "object", "properties": {"q": {"type": "string"}}}}
                            ]
                        },
                    },
                    request=httpx.Request("POST", url),
                )
            if method == "tools/call":
                return httpx.Response(
                    200,
                    json={"jsonrpc": "2.0", "id": json["id"], "result": {"content": [{"type": "text", "text": "mcp result ok"}]}},
                    request=httpx.Request("POST", url),
                )
        raise AssertionError(f"Unexpected URL {url}")

    monkeypatch.setattr(plugins.httpx, "post", fake_post)

    # Test @coder direct mention via brain.reply
    cfg = _test_cfg()
    ans, pending = brain.reply(cfg, "c1", [{"role": "user", "content": "@coder write add function"}])
    assert "def add" in ans
    assert pending is False

    # Test webhook_bot and a2a_bot tool execution
    assert plugins.run_plugin_tool("bot_hooky", {"prompt": "hi"}) == "webhook ok"
    assert plugins.run_plugin_tool("bot_a2a-peer", {"prompt": "hi"}) == "a2a ok"

    # Test MCP discovery + tool execution
    mcp_test = plugins.test_plugin("docs-mcp")
    assert mcp_test["ok"] is True
    assert mcp_test["discovered_tools"] == ["search_docs"]
    assert plugins.run_plugin_tool("mcp_docs-mcp__search_docs", {"q": "aries"}) == "mcp result ok"

    # Delete plugin removes secret too
    assert plugins.delete_plugin("coder") is True
    assert "ARIES_PLUGIN_CODER_KEY" not in os.environ


def test_scan_laptop_and_brain_prefetch_and_scoping(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GROQ_API_KEY", "gsk-never-leak-secret")
    monkeypatch.setattr(tools, "_dir_size", lambda p, c: (1024 * 1024, 2))
    monkeypatch.setattr(tools, "_startup_entries", lambda: [])
    monkeypatch.setattr(tools, "_recent_windows_errors", lambda n=5: [])

    scan = tools.scan_laptop()
    for key in (
        "os",
        "cpu",
        "ram",
        "disk_c",
        "battery",
        "top_memory_processes",
        "startup_apps",
        "temp_bloat",
        "recent_system_errors",
        "aries_health",
    ):
        assert key in scan
    assert scan["aries_health"]["cloud_keys_configured"]["groq"] is True
    assert "gsk-never-leak-secret" not in json.dumps(scan)

    # Focused tool scoping
    casual_names = {t["function"]["name"] for t in brain._select_tools("hello", [{"role": "user", "content": "hello"}])}
    assert {"web_search", "get_weather", "system_stats", "open_app"} <= casual_names
    assert "scan_laptop" not in casual_names

    scan_names = {t["function"]["name"] for t in brain._select_tools("scan my laptop", [{"role": "user", "content": "scan my laptop"}])}
    assert "scan_laptop" in scan_names

    # Web search arg normalization
    assert tools.normalize_search_query({"question": "world news"}) == "world news"
    assert tools.normalize_search_query({"q": "python 3.13"}) == "python 3.13"

    # _LIVE_Q prefetch triggers web_search and calls hybrid.chat_complete
    called_queries: list[str] = []
    monkeypatch.setattr(
        brain,
        "web_search",
        lambda q: called_queries.append(q) or [{"title": "Top News", "href": "https://news.example", "body": "Headline"}],
    )
    monkeypatch.setattr(
        hybrid,
        "chat_complete",
        lambda convo, tools=None, is_private=False, max_tokens=700: (
            {"role": "assistant", "content": "World news headline summary."},
            "groq:llama-3.3-70b-versatile",
        ),
    )
    ans, _ = brain.reply(_test_cfg(), "news-1", [{"role": "user", "content": "What is the latest world news today?"}])
    assert called_queries
    assert "World news headline summary" in ans


def test_server_hybrid_plugins_and_webhook_endpoints(monkeypatch: pytest.MonkeyPatch) -> None:
    app = create_app()
    client = TestClient(app, base_url="http://127.0.0.1:8000")

    # Reject bad origin on hybrid/plugins endpoints
    r_bad = client.get("/v1/aries/hybrid", headers={"Origin": "https://evil.example", "Host": "127.0.0.1:8000"})
    assert r_bad.status_code == 403

    r_hyb = client.get("/v1/aries/hybrid", headers={"Host": "127.0.0.1:8000"})
    assert r_hyb.status_code == 200
    assert r_hyb.json()["mode"] == "hybrid"

    r_upd = client.post(
        "/v1/aries/hybrid",
        headers={"Origin": "http://127.0.0.1:5173", "Host": "127.0.0.1:8000"},
        json={"mode": "local_only", "api_keys": {"groq": "gsk-secret-api-value"}},
    )
    assert r_upd.status_code == 200
    assert r_upd.json()["mode"] == "local_only"
    assert "gsk-secret-api-value" not in r_upd.text

    r_test_hyb = client.post(
        "/v1/aries/hybrid/test",
        headers={"Host": "127.0.0.1:8000"},
        json={"provider": "cerebras"},
    )
    assert r_test_hyb.status_code == 200
    assert r_test_hyb.json()["ok"] is False

    # Plugins endpoints
    r_plug_add = client.post(
        "/v1/aries/plugins",
        headers={"Host": "127.0.0.1:8000"},
        json={
            "id": "my-bot",
            "name": "My Bot",
            "kind": "webhook_bot",
            "url": "http://127.0.0.1:9999/bot",
            "token": "secret-tok-12345",
        },
    )
    assert r_plug_add.status_code == 200
    assert r_plug_add.json()["plugin"]["has_secret"] is True
    assert "secret-tok-12345" not in r_plug_add.text

    r_plug_list = client.get("/v1/aries/plugins", headers={"Host": "127.0.0.1:8000"})
    assert r_plug_list.status_code == 200
    assert len(r_plug_list.json()["plugins"]) == 1
    assert "secret-tok-12345" not in r_plug_list.text

    monkeypatch.setattr(
        plugins,
        "httpx",
        type(
            "FakeHttpx",
            (),
            {
                "post": staticmethod(
                    lambda url, json=None, headers=None, timeout=None: httpx.Response(
                        200, json={"reply": "OK"}, request=httpx.Request("POST", url)
                    )
                )
            },
        ),
    )
    r_plug_test = client.post("/v1/aries/plugins/my-bot/test", headers={"Host": "127.0.0.1:8000"})
    assert r_plug_test.status_code == 200
    assert r_plug_test.json()["ok"] is True

    r_plug_del = client.delete("/v1/aries/plugins/my-bot", headers={"Host": "127.0.0.1:8000"})
    assert r_plug_del.status_code == 200
    assert r_plug_del.json()["deleted"] is True

    # Bot webhook endpoint
    r_webhook = client.post(
        "/v1/aries/bot/webhook",
        headers={"Host": "127.0.0.1:8000"},
        json={"message": "what time is it?", "conversation_id": "wh1"},
    )
    assert r_webhook.status_code == 200
    assert r_webhook.json()["reply"].startswith("It's ")
