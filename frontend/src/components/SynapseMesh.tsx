import { useEffect, useRef, type MutableRefObject } from "react";
import type { AudioSignal, OrbState } from "../types";

export type PhysicsMode = "gravity" | "sand" | "orbit";

interface SynapseMeshProps {
  readonly state: OrbState;
  readonly mode: PhysicsMode;
  readonly audioSignalRef: MutableRefObject<AudioSignal>;
}

interface MeshNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  charge: number;
}

interface PulseWave {
  x: number;
  y: number;
  radius: number;
  alpha: number;
}

const NODE_COUNT = 105;
const LINK_DIST = 155;

/** Full-viewport interactive AI Core Visualizer / Synapse Mesh reacting to pointer & audio signals. */
export function SynapseMesh({ state, mode, audioSignalRef }: SynapseMeshProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef<OrbState>(state);
  const modeRef = useRef<PhysicsMode>(mode);

  stateRef.current = state;
  modeRef.current = mode;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let width = window.innerWidth;
    let height = window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const nodes: MeshNode[] = Array.from({ length: NODE_COUNT }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      vx: (Math.random() - 0.5) * 0.85,
      vy: (Math.random() - 0.5) * 0.85,
      radius: 1.8 + Math.random() * 2.5,
      charge: 0.35 + Math.random() * 0.65,
    }));

    const waves: PulseWave[] = [];
    const pointer = { x: width * 0.5, y: height * 0.45, active: false };
    let lastWordPulse = 0;

    const onMove = (e: PointerEvent) => {
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.active = true;
    };

    const onLeave = () => {
      pointer.active = false;
    };

    const onDown = (e: PointerEvent) => {
      waves.push({ x: e.clientX, y: e.clientY, radius: 8, alpha: 0.95 });
      for (const n of nodes) {
        const dx = n.x - e.clientX;
        const dy = n.y - e.clientY;
        const dist = Math.hypot(dx, dy) || 1;
        if (dist < 240) {
          const push = ((240 - dist) / 240) * 5.2;
          n.vx += (dx / dist) * push;
          n.vy += (dy / dist) * push;
          n.charge = 1;
        }
      }
    };

    window.addEventListener("resize", resize);
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerleave", onLeave);
    window.addEventListener("pointerdown", onDown, { passive: true });

    let rafId = 0;

    const paletteFor = (s: OrbState) => {
      if (s === "thinking") return { rgb: "56, 189, 248", accentRgb: "224, 222, 221", core: "#bae6fd" };
      if (s === "hearing") return { rgb: "56, 189, 248", accentRgb: "245, 158, 11", core: "#fde047" };
      if (s === "speaking") return { rgb: "224, 65, 64", accentRgb: "255, 255, 255", core: "#ffffff" };
      return { rgb: "180, 38, 37", accentRgb: "224, 222, 221", core: "#e0dedd" };
    };

    const renderFrame = () => {
      const curState = stateRef.current;
      const curMode = modeRef.current;
      const sig = audioSignalRef.current;
      const amp = sig.amplitude;
      const pulse = sig.wordPulse;

      // Decay wordPulse smoothly each frame
      sig.wordPulse = Math.max(0, sig.wordPulse * 0.88);
      if (pulse > 0.72 && lastWordPulse <= 0.72) {
        waves.push({ x: width * 0.5, y: height * 0.14, radius: 14, alpha: 0.75 });
      }
      lastWordPulse = pulse;

      const { rgb, accentRgb, core } = paletteFor(curState);
      const audioEnergy = curState === "speaking" || curState === "hearing" ? amp * 1.4 + pulse * 0.9 : 0;
      const speedBoost = (curState === "thinking" ? 1.65 : 1) + audioEnergy * 1.25;

      ctx.clearRect(0, 0, width, height);

      for (let i = waves.length - 1; i >= 0; i--) {
        const w = waves[i];
        w.radius += 6 + audioEnergy * 2;
        w.alpha *= 0.93;
        ctx.beginPath();
        ctx.arc(w.x, w.y, w.radius, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(${accentRgb}, ${(w.alpha * 0.65).toFixed(3)})`;
        ctx.lineWidth = 1.6;
        ctx.stroke();
        if (w.alpha < 0.03) waves.splice(i, 1);
      }

      if (!reducedMotion) {
        for (const n of nodes) {
          if (audioEnergy > 0.15) {
            n.charge = Math.min(1, n.charge + audioEnergy * 0.12);
          }

          if (curMode === "sand") {
            n.vy += 0.05 * speedBoost;
            n.vx *= 0.992;
            if (pointer.active) {
              const dx = n.x - pointer.x;
              const dy = n.y - pointer.y;
              const dist = Math.hypot(dx, dy) || 1;
              if (dist < 155) {
                const lift = ((155 - dist) / 155) * 0.62;
                n.vx += (dx / dist) * lift;
                n.vy -= lift * 1.5;
                n.charge = Math.min(1, n.charge + 0.09);
              }
            }
          } else if (curMode === "gravity") {
            const gx = pointer.active ? pointer.x : width * 0.5;
            const gy = pointer.active ? pointer.y : height * 0.45;
            const dx = gx - n.x;
            const dy = gy - n.y;
            const dist = Math.hypot(dx, dy) || 1;
            if (dist < 340 && dist > 26) {
              const pull = (pointer.active ? 0.1 : 0.022) * speedBoost;
              n.vx += (dx / dist) * pull - (dy / dist) * 0.038;
              n.vy += (dy / dist) * pull + (dx / dist) * 0.038;
              if (pointer.active && dist < 185) n.charge = Math.min(1, n.charge + 0.07);
            }
            n.vx *= 0.985;
            n.vy *= 0.985;
          } else {
            if (pointer.active) {
              const dx = n.x - pointer.x;
              const dy = n.y - pointer.y;
              const dist = Math.hypot(dx, dy) || 1;
              if (dist < 175) {
                const force = ((175 - dist) / 175) * 0.5;
                n.vx += (dx / dist) * force;
                n.vy += (dy / dist) * force;
                n.charge = Math.min(1, n.charge + 0.08);
              }
            }
            n.vx = Math.max(-2.5, Math.min(2.5, n.vx * 0.995));
            n.vy = Math.max(-2.5, Math.min(2.5, n.vy * 0.995));
          }

          n.x += n.vx * speedBoost;
          n.y += n.vy * speedBoost;
          n.charge = Math.max(0.28, n.charge * 0.985);

          if (curMode === "sand") {
            if (n.y > height - n.radius - 4) {
              n.y = height - n.radius - 4;
              n.vy *= -0.38;
              if (Math.abs(n.vy) < 0.25 && Math.random() < 0.015) {
                n.y = -4;
                n.x = Math.random() * width;
                n.vy = 0.6;
              }
            }
            if (n.x < 0) n.x = width;
            if (n.x > width) n.x = 0;
          } else {
            if (n.x < 0 || n.x > width) n.vx *= -1;
            if (n.y < 0 || n.y > height) n.vy *= -1;
            n.x = Math.max(0, Math.min(width, n.x));
            n.y = Math.max(0, Math.min(height, n.y));
          }
        }
      }

      const activeLinkDist = LINK_DIST + audioEnergy * 35;

      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i];
        for (let j = i + 1; j < nodes.length; j++) {
          const b = nodes[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const dist = Math.hypot(dx, dy);
          if (dist < activeLinkDist) {
            const alpha = (1 - dist / activeLinkDist) * (0.52 + audioEnergy * 0.35) * ((a.charge + b.charge) * 0.72);
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.strokeStyle = `rgba(${rgb}, ${Math.min(0.95, alpha).toFixed(3)})`;
            ctx.lineWidth = 1.05 + audioEnergy * 0.8;
            ctx.stroke();
          }
        }

        if (pointer.active) {
          const pd = Math.hypot(a.x - pointer.x, a.y - pointer.y);
          if (pd < activeLinkDist * 1.2) {
            const pAlpha = (1 - pd / (activeLinkDist * 1.2)) * 0.72;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(pointer.x, pointer.y);
            ctx.strokeStyle = `rgba(${accentRgb}, ${pAlpha.toFixed(3)})`;
            ctx.lineWidth = 1.1;
            ctx.stroke();
          }
        }
      }

      for (const n of nodes) {
        const r = n.radius + n.charge * 1.1 + audioEnergy * 1.4;
        ctx.beginPath();
        ctx.arc(n.x, n.y, r * 2.4, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${rgb}, ${Math.min(0.32, n.charge * 0.16 + audioEnergy * 0.1).toFixed(3)})`;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
        ctx.fillStyle = n.charge > 0.72 ? core : `rgba(${rgb}, ${(0.55 + n.charge * 0.45).toFixed(2)})`;
        ctx.fill();
      }

      if (!reducedMotion) {
        rafId = requestAnimationFrame(renderFrame);
      }
    };

    renderFrame();

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerleave", onLeave);
      window.removeEventListener("pointerdown", onDown);
    };
  }, [audioSignalRef]);

  return <canvas ref={canvasRef} className="synapse-mesh-canvas" aria-hidden="true" />;
}
