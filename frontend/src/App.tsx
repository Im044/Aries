import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Check,
  CheckCircle2,
  Command,
  Copy,
  Cpu,
  History,
  Loader2,
  Mic,
  MicOff,
  PanelLeft,
  PanelRight,
  Plus,
  Send,
  Shield,
  Sliders,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
  Wrench,
  XCircle,
} from "lucide-react";
import { AiCoreOrb } from "./components/AiCoreOrb";
import { CommandPalette, type PaletteCommand } from "./components/CommandPalette";
import { InspectorDrawer, type InspectorTab } from "./components/InspectorDrawer";
import { MarkdownView } from "./components/MarkdownView";
import { SynapseMesh, type PhysicsMode } from "./components/SynapseMesh";
import { ToolCard } from "./components/ToolCard";
import type {
  ActionLogEntry,
  AriesSettings,
  AudioSignal,
  MemoryItem,
  Message,
  OrbState,
  SessionMeta,
  SkillMeta,
  StatusData,
  StreamEvent,
  ToolCardData,
} from "./types";

const INITIAL_GREETING: Message = {
  role: "assistant",
  content:
    "ARIES AI v0.3.0 online. Autonomous AI Command Cockpit, audio-synced Synapse Mesh, and 5 pre-built SOC & system skills standing by.",
};

function makeSessionId(): string {
  return `hud-${Date.now().toString(36)}`;
}

