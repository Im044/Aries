"""Unit and API integration tests for Aries."""

from __future__ import annotations

from pathlib import Path

import httpx
import respx
from fastapi.testclient import TestClient

from aries.brain import _PENDING, reply
from aries.config import AriesConfig
from aries.memory import (
    delete_session,
    forget_fact,
    get_session,
    list_memories,
    list_sessions,
    recall_memory,
    remember_fact,
    save_session,
)
from aries.router import chat
from aries.safety import redact
from aries.server import create_app
from aries.tools import network_ports_check, top_processes
from aries.voice import has_wake_word, strip_wake_word


def _test_cfg() -> AriesConfig:
    return AriesConfig(
        omniroute_url="http://127.0.0.1:20128",
        omniroute_model="ultron-free",
        gemini_api_key="AIza" + "X" * 32,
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


def test_secret_redaction() -> None:
    fake_gem = "AIza" + "9" * 30
    fake_nv = "nvapi-" + "a" * 20
    text = f"gemini={fake_gem} nv={fake_nv} otp=984512"
    cleaned = redact(text)
    assert fake_gem not in cleaned
    assert fake_nv not in cleaned
    assert "984512" not in cleaned


def test_wake_word_parsing() -> None:
    assert has_wake_word("Hey Aries, what time is it?")
    assert has_wake_word("aries check system stats")
    assert not has_wake_word("what is the weather today")
    assert strip_wake_word("Hey Aries, open notepad") == "open notepad"


def test_instant_time_and_date(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("ARIES_HOME", str(tmp_path))
    cfg = _test_cfg()
    ans, pending = reply(cfg, "t1", [{"role": "user", "content": "Hey Aries, what time is it?"}])
    assert ans.startswith("It's ")
    assert pending is False


def test_router_fallback_omniroute_to_gemini_to_ollama() -> None:
    cfg = _test_cfg()
    with respx.mock(assert_all_called=True) as mock:
        mock.post("http://127.0.0.1:20128/v1/chat/completions").mock(
            return_value=httpx.Response(503)
        )
        mock.post("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions").mock(
            return_value=httpx.Response(429)
        )
        mock.post("http://127.0.0.1:11434/api/chat").mock(
            return_value=httpx.Response(200, json={"message": {"content": "ollama fallback ok"}})
        )
        res = chat(cfg, [{"role": "user", "content": "ping"}])
        assert res["content"] == "ollama fallback ok"


def test_router_prefers_gemini_when_omniroute_fails() -> None:
    cfg = _test_cfg()
    with respx.mock(assert_all_called=True) as mock:
        mock.post("http://127.0.0.1:20128/v1/chat/completions").mock(
            return_value=httpx.Response(502)
        )
        mock.post("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions").mock(
            return_value=httpx.Response(
                200,
                json={"choices": [{"message": {"role": "assistant", "content": "gemini ok"}}]},
            )
        )
        res = chat(cfg, [{"role": "user", "content": "ping"}])
        assert res["content"] == "gemini ok"


def test_server_health_and_csrf_guard(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("ARIES_HOME", str(tmp_path))
    app = create_app()
    client = TestClient(app, base_url="http://127.0.0.1:8000")

    r_health = client.get("/health")
    assert r_health.status_code == 200
    assert r_health.json()["agent"] == "ARIES AI"

    r_bad_origin = client.post(
        "/v1/aries/reply",
        headers={"Origin": "https://evil.example", "Host": "127.0.0.1:8000"},
        json={"conversation_id": "test", "messages": [{"role": "user", "content": "what time is it"}]},
    )
    assert r_bad_origin.status_code == 403

    r_ok = client.post(
        "/v1/aries/reply",
        headers={"Origin": "http://127.0.0.1:5173", "Host": "127.0.0.1:8000"},
        json={"conversation_id": "test", "messages": [{"role": "user", "content": "what time is it"}]},
    )
    assert r_ok.status_code == 200
    assert r_ok.json()["text"].startswith("It's ")


def test_memory_vault_redacts_and_recalls(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("ARIES_HOME", str(tmp_path))
    secret = "AIza" + "Z" * 30
    saved = remember_fact("soc_api_key", f"token={secret}", category="infra")
    assert secret not in saved.value
    assert "[REDACTED_GEMINI_KEY]" in saved.value

    hits = recall_memory("soc_api_key")
    assert len(hits) == 1
    assert hits[0]["category"] == "infra"

    assert forget_fact("soc_api_key") is True
    assert list_memories() == []


def test_sessions_crud_and_path_traversal_guard(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("ARIES_HOME", str(tmp_path))
    summary = save_session(
        "../../escape-attempt",
        [
            {"role": "user", "content": "Check listening ports"},
            {"role": "assistant", "content": "Port 8000 is open."},
        ],
    )
    assert ".." not in summary.id
    assert summary.message_count == 2
    assert len(list_sessions()) == 1

    loaded = get_session(summary.id)
    assert loaded is not None
    assert loaded["title"] == "Check listening ports"

    assert delete_session(summary.id) is True
    assert get_session(summary.id) is None


def test_server_memory_sessions_events_and_confirm(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("ARIES_HOME", str(tmp_path))
    app = create_app()
    client = TestClient(app, base_url="http://127.0.0.1:8000")

    r_mem = client.post(
        "/v1/aries/memory",
        json={"key": "role", "value": "SOC Analyst L2", "category": "profile"},
    )
    assert r_mem.status_code == 200
    assert r_mem.json()["key"] == "role"

    r_list_mem = client.get("/v1/aries/memory")
    assert r_list_mem.status_code == 200
    assert len(r_list_mem.json()["memories"]) == 1

    r_events = client.post(
        "/v1/aries/reply/events",
        json={"conversation_id": "hud-test", "messages": [{"role": "user", "content": "what time is it"}]},
    )
    assert r_events.status_code == 200
    lines = [line for line in r_events.text.strip().splitlines() if line]
    assert any('"type": "done"' in line for line in lines)

    r_sessions = client.get("/v1/aries/sessions")
    assert r_sessions.status_code == 200
    assert any(s["id"] == "hud-test" for s in r_sessions.json()["sessions"])

    _PENDING["hud-test"] = {"kind": "ntfy", "title": "Test", "message": "Hello"}
    r_confirm = client.post(
        "/v1/aries/confirm",
        json={"conversation_id": "hud-test", "decision": "deny"},
    )
    assert r_confirm.status_code == 200
    assert r_confirm.json()["text"] == "Cancelled."

    r_del_mem = client.delete("/v1/aries/memory/role")
    assert r_del_mem.status_code == 200
    assert r_del_mem.json()["deleted"] is True


def test_network_ports_and_top_processes() -> None:
    ports = network_ports_check(limit=5)
    assert isinstance(ports, list)
    procs = top_processes(limit=3)
    assert isinstance(procs, list)
    assert len(procs) <= 3


def test_settings_api_and_local_routing_mode(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("ARIES_HOME", str(tmp_path))
    app = create_app()
    client = TestClient(app, base_url="http://127.0.0.1:8000")

    r_get = client.get("/v1/aries/settings")
    assert r_get.status_code == 200
    assert r_get.json()["routing_mode"] == "auto"

    r_post = client.post(
        "/v1/aries/settings",
        json={"routing_mode": "ollama", "physics_mode": "sand", "home_city": "Bengaluru"},
    )
    assert r_post.status_code == 200
    assert r_post.json()["routing_mode"] == "ollama"
    assert r_post.json()["physics_mode"] == "sand"
    assert r_post.json()["home_city"] == "Bengaluru"

    cfg = _test_cfg()
    local_cfg = AriesConfig(**{**cfg.__dict__, "routing_mode": "ollama"})
    with respx.mock(assert_all_called=True) as mock:
        mock.post("http://127.0.0.1:11434/api/chat").mock(
            return_value=httpx.Response(200, json={"message": {"content": "local-only ok"}})
        )
        res = chat(local_cfg, [{"role": "user", "content": "ping"}])
        assert res["content"] == "local-only ok"


def test_all_five_prebuilt_skills(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("ARIES_HOME", str(tmp_path))
    monkeypatch.setenv("NTFY_TOPIC", "test-aries-topic")
    app = create_app()
    client = TestClient(app, base_url="http://127.0.0.1:8000")

    r_list = client.get("/v1/aries/skills")
    assert r_list.status_code == 200
    assert len(r_list.json()["skills"]) == 5

    # 1. SOC & Threat Triage
    r_soc = client.post(
        "/v1/aries/skills/run",
        json={"skill_id": "soc_threat_triage", "input_text": "EventID 1102 and 4625 from 185.220.101.4"},
    )
    assert r_soc.status_code == 200
    assert r_soc.json()["card_type"] == "triage"
    assert r_soc.json()["payload"]["severity"] == "CRITICAL"

    # 2. Network & Port Guardian
    r_ports = client.post("/v1/aries/skills/run", json={"skill_id": "network_port_guardian"})
    assert r_ports.status_code == 200
    assert r_ports.json()["card_type"] == "ports"
    assert isinstance(r_ports.json()["payload"]["rows"], list)

    # 3. Active Screen & Context Vision (mock local screen reader)
    monkeypatch.setattr("aries.skills.read_screen_context", None, raising=False)
    monkeypatch.setattr("aries.skills.read_screen_local", lambda _cfg, q: f"Screen analyzed: {q}")
    r_vis = client.post(
        "/v1/aries/skills/run",
        json={"skill_id": "screen_context_vision", "input_text": "Summarize window"},
    )
    assert r_vis.status_code == 200
    assert r_vis.json()["card_type"] == "vision"
    assert "Screen analyzed:" in r_vis.json()["summary"]

    # 4. System Health & Process Optimizer
    r_sys = client.post("/v1/aries/skills/run", json={"skill_id": "system_health_optimizer"})
    assert r_sys.status_code == 200
    assert r_sys.json()["card_type"] == "processes"
    assert len(r_sys.json()["payload"]["rows"]) > 0

    # 5. Automated ntfy Alerting
    with respx.mock(assert_all_called=True) as mock:
        mock.post("https://ntfy.sh/test-aries-topic").mock(return_value=httpx.Response(200))
        r_ntfy = client.post(
            "/v1/aries/skills/run",
            json={"skill_id": "automated_ntfy_alert", "input_text": "High VRAM spike"},
        )
        assert r_ntfy.status_code == 200
        assert r_ntfy.json()["card_type"] == "alert"



