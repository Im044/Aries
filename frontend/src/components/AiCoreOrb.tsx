import { useEffect, useRef, useState, type MutableRefObject } from "react";
import type { AudioSignal, OrbState } from "../types";

interface AiCoreOrbProps {
  readonly state: OrbState;
  readonly audioSignalRef: MutableRefObject<AudioSignal>;
  readonly size?: number;
}

/** AI Core Visualizer Orb with live mic spectrum and phonetic word-boundary cadence ring. */
export function AiCoreOrb({ state, audioSignalRef, size = 44 }: AiCoreOrbProps) {
  const [levels, setLevels] = useState<readonly number[]>([0.25, 0.45, 0.7, 0.45, 0.25]);
  const [cadenceScale, setCadenceScale] = useState(1);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (state !== "speaking" && state !== "hearing") {
      setCadenceScale(1);
      return;
    }
    let active = true;
    const tick = () => {
      if (!active) return;
      const sig = audioSignalRef.current;
      const boost = Math.min(0.32, sig.amplitude * 0.28 + sig.wordPulse * 0.22);
      setCadenceScale(1 + boost);
      rafRef.current = requestAnimationFrame(tick);
    };
    tick();
    return () => {
      active = false;
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [audioSignalRef, state]);

  useEffect(() => {
    if (state !== "hearing") return;

    let cancelled = false;
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let micRaf: number | null = null;

    async function startSpectrum() {
      if (!navigator.mediaDevices?.getUserMedia) return;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        ctx = new AudioContext();
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 32;
        source.connect(analyser);
        const bins = new Uint8Array(analyser.frequencyBinCount);

        const tick = () => {
          if (cancelled) return;
          analyser.getByteFrequencyData(bins);
          let sum = 0;
          let maxBin = 0;
          let maxIdx = 0;
          for (let i = 0; i < bins.length; i++) {
            sum += bins[i];
            if (bins[i] > maxBin) {
              maxBin = bins[i];
              maxIdx = i;
            }
          }
          audioSignalRef.current.amplitude = Math.min(1, sum / (bins.length * 110));
          audioSignalRef.current.pitchRatio = bins.length > 1 ? maxIdx / (bins.length - 1) : 0.5;
          setLevels([1, 2, 4, 6, 8].map((idx) => Math.max(0.18, (bins[idx] ?? 0) / 255)));
          micRaf = requestAnimationFrame(tick);
        };
        tick();
      } catch {
        // Mic permission denied or unavailable; fallback to CSS pulse
      }
    }

    void startSpectrum();
    return () => {
      cancelled = true;
      if (micRaf !== null) cancelAnimationFrame(micRaf);
      audioSignalRef.current.amplitude = 0;
      stream?.getTracks().forEach((t) => t.stop());
      if (ctx && ctx.state !== "closed") void ctx.close();
    };
  }, [audioSignalRef, state]);

  return (
    <div className={`ai-core-wrap ${state}`} style={{ width: size, height: size }}>
      <svg viewBox="0 0 64 64" className="ai-core-svg" aria-hidden="true">
        <defs>
          <radialGradient id="ariesCore" cx="35%" cy="35%" r="65%">
            <stop offset="0%" stopColor={state === "thinking" ? "#bae6fd" : state === "hearing" ? "#fef08a" : "#e0dedd"} />
            <stop offset="55%" stopColor={state === "thinking" ? "#0284c7" : state === "hearing" ? "#f59e0b" : "#b42625"} />
            <stop offset="100%" stopColor={state === "thinking" ? "#0c4a6e" : "#4a0b10"} />
          </radialGradient>
        </defs>
        <circle
          cx="32"
          cy="32"
          r="29"
          className="phonetic-ring"
          style={{ transform: `scale(${cadenceScale.toFixed(3)})`, transformOrigin: "32px 32px" }}
        />
        <circle cx="32" cy="32" r="27" className="orb-ring outer" />
        <circle cx="32" cy="32" r="21" className="orb-ring inner" />
        <circle
          cx="32"
          cy="32"
          r="15"
          fill="url(#ariesCore)"
          className="orb-sphere"
          style={{ transform: `scale(${(1 + (cadenceScale - 1) * 0.5).toFixed(3)})`, transformOrigin: "32px 32px" }}
        />
      </svg>
      {state === "hearing" && (
        <div className="mic-spectrum" aria-hidden="true">
          {levels.map((lvl, idx) => (
            <span key={idx} style={{ transform: `scaleY(${lvl})` }} />
          ))}
        </div>
      )}
    </div>
  );
}
