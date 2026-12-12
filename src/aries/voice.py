"""Offline 'Aries' wake-word detection (faster-whisper) and TTS (Edge neural + SAPI fallback)."""

from __future__ import annotations

import asyncio
import io
import logging
import re
from typing import Any

import numpy as np

logger = logging.getLogger(__name__)

_WAKE_RE = re.compile(r"\b(aries|aris|arries|airys|aires|hey aries|ok aries)\b", re.I)
_WAKE_PREFIX = re.compile(r"^\W*(hey|hi|ok|okay)?\W*(aries|aris|arries|airys|aires)\b\W*", re.I)


def has_wake_word(transcript: str) -> bool:
    """Return True when the offline transcript contains the 'Aries' wake word."""
    return bool(_WAKE_RE.search(transcript))


def strip_wake_word(transcript: str) -> str:
    """Remove leading wake-word phrasing from the spoken prompt."""
    return _WAKE_PREFIX.sub("", transcript.strip()).strip()


def transcribe_pcm(audio_f32: np.ndarray, model_name: str = "base.en") -> str:
    """Transcribe mono 16kHz float32 audio locally using faster-whisper on CPU int8."""
    from faster_whisper import WhisperModel

    model = WhisperModel(model_name, device="cpu", compute_type="int8")
    segments, _ = model.transcribe(
        audio_f32,
        language="en",
        beam_size=3,
        vad_filter=True,
        initial_prompt="Aries, OmniRoute, Gemini, Ollama, Hyderabad, system stats.",
    )
    return " ".join(seg.text for seg in segments).strip()


async def _edge_tts_bytes(text: str, voice: str = "en-US-AndrewNeural") -> bytes:
    import edge_tts

    communicate = edge_tts.Communicate(text, voice=voice, rate="+5%", pitch="-8Hz")
    buf = io.BytesIO()
    async for chunk in communicate.stream():
        if chunk["type"] == "audio":
            buf.write(chunk["data"])
    return buf.getvalue()


def synthesize_mp3(text: str, voice: str = "en-US-AndrewNeural") -> bytes:
    """Generate spoken MP3 bytes using Edge neural TTS."""
    return asyncio.run(_edge_tts_bytes(text, voice=voice))


def speak_offline_sapi(text: str) -> None:
    """Fallback offline Windows SAPI speech synthesis (zero network)."""
    try:
        import comtypes.client

        speaker: Any = comtypes.client.CreateObject("SAPI.SpVoice")
        speaker.Speak(text)
    except Exception as exc:
        logger.warning("Offline SAPI TTS unavailable: %s", exc)
