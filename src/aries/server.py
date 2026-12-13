"""FastAPI server for Aries HUD, Hybrid Brain, AI Bots & Plugins, voice pipeline, and telemetry."""

from __future__ import annotations

import hmac
import os
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from aries import __version__, hybrid, plugins
from aries.brain import reply, reply_stream
from aries.config import hardware_telemetry, load_config
from aries.router import probe_backends
from aries.safety import recent_actions, verify_local_request

STATIC_DIR = Path(__file__).resolve().parent / "static"


class ReplyRequest(BaseModel):
    conversation_id: str = "hud"
    messages: list[dict[str, Any]]


class SpeakRequest(BaseModel):
    text: str = Field(min_length=1, max_length=1500)


class HybridTestRequest(BaseModel):
    provider: str


def _check_bot_webhook(request: Request) -> None:
    token = os.environ.get("ARIES_BOT_TOKEN", "").strip()
    auth = request.headers.get("authorization", "")
    scheme, _, creds = auth.partition(" ")
    if (
        token
        and scheme.lower() == "bearer"
        and hmac.compare_digest(creds.strip().encode("utf-8"), token.encode("utf-8"))
    ):
        if not request.headers.get("content-type", "").lower().startswith("application/json"):
            raise HTTPException(status_code=415, detail="JSON Content-Type required")
        return
    verify_local_request(request, json_body=True)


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
        return {"status": "ok", "agent": "Aries", "version": __version__}

    @app.get("/v1/aries/status")
    def status(request: Request) -> dict[str, Any]:
        verify_local_request(request)
        cfg = load_config()
        return {
            "agent": "Aries",
            "version": __version__,
            "backends": probe_backends(cfg),
            "hybrid": hybrid.get_hybrid_status(),
            "plugins_active": sum(1 for p in plugins.list_plugins() if p.get("enabled", True)),
            "hardware": hardware_telemetry(),
            "ntfy_configured": bool(cfg.ntfy_topic),
        }

    @app.get("/v1/aries/actions")
    def actions(request: Request, limit: int = 50) -> dict[str, Any]:
        verify_local_request(request)
        return {"actions": recent_actions(limit)}

    @app.post("/v1/aries/reply")
    def api_reply(req: ReplyRequest, request: Request) -> dict[str, Any]:
        verify_local_request(request, json_body=True)
        cfg = load_config()
        text, pending = reply(cfg, req.conversation_id, req.messages)
        return {
            "text": text,
            "confirmation_pending": pending,
            "served_by": hybrid.last_status(),
        }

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

    @app.post("/v1/aries/speak")
    def api_speak(req: SpeakRequest, request: Request) -> Response:
        verify_local_request(request, json_body=True)
        from aries.voice import synthesize_mp3

        try:
            audio = synthesize_mp3(req.text)
        except Exception as exc:
            raise HTTPException(status_code=503, detail=f"Voice unavailable: {exc}") from exc
        return Response(audio, media_type="audio/mpeg")

    @app.get("/v1/aries/hybrid")
    def api_hybrid_status(request: Request) -> dict[str, Any]:
        verify_local_request(request)
        load_config()
        return hybrid.get_hybrid_status()

    @app.post("/v1/aries/hybrid")
    def api_hybrid_update(payload: dict[str, Any], request: Request) -> dict[str, Any]:
        verify_local_request(request, json_body=True)
        try:
            return hybrid.update_hybrid_config(payload)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/v1/aries/hybrid/test")
    def api_hybrid_test(req: HybridTestRequest, request: Request) -> dict[str, Any]:
        verify_local_request(request, json_body=True)
        load_config()
        return hybrid.test_provider(req.provider)

    @app.get("/v1/aries/plugins")
    def api_plugins_list(request: Request) -> dict[str, Any]:
        verify_local_request(request)
        return {
            "plugins": plugins.list_plugins(),
            "templates": plugins.BUILTIN_TEMPLATES,
        }

    @app.post("/v1/aries/plugins")
    def api_plugins_upsert(payload: dict[str, Any], request: Request) -> dict[str, Any]:
        verify_local_request(request, json_body=True)
        try:
            return {"plugin": plugins.upsert_plugin(payload)}
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.delete("/v1/aries/plugins/{plugin_id}")
    def api_plugins_delete(plugin_id: str, request: Request) -> dict[str, Any]:
        verify_local_request(request)
        return {"deleted": plugins.delete_plugin(plugin_id)}

    @app.post("/v1/aries/plugins/{plugin_id}/test")
    def api_plugins_test(plugin_id: str, request: Request) -> dict[str, Any]:
        verify_local_request(request)
        return plugins.test_plugin(plugin_id)

    @app.post("/v1/aries/bot/webhook")
    def api_bot_webhook(payload: dict[str, Any], request: Request) -> dict[str, Any]:
        _check_bot_webhook(request)
        message = str(
            payload.get("message") or payload.get("prompt") or payload.get("text") or ""
        ).strip()
        if not message:
            raise HTTPException(status_code=400, detail="message is required")
        conv_id = (
            str(payload.get("conversation_id") or payload.get("conv_id") or "").strip()
            or "bot-webhook"
        )
        cfg = load_config()
        text, pending = reply(cfg, conv_id, [{"role": "user", "content": message}])
        return {
            "reply": text,
            "confirmation_pending": pending,
            "served_by": hybrid.last_status(),
        }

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
