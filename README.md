# ARIES™ v0.3 — Autonomous AI Command Cockpit

> **Built by Muhammed Muffasil (`@Im044`)** · Local-first voice AI, audio-synced Synapse Mesh visualizer, 95% clear-glass tactical cockpit, OmniRoute cloud routing, direct Google Gemini API fallback, GPU-accelerated Ollama fallback, and 5 pre-built SOC & system skills.

---

## Architecture

```text
You ──voice──▶ Aries Orb / HUD ──▶ Aries Server (127.0.0.1:8000)
                                        │
                                        ├──▶ OmniRoute (127.0.0.1:20128) ──▶ NVIDIA Nemotron (free)
                                        │                                 └─▶ OpenRouter :free / Gemini
                                        ├──▶ Direct Gemini API (GEMINI_API_KEY)
                                        └──▶ Ollama (127.0.0.1:11434) ── local fallback + vision (qwen3.5:2b)
```

---

## Features

- **Hands-Free Voice & Floating Orb**: Offline `"Aries"` wake word + speech-to-text via `faster-whisper` (`tiny.en` + `base.en` CPU int8), Edge neural TTS, and offline Windows SAPI fallback.
- **95% Clear-Glass Command Cockpit & Audio-Synced Synapse Mesh**: React + TypeScript UI served at `http://127.0.0.1:8000` (or `8010` / Vite `5173`) with `Space Grotesk` + `JetBrains Mono` typography, `GRAVITY` / `SAND` / `ORBIT` physics modes, live mic spectrum + TTS word-boundary pulsing, `Ctrl+K` fuzzy command palette, and live CPU/RAM/NVIDIA VRAM telemetry.
- **5 Pre-Built Modular AI Skills (`src/aries/skills/`)**: SOC & Threat Triage (IP/hash/EventID/MITRE/KQL), Network & Port Guardian, Active Screen & Context Vision, System Health & Process Optimizer, and Automated `ntfy` Alerting—rendered as interactive filterable/exportable UI cards.
- **Persistent Memory & Multi-Session Store**: Local redacted memory vault (`~/.aries/memory.json`), multi-session chat history (`~/.aries/sessions/`), and runtime `Config` panel (`/v1/aries/settings`).
- **3-Tier Resilient Routing**: OmniRoute (`ultron-free` combo) → Direct Google Gemini API (`gemini-2.5-flash`) → Local Ollama (`qwen3.5:2b` with `num_gpu=999`, `num_ctx=8192`).
- **Local Screen Vision**: `"What's on my screen?"` uses `Ollama` (`qwen3.5:2b`) locally—screenshots never leave your laptop.
- **Security & Guardrails**: Automatic API key / OTP / card redaction before cloud calls, localhost-only `Origin` + `Host` CSRF/DNS-rebinding checks, action audit log (`~/.aries/actions.jsonl`), and confirmation gates on external alerts / PC lock.
- **ntfy Mobile Alerts**: Built-in `aries notify` CLI and confirmation-gated `send_ntfy_alert` tool.

---

## Quick Start (Install & Run)

### 1. Clone & Install Backend

```powershell
git clone https://github.com/Im044/Aries.git
cd Aries
uv sync --python 3.12 --extra voice --extra dev
```

### 2. Build Frontend HUD

```powershell
cd frontend
npm install
npm run build
cd ..
```

### 3. Configure Environment

Copy `.env.example` to `.env` (or `~/.aries/cloud-keys.env`) and add your keys:

```ini
GEMINI_API_KEY=AIza...
OMNIROUTE_URL=http://127.0.0.1:20128
OMNIROUTE_MODEL=ultron-free
OLLAMA_HOST=http://127.0.0.1:11434
ARIES_LOCAL_MODEL=qwen3.5:2b
ARIES_NUM_GPU=999
ARIES_NUM_CTX=8192
```

### 4. Run Aries

- **Full Desktop Launcher (Ollama + OmniRoute + Aries Server + Floating Orb + HUD)**:
  Double-click **`Start Aries.cmd`**
- **CLI Commands**:
  ```powershell
  uv run aries doctor                  # Check OmniRoute, Gemini, Ollama, GPU, ntfy
  uv run aries serve --port 8000       # Start server + HUD at http://127.0.0.1:8000
  uv run aries orb                     # Start floating desktop orb
  uv run aries ask "System stats"      # Ask via CLI
  uv run aries notify "Hello from Aries"
  ```

---

## Testing & Linting

```powershell
uv run ruff check src tests
uv run pytest tests/ -q
```

---

## License & Trademark

- **Source Code License**: [Apache License 2.0](LICENSE)
- **Trademark & Attribution**: See [NOTICE](NOTICE). `"Aries"` and the Aries neural-orb brand identity are trademarks of **Muhammed Muffasil (`@Im044`)**. Architectural inspiration attributed to Stanford [OpenJarvis](https://github.com/open-jarvis/OpenJarvis) and [OpenUltron](https://github.com/codeWithNitish01/OpenUltron) under Apache 2.0.
