"""Unit and API integration tests for Aries."""

from __future__ import annotations

from pathlib import Path

import httpx
import respx
from fastapi.testclient import TestClient

from aries.brain import reply
from aries.config import AriesConfig
from aries.router import chat
from aries.safety import redact
from aries.server import create_app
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
    assert r_health.json()["agent"] == "Aries"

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
