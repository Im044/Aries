# Changelog

All notable changes to **ARIES AI** are documented in this file.

## [0.3.0] - 2026-12-14

### Added
- **Modular Pre-Built AI Skills (`src/aries/skills/`)**:
  1. `soc_threat_triage`: Parses IPs, hashes, Windows Event/Sysmon IDs, and KQL snippets with MITRE ATT&CK mapping and severity scoring.
  2. `network_port_guardian`: Deep-inspects listening TCP/UDP sockets, flags `0.0.0.0`/`::` external bindings, and maps PIDs to executable paths.
  3. `screen_context_vision`: Captures and analyzes the active screen locally via `qwen3.5:2b` or configured vision model.
  4. `system_health_optimizer`: Monitors CPU, RAM, and NVIDIA GTX 1650 VRAM telemetry with safe non-system process termination (`POST /v1/aries/process/kill`).
  5. `automated_ntfy_alert`: Dispatches formatted mobile push notifications via `ntfy`.
- **Audio-Reactive & Word-Synced AI Core Visualizer**:
  - `SynapseMesh` (`frontend/src/components/SynapseMesh.tsx`) and `AiCoreOrb` (`frontend/src/components/AiCoreOrb.tsx`) react in real time to TTS audio amplitude (`AudioContext` + `AnalyserNode`), `speechSynthesis.onboundary` word pulses, and live microphone input, with `GRAVITY`, `SAND`, and `ORBIT` physics modes.
- **Interactive Tool Execution Cards (`ToolCard.tsx`)**: Collapsible, filterable, and exportable (JSON/CSV) cards for skill outputs with one-click copy and process stop controls.
- **Live Memory Editor & Fuzzy Command Palette (`Ctrl+K`)**: Inline memory editing in the `Mem` tab and fuzzy search across sessions, skills, models, and actions.

### Changed
- **Complete Rebrand to ARIES AI**: Replaced all "ARIES Neural" / "Neural Command HUD" agent branding with **ARIES™ v0.3 — Autonomous AI Command Cockpit**.
- **95% Clear-Glass UI & Typography Consistency**: Removed frosted blur traps so the Synapse Mesh shines clearly through every panel, with uniform `Space Grotesk` + `JetBrains Mono` typography and `Instrument Serif` editorial accents.

## [0.2.0] - 2026-12-13
- Added persistent local memory vault (`~/.aries/memory.json`), multi-session chat persistence (`~/.aries/sessions/`), NDJSON `/v1/aries/reply/events` streaming, and runtime `Config` settings (`/v1/aries/settings`).

## [0.1.0] - 2026-12-12
- Initial release with FastAPI server, 3-tier router (`OmniRoute -> Gemini -> Ollama`), Whisper wake-word orb, local screen vision, and React HUD.
