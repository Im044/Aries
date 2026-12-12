"""Aries desktop floating neural orb and system tray launcher."""

from __future__ import annotations

import collections
import logging
import os
import threading
import time
import tkinter as tk
import webbrowser

import httpx
import numpy as np

from aries.config import load_config
from aries.voice import has_wake_word, speak_offline_sapi, strip_wake_word

log = logging.getLogger("aries.orb")


class AriesOrbApp:
    """Always-on-top amber-crimson floating orb with local 'Aries' wake-word listener."""

    def __init__(self, *, open_hud: bool = True) -> None:
        self.cfg = load_config()
        self.api_url = f"http://{self.cfg.host}:{self.cfg.port}"
        self.open_hud_flag = open_hud
        self.listening = True
        self.state = "idle"
        self.root = tk.Tk()
        self.root.title("Aries Orb")
        self.root.overrideredirect(True)
        self.root.attributes("-topmost", True)
        self.root.configure(bg="#0a0a0f")
        try:
            self.root.wm_attributes("-transparentcolor", "#0a0a0f")
        except tk.TclError:
            pass

        sw = self.root.winfo_screenwidth()
        sh = self.root.winfo_screenheight()
        self.root.geometry(f"88x88+{sw - 118}+{sh - 148}")

        self.canvas = tk.Canvas(self.root, width=88, height=88, bg="#0a0a0f", highlightthickness=0)
        self.canvas.pack()
        self.outer = self.canvas.create_oval(8, 8, 80, 80, outline="#ff7a18", width=3, fill="#1a0d08")
        self.core = self.canvas.create_oval(22, 22, 66, 66, outline="#ffb347", width=2, fill="#ff4500")
        self.label = self.canvas.create_text(44, 44, text="ARIES", fill="#fff6eb", font=("Segoe UI", 8, "bold"))

        self._drag = (0, 0)
        self.canvas.bind("<ButtonPress-1>", self._start_drag)
        self.canvas.bind("<B1-Motion>", self._on_drag)
        self.canvas.bind("<Double-Button-1>", lambda _e: webbrowser.open(self.api_url))
        self.canvas.bind("<Button-3>", self._popup_menu)

        self.menu = tk.Menu(self.root, tearoff=0)
        self.menu.add_command(label="Open Aries HUD", command=lambda: webbrowser.open(self.api_url))
        self.menu.add_command(label="Toggle Mic Listening", command=self._toggle_mic)
        self.menu.add_separator()
        self.menu.add_command(label="Quit Aries Orb", command=self.root.destroy)

    def _start_drag(self, event: tk.Event) -> None:
        self._drag = (event.x, event.y)

    def _on_drag(self, event: tk.Event) -> None:
        x = self.root.winfo_x() + event.x - self._drag[0]
        y = self.root.winfo_y() + event.y - self._drag[1]
        self.root.geometry(f"+{x}+{y}")

    def _popup_menu(self, event: tk.Event) -> None:
        self.menu.tk_popup(event.x_root, event.y_root)

    def _toggle_mic(self) -> None:
        self.listening = not self.listening
        self.set_state("idle" if self.listening else "paused")

    def set_state(self, state: str) -> None:
        self.state = state
        palette = {
            "idle": ("#ff7a18", "#ff4500"),
            "hearing": ("#ffd166", "#ff9f1c"),
            "thinking": ("#38bdf8", "#0284c7"),
            "speaking": ("#f43f5e", "#e11d48"),
            "paused": ("#64748b", "#334155"),
        }
        ring, core = palette.get(state, ("#ff7a18", "#ff4500"))
        self.root.after(0, lambda: (self.canvas.itemconfig(self.outer, outline=ring), self.canvas.itemconfig(self.core, fill=core)))

    def _voice_loop(self) -> None:
        try:
            import sounddevice as sd
            from faster_whisper import WhisperModel
        except Exception as exc:
            log.warning("Voice dependencies unavailable (%s); orb running in HUD-launcher mode.", exc)
            return

        wake = WhisperModel("tiny.en", device="cpu", compute_type="int8", cpu_threads=2)
        stt = WhisperModel(self.cfg.stt_model, device="cpu", compute_type="int8")
        sr, chunk_len = 16000, 1280
        pre: collections.deque = collections.deque(maxlen=5)
        noise = 300.0
        with sd.InputStream(samplerate=sr, channels=1, dtype="int16", blocksize=chunk_len) as stream:
            while True:
                chunk = stream.read(chunk_len)[0][:, 0]
                if not self.listening:
                    time.sleep(0.1)
                    continue
                level = float(np.sqrt(np.mean(chunk.astype(np.float32) ** 2)))
                if level <= max(noise * 3.0, 500.0):
                    pre.append(chunk)
                    noise = noise * 0.98 + level * 0.02
                    continue
                frames = list(pre) + [chunk]
                pre.clear()
                for _ in range(18):
                    frames.append(stream.read(chunk_len)[0][:, 0])
                audio = np.concatenate(frames).astype(np.float32) / 32768.0
                segs, _ = wake.transcribe(audio, language="en", beam_size=1, hotwords="Aries", without_timestamps=True)
                heard = " ".join(s.text for s in segs)
                if not has_wake_word(heard):
                    continue
                self.set_state("hearing")
                for _ in range(30):
                    frames.append(stream.read(chunk_len)[0][:, 0])
                full_audio = np.concatenate(frames).astype(np.float32) / 32768.0
                self.set_state("thinking")
                segs2, _ = stt.transcribe(full_audio, language="en", beam_size=3, vad_filter=True)
                prompt = strip_wake_word(" ".join(s.text for s in segs2))
                if not prompt:
                    self.set_state("idle")
                    continue
                try:
                    resp = httpx.post(
                        f"{self.api_url}/v1/aries/reply",
                        json={"conversation_id": "orb", "messages": [{"role": "user", "content": prompt}]},
                        timeout=60.0,
                    )
                    reply_text = resp.json().get("text", "")
                    self.set_state("speaking")
                    speak_offline_sapi(reply_text)
                except Exception as exc:
                    log.warning("Orb reply failed: %s", exc)
                self.set_state("idle")

    def run(self) -> None:
        if self.open_hud_flag:
            self.root.after(800, lambda: webbrowser.open(self.api_url))
        if os.environ.get("ARIES_ORB_NO_MIC") != "1":
            threading.Thread(target=self._voice_loop, daemon=True).start()
        self.root.mainloop()


def launch_orb(*, open_hud: bool = True) -> None:
    AriesOrbApp(open_hud=open_hud).run()
