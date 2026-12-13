# Aries™ — Local-First Autonomous Voice & Desktop AI Assistant

> **Built by Muhammed Muffasil (`@Im044`)** · Local-first voice orb, holographic HUD, Hybrid Brain multi-provider cloud router, AI Bot & MCP Plugin system, `scan_laptop` diagnostics, and GPU-accelerated Ollama fallback + local screen vision.

---

## Architecture

```text
You ──voice/HUD──▶ Aries Server (127.0.0.1:8000)
                        │
                        ├──▶ @botname Direct Delegation & AI Bot / MCP Plugins
                        ├──▶ Hybrid Brain Router (~/.aries/aries-hybrid.json)
                        │      ├──▶ Free Cloud APIs (Groq, Gemini, Cerebras, OpenRouter :free, NVIDIA NIM, Mistral, Custom, OmniRoute)
                        │      ├──▶ Zero-Key Cloud Fallback (Pollinations, non-private queries only)
                        │      └──▶ Local Ollama (127.0.0.1:11434 · think=False, num_ctx=8192, keep_alive="10m")
                        └──▶ Local Diagnostics & Vision (scan_laptop, read_screen, ntfy)
```

---

## Features

- **Hybrid Brain Router (`hybrid.py`)**:
  - Three modes: **Hybrid Auto** (`hybrid`), **Cloud First** (`cloud_first`), and **Local Only** (`local_only`), persisted in `~/.aries/aries-hybrid.json`.
  - **Free Cloud APIs (Plug & Play)**: Supports **Groq**, **Google Gemini**, **Cerebras**, **OpenRouter** (`openrouter/free`), **NVIDIA NIM**, **Mistral**, **Custom OpenAI-compatible** endpoints, **OmniRoute**, plus **Pollinations** zero-key fallback for non-private queries.
  - **Privacy Guard**: Private queries (emails, files, passwords, screen, `scan_laptop`, local PC stats) never hit zero-key public cloud.
  - **Cooldown & Resilience**: Automatic 60s failure cooldown with instant fallback to the next healthy provider or local Ollama (`/api/chat`, `think=False`, `num_ctx=8192`, `keep_alive="10m"`).
- **AI Bots & MCP Plugins (`plugins.py`)**:
  - Connect **OpenAI-compatible bots** (`openai_bot`), **A2A agents** (`a2a_bot`), **Webhook bots** (`webhook_bot`), and **MCP servers** (`mcp_server` over Streamable HTTP or Stdio) in `~/.aries/aries-plugins.json`.
  - Direct `@botname <prompt>` or `"ask <bot_name> to <prompt>"` delegation, plus automatic focused tool selection (`bot_*`, `mcp_*__*`).
  - Secrets stored strictly in `~/.aries/cloud-keys.env` as `ARIES_PLUGIN_<SLUG>_KEY` and never returned by API endpoints.
- **Laptop Diagnostics (`scan_laptop`) & Live Prefetch**:
  - Instant laptop health scan: OS specs, CPU/RAM/NVIDIA GPU/disk usage, battery status, top memory processes, Windows startup apps, temp file bloat, recent Windows system errors, and Aries service/key readiness.
  - Automatic live-data prefetch (`_LIVE_Q`, weather, `scan_laptop`) and focused tool scoping.
- **Holographic HUD Dashboard**:
  - React + TypeScript UI served directly at `http://127.0.0.1:8000` with Hybrid Brain mode/provider key manager, AI Bots & Plugins drawer, Activity Log, and live CPU/RAM/NVIDIA VRAM telemetry.
- **Hands-Free Voice & Floating Orb**: Offline `"Aries"` wake word + speech-to-text via `faster-whisper`, Edge neural TTS, and offline Windows SAPI fallback.
- **Security & Guardrails**: Automatic API key / OTP / card redaction (`safety.redact`), localhost-only `Origin` + `Host` CSRF/DNS-rebinding checks (`verify_local_request`), action audit log (`~/.aries/actions.jsonl`), and confirmation gates on external alerts / PC lock.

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

Copy `.env.example` to `.env` (or `~/.aries/cloud-keys.env`) and add any free cloud API keys you want (or save them directly in the HUD's **Hybrid Brain & Free Cloud APIs** drawer):

```ini
GROQ_API_KEY=gsk_...
GEMINI_API_KEY=AIza...
OPENROUTER_API_KEY=sk-or-...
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
  uv run aries ask "Scan my laptop"    # Ask via CLI
  uv run aries notify "Hello from Aries"
  ```

---

## Testing & Linting

```powershell
uv run ruff check src tests
uv run pytest -q
```

---

## License & Trademark

- **Source Code License**: [Apache License 2.0](LICENSE)
- **Trademark & Attribution**: See [NOTICE](NOTICE). `"Aries"` and the Aries neural-orb brand identity are trademarks of **Muhammed Muffasil (`@Im044`)**. Architectural inspiration attributed to Stanford [OpenJarvis](https://github.com/open-jarvis/OpenJarvis) and [OpenUltron](https://github.com/codeWithNitish01/OpenUltron) under Apache 2.0.
