import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  Cpu,
  History,
  Mic,
  MicOff,
  Plug,
  Send,
  Settings2,
  Shield,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";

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
  plugins_active?: number;
}

type HybridMode = "hybrid" | "cloud_first" | "local_only";

interface HybridProvider {
  id: string;
  name: string;
  configured: boolean;
  free_signup_url: string;
  model: string;
  healthy: boolean;
  last_latency_ms: number | null;
  cooldown_s: number;
}

interface HybridLastServed {
  provider: string;
  model: string;
  label: string;
  latency_ms: number;
  at: number;
}

interface HybridStatus {
  mode: HybridMode;
  local_model: string;
  privacy_local: boolean;
  zero_key_cloud: boolean;
  custom_base_url: string;
  custom_model: string;
  ollama_models: string[];
  providers: HybridProvider[];
  last_served: HybridLastServed | null;
}

interface HybridTestResult {
  ok: boolean;
  provider: string;
  model: string;
  latency_ms: number | null;
  error: string | null;
}

type PluginKind = "openai_bot" | "a2a_bot" | "webhook_bot" | "mcp_server";

interface PluginItem {
  id: string;
  name: string;
  kind: PluginKind;
  description?: string;
  enabled: boolean;
  has_secret?: boolean;
  base_url?: string;
  model?: string;
  system_prompt?: string;
  url?: string;
  command?: string;
  args?: string[];
  builtin_template?: boolean;
}

interface PluginTestResult {
  ok: boolean;
  latency_ms: number;
  detail: string;
  discovered_tools?: string[];
}

interface ActionEntry {
  ts: string;
  conversation_id: string;
  action: string;
  args: Record<string, unknown>;
  result: string;
}

const FALLBACK_LOCAL_MODELS = ["qwen3.5:2b", "qwen2.5-coder:3b", "qwen2.5:latest", "qwen3:0.6b"] as const;

const FALLBACK_PROVIDERS: HybridProvider[] = [
  { id: "groq", name: "Groq", configured: false, free_signup_url: "https://console.groq.com/keys", model: "llama-3.3-70b-versatile", healthy: false, last_latency_ms: null, cooldown_s: 0 },
  { id: "gemini", name: "Google Gemini", configured: false, free_signup_url: "https://aistudio.google.com/apikey", model: "gemini-2.5-flash", healthy: false, last_latency_ms: null, cooldown_s: 0 },
  { id: "cerebras", name: "Cerebras", configured: false, free_signup_url: "https://cloud.cerebras.ai/", model: "llama-3.3-70b", healthy: false, last_latency_ms: null, cooldown_s: 0 },
  { id: "openrouter", name: "OpenRouter", configured: false, free_signup_url: "https://openrouter.ai/keys", model: "openrouter/free", healthy: false, last_latency_ms: null, cooldown_s: 0 },
  { id: "nvidia", name: "NVIDIA NIM", configured: false, free_signup_url: "https://build.nvidia.com/", model: "meta/llama-3.3-70b-instruct", healthy: false, last_latency_ms: null, cooldown_s: 0 },
  { id: "mistral", name: "Mistral", configured: false, free_signup_url: "https://console.mistral.ai/api-keys", model: "mistral-small-latest", healthy: false, last_latency_ms: null, cooldown_s: 0 },
  { id: "custom", name: "Custom OpenAI-Compatible", configured: false, free_signup_url: "", model: "", healthy: false, last_latency_ms: null, cooldown_s: 0 },
  { id: "omniroute", name: "OmniRoute", configured: false, free_signup_url: "http://127.0.0.1:20128", model: "ultron-free", healthy: false, last_latency_ms: null, cooldown_s: 0 },
  { id: "pollinations", name: "Pollinations (Zero-Key)", configured: true, free_signup_url: "https://text.pollinations.ai/", model: "openai", healthy: true, last_latency_ms: null, cooldown_s: 0 },
];

const NO_KEY_PROVIDERS = new Set(["omniroute", "pollinations"]);

const PLUGIN_KIND_LABELS: Record<PluginKind, string> = {
  openai_bot: "OpenAI-Compatible Bot",
  a2a_bot: "A2A Agent",
  webhook_bot: "Webhook Bot",
  mcp_server: "MCP Server",
};

