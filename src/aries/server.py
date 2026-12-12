"""FastAPI server for Aries HUD, voice pipeline, telemetry, and routing."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from aries import __version__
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


def create_app() -> FastAPI:
    app = FastAPI(title="Aries AI Server", version=__version__)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            *(f"http://{h}:{p}" for h in ("127.0.0.1", "localhost") for p in (8000, 8001, *range(5173, 5183)))
        ],
        allow_methods=["GET", "POST", "OPTIONS"],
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
