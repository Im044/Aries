import { FormEvent, useEffect, useRef, useState } from "react";
import { Activity, Cpu, Mic, MicOff, Send, Shield, Volume2, VolumeX } from "lucide-react";

interface Message {
  role: "user" | "assistant";
  content: string;
}

interface StatusData {
  agent: string;
  version: string;
  backends: {
    omniroute: { reachable: boolean; combo: string };
    gemini: { configured: boolean; model: string };
    ollama: { reachable: boolean; local_model: string };
  };
  hardware: {
    cpu_percent: number;
    ram_used_gb: number;
    ram_total_gb: number;
    gpu: { name: string; vram_used_gb: number; vram_total_gb: number; utilization_percent: number } | null;
  };
}

export default function App() {
  const [messages, setMessages] = useState<Message[]>([
    { role: "assistant", content: "Aries online. Voice, OmniRoute, Gemini, and local Ollama systems standing by." }
  ]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [voiceOut, setVoiceOut] = useState(true);
  const [listening, setListening] = useState(false);
  const [status, setStatus] = useState<StatusData | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const fetchStatus = async () => {
      try {
        const res = await fetch("/v1/aries/status");
        if (res.ok) setStatus(await res.json());
      } catch {
        // Ignore transient offline polls
      }
    };
    fetchStatus();
    const timer = setInterval(fetchStatus, 5000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  async function speakText(text: string) {
    if (!voiceOut || !text.trim()) return;
    try {
      const r = await fetch("/v1/aries/speak", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: text.slice(0, 800) })
      });
      if (r.ok) {
        const blob = await r.blob();
        const audio = new Audio(URL.createObjectURL(blob));
        await audio.play();
      }
    } catch {
      // Browser speech synthesis fallback
      if ("speechSynthesis" in window) {
        window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
      }
    }
  }

  async function sendPrompt(text: string) {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    const next: Message[] = [...messages, { role: "user", content: trimmed }];
    setMessages([...next, { role: "assistant", content: "" }]);
    setInput("");
    setBusy(true);

    try {
      const res = await fetch("/v1/aries/reply/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversation_id: "hud", messages: next })
      });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let full = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        full += decoder.decode(value, { stream: true });
        setMessages([...next, { role: "assistant", content: full }]);
      }
      await speakText(full);
    } catch (err) {
      setMessages([...next, { role: "assistant", content: `Connection error: ${String(err)}` }]);
    } finally {
      setBusy(false);
    }
  }

  function toggleMic() {
    const SpeechRec = (window as unknown as Record<string, unknown>).webkitSpeechRecognition ||
      (window as unknown as Record<string, unknown>).SpeechRecognition;
    if (!SpeechRec || typeof SpeechRec !== "function") {
      setMessages((m) => [...m, { role: "assistant", content: "Browser SpeechRecognition unavailable; use the desktop Orb for offline Whisper voice." }]);
      return;
    }
    const rec = new (SpeechRec as new () => { lang: string; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onend: () => void; start: () => void })();
    rec.lang = "en-US";
    setListening(true);
    rec.onresult = (e) => {
      const said = e.results[0][0].transcript;
      void sendPrompt(said);
    };
    rec.onend = () => setListening(false);
    rec.start();
  }

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendPrompt(input);
  };

  return (
    <div className="hud-shell">
      <header className="hud-header">
        <div className="brand">
          <div className={`orb-core ${busy ? "thinking" : listening ? "hearing" : "idle"}`} />
          <div>
            <h1>ARIES<span>™</span></h1>
            <p>Local-First Autonomous Voice Assistant</p>
          </div>
        </div>
        <div className="telemetry-pills">
          <span className={`pill ${status?.backends.omniroute.reachable ? "ok" : "warn"}`}>
            OmniRoute {status?.backends.omniroute.reachable ? "ONLINE" : "OFFLINE"}
          </span>
          <span className={`pill ${status?.backends.gemini.configured ? "ok" : "muted"}`}>
            Gemini {status?.backends.gemini.configured ? "READY" : "KEY NEEDED"}
          </span>
          <span className={`pill ${status?.backends.ollama.reachable ? "ok" : "warn"}`}>
            Ollama {status?.backends.ollama.local_model ?? "qwen3.5:2b"}
          </span>
          {status?.hardware.gpu && (
            <span className="pill gpu">
              <Cpu size={13} /> {status.hardware.gpu.name.replace("NVIDIA GeForce ", "")} {status.hardware.gpu.vram_used_gb}/{status.hardware.gpu.vram_total_gb}GB
            </span>
          )}
          <span className="pill muted">
            <Activity size={13} /> RAM {status?.hardware.ram_used_gb ?? "--"}/{status?.hardware.ram_total_gb ?? "--"}GB
          </span>
        </div>
      </header>

      <main className="chat-log">
        {messages.map((m, idx) => (
          <div key={idx} className={`bubble ${m.role}`}>
            <span className="role-tag">{m.role === "user" ? "YOU" : "ARIES"}</span>
            <p>{m.content || "..."}</p>
          </div>
        ))}
        <div ref={bottomRef} />
      </main>

      <footer className="hud-footer">
        <div className="quick-actions">
          {["What time is it?", "System stats", "What's on my screen?"].map((q) => (
            <button key={q} type="button" className="chip" onClick={() => void sendPrompt(q)}>
              {q}
            </button>
          ))}
        </div>
        <form className="input-bar" onSubmit={handleSubmit}>
          <button type="button" className={`icon-btn ${listening ? "active" : ""}`} onClick={toggleMic} title="Voice Input">
            {listening ? <Mic size={18} /> : <MicOff size={18} />}
          </button>
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask Aries anything, or say 'Aries' to the desktop orb..."
          />
          <button type="button" className="icon-btn" onClick={() => setVoiceOut((v) => !v)} title="Toggle Voice Output">
            {voiceOut ? <Volume2 size={18} /> : <VolumeX size={18} />}
          </button>
          <button type="submit" className="send-btn" disabled={busy}>
            <Send size={16} /> Send
          </button>
        </form>
        <div className="security-note">
          <Shield size={12} /> Localhost-only (127.0.0.1) · Secret redaction &amp; local vision enabled · © 2026 Muhammed Muffasil (@Im044)
        </div>
      </footer>
    </div>
  );
}