export default function App() {
  const [messages, setMessages] = useState<Message[]>([
    { role: "assistant", content: "Aries online. Hybrid Brain, free cloud APIs, AI bot plugins, and local Ollama systems standing by." },
  ]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [voiceOut, setVoiceOut] = useState(true);
  const [listening, setListening] = useState(false);
  const [status, setStatus] = useState<StatusData | null>(null);

  const [showHybrid, setShowHybrid] = useState(false);
  const [showPlugins, setShowPlugins] = useState(false);
  const [actions, setActions] = useState<ActionEntry[] | null>(null);

  const [hybridStatus, setHybridStatus] = useState<HybridStatus | null>(null);
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [customBaseUrl, setCustomBaseUrl] = useState("");
  const [customModel, setCustomModel] = useState("");
  const [providerBusy, setProviderBusy] = useState<Record<string, boolean>>({});
  const [providerFeedback, setProviderFeedback] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [hybridError, setHybridError] = useState("");

  const [plugins, setPlugins] = useState<PluginItem[]>([]);
  const [templates, setTemplates] = useState<PluginItem[]>([]);
  const [pluginBusy, setPluginBusy] = useState<Record<string, boolean>>({});
  const [pluginTests, setPluginTests] = useState<Record<string, PluginTestResult>>({});
  const [pluginError, setPluginError] = useState("");
  const [newPlugin, setNewPlugin] = useState({
    id: "",
    name: "",
    kind: "openai_bot" as PluginKind,
    description: "",
    base_url: "",
    model: "",
    url: "",
    command: "",
    argsText: "",
    system_prompt: "",
    secret: "",
  });

  const bottomRef = useRef<HTMLDivElement>(null);

  const refreshHybrid = useCallback(async (syncCustom = false) => {
    try {
      const res = await fetch("/v1/aries/hybrid");
      if (!res.ok) return;
      const data = (await res.json()) as HybridStatus;
      setHybridStatus(data);
      if (syncCustom) {
        setCustomBaseUrl(data.custom_base_url || "");
        setCustomModel(data.custom_model || "");
      }
    } catch {
      // Ignore transient offline polls
    }
  }, []);

  const refreshPlugins = useCallback(async () => {
    try {
      const res = await fetch("/v1/aries/plugins");
      if (!res.ok) return;
      const data = (await res.json()) as { plugins?: PluginItem[]; templates?: PluginItem[] };
      setPlugins(Array.isArray(data.plugins) ? data.plugins : []);
      setTemplates(Array.isArray(data.templates) ? data.templates : []);
    } catch {
      // Ignore transient offline polls
    }
  }, []);

  useEffect(() => {
    const fetchStatus = async () => {
      try {
        const res = await fetch("/v1/aries/status");
        if (res.ok) setStatus(await res.json());
      } catch {
        // Ignore transient offline polls
      }
    };
    void fetchStatus();
    void refreshHybrid(true);
    void refreshPlugins();
    const timer = setInterval(() => {
      void fetchStatus();
      void refreshHybrid(false);
    }, 5000);
    return () => clearInterval(timer);
  }, [refreshHybrid, refreshPlugins]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setShowHybrid(false);
        setShowPlugins(false);
        setActions(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function speakText(text: string) {
    if (!voiceOut || !text.trim()) return;
    try {
      const r = await fetch("/v1/aries/speak", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: text.slice(0, 800) }),
      });
      if (r.ok) {
        const blob = await r.blob();
        const audio = new Audio(URL.createObjectURL(blob));
        await audio.play();
      }
    } catch {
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
        body: JSON.stringify({ conversation_id: "hud", messages: next }),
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
      void refreshHybrid(false);
      await speakText(full);
    } catch (err) {
      setMessages([...next, { role: "assistant", content: `Connection error: ${String(err)}` }]);
    } finally {
      setBusy(false);
    }
  }

  function toggleMic() {
    const SpeechRec =
      (window as unknown as Record<string, unknown>).webkitSpeechRecognition ||
      (window as unknown as Record<string, unknown>).SpeechRecognition;
    if (!SpeechRec || typeof SpeechRec !== "function") {
      setMessages((m) => [
        ...m,
        { role: "assistant", content: "Browser SpeechRecognition unavailable; use the desktop Orb for offline Whisper voice." },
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

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendPrompt(input);
  };

  const saveHybridConfig = async (payload: Record<string, unknown>, syncCustom = false) => {
    setHybridError("");
    try {
      const r = await fetch("/v1/aries/hybrid", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((d as { detail?: string }).detail || `HTTP ${r.status}`);
      const data = d as HybridStatus;
      setHybridStatus(data);
      if (syncCustom) {
        setCustomBaseUrl(data.custom_base_url || "");
        setCustomModel(data.custom_model || "");
      }
      return data;
    } catch (e) {
      setHybridError((e as Error).message);
      return null;
    }
  };

  const saveProviderKey = async (providerId: string) => {
    const rawKey = (keyDrafts[providerId] ?? "").trim();
    const isCustom = providerId === "custom";
    if (!isCustom && !rawKey) return;
    setProviderBusy((b) => ({ ...b, [providerId]: true }));
    setProviderFeedback((f) => {
      const next = { ...f };
      delete next[providerId];
      return next;
    });
    const payload: Record<string, unknown> = {};
    if (rawKey) payload.api_keys = { [providerId]: rawKey };
    if (isCustom) {
      payload.custom_base_url = customBaseUrl.trim();
      payload.custom_model = customModel.trim();
    }
    const res = await saveHybridConfig(payload, isCustom);
    setProviderBusy((b) => ({ ...b, [providerId]: false }));
    if (res) {
      if (rawKey) setKeyDrafts((d) => ({ ...d, [providerId]: "" }));
      setProviderFeedback((f) => ({ ...f, [providerId]: { ok: true, text: "Saved" } }));
    } else {
      setProviderFeedback((f) => ({ ...f, [providerId]: { ok: false, text: "Save failed" } }));
    }
  };

  const testHybridProvider = async (providerId: string) => {
    setProviderBusy((b) => ({ ...b, [providerId]: true }));
    setProviderFeedback((f) => {
      const next = { ...f };
      delete next[providerId];
      return next;
    });
    try {
      const r = await fetch("/v1/aries/hybrid/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: providerId }),
      });
      const d = (await r.json().catch(() => ({}))) as Partial<HybridTestResult> & { detail?: string };
      if (!r.ok) throw new Error(d.detail || `HTTP ${r.status}`);
      const text = d.ok
        ? `Connected${d.latency_ms != null ? ` · ${d.latency_ms} ms` : ""}${d.model ? ` (${d.model})` : ""}`
        : d.error || "Connection failed";
      setProviderFeedback((f) => ({ ...f, [providerId]: { ok: Boolean(d.ok), text } }));
      void refreshHybrid(false);
    } catch (e) {
      setProviderFeedback((f) => ({ ...f, [providerId]: { ok: false, text: (e as Error).message } }));
    } finally {
      setProviderBusy((b) => ({ ...b, [providerId]: false }));
    }
  };

  const togglePlugin = async (p: PluginItem) => {
    setPluginError("");
    setPluginBusy((b) => ({ ...b, [p.id]: true }));
    try {
      const r = await fetch("/v1/aries/plugins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...p, enabled: !p.enabled }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((d as { detail?: string }).detail || `HTTP ${r.status}`);
      await refreshPlugins();
    } catch (e) {
      setPluginError((e as Error).message);
    } finally {
      setPluginBusy((b) => ({ ...b, [p.id]: false }));
    }
  };

  const testPluginById = async (id: string) => {
    setPluginError("");
    setPluginBusy((b) => ({ ...b, [id]: true }));
    try {
      const r = await fetch(`/v1/aries/plugins/${encodeURIComponent(id)}/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const d = (await r.json().catch(() => ({}))) as PluginTestResult & { detail?: string };
      if (!r.ok) throw new Error(d.detail || `HTTP ${r.status}`);
      setPluginTests((t) => ({ ...t, [id]: d }));
    } catch (e) {
      setPluginTests((t) => ({ ...t, [id]: { ok: false, latency_ms: 0, detail: (e as Error).message } }));
    } finally {
      setPluginBusy((b) => ({ ...b, [id]: false }));
    }
  };

  const deletePluginById = async (id: string) => {
    setPluginError("");
    setPluginBusy((b) => ({ ...b, [id]: true }));
    try {
      const r = await fetch(`/v1/aries/plugins/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((d as { detail?: string }).detail || `HTTP ${r.status}`);
      setPluginTests((t) => {
        const next = { ...t };
        delete next[id];
        return next;
      });
      await refreshPlugins();
    } catch (e) {
      setPluginError((e as Error).message);
    } finally {
      setPluginBusy((b) => ({ ...b, [id]: false }));
    }
  };

  const addTemplatePlugin = async (tpl: PluginItem) => {
    setPluginError("");
    setPluginBusy((b) => ({ ...b, [tpl.id]: true }));
    try {
      const payload = { ...tpl, enabled: true };
      delete payload.builtin_template;
      const r = await fetch("/v1/aries/plugins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((d as { detail?: string }).detail || `HTTP ${r.status}`);
      await refreshPlugins();
    } catch (e) {
      setPluginError((e as Error).message);
    } finally {
      setPluginBusy((b) => ({ ...b, [tpl.id]: false }));
    }
  };

  const submitNewPlugin = async (e: FormEvent) => {
    e.preventDefault();
    setPluginError("");
    const slug = newPlugin.id.trim().toLowerCase();
    if (!slug) {
      setPluginError("Plugin ID / slug is required (e.g. my-coder).");
      return;
    }
    const payload: Record<string, unknown> = {
      id: slug,
      name: newPlugin.name.trim() || slug,
      kind: newPlugin.kind,
      description: newPlugin.description.trim(),
      enabled: true,
    };
    if (newPlugin.kind === "openai_bot") {
      payload.base_url = newPlugin.base_url.trim();
      payload.model = newPlugin.model.trim();
      if (newPlugin.system_prompt.trim()) payload.system_prompt = newPlugin.system_prompt.trim();
      if (newPlugin.secret.trim()) payload.api_key = newPlugin.secret.trim();
    } else if (newPlugin.kind === "a2a_bot" || newPlugin.kind === "webhook_bot") {
      payload.url = newPlugin.url.trim();
      if (newPlugin.secret.trim()) payload.token = newPlugin.secret.trim();
    } else if (newPlugin.kind === "mcp_server") {
      if (newPlugin.url.trim()) {
        payload.url = newPlugin.url.trim();
      } else {
        payload.command = newPlugin.command.trim();
        payload.args = newPlugin.argsText
          .split(/\s+/)
          .map((x) => x.trim())
          .filter(Boolean);
      }
      if (newPlugin.secret.trim()) payload.token = newPlugin.secret.trim();
    }

    setPluginBusy((b) => ({ ...b, __new__: true }));
    try {
      const r = await fetch("/v1/aries/plugins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((d as { detail?: string }).detail || `HTTP ${r.status}`);
      setNewPlugin({
        id: "",
        name: "",
        kind: newPlugin.kind,
        description: "",
        base_url: "",
        model: "",
        url: "",
        command: "",
        argsText: "",
        system_prompt: "",
        secret: "",
      });
      await refreshPlugins();
    } catch (err) {
      setPluginError((err as Error).message);
    } finally {
      setPluginBusy((b) => ({ ...b, __new__: false }));
    }
  };

  const openActions = () => {
    setActions([]);
    fetch("/v1/aries/actions?limit=100")
      .then((r) => (r.ok ? r.json() : { actions: [] }))
      .then((d) => setActions((d as { actions?: ActionEntry[] }).actions ?? []))
      .catch(() => setActions([]));
  };

  const activeProvidersCount = hybridStatus
    ? hybridStatus.providers.filter((p) => p.healthy).length
    : 0;
  const activePluginsCount = plugins.filter((p) => p.enabled).length;
  const modeLabel =
    hybridStatus?.mode === "local_only"
      ? "Local Only"
      : hybridStatus?.mode === "cloud_first"
        ? "Cloud First"
        : "Hybrid Auto";

  const localModelOptions = Array.from(
    new Set([
      ...(hybridStatus?.ollama_models ?? []),
      ...(hybridStatus?.local_model ? [hybridStatus.local_model] : []),
      ...FALLBACK_LOCAL_MODELS,
    ]),
  );
  const providersList = hybridStatus?.providers?.length ? hybridStatus.providers : FALLBACK_PROVIDERS;

  return (
    <div className="hud-shell">
      <header className="hud-header">
        <div className="brand">
          <div className={`orb-core ${busy ? "thinking" : listening ? "hearing" : "idle"}`} />
          <div>
            <h1>
              ARIES<span>™</span>
            </h1>
            <p>
              Hybrid Brain · {modeLabel}
              {hybridStatus?.last_served ? ` · ${hybridStatus.last_served.label} (${hybridStatus.last_served.latency_ms}ms)` : ""}
            </p>
          </div>
        </div>

        <div className="header-right">
          <div className="telemetry-pills">
            <button
              type="button"
              className="pill ok pill-btn"
              onClick={() => {
                setShowHybrid(true);
                void refreshHybrid(true);
              }}
              title="Configure Hybrid Brain & Free Cloud APIs"
            >
              <Sparkles size={13} /> {modeLabel} · {activeProvidersCount} ready
            </button>
            <button
              type="button"
              className={`pill pill-btn ${activePluginsCount > 0 ? "ok" : "muted"}`}
              onClick={() => {
                setShowPlugins(true);
                void refreshPlugins();
              }}
              title="Manage AI Bots & MCP Plugins"
            >
              <Plug size={13} /> Bots {activePluginsCount}
            </button>
            <span className={`pill ${status?.backends.ollama.reachable ? "ok" : "warn"}`}>
              Ollama {hybridStatus?.local_model ?? status?.backends.ollama.local_model ?? "qwen3.5:2b"}
            </span>
            {status?.hardware.gpu && (
              <span className="pill gpu">
                <Cpu size={13} /> {status.hardware.gpu.name.replace("NVIDIA GeForce ", "")}{" "}
                {status.hardware.gpu.vram_used_gb}/{status.hardware.gpu.vram_total_gb}GB
              </span>
            )}
            <span className="pill muted">
              <Activity size={13} /> RAM {status?.hardware.ram_used_gb ?? "--"}/
              {status?.hardware.ram_total_gb ?? "--"}GB
            </span>
          </div>

          <div className="hud-actions">
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                setShowPlugins(true);
                void refreshPlugins();
              }}
              title="AI Bots & Plugins"
              aria-label="AI Bots & Plugins"
            >
              <Plug size={17} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={openActions}
              title="Activity Log"
              aria-label="Activity Log"
            >
              <History size={17} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                setShowHybrid(true);
                void refreshHybrid(true);
              }}
              title="Hybrid Brain & Free Cloud APIs"
              aria-label="Hybrid Brain & Free Cloud APIs"
            >
              <Settings2 size={17} />
            </button>
          </div>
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
          {["What time is it?", "Scan my laptop", "System stats", "What's on my screen?"].map((q) => (
            <button key={q} type="button" className="chip" onClick={() => void sendPrompt(q)}>
              {q}
            </button>
          ))}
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
            placeholder="Ask Aries anything, @botname <prompt>, or 'Scan my laptop'..."
          />
          <button
            type="button"
            className="icon-btn"
            onClick={() => setVoiceOut((v) => !v)}
            title="Toggle Voice Output"
          >
            {voiceOut ? <Volume2 size={18} /> : <VolumeX size={18} />}
          </button>
          <button type="submit" className="send-btn" disabled={busy}>
            <Send size={16} /> Send
          </button>
        </form>
        <div className="security-note">
          <Shield size={12} /> Localhost-only (127.0.0.1) · Secret redaction, privacy routing &amp; local vision enabled · © 2026 Muhammed Muffasil (@Im044)
        </div>
      </footer>

      {showHybrid && (
        <div className="drawer-scrim" onClick={() => setShowHybrid(false)}>
          <aside className="hud-drawer" role="dialog" aria-label="Hybrid Brain & Free Cloud APIs" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-head">
              <h2>Hybrid Brain &amp; Free Cloud APIs</h2>
              <button type="button" className="icon-btn" onClick={() => setShowHybrid(false)} aria-label="Close Hybrid Brain">
                <X size={17} />
              </button>
            </div>

            {hybridError && <p className="err-banner">{hybridError}</p>}

            <div className="drawer-section">
              <label className="field-label">
                Brain Mode
                <select
                  className="hud-field"
                  value={hybridStatus?.mode ?? "hybrid"}
                  onChange={(e) => void saveHybridConfig({ mode: e.target.value as HybridMode })}
                >
                  <option value="hybrid">Hybrid Auto (Free Cloud + Local)</option>
                  <option value="cloud_first">Cloud First (Fastest Free APIs)</option>
                  <option value="local_only">Local Only (100% Offline Ollama)</option>
                </select>
              </label>

              <label className="field-label">
                Local Ollama Model
                <select
                  className="hud-field"
                  value={hybridStatus?.local_model ?? "qwen3.5:2b"}
                  onChange={(e) => void saveHybridConfig({ local_model: e.target.value })}
                >
                  {localModelOptions.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </label>

              <label className="check-row">
                <input
                  type="checkbox"
                  checked={hybridStatus?.privacy_local ?? true}
                  onChange={(e) => void saveHybridConfig({ privacy_local: e.target.checked })}
                />
                <span>Keep private PC queries off zero-key public cloud</span>
              </label>

              <label className="check-row">
                <input
                  type="checkbox"
                  checked={hybridStatus?.zero_key_cloud ?? true}
                  onChange={(e) => void saveHybridConfig({ zero_key_cloud: e.target.checked })}
                />
                <span>Enable zero-key free cloud fallback (Pollinations)</span>
              </label>
            </div>

            <div className="drawer-subhead">Free Cloud APIs (Plug &amp; Play)</div>
            <div className="cards-grid">
              {providersList.map((p) => {
                const pBusy = Boolean(providerBusy[p.id]);
                const fb = providerFeedback[p.id];
                const isCustom = p.id === "custom";
                const needsKey = !NO_KEY_PROVIDERS.has(p.id);
                const badgeClass = p.cooldown_s > 0 ? "warn" : p.configured ? "ok" : "off";
                const badgeLabel =
                  p.cooldown_s > 0 ? `Cooldown ${Math.ceil(p.cooldown_s)}s` : p.configured ? "Ready" : "Not set";
                const keyVal = keyDrafts[p.id] ?? "";
                return (
                  <div key={p.id} className="hud-card">
                    <div className="card-top">
                      <div>
                        <strong>{p.name}</strong>
                        <span className="card-meta">
                          {p.model || (isCustom ? customModel || "custom model" : "auto")}
                          {p.last_latency_ms != null ? ` · ${p.last_latency_ms} ms` : ""}
                        </span>
                      </div>
                      <div className="card-badges">
                        <span className={`badge ${badgeClass}`}>{badgeLabel}</span>
                        {/^https?:\/\//i.test(p.free_signup_url) && (
                          <a className="card-link" href={p.free_signup_url} target="_blank" rel="noreferrer">
                            Get key
                          </a>
                        )}
                      </div>
                    </div>

                    {isCustom && (
                      <div className="row-2">
                        <input
                          className="hud-field"
                          value={customBaseUrl}
                          onChange={(e) => setCustomBaseUrl(e.target.value)}
                          placeholder="Base URL (https://.../v1/chat/completions)"
                          aria-label="Custom API Base URL"
                        />
                        <input
                          className="hud-field"
                          value={customModel}
                          onChange={(e) => setCustomModel(e.target.value)}
                          placeholder="Model ID"
                          aria-label="Custom API Model"
                        />
                      </div>
                    )}

                    <div className="card-controls">
                      {needsKey && (
                        <input
                          type="password"
                          className="hud-field"
                          value={keyVal}
                          onChange={(e) => setKeyDrafts((d) => ({ ...d, [p.id]: e.target.value }))}
                          placeholder={p.configured ? "•••••••• (saved — enter new to replace)" : "Paste API key…"}
                          aria-label={`${p.name} API key`}
                          autoComplete="off"
                        />
                      )}
                      {needsKey && (
                        <button
                          type="button"
                          className="mini-btn"
                          disabled={pBusy || (!keyVal.trim() && !isCustom)}
                          onClick={() => void saveProviderKey(p.id)}
                        >
                          {pBusy ? "…" : "Save"}
                        </button>
                      )}
                      <button
                        type="button"
                        className="mini-btn"
                        disabled={pBusy}
                        onClick={() => void testHybridProvider(p.id)}
                      >
                        {pBusy ? "…" : "Test"}
                      </button>
                    </div>

                    {fb && <p className={`fb-line ${fb.ok ? "ok" : "err"}`}>{fb.text}</p>}
                  </div>
                );
              })}
            </div>
          </aside>
        </div>
      )}

      {showPlugins && (
        <div className="drawer-scrim" onClick={() => setShowPlugins(false)}>
          <aside className="hud-drawer" role="dialog" aria-label="AI Bots & Plugins" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-head">
              <h2>AI Bots &amp; Plugins</h2>
              <button type="button" className="icon-btn" onClick={() => setShowPlugins(false)} aria-label="Close AI Bots & Plugins">
                <X size={17} />
              </button>
            </div>

            <p className="hint-text">
              Type <code>@&lt;id&gt; &lt;question&gt;</code> for direct delegation, or ask Aries normally — it routes tools automatically.
            </p>
            {pluginError && <p className="err-banner">{pluginError}</p>}

            <div className="drawer-subhead">Connected Bots &amp; MCP Servers ({plugins.length})</div>
            {plugins.length === 0 && (
              <p className="hint-text">No plugins connected yet. Enable a template below or add your own.</p>
            )}
            <div className="cards-grid">
              {plugins.map((p) => {
                const pBusy = Boolean(pluginBusy[p.id]);
                const testRes = pluginTests[p.id];
                const endpointInfo =
                  p.base_url || p.url || (p.command ? `${p.command} ${(p.args ?? []).join(" ")}`.trim() : "");
                return (
                  <div key={p.id} className="hud-card">
                    <div className="card-top">
                      <div>
                        <strong>
                          {p.name} <span className="slug-tag">@{p.id}</span>
                        </strong>
                        <span className="card-meta">
                          {PLUGIN_KIND_LABELS[p.kind] || p.kind}
                          {p.model ? ` · ${p.model}` : ""}
                          {p.has_secret ? " · key saved" : ""}
                        </span>
                      </div>
                      <span className={`badge ${p.enabled ? "ok" : "off"}`}>
                        {p.enabled ? "Active" : "Disabled"}
                      </span>
                    </div>

                    {p.description && <p className="card-desc">{p.description}</p>}
                    {endpointInfo && <code className="card-code">{endpointInfo}</code>}

                    <div className="card-controls">
                      <label className="check-row">
                        <input
                          type="checkbox"
                          checked={p.enabled}
                          disabled={pBusy}
                          onChange={() => void togglePlugin(p)}
                        />
                        <span>{p.enabled ? "Enabled" : "Disabled"}</span>
                      </label>
                      <button
                        type="button"
                        className="mini-btn"
                        disabled={pBusy}
                        onClick={() => void testPluginById(p.id)}
                      >
                        {pBusy ? "…" : "Test"}
                      </button>
                      <button
                        type="button"
                        className="mini-btn danger-btn"
                        disabled={pBusy}
                        onClick={() => void deletePluginById(p.id)}
                        title={`Delete ${p.name}`}
                        aria-label={`Delete ${p.name}`}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>

                    {testRes && (
                      <div className={`fb-line ${testRes.ok ? "ok" : "err"}`}>
                        <div>
                          {testRes.ok ? "OK" : "Failed"} · {testRes.latency_ms} ms — {testRes.detail}
                        </div>
                        {testRes.discovered_tools && testRes.discovered_tools.length > 0 && (
                          <div className="tools-list">
                            Tools ({testRes.discovered_tools.length}): {testRes.discovered_tools.join(", ")}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {templates.length > 0 && (
              <>
                <div className="drawer-subhead">Quick-Add Templates</div>
                <div className="cards-grid">
                  {templates.map((tpl) => {
                    const existing = plugins.find((p) => p.id === tpl.id);
                    const pBusy = Boolean(pluginBusy[tpl.id]);
                    return (
                      <div key={tpl.id} className="hud-card">
                        <div className="card-top">
                          <div>
                            <strong>{tpl.name}</strong>
                            <span className="card-meta">
                              @{tpl.id} · {PLUGIN_KIND_LABELS[tpl.kind] || tpl.kind}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="mini-btn"
                            disabled={pBusy || Boolean(existing?.enabled)}
                            onClick={() => void addTemplatePlugin(tpl)}
                          >
                            {pBusy ? "…" : existing?.enabled ? "Added" : "+ Add & Enable"}
                          </button>
                        </div>
                        {tpl.description && <p className="card-desc">{tpl.description}</p>}
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            <form className="plugin-form" onSubmit={submitNewPlugin}>
              <div className="drawer-subhead">Plug In New AI Bot / MCP Server</div>
              <div className="row-2">
                <label className="field-label">
                  ID / slug
                  <input
                    className="hud-field"
                    value={newPlugin.id}
                    onChange={(e) => setNewPlugin((n) => ({ ...n, id: e.target.value }))}
                    placeholder="my-coder"
                    pattern="[a-z0-9][a-z0-9_-]{1,31}"
                    required
                  />
                </label>
                <label className="field-label">
                  Name
                  <input
                    className="hud-field"
                    value={newPlugin.name}
                    onChange={(e) => setNewPlugin((n) => ({ ...n, name: e.target.value }))}
                    placeholder="My Coder Bot"
                  />
                </label>
              </div>

              <label className="field-label">
                Kind
                <select
                  className="hud-field"
                  value={newPlugin.kind}
                  onChange={(e) => setNewPlugin((n) => ({ ...n, kind: e.target.value as PluginKind }))}
                >
                  <option value="openai_bot">OpenAI-Compatible Bot (openai_bot)</option>
                  <option value="a2a_bot">A2A Agent (a2a_bot)</option>
                  <option value="webhook_bot">Webhook Bot (webhook_bot)</option>
                  <option value="mcp_server">MCP Server (mcp_server)</option>
                </select>
              </label>

              <label className="field-label">
                Description
                <input
                  className="hud-field"
                  value={newPlugin.description}
                  onChange={(e) => setNewPlugin((n) => ({ ...n, description: e.target.value }))}
                  placeholder="What this bot or MCP server helps Aries with"
                />
              </label>

              {newPlugin.kind === "openai_bot" && (
                <>
                  <label className="field-label">
                    Base URL
                    <input
                      className="hud-field"
                      value={newPlugin.base_url}
                      onChange={(e) => setNewPlugin((n) => ({ ...n, base_url: e.target.value }))}
                      placeholder="http://127.0.0.1:11434/v1"
                      required
                    />
                  </label>
                  <label className="field-label">
                    Model
                    <input
                      className="hud-field"
                      value={newPlugin.model}
                      onChange={(e) => setNewPlugin((n) => ({ ...n, model: e.target.value }))}
                      placeholder="qwen2.5-coder:3b"
                      required
                    />
                  </label>
                  <label className="field-label">
                    System Prompt (optional)
                    <textarea
                      className="hud-field hud-textarea"
                      rows={2}
                      value={newPlugin.system_prompt}
                      onChange={(e) => setNewPlugin((n) => ({ ...n, system_prompt: e.target.value }))}
                      placeholder="Role instructions for this bot…"
                    />
                  </label>
                </>
              )}

              {(newPlugin.kind === "a2a_bot" || newPlugin.kind === "webhook_bot") && (
                <label className="field-label">
                  Endpoint URL
                  <input
                    className="hud-field"
                    value={newPlugin.url}
                    onChange={(e) => setNewPlugin((n) => ({ ...n, url: e.target.value }))}
                    placeholder="https://example.com/agent"
                    required
                  />
                </label>
              )}

              {newPlugin.kind === "mcp_server" && (
                <>
                  <label className="field-label">
                    HTTP MCP URL (leave blank for stdio command)
                    <input
                      className="hud-field"
                      value={newPlugin.url}
                      onChange={(e) => setNewPlugin((n) => ({ ...n, url: e.target.value }))}
                      placeholder="http://127.0.0.1:3001/mcp"
                    />
                  </label>
                  <div className="row-2">
                    <label className="field-label">
                      Stdio Command
                      <input
                        className="hud-field"
                        value={newPlugin.command}
                        onChange={(e) => setNewPlugin((n) => ({ ...n, command: e.target.value }))}
                        placeholder="npx"
                      />
                    </label>
                    <label className="field-label">
                      Args (space-separated)
                      <input
                        className="hud-field"
                        value={newPlugin.argsText}
                        onChange={(e) => setNewPlugin((n) => ({ ...n, argsText: e.target.value }))}
                        placeholder="-y @modelcontextprotocol/server-github"
                      />
                    </label>
                  </div>
                </>
              )}

              <label className="field-label">
                API Key / Token (optional, stored securely)
                <input
                  type="password"
                  className="hud-field"
                  value={newPlugin.secret}
                  onChange={(e) => setNewPlugin((n) => ({ ...n, secret: e.target.value }))}
                  placeholder="Bearer token or API key…"
                  autoComplete="off"
                />
              </label>

              <button type="submit" className="send-btn save-wide" disabled={Boolean(pluginBusy.__new__)}>
                {pluginBusy.__new__ ? "Saving…" : "Plug In & Save"}
              </button>
            </form>
          </aside>
        </div>
      )}

      {actions !== null && (
        <div className="drawer-scrim" onClick={() => setActions(null)}>
          <aside className="hud-drawer" role="dialog" aria-label="Activity Log" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-head">
              <h2>Activity Log</h2>
              <button type="button" className="icon-btn" onClick={() => setActions(null)} aria-label="Close Activity Log">
                <X size={17} />
              </button>
            </div>
            <p className="hint-text">Every tool and plugin Aries ran (newest first). Secrets are redacted.</p>
            {actions.length === 0 && <p className="hint-text">No recorded actions yet.</p>}
            <div className="cards-grid">
              {actions.map((a, i) => (
                <div key={i} className="hud-card">
                  <div className="card-top">
                    <strong>{a.action}</strong>
                    <span className="card-meta">{a.ts}</span>
                  </div>
                  <code className="card-code">{JSON.stringify(a.args)}</code>
                  <p className="card-desc">{a.result}</p>
                </div>
              ))}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
