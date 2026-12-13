"""FastAPI server for Aries HUD, voice pipeline, telemetry, and routing."""

from __future__ import annotations

import json
import os
from dataclasses import asdict
from pathlib import Path
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from aries import __version__
from aries.brain import confirm_pending, reply, reply_events, reply_stream
from aries.config import get_aries_home, hardware_telemetry, load_config
from aries.memory import (
    delete_session,
    forget_fact,
    get_session,
    list_memories,
    list_sessions,
    remember_fact,
)
from aries.router import probe_backends
from aries.safety import log_action, recent_actions, verify_local_request
from aries.settings import load_settings, save_settings
from aries.skills import (
    SKILL_METADATA,
    run_network_port_guardian,
    run_screen_context_vision,
    run_soc_threat_triage,
    run_system_health_optimizer,
    terminate_process_safe,
)
from aries.tools import send_ntfy

STATIC_DIR = Path(__file__).resolve().parent / "static"


class ReplyRequest(BaseModel):
    conversation_id: str = "hud"
    messages: list[dict[str, Any]]


class SpeakRequest(BaseModel):
    text: str = Field(min_length=1, max_length=1500)


class ConfirmRequest(BaseModel):
    conversation_id: str = "hud"
    decision: Literal["approve", "deny"]


class MemoryRequest(BaseModel):
    key: str = Field(min_length=1, max_length=80)
    value: str = Field(min_length=1, max_length=500)
    category: str = Field(default="general", max_length=32)


class SettingsUpdateRequest(BaseModel):
    routing_mode: Literal["auto", "omniroute", "gemini", "ollama"] | None = None
    omniroute_model: str | None = Field(default=None, max_length=80)
    gemini_model: str | None = Field(default=None, max_length=80)
    local_model: str | None = Field(default=None, max_length=80)
    vision_model: str | None = Field(default=None, max_length=80)
    home_city: str | None = Field(default=None, max_length=80)
    voice_enabled: bool | None = None
    physics_mode: Literal["gravity", "sand", "orbit"] | None = None
    ntfy_topic: str | None = Field(default=None, max_length=80)
    gemini_api_key: str | None = Field(default=None, max_length=160)


class SkillRunRequest(BaseModel):
    skill_id: Literal[
        "soc_threat_triage",
        "network_port_guardian",
        "screen_context_vision",
        "system_health_optimizer",
        "automated_ntfy_alert",
    ]
    input_text: str = Field(default="", max_length=4000)
    conversation_id: str = "hud"


class ProcessKillRequest(BaseModel):
    pid: int = Field(gt=4)


