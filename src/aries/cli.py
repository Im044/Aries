"""Aries CLI: serve, ask, doctor, status, orb, and notify."""

from __future__ import annotations

import json

import click
import uvicorn
from rich.console import Console
from rich.table import Table

from aries import __version__
from aries.brain import reply
from aries.config import hardware_telemetry, load_config
from aries.router import probe_backends
from aries.tools import send_ntfy

console = Console()


@click.group()
@click.version_option(__version__, prog_name="aries")
def main() -> None:
    """Aries™ — Local-first voice AI assistant CLI."""


@main.command()
@click.option("--host", default=None, help="Bind address (default from ARIES_HOST or 127.0.0.1).")
@click.option("--port", type=int, default=None, help="Bind port (default from ARIES_PORT or 8000).")
def serve(host: str | None, port: int | None) -> None:
    """Start the Aries FastAPI server and HUD."""
    cfg = load_config()
    uvicorn.run("aries.server:app", host=host or cfg.host, port=port or cfg.port, log_level="info")


@main.command()
@click.argument("prompt", nargs=-1, required=True)
@click.option("--conv", default="cli", help="Conversation ID.")
def ask(prompt: tuple[str, ...], conv: str) -> None:
    """Send a prompt through Aries (OmniRoute -> Gemini -> Ollama)."""
    cfg = load_config()
    text, _ = reply(cfg, conv, [{"role": "user", "content": " ".join(prompt)}])
    console.print(text)


@main.command()
def doctor() -> None:
    """Inspect OmniRoute, Gemini API, Ollama, and laptop GPU health."""
    cfg = load_config()
    backends = probe_backends(cfg)
    hw = hardware_telemetry()

    table = Table(title="Aries System & Routing Doctor")
    table.add_column("Component", style="cyan")
    table.add_column("Status", style="green")
    table.add_column("Details")

    omni = backends["omniroute"]
    table.add_row(
        "OmniRoute",
        "REACHABLE" if omni["reachable"] else "OFFLINE",
        f"{omni['url']} (combo: {omni['combo']})",
    )
    gem = backends["gemini"]
    table.add_row(
        "Gemini API",
        "CONFIGURED" if gem["configured"] else "NOT SET",
        f"model: {gem['model']}",
    )
    ol = backends["ollama"]
    table.add_row(
        "Ollama",
        "REACHABLE" if ol["reachable"] else "OFFLINE",
        f"{ol['url']} | fallback={ol['local_model']} | vision={ol['vision_model']}",
    )
    gpu = hw.get("gpu")
    gpu_desc = (
        f"{gpu['name']} ({gpu['vram_used_gb']}/{gpu['vram_total_gb']} GB VRAM)"
        if isinstance(gpu, dict)
        else "CPU mode"
    )
    table.add_row(
        "Laptop Power",
        f"{hw['cpu_cores']}C/{hw['cpu_threads']}T | {hw['ram_total_gb']} GB RAM",
        gpu_desc,
    )
    table.add_row(
        "ntfy Push",
        "CONFIGURED" if cfg.ntfy_topic else "NOT SET",
        cfg.ntfy_base_url,
    )
    console.print(table)


@main.command()
def status() -> None:
    """Print raw JSON status for scripting."""
    cfg = load_config()
    console.print_json(json.dumps({"backends": probe_backends(cfg), "hardware": hardware_telemetry()}))


@main.command()
@click.option("--no-hud", is_flag=True, help="Start orb without opening browser HUD.")
def orb(no_hud: bool) -> None:
    """Launch the floating Aries desktop orb."""
    from aries.orb import launch_orb

    launch_orb(open_hud=not no_hud)


@main.command()
@click.option("--title", default="Aries Alert")
@click.argument("message", nargs=-1, required=True)
def notify(title: str, message: tuple[str, ...]) -> None:
    """Send a push notification via configured ntfy topic."""
    cfg = load_config()
    console.print(send_ntfy(cfg, title, " ".join(message)))


if __name__ == "__main__":
    main()