export default function App() {
  const [sessionId, setSessionId] = useState<string>("hud");
  const [sessions, setSessions] = useState<readonly SessionMeta[]>([]);
  const [messages, setMessages] = useState<readonly Message[]>([INITIAL_GREETING]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [voiceOut, setVoiceOut] = useState(true);
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [status, setStatus] = useState<StatusData | null>(null);
  const [memories, setMemories] = useState<readonly MemoryItem[]>([]);
  const [actions, setActions] = useState<readonly ActionLogEntry[]>([]);
  const [skills, setSkills] = useState<readonly SkillMeta[]>([]);
  const [settings, setSettings] = useState<AriesSettings | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("telemetry");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [physicsMode, setPhysicsMode] = useState<PhysicsMode>("gravity");
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const [expandedTool, setExpandedTool] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [clock, setClock] = useState(() => new Date().toLocaleTimeString("en-GB", { hour12: false }));

  const bottomRef = useRef<HTMLDivElement>(null);
  const audioSignalRef = useRef<AudioSignal>({
    amplitude: 0,
    wordPulse: 0,
    pitchRatio: 0.5,
    speakingWord: "",
  });

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2800);
  }, []);

  useEffect(() => {
    const id = setInterval(() => {
      setClock(new Date().toLocaleTimeString("en-GB", { hour12: false }));
    }, 1000);
    return () => clearInterval(id);
  }, []);

  const refreshSidebarData = useCallback(async () => {
    try {
      const [sRes, mRes, aRes, cfgRes, skRes] = await Promise.all([
        fetch("/v1/aries/sessions"),
        fetch("/v1/aries/memory"),
        fetch("/v1/aries/actions?limit=25"),
        fetch("/v1/aries/settings"),
        fetch("/v1/aries/skills"),
      ]);
      if (sRes.ok) {
        const sData = (await sRes.json()) as { sessions: SessionMeta[] };
        setSessions(sData.sessions ?? []);
      }
      if (mRes.ok) {
        const mData = (await mRes.json()) as { memories: MemoryItem[] };
        setMemories(mData.memories ?? []);
      }
      if (aRes.ok) {
        const aData = (await aRes.json()) as { actions: ActionLogEntry[] };
        setActions(aData.actions ?? []);
      }
      if (cfgRes.ok) {
        const cfgData = (await cfgRes.json()) as AriesSettings;
        setSettings(cfgData);
        setPhysicsMode(cfgData.physics_mode);
        setVoiceOut(cfgData.voice_enabled);
      }
      if (skRes.ok) {
        const skData = (await skRes.json()) as { skills: SkillMeta[] };
        setSkills(skData.skills ?? []);
      }
    } catch {
      // Ignore transient offline polls
    }
  }, []);

  useEffect(() => {
    const fetchStatus = async () => {
      try {
        const res = await fetch("/v1/aries/status");
        if (res.ok) setStatus((await res.json()) as StatusData);
      } catch {
        // Ignore transient offline polls
      }
    };
    void fetchStatus();
    void refreshSidebarData();
    const timer = setInterval(() => {
      void fetchStatus();
    }, 4500);
    return () => clearInterval(timer);
  }, [refreshSidebarData]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const speakWithWebSpeech = useCallback((text: string) => {
    if (!("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text.slice(0, 800));
    utter.onstart = () => setSpeaking(true);
    utter.onboundary = (evt) => {
      audioSignalRef.current.wordPulse = 1.0;
      audioSignalRef.current.amplitude = 0.72;
      if (typeof evt.charIndex === "number") {
        const slice = text.slice(evt.charIndex).split(/\s+/)[0] ?? "";
        audioSignalRef.current.speakingWord = slice;
      }
    };
    utter.onend = () => {
      setSpeaking(false);
      audioSignalRef.current.amplitude = 0;
      audioSignalRef.current.speakingWord = "";
    };
    utter.onerror = () => {
      setSpeaking(false);
      audioSignalRef.current.amplitude = 0;
    };
    window.speechSynthesis.speak(utter);
  }, []);

  const speakText = useCallback(
    async (text: string, force = false) => {
      if ((!voiceOut && !force) || !text.trim()) return;
      try {
        const r = await fetch("/v1/aries/speak", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: text.slice(0, 800) }),
        });
        if (!r.ok) throw new Error("TTS unavailable");

        const blob = await r.blob();
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        audio.crossOrigin = "anonymous";

        let ctx: AudioContext | null = null;
        let raf = 0;
        try {
          ctx = new AudioContext();
          const source = ctx.createMediaElementSource(audio);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 64;
          source.connect(analyser);
          analyser.connect(ctx.destination);
          const bins = new Uint8Array(analyser.frequencyBinCount);

          const pump = () => {
            analyser.getByteFrequencyData(bins);
            let sum = 0;
            for (let i = 0; i < bins.length; i++) sum += bins[i];
            const amp = Math.min(1, sum / (bins.length * 95));
            audioSignalRef.current.amplitude = amp;
            if (amp > 0.42) audioSignalRef.current.wordPulse = Math.max(audioSignalRef.current.wordPulse, amp);
            raf = requestAnimationFrame(pump);
          };
          audio.onplay = () => {
            setSpeaking(true);
            pump();
          };
        } catch {
          audio.onplay = () => {
            setSpeaking(true);
            audioSignalRef.current.amplitude = 0.6;
          };
        }

        const cleanup = () => {
          cancelAnimationFrame(raf);
          setSpeaking(false);
          audioSignalRef.current.amplitude = 0;
          URL.revokeObjectURL(url);
          if (ctx && ctx.state !== "closed") void ctx.close();
        };
        audio.onended = cleanup;
        audio.onerror = cleanup;
        await audio.play();
      } catch {
        speakWithWebSpeech(text);
      }
    },
    [speakWithWebSpeech, voiceOut]
  );

  const sendPrompt = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || busy) return;

      const userMsg: Message = { role: "user", content: trimmed };
      const nextHistory: Message[] = [...messages, userMsg];
      setMessages([...nextHistory, { role: "assistant", content: "", tools: [], cards: [] }]);
      setInput("");
      setBusy(true);

      try {
        const payloadMessages = nextHistory.map((m) => ({ role: m.role, content: m.content }));
        const res = await fetch("/v1/aries/reply/events", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ conversation_id: sessionId, messages: payloadMessages }),
        });
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let fullText = "";
        let tools: NonNullable<Message["tools"]> = [];
        let cards: ToolCardData[] = [];
        let confirmation: Message["confirmation"] | undefined;

        const syncAssistant = () => {
          setMessages([
            ...nextHistory,
            { role: "assistant", content: fullText, tools: [...tools], cards: [...cards], confirmation },
          ]);
        };

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";

          for (const line of lines) {
            const raw = line.trim();
            if (!raw) continue;
            const evt = JSON.parse(raw) as StreamEvent;
            if (evt.type === "token") {
              fullText += evt.text;
              syncAssistant();
            } else if (evt.type === "tool_start") {
              tools = [...tools, { name: evt.name, args: evt.args, status: "running" }];
              syncAssistant();
            } else if (evt.type === "tool_end") {
              tools = tools.map((t) =>
                t.name === evt.name && t.status === "running"
                  ? { ...t, status: "done", summary: evt.summary }
                  : t
              );
              if (evt.card_type && evt.payload) {
                cards = [...cards, { title: evt.name, cardType: evt.card_type, payload: evt.payload }];
              }
              syncAssistant();
            } else if (evt.type === "confirmation") {
              fullText = evt.prompt;
              confirmation = { kind: evt.kind, prompt: evt.prompt };
              syncAssistant();
            } else if (evt.type === "done" && evt.text && !fullText) {
              fullText = evt.text;
              syncAssistant();
            }
          }
        }
        await speakText(fullText);
        await refreshSidebarData();
      } catch (err) {
        setMessages([
          ...nextHistory,
          { role: "assistant", content: `Connection error: ${String(err)}` },
        ]);
      } finally {
        setBusy(false);
      }
    },
    [busy, messages, refreshSidebarData, sessionId, speakText]
  );

  const runDirectSkill = useCallback(
    async (skillId: string, title: string, inputText = "") => {
      if (busy) return;
      const userMsg: Message = { role: "user", content: `Run skill: ${title}` };
      const nextHistory: Message[] = [...messages, userMsg];
      setMessages([...nextHistory, { role: "assistant", content: `Running ${title}...`, tools: [{ name: skillId, args: {}, status: "running" }] }]);
      setBusy(true);
      try {
        const res = await fetch("/v1/aries/skills/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ skill_id: skillId, input_text: inputText, conversation_id: sessionId }),
        });
        const data = (await res.json()) as { summary?: string; card_type?: string; payload?: Record<string, unknown>; detail?: string };
        if (!res.ok) throw new Error(data.detail ?? `HTTP ${res.status}`);

        const card: ToolCardData[] = data.card_type && data.payload
          ? [{ title, cardType: data.card_type, payload: data.payload }]
          : [];
        const replyText = data.summary ?? "Skill executed.";
        setMessages([
          ...nextHistory,
          {
            role: "assistant",
            content: replyText,
            tools: [{ name: skillId, args: {}, status: "done", summary: replyText }],
            cards: card,
          },
        ]);
        showToast(`${title} completed`);
        await speakText(replyText);
        await refreshSidebarData();
      } catch (err) {
        setMessages([...nextHistory, { role: "assistant", content: `Skill error: ${String(err)}` }]);
      } finally {
        setBusy(false);
      }
    },
    [busy, messages, refreshSidebarData, sessionId, showToast, speakText]
  );

  const handleKillProcess = useCallback(
    async (pid: number, name: string) => {
      try {
        const res = await fetch("/v1/aries/process/kill", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pid }),
        });
        const data = (await res.json()) as { status?: string; detail?: string };
        showToast(res.ok ? (data.status ?? `Stopped ${name}`) : (data.detail ?? "Failed"));
        await refreshSidebarData();
      } catch (err) {
        showToast(String(err));
      }
    },
    [refreshSidebarData, showToast]
  );

  async function resolveConfirmation(msgIdx: number, decision: "approve" | "deny") {
    try {
      const res = await fetch("/v1/aries/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversation_id: sessionId, decision }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as { text: string };
      setMessages((prev) => [
        ...prev.map((m, idx) =>
          idx === msgIdx && m.confirmation
            ? {
                ...m,
                confirmation: {
                  ...m.confirmation,
                  resolved: decision === "approve" ? ("approved" as const) : ("denied" as const),
                },
              }
            : m
        ),
        { role: "assistant", content: data.text },
      ]);
      await refreshSidebarData();
    } catch {
      // Ignore transient failure
    }
  }

  const loadSession = useCallback(async (id: string) => {
    try {
      const res = await fetch(`/v1/aries/sessions/${encodeURIComponent(id)}`);
      if (!res.ok) return;
      const data = (await res.json()) as { id: string; messages: Message[] };
      setSessionId(data.id);
      setMessages(data.messages.length ? data.messages : [INITIAL_GREETING]);
    } catch {
      // Ignore
    }
  }, []);

  const startNewSession = useCallback(() => {
    const id = makeSessionId();
    setSessionId(id);
    setMessages([INITIAL_GREETING]);
    showToast("Started new session");
  }, [showToast]);

  async function handleDeleteSession(id: string) {
    await fetch(`/v1/aries/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (id === sessionId) startNewSession();
    await refreshSidebarData();
  }

  async function handleAddMemory(key: string, value: string, category: string) {
    await fetch("/v1/aries/memory", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, value, category }),
    });
    showToast(`Saved memory '${key}'`);
    await refreshSidebarData();
  }

  async function handleDeleteMemory(key: string) {
    await fetch(`/v1/aries/memory/${encodeURIComponent(key)}`, { method: "DELETE" });
    showToast(`Removed memory '${key}'`);
    await refreshSidebarData();
  }

  const handleSaveSettings = useCallback(
    async (patch: Record<string, unknown>) => {
      const res = await fetch("/v1/aries/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        const updated = (await res.json()) as AriesSettings;
        setSettings(updated);
        setPhysicsMode(updated.physics_mode);
        setVoiceOut(updated.voice_enabled);
        showToast("Settings updated");
      }
    },
    [showToast]
  );

  async function handleTestNtfy(): Promise<string> {
    try {
      const res = await fetch("/v1/aries/test-ntfy", { method: "POST" });
      const data = (await res.json()) as { status?: string; detail?: string };
      return res.ok ? (data.status ?? "Sent.") : (data.detail ?? "Failed");
    } catch (err) {
      return String(err);
    }
  }

  async function copyMessage(idx: number, content: string) {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedIdx(idx);
      setTimeout(() => setCopiedIdx(null), 1500);
    } catch {
      // Clipboard unavailable
    }
  }

  function toggleMic() {
    const SpeechRec =
      (window as unknown as Record<string, unknown>).webkitSpeechRecognition ||
      (window as unknown as Record<string, unknown>).SpeechRecognition;
    if (!SpeechRec || typeof SpeechRec !== "function") {
      setMessages((m) => [
        ...m,
        {
          role: "assistant",
          content: "Browser SpeechRecognition unavailable; use the desktop Orb for offline Whisper voice.",
        },
      ]);
      return;
    }
    const rec = new (SpeechRec as new () => {
      lang: string;
      onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
      onend: () => void;
      start: () => void;
    })();
    rec.lang = "en-US";
    setListening(true);
    rec.onresult = (e) => {
      const said = e.results[0][0].transcript;
      void sendPrompt(said);
    };
    rec.onend = () => setListening(false);
    rec.start();
  }

  const paletteCommands: readonly PaletteCommand[] = useMemo(() => {
    const skillCmds: PaletteCommand[] = skills.map((sk) => ({
      id: `skill-${sk.id}`,
      label: `Skill: ${sk.name}`,
      category: "AI Skill",
      keywords: sk.description,
      run: () => void runDirectSkill(sk.id, sk.name),
    }));
    const sessionCmds: PaletteCommand[] = sessions.slice(0, 6).map((s) => ({
      id: `sess-${s.id}`,
      label: `Session: ${s.title}`,
      category: "Session",
      run: () => void loadSession(s.id),
    }));
    return [
      ...skillCmds,
      { id: "new-session", label: "Start New Session", category: "Session", run: startNewSession },
      {
        id: "route-auto",
        label: "Routing: Auto (OmniRoute -> Gemini -> Ollama)",
        category: "Model",
        run: () => void handleSaveSettings({ routing_mode: "auto" }),
      },
      {
        id: "route-ollama",
        label: "Routing: Local-Only Privacy (Ollama)",
        category: "Model",
        run: () => void handleSaveSettings({ routing_mode: "ollama" }),
      },
      {
        id: "open-mem",
        label: "Open Memory Manager (Mem)",
        category: "Inspector",
        run: () => {
          setInspectorTab("memory");
          setInspectorOpen(true);
        },
      },
      {
        id: "open-audit",
        label: "Open Security Audit Log",
        category: "Inspector",
        run: () => {
          setInspectorTab("audit");
          setInspectorOpen(true);
        },
      },
      {
        id: "open-settings",
        label: "Open Inference & Voice Config",
        category: "Config",
        run: () => {
          setInspectorTab("settings");
          setInspectorOpen(true);
        },
      },
      ...sessionCmds,
    ];
  }, [handleSaveSettings, loadSession, runDirectSkill, sessions, skills, startNewSession]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendPrompt(input);
  };

  const orbState: OrbState = speaking ? "speaking" : busy ? "thinking" : listening ? "hearing" : "idle";

  const cyclePhysics = () => {
    const next: PhysicsMode = physicsMode === "gravity" ? "sand" : physicsMode === "sand" ? "orbit" : "gravity";
    setPhysicsMode(next);
    void handleSaveSettings({ physics_mode: next });
  };

  return (
    <>
      <SynapseMesh state={orbState} mode={physicsMode} audioSignalRef={audioSignalRef} />
      <div className="cockpit-root">
        <header className="hud-header">
          <div className="brand-group">
            <button
              type="button"
              className="icon-btn compact"
              onClick={() => setSidebarOpen((v) => !v)}
              title="Toggle Sessions"
            >
              <PanelLeft size={16} />
            </button>
            <AiCoreOrb state={orbState} audioSignalRef={audioSignalRef} size={42} />
            <div className="brand-copy">
              <h1>
                ARIES <em>AI</em> <span>v{status?.version ?? "0.3.0"}</span>
              </h1>
              <p>■ Autonomous AI Command Cockpit · {clock} LOC</p>
            </div>
          </div>

          <div className="telemetry-pills">
            <button
              type="button"
              className="pill physics-pill"
              onClick={cyclePhysics}
              title="Switch Synapse Mesh Physics Mode (Gravity / Sand / Orbit)"
            >
              <Sparkles size={12} /> {physicsMode.toUpperCase()}
            </button>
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
                <Cpu size={13} /> {status.hardware.gpu.name.replace("NVIDIA GeForce ", "")}{" "}
                {status.hardware.gpu.vram_used_gb}/{status.hardware.gpu.vram_total_gb}GB
              </span>
            )}
            <span className="pill muted">
              <Activity size={13} /> RAM {status?.hardware.ram_used_gb ?? "--"}/{status?.hardware.ram_total_gb ?? "--"}GB
            </span>
            <button type="button" className="icon-btn compact" onClick={() => setPaletteOpen(true)} title="Command Palette (Ctrl+K)">
              <Command size={14} /> <span className="kbd">Ctrl+K</span>
            </button>
            <button
              type="button"
              className={`icon-btn compact ${inspectorOpen && inspectorTab === "settings" ? "active" : ""}`}
              onClick={() => {
                setInspectorTab("settings");
                setInspectorOpen(true);
              }}
              title="ARIES AI Config"
            >
              <Sliders size={15} />
            </button>
            <button
              type="button"
              className={`icon-btn compact ${inspectorOpen ? "active" : ""}`}
              onClick={() => setInspectorOpen((v) => !v)}
              title="Toggle Inspector"
            >
              <PanelRight size={16} />
            </button>
          </div>
        </header>

        <div className="cockpit-body">
          {sidebarOpen && (
            <aside className="sessions-sidebar" aria-label="Conversation Sessions">
              <div className="sidebar-head">
                <span><History size={14} /> Sessions</span>
                <button type="button" className="chip-btn" onClick={startNewSession}>
                  <Plus size={13} /> New
                </button>
              </div>
              <div className="session-list">
                {sessions.length === 0 && (
                  <p className="empty-hint">Active session will appear here after your first prompt.</p>
                )}
                {sessions.map((s) => (
                  <div key={s.id} className={`session-row ${s.id === sessionId ? "active" : ""}`}>
                    <button type="button" className="session-select" onClick={() => void loadSession(s.id)}>
                      <span className="session-title">{s.title}</span>
                      <span className="session-meta">{s.message_count} msgs</span>
                    </button>
                    <button
                      type="button"
                      className="trash-btn"
                      onClick={() => void handleDeleteSession(s.id)}
                      title="Delete session"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
              </div>
            </aside>
          )}

          <main className="command-stage">
            <div className="chat-log">
              {messages.map((m, idx) => (
                <div key={idx} className={`bubble ${m.role}`}>
                  <div className="bubble-head">
                    <span className="role-tag">{m.role === "user" ? "OPERATOR" : "ARIES AI"}</span>
                    {m.role === "assistant" && m.content && (
                      <div className="msg-actions">
                        <button
                          type="button"
                          className="msg-action-btn"
                          onClick={() => void speakText(m.content, true)}
                          title="Speak message"
                        >
                          <Volume2 size={12} />
                        </button>
                        <button
                          type="button"
                          className="msg-action-btn"
                          onClick={() => void copyMessage(idx, m.content)}
                          title="Copy message"
                        >
                          {copiedIdx === idx ? <Check size={12} /> : <Copy size={12} />}
                        </button>
                      </div>
                    )}
                  </div>
                  {m.tools && m.tools.length > 0 && (
                    <div className="tool-trace-row">
                      {m.tools.map((t, tIdx) => {
                        const key = `${idx}-${tIdx}`;
                        const isExpanded = expandedTool === key;
                        return (
                          <div key={key} className="tool-wrap">
                            <button
                              type="button"
                              className={`tool-badge ${t.status}`}
                              onClick={() => setExpandedTool(isExpanded ? null : key)}
                            >
                              {t.status === "running" ? <Loader2 size={12} className="spin" /> : <Wrench size={12} />}
                              {t.name}
                            </button>
                            {isExpanded && t.summary && <div className="tool-detail">{t.summary}</div>}
                          </div>
                        );
                      })}
                    </div>
                  )}
                  <MarkdownView content={m.content} />
                  {m.cards &&
                    m.cards.map((card, cIdx) => (
                      <ToolCard key={cIdx} card={card} onKillProcess={handleKillProcess} />
                    ))}
                  {m.confirmation && !m.confirmation.resolved && (
                    <div className="confirm-card">
                      <span>Confirmation Gate ({m.confirmation.kind.toUpperCase()})</span>
                      <div className="confirm-actions">
                        <button
                          type="button"
                          className="btn-approve"
                          onClick={() => void resolveConfirmation(idx, "approve")}
                        >
                          <CheckCircle2 size={14} /> Approve
                        </button>
                        <button
                          type="button"
                          className="btn-deny"
                          onClick={() => void resolveConfirmation(idx, "deny")}
                        >
                          <XCircle size={14} /> Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
              <div ref={bottomRef} />
            </div>

            <footer className="hud-footer">
              <div className="quick-actions">
                <button type="button" className="chip" onClick={() => void runDirectSkill("soc_threat_triage", "SOC & Threat Triage")}>
                  SOC Triage
                </button>
                <button type="button" className="chip" onClick={() => void runDirectSkill("network_port_guardian", "Network & Port Guardian")}>
                  Port Guardian
                </button>
                <button type="button" className="chip" onClick={() => void runDirectSkill("system_health_optimizer", "System Health & Optimizer")}>
                  System Optimizer
                </button>
                <button type="button" className="chip" onClick={() => void sendPrompt("What time is it?")}>
                  What time is it?
                </button>
                <button type="button" className="chip" onClick={() => void sendPrompt("What's on my screen?")}>
                  Screen Vision
                </button>
              </div>
              <form className="input-bar" onSubmit={handleSubmit}>
                <button
                  type="button"
                  className={`icon-btn ${listening ? "active" : ""}`}
                  onClick={toggleMic}
                  title="Voice Input"
                >
                  {listening ? <Mic size={18} /> : <MicOff size={18} />}
                </button>
                <input
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="Command ARIES AI, run SOC triage, or press Ctrl+K..."
                />
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => {
                    const next = !voiceOut;
                    setVoiceOut(next);
                    void handleSaveSettings({ voice_enabled: next });
                  }}
                  title="Toggle Voice Output"
                >
                  {voiceOut ? <Volume2 size={18} /> : <VolumeX size={18} />}
                </button>
                <button type="submit" className="send-btn" disabled={busy}>
                  <Send size={16} /> Send
                </button>
              </form>
              <div className="security-note">
                <Shield size={12} /> Localhost-only (127.0.0.1) · ARIES AI v0.3 · Secret redaction, local memory &amp; vision enabled · © 2026 Muhammed Muffasil (@Im044)
              </div>
            </footer>
          </main>

          <InspectorDrawer
            open={inspectorOpen}
            tab={inspectorTab}
            onTabChange={setInspectorTab}
            onClose={() => setInspectorOpen(false)}
            status={status}
            memories={memories}
            actions={actions}
            settings={settings}
            onAddMemory={handleAddMemory}
            onDeleteMemory={handleDeleteMemory}
            onSaveSettings={handleSaveSettings}
            onTestNtfy={handleTestNtfy}
          />
        </div>

        <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={paletteCommands} />
        {toast && <div className="toast-banner" role="status">{toast}</div>}
      </div>
    </>
  );
}