def create_app() -> FastAPI:
    app = FastAPI(title="Aries AI Server", version=__version__)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            *(f"http://{h}:{p}" for h in ("127.0.0.1", "localhost") for p in (8000, 8001, *range(5173, 5183)))
        ],
        allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type"],
    )

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok", "agent": "ARIES AI", "version": __version__}

    @app.get("/v1/aries/status")
    def status(request: Request) -> dict[str, Any]:
        verify_local_request(request)
        cfg = load_config()
        return {
            "agent": "ARIES AI",
            "version": __version__,
            "backends": probe_backends(cfg),
            "hardware": hardware_telemetry(),
            "ntfy_configured": bool(cfg.ntfy_topic),
            "memories_count": len(list_memories()),
            "sessions_count": len(list_sessions()),
        }

    @app.get("/v1/aries/actions")
    def actions(request: Request, limit: int = 50) -> dict[str, Any]:
        verify_local_request(request)
        return {"actions": recent_actions(limit)}

    @app.get("/v1/aries/sessions")
    def api_list_sessions(request: Request) -> dict[str, Any]:
        verify_local_request(request)
        return {"sessions": list_sessions()}

    @app.get("/v1/aries/sessions/{session_id}")
    def api_get_session(session_id: str, request: Request) -> dict[str, Any]:
        verify_local_request(request)
        session = get_session(session_id)
        if session is None:
            raise HTTPException(status_code=404, detail="Session not found")
        return session

    @app.delete("/v1/aries/sessions/{session_id}")
    def api_delete_session(session_id: str, request: Request) -> dict[str, bool]:
        verify_local_request(request)
        return {"deleted": delete_session(session_id)}

    @app.get("/v1/aries/memory")
    def api_list_memory(request: Request) -> dict[str, Any]:
        verify_local_request(request)
        return {"memories": list_memories()}

    @app.post("/v1/aries/memory")
    def api_save_memory(req: MemoryRequest, request: Request) -> dict[str, str]:
        verify_local_request(request, json_body=True)
        item = remember_fact(req.key, req.value, req.category)
        return {
            "key": item.key,
            "value": item.value,
            "category": item.category,
            "updated_at": item.updated_at,
        }

    @app.delete("/v1/aries/memory/{key}")
    def api_delete_memory(key: str, request: Request) -> dict[str, bool]:
        verify_local_request(request)
        return {"deleted": forget_fact(key)}

    @app.post("/v1/aries/confirm")
    def api_confirm(req: ConfirmRequest, request: Request) -> dict[str, str]:
        verify_local_request(request, json_body=True)
        cfg = load_config()
        return {"text": confirm_pending(cfg, req.conversation_id, req.decision)}

    @app.get("/v1/aries/settings")
    def api_get_settings(request: Request) -> dict[str, Any]:
        verify_local_request(request)
        cfg = load_config()
        return {
            **asdict(load_settings()),
            "gemini_configured": bool(cfg.gemini_api_key),
        }

    @app.post("/v1/aries/settings")
    def api_update_settings(req: SettingsUpdateRequest, request: Request) -> dict[str, Any]:
        verify_local_request(request, json_body=True)
        payload = req.model_dump(exclude_none=True)
        api_key = payload.pop("gemini_api_key", None)
        if isinstance(api_key, str) and api_key.strip():
            env_path = get_aries_home() / "cloud-keys.env"
            lines = env_path.read_text(encoding="utf-8").splitlines() if env_path.is_file() else []
            filtered = [ln for ln in lines if not ln.strip().startswith("GEMINI_API_KEY=")]
            filtered.append(f"GEMINI_API_KEY={api_key.strip()}")
            env_path.write_text("\n".join(filtered) + "\n", encoding="utf-8")
            os.environ["GEMINI_API_KEY"] = api_key.strip()
        updated = save_settings(payload)
        cfg = load_config()
        return {**asdict(updated), "gemini_configured": bool(cfg.gemini_api_key)}

    @app.post("/v1/aries/test-ntfy")
    def api_test_ntfy(request: Request) -> dict[str, str]:
        verify_local_request(request)
        cfg = load_config()
        try:
            return {"status": send_ntfy(cfg, "ARIES AI Alert", "ARIES AI v0.3 Autonomous Command Cockpit connected.")}
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/v1/aries/skills")
    def api_list_skills(request: Request) -> dict[str, Any]:
        verify_local_request(request)
        return {"skills": SKILL_METADATA}

    @app.post("/v1/aries/skills/run")
    def api_run_skill(req: SkillRunRequest, request: Request) -> dict[str, Any]:
        verify_local_request(request, json_body=True)
        cfg = load_config()
        if req.skill_id == "soc_threat_triage":
            res = run_soc_threat_triage(req.input_text or "4625 failed logon from 185.220.101.4")
        elif req.skill_id == "network_port_guardian":
            res = run_network_port_guardian()
        elif req.skill_id == "screen_context_vision":
            res = run_screen_context_vision(cfg, req.input_text or "Analyze what is on my screen.")
        elif req.skill_id == "system_health_optimizer":
            res = run_system_health_optimizer()
        else:
            try:
                status_msg = send_ntfy(cfg, "ARIES AI SOC Alert", req.input_text or "Automated ARIES AI alert triggered.")
                log_action(req.conversation_id, "skill:automated_ntfy_alert", {"msg": req.input_text}, status_msg)
                return {"summary": status_msg, "card_type": "alert", "payload": {"status": status_msg}}
            except Exception as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc

        log_action(req.conversation_id, f"skill:{req.skill_id}", {"input": req.input_text[:120]}, res.summary)
        return {"summary": res.summary, "card_type": res.card_type, "payload": res.payload}

    @app.post("/v1/aries/process/kill")
    def api_kill_process(req: ProcessKillRequest, request: Request) -> dict[str, str]:
        verify_local_request(request, json_body=True)
        try:
            msg = terminate_process_safe(req.pid)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        log_action("hud", "process_kill", {"pid": req.pid}, msg)
        return {"status": msg}

    @app.post("/v1/aries/reply")
    def api_reply(req: ReplyRequest, request: Request) -> dict[str, Any]:
        verify_local_request(request, json_body=True)
        cfg = load_config()
        text, pending = reply(cfg, req.conversation_id, req.messages)
        return {"text": text, "confirmation_pending": pending}

    @app.post("/v1/aries/reply/stream")
    def api_reply_stream(req: ReplyRequest, request: Request) -> StreamingResponse:
        verify_local_request(request, json_body=True)
        cfg = load_config()

        def gen():
            try:
                yield from reply_stream(cfg, req.conversation_id, req.messages)
            except Exception as exc:
                yield f"Sorry, Aries hit an error: {exc}"

        return StreamingResponse(gen(), media_type="text/plain; charset=utf-8")

    @app.post("/v1/aries/reply/events")
    def api_reply_events(req: ReplyRequest, request: Request) -> StreamingResponse:
        verify_local_request(request, json_body=True)
        cfg = load_config()

        def gen():
            try:
                for event in reply_events(cfg, req.conversation_id, req.messages):
                    yield json.dumps(event, ensure_ascii=False) + "\n"
            except Exception as exc:
                yield json.dumps({"type": "token", "text": f"Sorry, Aries hit an error: {exc}"}) + "\n"
                yield json.dumps({"type": "done", "text": "", "confirmation_pending": False}) + "\n"

        return StreamingResponse(gen(), media_type="application/x-ndjson")

    @app.post("/v1/aries/speak")
    def api_speak(req: SpeakRequest, request: Request) -> Response:
        verify_local_request(request, json_body=True)
        from aries.voice import synthesize_mp3

        try:
            audio = synthesize_mp3(req.text)
        except Exception as exc:
            raise HTTPException(status_code=503, detail=f"Voice unavailable: {exc}") from exc
        return Response(audio, media_type="audio/mpeg")

    if STATIC_DIR.is_dir():
        assets_dir = STATIC_DIR / "assets"
        if assets_dir.is_dir():
            app.mount("/assets", StaticFiles(directory=assets_dir), name="assets")

        @app.get("/{full_path:path}")
        def serve_hud(full_path: str) -> FileResponse:
            target = (STATIC_DIR / full_path).resolve()
            if full_path and target.is_file() and str(target).startswith(str(STATIC_DIR.resolve())):
                return FileResponse(target)
            return FileResponse(STATIC_DIR / "index.html")

    return app


app = create_app()
