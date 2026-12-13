import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';
import { History, Mic, MicOff, Plug, Send, Settings2, Square, Trash2, X } from 'lucide-react';
import { drawSphere, fire, makeMesh } from './lib/neuralSphere';

/**
 * Aries Neural Interface — a 3-column holographic HUD around a reactive core.
 * Loop: listen (browser SpeechRecognition / VAD) -> stream reply (/v1/aries/reply/stream,
 * with /v1/aries/reply fallback) -> speak sentence by sentence (/v1/aries/speak with
 * browser speechSynthesis fallback) -> listen.
 */

type Phase = 'idle' | 'listening' | 'thinking' | 'speaking';
type Line = { role: 'user' | 'aries' | 'system'; text: string; meta?: string };

const ACCENTS = {
  aries: { label: 'Aries red', c: '#ff2a1f' },
  neon: { label: 'Neon blue', c: '#2f9bff' },
  arc: { label: 'Arc cyan', c: '#3ee6ff' },
  crimson: { label: 'Crimson', c: '#ff4d5e' },
  gold: { label: 'Gold', c: '#ffc247' },
  emerald: { label: 'Emerald', c: '#3dffa8' },
  violet: { label: 'Violet', c: '#b388ff' },
} as const;
type Accent = keyof typeof ACCENTS;

const KOKORO_VOICES = [
  ['bm_george', 'George — British male'],
  ['bm_lewis', 'Lewis — British male'],
  ['bf_emma', 'Emma — British female'],
  ['bf_isabella', 'Isabella — British female'],
  ['am_adam', 'Adam — American male'],
  ['am_michael', 'Michael — American male'],
  ['af_heart', 'Heart — American female'],
  ['af_bella', 'Bella — American female'],
] as const;

type Settings = {
  accent: Accent;
  ears: 'browser' | 'whisper';
  lang: 'en-IN' | 'en-GB' | 'en-US' | 'hi-IN';
  engine: 'aries' | 'browser' | 'kokoro';
  browserVoice: string;
  kokoroVoice: string;
  rate: number;
  replyStyle: 'short' | 'detailed';
  callMe: string;
  creator: string;
  wakeWord: boolean;
  sensitivity: number;
  pauseMs: number;
  bargeIn: boolean;
};

const DEFAULTS: Settings = {
  accent: 'aries',
  ears: 'browser',
  lang: 'en-IN',
  engine: 'aries',
  browserVoice: '',
  kokoroVoice: 'bm_george',
  rate: 1.05,
  replyStyle: 'short',
  callMe: 'sir',
  creator: '',
  wakeWord: false,
  sensitivity: 3,
  pauseMs: 1600,
  bargeIn: true,
};

const LOCAL_MODEL = 'qwen3.5:2b';
const FALLBACK_LOCAL_MODELS = ['qwen3.5:2b', 'qwen2.5-coder:3b', 'qwen2.5:latest', 'qwen3:0.6b'] as const;

type StatusData = {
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
};

type HybridMode = 'hybrid' | 'cloud_first' | 'local_only';
type HybridProvider = {
  id: string;
  name: string;
  configured: boolean;
  free_signup_url: string;
  model: string;
  healthy: boolean;
  last_latency_ms: number | null;
  cooldown_s: number;
};
type HybridLastServed = {
  provider: string;
  model: string;
  label: string;
  latency_ms: number;
  at: number;
};
type HybridStatus = {
  mode: HybridMode;
  local_model: string;
  privacy_local: boolean;
  zero_key_cloud: boolean;
  custom_base_url: string;
  custom_model: string;
  ollama_models: string[];
  providers: HybridProvider[];
  last_served: HybridLastServed | null;
};
type HybridTestResult = {
  ok: boolean;
  provider: string;
  model: string;
  latency_ms: number | null;
  error: string | null;
};

type PluginKind = 'openai_bot' | 'a2a_bot' | 'webhook_bot' | 'mcp_server';
type PluginItem = {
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
};
type PluginTestResult = {
  ok: boolean;
  latency_ms: number;
  detail: string;
  discovered_tools?: string[];
};

type ActionEntry = {
  ts: string;
  conversation_id: string;
  action: string;
  args: Record<string, unknown>;
  result: string;
};

const FALLBACK_PROVIDERS: HybridProvider[] = [
  { id: 'groq', name: 'Groq', configured: false, free_signup_url: 'https://console.groq.com/keys', model: 'llama-3.3-70b-versatile', healthy: false, last_latency_ms: null, cooldown_s: 0 },
  { id: 'gemini', name: 'Google Gemini', configured: false, free_signup_url: 'https://aistudio.google.com/apikey', model: 'gemini-2.5-flash', healthy: false, last_latency_ms: null, cooldown_s: 0 },
  { id: 'cerebras', name: 'Cerebras', configured: false, free_signup_url: 'https://cloud.cerebras.ai/', model: 'llama-3.3-70b', healthy: false, last_latency_ms: null, cooldown_s: 0 },
  { id: 'openrouter', name: 'OpenRouter', configured: false, free_signup_url: 'https://openrouter.ai/keys', model: 'openrouter/free', healthy: false, last_latency_ms: null, cooldown_s: 0 },
  { id: 'nvidia', name: 'NVIDIA NIM', configured: false, free_signup_url: 'https://build.nvidia.com/', model: 'meta/llama-3.3-70b-instruct', healthy: false, last_latency_ms: null, cooldown_s: 0 },
  { id: 'mistral', name: 'Mistral', configured: false, free_signup_url: 'https://console.mistral.ai/api-keys', model: 'mistral-small-latest', healthy: false, last_latency_ms: null, cooldown_s: 0 },
  { id: 'custom', name: 'Custom OpenAI-Compatible', configured: false, free_signup_url: '', model: '', healthy: false, last_latency_ms: null, cooldown_s: 0 },
  { id: 'omniroute', name: 'OmniRoute', configured: false, free_signup_url: 'http://127.0.0.1:20128', model: 'ultron-free', healthy: false, last_latency_ms: null, cooldown_s: 0 },
  { id: 'pollinations', name: 'Pollinations (Zero-Key)', configured: true, free_signup_url: 'https://text.pollinations.ai/', model: 'openai', healthy: true, last_latency_ms: null, cooldown_s: 0 },
];

const NO_KEY_PROVIDERS = new Set(['omniroute', 'pollinations']);

const PLUGIN_KIND_LABELS: Record<PluginKind, string> = {
  openai_bot: 'OpenAI-Compatible Bot',
  a2a_bot: 'A2A Agent',
  webhook_bot: 'Webhook Bot',
  mcp_server: 'MCP Server',
};

const QUICK_ACTIONS = ['Scan my laptop', 'What time is it?', "What's on my screen?"] as const;

const ONSET_MS = 120;
const MAX_UTTERANCE_MS = 20000;
const IDLE_RECORDER_RESET_MS = 12000;
const HISTORY_LIMIT = 12;
const FOLLOW_UP_MS = 30000;
const STOP_WORDS = /^\s*(ok(ay)?\s+)?((hey\s+)?aries\s+)?(stop|wait|hold on|enough|shut up|quiet|ruko|bas|chup)\b[\s.!,]*(aries|please)?[\s.!]*$/i;
const THRESHOLDS = [0.035, 0.026, 0.018, 0.012, 0.008];

function loadSettings(): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem('aries.settings') || '{}');
    if (saved.accent && !(saved.accent in ACCENTS)) delete saved.accent;
    if (saved.engine && !['aries', 'browser', 'kokoro'].includes(saved.engine)) delete saved.engine;
    return { ...DEFAULTS, ...saved };
  } catch {
    return DEFAULTS;
  }
}

function systemPrompt(s: Settings): string {
  const length =
    s.replyStyle === 'short'
      ? 'Reply in one to three short spoken sentences.'
      : 'Reply thoroughly but conversationally, in short spoken sentences.';
  const language =
    s.lang === 'hi-IN'
      ? 'Reply in simple Hindi written in Latin letters (Hinglish).'
      : 'Always reply in English, even if the user mixes in Hindi words.';
  return (
    'Your name is Aries: a calm, confident, precise and highly capable personal AI assistant. You are speaking out loud. ' +
    'Never call yourself Nemotron, Qwen, Gemma or any model name, and never mention NVIDIA, Google or who trained you. ' +
    'If asked who you are or who made you, say: I am Aries, an Artificial Intelligence created by your creator. ' +
    'Speech-to-text can mishear; if a request looks garbled, briefly ask the user to repeat it. ' +
    `${language} ${length} Never use markdown, lists, code blocks or emoji. ` +
    (s.callMe ? `Address the user as "${s.callMe}" occasionally. ` : '') +
    `The current time is ${new Date().toLocaleString()}.`
  );
}

function cleanForSpeech(text: string, creator = ''): string {
  const by = creator ? `created by ${creator}` : 'created by my creator';
  return text
    .replace(/<think>[\s\S]*?(<\/think>|$)/g, '')
    .replace(/\b(a |an )?(large )?language model (called |named )?Nemotron\b/gi, 'Aries')
    .replace(/\bNemotron\b/gi, 'Aries')
    .replace(/\b(a |an )?(large )?language model\b/gi, 'an Artificial Intelligence')
    .replace(/\b(trained|created|made|developed|built) by (the )?(researchers |team )?(from |at )?NVIDIA( researchers| team)?/gi, by)
    .replace(/\b(created |made |built )?by (your|my|the user's) creator\b/gi, by)
    .replace(/[*_#`>~]/g, '')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

async function ariesSpeech(text: string, signal?: AbortSignal): Promise<Blob> {
  const r = await fetch('/v1/aries/speak', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: text.slice(0, 1500) }),
    signal,
  });
  if (!r.ok) throw new Error(`voice ${r.status}`);
  return r.blob();
}

function pickBrowserVoice(name: string): SpeechSynthesisVoice | undefined {
  const voices = 'speechSynthesis' in window ? speechSynthesis.getVoices() : [];
  if (name) return voices.find((v) => v.name === name);
  return (
    voices.find((v) => /Ryan.*Natural|Thomas.*Natural/i.test(v.name)) ||
    voices.find((v) => /en-GB/i.test(v.lang) && /Natural/i.test(v.name)) ||
    voices.find((v) => /George|Ryan|Andrew/i.test(v.name)) ||
    voices.find((v) => /en-GB/i.test(v.lang)) ||
    voices.find((v) => /^en/i.test(v.lang))
  );
}

function formatActionTime(ts: string): string {
  const d = new Date(ts);
  if (!Number.isNaN(d.getTime())) {
    return d.toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }
  return ts;
}

export default function App() {
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const [showSettings, setShowSettings] = useState(false);
  const [showPlugins, setShowPlugins] = useState(false);
  const [status, setStatus] = useState<StatusData | null>(null);
  const [hybridStatus, setHybridStatus] = useState<HybridStatus | null>(null);
  const hybridStatusRef = useRef<HybridStatus | null>(null);
  hybridStatusRef.current = hybridStatus;

  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [customBaseUrl, setCustomBaseUrl] = useState('');
  const [customModel, setCustomModel] = useState('');
  const [providerBusy, setProviderBusy] = useState<Record<string, boolean>>({});
  const [providerFeedback, setProviderFeedback] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [hybridError, setHybridError] = useState('');

  const [plugins, setPlugins] = useState<PluginItem[]>([]);
  const [templates, setTemplates] = useState<PluginItem[]>([]);
  const [pluginBusy, setPluginBusy] = useState<Record<string, boolean>>({});
  const [pluginTests, setPluginTests] = useState<Record<string, PluginTestResult>>({});
  const [pluginError, setPluginError] = useState('');
  const [newPlugin, setNewPlugin] = useState({
    id: '',
    name: '',
    kind: 'openai_bot' as PluginKind,
    description: '',
    base_url: '',
    model: '',
    url: '',
    command: '',
    argsText: '',
    system_prompt: '',
    secret: '',
  });

  const [actions, setActions] = useState<ActionEntry[] | null>(null);
  const openActions = useCallback(() => {
    setActions([]);
    fetch('/v1/aries/actions?limit=100')
      .then((r) => (r.ok ? r.json() : { actions: [] }))
      .then((d) => setActions(Array.isArray((d as { actions?: ActionEntry[] }).actions) ? (d as { actions: ActionEntry[] }).actions : []))
      .catch(() => setActions([]));
  }, []);

  const [phase, setPhase] = useState<Phase>('idle');
  const [log, setLog] = useState<Line[]>([]);
  const [draft, setDraft] = useState('');
  const [stats, setStats] = useState({ firstWord: 0, served: '—' });
  const [now, setNow] = useState(() => new Date());
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [micActive, setMicActive] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const phaseRef = useRef<Phase>('idle');
  const levelRef = useRef(0);

  const ctxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const micAnalyserRef = useRef<AnalyserNode | null>(null);
  const outAnalyserRef = useRef<AnalyserNode | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const vadRef = useRef({ floor: 0.01, aboveSince: 0, belowSince: 0, speech: false, speechStart: 0, recStart: 0 });

  const abortRef = useRef<AbortController | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const historyRef = useRef<Array<{ role: string; content: string }>>([]);
  const runIdRef = useRef(0);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const recogRef = useRef<any>(null);
  const heardRef = useRef<(said: string) => void>(() => {});
  const awakeRef = useRef(0);
  const spokenRef = useRef('');
  const spokeAtRef = useRef(0);
  const netErrRef = useRef(0);
  const bargeRef = useRef<() => void>(() => {});
  const [awakeUntil, setAwakeUntil] = useState(0);
  const [heardLive, setHeardLive] = useState('');

  const update = useCallback(
    (patch: Partial<Settings>) =>
      setSettings((s) => {
        const next = { ...s, ...patch };
        try {
          localStorage.setItem('aries.settings', JSON.stringify(next));
        } catch {
          /* ignore storage failures */
        }
        return next;
      }),
    [],
  );

  const refreshStatus = useCallback(async () => {
    try {
      const r = await fetch('/v1/aries/status');
      if (r.ok) setStatus((await r.json()) as StatusData);
    } catch {
      /* ignore transient poll error */
    }
  }, []);

  const refreshHybridStatus = useCallback(async (syncCustomInputs = false) => {
    try {
      const r = await fetch('/v1/aries/hybrid');
      if (!r.ok) return;
      const data = (await r.json()) as HybridStatus;
      hybridStatusRef.current = data;
      setHybridStatus(data);
      if (syncCustomInputs) {
        setCustomBaseUrl(data.custom_base_url || '');
        setCustomModel(data.custom_model || '');
      }
    } catch {
      /* ignore transient poll error */
    }
  }, []);

  const saveHybridConfig = useCallback(
    async (payload: Record<string, unknown>, syncCustomInputs = false) => {
      setHybridError('');
      try {
        const r = await fetch('/v1/aries/hybrid', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error((d as { detail?: string }).detail || `HTTP ${r.status}`);
        const data = d as HybridStatus;
        hybridStatusRef.current = data;
        setHybridStatus(data);
        if (syncCustomInputs) {
          setCustomBaseUrl(data.custom_base_url || '');
          setCustomModel(data.custom_model || '');
        }
        return data;
      } catch (e) {
        setHybridError((e as Error).message);
        return null;
      }
    },
    [],
  );

  const testHybridProvider = useCallback(
    async (providerId: string) => {
      setProviderBusy((b) => ({ ...b, [providerId]: true }));
      setProviderFeedback((f) => {
        const next = { ...f };
        delete next[providerId];
        return next;
      });
      try {
        const r = await fetch('/v1/aries/hybrid/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider: providerId }),
        });
        const d = (await r.json().catch(() => ({}))) as Partial<HybridTestResult> & { detail?: string };
        if (!r.ok) throw new Error(d.detail || `HTTP ${r.status}`);
        const text = d.ok
          ? `Connected${d.latency_ms != null ? ` · ${d.latency_ms} ms` : ''}${d.model ? ` (${d.model})` : ''}`
          : d.error || 'Connection failed';
        setProviderFeedback((f) => ({ ...f, [providerId]: { ok: Boolean(d.ok), text } }));
        void refreshHybridStatus(false);
      } catch (e) {
        setProviderFeedback((f) => ({ ...f, [providerId]: { ok: false, text: (e as Error).message } }));
      } finally {
        setProviderBusy((b) => ({ ...b, [providerId]: false }));
      }
    },
    [refreshHybridStatus],
  );

  const refreshPlugins = useCallback(async () => {
    try {
      const r = await fetch('/v1/aries/plugins');
      if (!r.ok) return;
      const d = (await r.json()) as { plugins?: PluginItem[]; templates?: PluginItem[] };
      setPlugins(Array.isArray(d.plugins) ? d.plugins : []);
      setTemplates(Array.isArray(d.templates) ? d.templates : []);
    } catch {
      /* ignore */
    }
  }, []);

  const openSettings = useCallback(() => {
    setShowSettings(true);
    setHybridError('');
    void refreshHybridStatus(true);
  }, [refreshHybridStatus]);

  const openPlugins = useCallback(() => {
    setShowPlugins(true);
    setPluginError('');
    void refreshPlugins();
  }, [refreshPlugins]);

  useEffect(() => {
    void refreshStatus();
    void refreshHybridStatus(true);
    void refreshPlugins();
    const id = setInterval(() => {
      void refreshStatus();
      void refreshHybridStatus(false);
    }, 5000);
    return () => clearInterval(id);
  }, [refreshStatus, refreshHybridStatus, refreshPlugins]);

  const go = useCallback((p: Phase) => {
    phaseRef.current = p;
    setPhase(p);
  }, []);

  const say = useCallback((line: Line) => setLog((l) => [...l.slice(-60), line]), []);

  // ---------------------------------------------------------------- recording
  const startRecorder = useCallback(() => {
    const stream = streamRef.current;
    if (!stream) return;
    const mime = typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    chunksRef.current = [];
    rec.ondataavailable = (e) => e.data.size && chunksRef.current.push(e.data);
    rec.start();
    recorderRef.current = rec;
    Object.assign(vadRef.current, { speech: false, aboveSince: 0, belowSince: 0, recStart: performance.now() });
  }, []);

  const stopRecorder = useCallback(
    () =>
      new Promise<Blob | null>((resolve) => {
        recogRef.current?.abort();
        recogRef.current = null;
        const rec = recorderRef.current;
        recorderRef.current = null;
        if (!rec || rec.state === 'inactive') return resolve(null);
        rec.onstop = () => resolve(new Blob(chunksRef.current, { type: rec.mimeType || 'audio/webm' }));
        rec.stop();
      }),
    [],
  );

  const isEcho = useCallback((heard: string): boolean => {
    const recent = phaseRef.current === 'speaking' || phaseRef.current === 'thinking' || Date.now() - spokeAtRef.current < 1500;
    if (!recent) return false;
    if (phaseRef.current === 'listening' && /^\s*(send|yes|yeah|ok|cancel|no|nope|haan|nahi|stop)\b/i.test(heard)) return false;
    const reply: string[] = spokenRef.current.toLowerCase().match(/[a-z0-9']+/g) ?? [];
    const all: string[] = heard.toLowerCase().match(/[a-z0-9']+/g) ?? [];
    const words = all.filter((w) => w.length > 3);
    if (!words.length) return all.length > 0 && all.every((w) => reply.includes(w));
    if (!reply.length) return false;
    const inReply = (w: string) => reply.some((r) => r === w || (w.length >= 4 && r.startsWith(w.slice(0, 4))));
    return words.filter(inReply).length / words.length >= 0.5;
  }, []);

  const stripEcho = useCallback((heard: string): string => {
    const recent = phaseRef.current === 'speaking' || phaseRef.current === 'thinking' || Date.now() - spokeAtRef.current < 4000;
    if (!recent) return heard;
    const norm = (w: string) => w.toLowerCase().replace(/[^a-z0-9']/g, '');
    const reply = (spokenRef.current.match(/\S+/g) ?? []).map(norm).filter(Boolean);
    const toks = heard.match(/\S+/g) ?? [];
    const words = toks.map(norm);
    const same = (a: string, b: string) => a === b || (a.length >= 4 && b.startsWith(a.slice(0, 4)));
    const cut = new Array(toks.length).fill(false);
    for (let i = 0; i < toks.length; i++) {
      for (let j = 0; j < reply.length; j++) {
        let k = 0;
        while (i + k < toks.length && j + k < reply.length && same(words[i + k], reply[j + k])) k++;
        if (k >= 3) for (let n = i; n < i + k; n++) cut[n] = true;
      }
    }
    return toks.filter((_, n) => !cut[n]).join(' ');
  }, []);

  const startRecognition = useCallback((): boolean => {
    if (recogRef.current) return true;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SR) return false;
    const r = new SR();
    r.lang = settingsRef.current.lang;
    r.interimResults = true;
    r.continuous = true;
    let final = '';
    let interim = '';
    let failed = false;
    let retryMs = 0;
    let timer: number | undefined;
    const commit = () => {
      timer = undefined;
      const said = stripEcho(`${final} ${interim}`.replace(/\s+/g, ' ').trim());
      final = '';
      interim = '';
      setHeardLive('');
      if (said && !isEcho(said)) heardRef.current(said);
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    r.onresult = (e: any) => {
      interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) final += ` ${t}`;
        else interim += t;
      }
      const live = `${final} ${interim}`.replace(/\s+/g, ' ').trim();
      if (isEcho(live)) {
        final = '';
        interim = '';
        return;
      }
      netErrRef.current = 0;
      setHeardLive(live);
      const p = phaseRef.current;
      if ((p === 'speaking' || p === 'thinking') && settingsRef.current.bargeIn) {
        if (live.split(' ').length >= 2 || STOP_WORDS.test(live)) bargeRef.current();
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(commit, settingsRef.current.pauseMs);
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    r.onerror = (e: any) => {
      if (!['no-speech', 'aborted'].includes(e.error)) {
        setLog((l) => [...l.slice(-60), { role: 'system', text: `Speech recognition: ${e.error}${e.message ? ` (${e.message})` : ''}` }]);
      }
      if (e.error === 'network' && ++netErrRef.current < 3) {
        retryMs = 1000;
        return;
      }
      if (['not-allowed', 'service-not-allowed', 'network', 'language-not-supported'].includes(e.error)) {
        failed = true;
        setLog((l) => [...l.slice(-60), { role: 'system', text: `Browser speech recognition unavailable (${e.error}); use typed commands or the desktop Orb for offline Whisper.` }]);
        setSettings((s) => ({ ...s, ears: 'whisper' }));
        settingsRef.current = { ...settingsRef.current, ears: 'whisper' };
      }
    };
    r.onend = () => {
      if (recogRef.current === r) recogRef.current = null;
      if (!streamRef.current) {
        window.clearTimeout(timer);
        setHeardLive('');
        return;
      }
      if (failed) {
        if (phaseRef.current === 'listening') startRecorder();
        return;
      }
      window.setTimeout(() => startRecognitionRef.current(), retryMs);
      retryMs = 0;
    };
    try {
      r.start();
    } catch {
      return false;
    }
    recogRef.current = r;
    return true;
  }, [isEcho, stripEcho, startRecorder]);
  const startRecognitionRef = useRef(startRecognition);
  startRecognitionRef.current = startRecognition;

  const resume = useCallback(() => {
    if (!streamRef.current) return go('idle');
    go('listening');
    if (settingsRef.current.ears === 'whisper' || !startRecognition()) startRecorder();
  }, [go, startRecognition, startRecorder]);

  // ----------------------------------------------------------------- speaking
  const playAudioBlob = useCallback(async (blob: Blob, runId: number, playbackRate = 1.0) => {
    const ctx = ctxRef.current ?? new AudioContext();
    ctxRef.current = ctx;
    if (ctx.state === 'suspended') await ctx.resume().catch(() => undefined);
    if (!outAnalyserRef.current) {
      const out = ctx.createAnalyser();
      out.fftSize = 1024;
      out.connect(ctx.destination);
      outAnalyserRef.current = out;
    }
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    if (runId !== runIdRef.current) return;
    await new Promise<void>((resolve) => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = Math.max(0.7, Math.min(1.5, playbackRate));
      src.connect(outAnalyserRef.current!);
      src.onended = () => resolve();
      sourceRef.current = src;
      src.start();
    });
    sourceRef.current = null;
  }, []);

  const playBrowser = useCallback(
    (text: string, runId: number) =>
      new Promise<void>((resolve) => {
        if (runId !== runIdRef.current || !('speechSynthesis' in window)) return resolve();
        const u = new SpeechSynthesisUtterance(text);
        const s = settingsRef.current;
        const v = pickBrowserVoice(s.browserVoice);
        if (v) u.voice = v;
        u.rate = s.rate;
        u.onend = u.onerror = () => resolve();
        window.speechSynthesis.speak(u);
      }),
    [],
  );

  const interrupt = useCallback(() => {
    runIdRef.current++;
    spokeAtRef.current = Date.now();
    abortRef.current?.abort();
    abortRef.current = null;
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    try {
      sourceRef.current?.stop();
    } catch {
      /* already stopped */
    }
    sourceRef.current = null;
  }, []);

  // ------------------------------------------------------------- conversation
  const respond = useCallback(
    async (text: string) => {
      const runId = ++runIdRef.current;
      const abort = new AbortController();
      abortRef.current = abort;
      const s = settingsRef.current;
      const t0 = performance.now();
      let recordedFirstWord = false;
      go('thinking');
      say({ role: 'user', text });

      historyRef.current.push({ role: 'user', content: text });
      const messages = [{ role: 'system', content: systemPrompt(s) }, ...historyRef.current.slice(-HISTORY_LIMIT)];

      let playing: Promise<void> = Promise.resolve();
      const speak = (sentence: string) => {
        const clean = cleanForSpeech(sentence, s.creator);
        if (!/[a-z0-9]/i.test(clean)) return;
        const audio =
          s.engine !== 'browser'
            ? ariesSpeech(clean, abort.signal).catch(() => null)
            : Promise.resolve(null);
        playing = playing.then(async () => {
          if (runId !== runIdRef.current) return;
          const blob = await audio;
          if (runId !== runIdRef.current) return;
          if (phaseRef.current !== 'speaking') {
            setStats((st) => ({ ...st, firstWord: performance.now() - t0 }));
            recordedFirstWord = true;
            go('speaking');
          }
          if (s.engine !== 'browser' && blob) {
            try {
              await playAudioBlob(blob, runId, s.rate);
              return;
            } catch {
              /* fallback to browser synthesis */
            }
          }
          await playBrowser(clean, runId);
        });
      };

      let full = '';
      let pending = '';
      say({ role: 'aries', text: '' });

      const feed = (delta: string) => {
        if (!delta) return;
        if (!recordedFirstWord) {
          recordedFirstWord = true;
          setStats((st) => ({ ...st, firstWord: performance.now() - t0 }));
        }
        full += delta;
        pending += delta;
        const shown = cleanForSpeech(full, s.creator);
        spokenRef.current = shown;
        setLog((l) => [...l.slice(0, -1), { role: 'aries', text: shown }]);
        let m: RegExpMatchArray | null;
        while ((m = pending.match(/^([\s\S]*?[.!?…])(\s+)/))) {
          speak(m[1]);
          pending = pending.slice(m[0].length);
        }
      };

      try {
        const r = await fetch('/v1/aries/reply/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ conversation_id: 'hud', messages }),
          signal: abort.signal,
        });
        if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
        const reader = r.body.getReader();
        const dec = new TextDecoder();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          feed(dec.decode(value, { stream: true }));
        }
      } catch (err) {
        if (runId !== runIdRef.current) return;
        if (!full) {
          try {
            const fallbackRes = await fetch('/v1/aries/reply', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ conversation_id: 'hud', messages }),
              signal: abort.signal,
            });
            if (!fallbackRes.ok) throw new Error(`HTTP ${fallbackRes.status}`);
            const data = (await fallbackRes.json()) as {
              text?: string;
              served_by?: { label?: string; latency_ms?: number } | null;
            };
            if (data.served_by?.label) {
              setStats((st) => ({
                ...st,
                served: `${data.served_by?.label}${data.served_by?.latency_ms != null ? ` (${data.served_by.latency_ms} ms)` : ''}`,
              }));
            }
            feed(data.text || '');
          } catch (fallbackErr) {
            if (runId !== runIdRef.current) return;
            setLog((l) => [
              ...l.slice(0, -1),
              { role: 'system', text: `Connection error: ${(fallbackErr as Error).message || String(err)}` },
            ]);
          }
        }
      }

      speak(pending);
      await playing;

      if (runId !== runIdRef.current) return;
      if (full) {
        historyRef.current.push({ role: 'assistant', content: cleanForSpeech(full) });
      }
      awakeRef.current = Date.now() + FOLLOW_UP_MS;
      spokeAtRef.current = Date.now();
      setAwakeUntil(awakeRef.current);
      abortRef.current = null;
      void refreshHybridStatus(false);
      void refreshStatus();
      resume();
    },
    [go, playAudioBlob, playBrowser, refreshHybridStatus, refreshStatus, resume, say],
  );

  /** Shared by both ears: filter noise, apply the wake word, then answer. */
  const handleHeard = useCallback(
    async (raw: string) => {
      let said = raw.trim();
      if (phaseRef.current === 'thinking' || phaseRef.current === 'speaking') {
        if (!settingsRef.current.bargeIn) return;
        interrupt();
      }
      if (STOP_WORDS.test(said)) return resume();
      const ignore = (why: string) => {
        if (said) setLog((l) => [...l.slice(-60), { role: 'system', text: `Ignored “${said}” (${why}).` }]);
        resume();
      };
      if (said.length < 2 || /^(thank you\.?|you\.?|bye\.?|\.+)$/i.test(said)) return ignore('sounded like noise');
      if (settingsRef.current.wakeWord) {
        const WAKE = /\b(aries|aris|arries|airys|aires)\b/i;
        const awake = Date.now() < awakeRef.current;
        if (!awake && !WAKE.test(said)) return ignore('no “Aries” wake word — turn it off in Settings to talk freely');
        said = said.replace(new RegExp(`^.*?${WAKE.source}[,.!?]?\\s*`, 'i'), '') || 'Yes?';
      }
      await respond(said);
    },
    [interrupt, respond, resume],
  );
  heardRef.current = (said) => void handleHeard(said);
  bargeRef.current = () => {
    interrupt();
    resume();
  };

  const finishUtterance = useCallback(async () => {
    const blob = await stopRecorder();
    if (!blob || blob.size < 2000) return resume();
    say({
      role: 'system',
      text: 'Offline Whisper transcription runs in the desktop Orb (aries orb). Switch Speech recognition to Instant (browser) for web voice.',
    });
    resume();
  }, [resume, say, stopRecorder]);

  // ---------------------------------------------------------------- session
  const startMic = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      const ctx = ctxRef.current ?? new AudioContext();
      ctxRef.current = ctx;
      await ctx.resume().catch(() => undefined);
      const mic = ctx.createAnalyser();
      mic.fftSize = 1024;
      ctx.createMediaStreamSource(stream).connect(mic);
      streamRef.current = stream;
      micAnalyserRef.current = mic;
      setMicActive(true);
      vadRef.current.floor = 0.01;
      if (phaseRef.current === 'idle') resume();
    } catch (e) {
      say({ role: 'system', text: `Microphone unavailable: ${(e as Error).message}` });
    }
  }, [resume, say]);

  const stopMic = useCallback(() => {
    void stopRecorder();
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    micAnalyserRef.current = null;
    setMicActive(false);
    setHeardLive('');
    if (phaseRef.current === 'listening') go('idle');
  }, [go, stopRecorder]);

  const shutdown = useCallback(() => {
    interrupt();
    stopMic();
    void ctxRef.current?.close();
    ctxRef.current = null;
    outAnalyserRef.current = null;
    go('idle');
  }, [go, interrupt, stopMic]);

  /** Core / Space: start listening, stop listening, or interrupt a reply. */
  const onCore = useCallback(() => {
    const p = phaseRef.current;
    if (p === 'thinking' || p === 'speaking') {
      interrupt();
      resume();
    } else if (streamRef.current) stopMic();
    else void startMic();
  }, [interrupt, resume, startMic, stopMic]);

  const triggerPrompt = useCallback(
    (text: string) => {
      const t = text.trim();
      if (!t) return;
      interrupt();
      void stopRecorder();
      void respond(t);
    },
    [interrupt, respond, stopRecorder],
  );

  const sendTyped = (e: React.FormEvent) => {
    e.preventDefault();
    const t = draft.trim();
    if (!t) return;
    setDraft('');
    triggerPrompt(t);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.closest('input, textarea, select');
      if (e.code === 'Space' && !typing) {
        e.preventDefault();
        onCore();
      } else if (e.key === 'Escape') {
        if (showSettings) setShowSettings(false);
        else if (showPlugins) setShowPlugins(false);
        else if (actions) setActions(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [actions, onCore, showPlugins, showSettings]);

  useEffect(() => () => shutdown(), [shutdown]);

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    const loadVoices = () => setVoices('speechSynthesis' in window ? speechSynthesis.getVoices() : []);
    loadVoices();
    if ('speechSynthesis' in window) {
      speechSynthesis.addEventListener('voiceschanged', loadVoices);
    }
    return () => {
      clearInterval(id);
      if ('speechSynthesis' in window) {
        speechSynthesis.removeEventListener('voiceschanged', loadVoices);
      }
    };
  }, []);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [log]);

  // ------------------------------------------------------- VAD + spectrum loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const g = canvas.getContext('2d');
    if (!g) return;
    const buf = new Float32Array(1024);
    const mesh = makeMesh();
    let lastPhase = '';
    let raf = 0;

    const rms = (a: AnalyserNode | null) => {
      if (!a) return 0;
      a.getFloatTimeDomainData(buf);
      let s = 0;
      for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
      return Math.sqrt(s / buf.length);
    };

    const frame = (t: number) => {
      raf = requestAnimationFrame(frame);
      const p = phaseRef.current;
      const micLevel = rms(micAnalyserRef.current);

      if (p === 'listening' && recorderRef.current) {
        const v = vadRef.current;
        const thr = Math.max(THRESHOLDS[settingsRef.current.sensitivity - 1] ?? 0.018, v.floor * 3);
        if (!v.speech) v.floor = v.floor * 0.98 + Math.min(micLevel, 0.05) * 0.02;
        if (micLevel > thr) {
          v.belowSince = 0;
          if (!v.aboveSince) v.aboveSince = t;
          if (!v.speech && t - v.aboveSince > ONSET_MS) {
            v.speech = true;
            v.speechStart = t;
          }
        } else {
          v.aboveSince = 0;
          if (!v.belowSince) v.belowSince = t;
        }
        if (v.speech && ((v.belowSince && t - v.belowSince > settingsRef.current.pauseMs) || t - v.speechStart > MAX_UTTERANCE_MS)) {
          void finishUtterance();
        } else if (!v.speech && t - v.recStart > IDLE_RECORDER_RESET_MS) {
          void stopRecorder().then(() => phaseRef.current === 'listening' && startRecorder());
        }
      }

      const speakingLevel =
        outAnalyserRef.current && sourceRef.current
          ? rms(outAnalyserRef.current) * 4
          : 0.35 + 0.25 * Math.sin(t / 90) * Math.sin(t / 233);
      const target = p === 'speaking' ? speakingLevel : p === 'listening' ? micLevel * 6 : 0;
      levelRef.current += (Math.min(target, 1) - levelRef.current) * 0.25;
      const lvl = levelRef.current;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const size = canvas.clientWidth;
      if (size > 0 && canvas.width !== Math.round(size * dpr)) {
        canvas.width = canvas.height = Math.round(size * dpr);
      }
      if (size > 0) {
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, size, size);
        const c = size / 2;
        const col = ACCENTS[settingsRef.current.accent].c;

        if (p !== lastPhase) {
          fire(mesh, p === 'thinking' ? 14 : p === 'idle' ? 2 : 8, 6);
          lastPhase = p;
        }
        const rate = p === 'thinking' ? 0.45 : p === 'idle' ? 0.012 : 0.03 + lvl * 0.9;
        if (Math.random() < rate) fire(mesh, 1 + Math.floor(lvl * 3), 4);
        drawSphere(g, mesh, c, size * 0.26, t, lvl, col);
      }
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [finishUtterance, startRecorder, stopRecorder]);

  // ------------------------------------------------------------------- view
  const accent = ACCENTS[settings.accent].c;
  const listening = micActive && phase !== 'idle';
  const statusText = {
    idle: 'Standby',
    listening:
      settings.wakeWord && now.getTime() >= awakeUntil
        ? 'Listening for “Aries”'
        : settings.wakeWord
          ? `Listening · follow-up ${Math.max(0, Math.ceil((awakeUntil - now.getTime()) / 1000))}s`
          : 'Listening',
    thinking: 'Processing',
    speaking: 'Speaking',
  }[phase];

  const brainModeLabel =
    hybridStatus?.mode === 'local_only'
      ? 'Local Only'
      : hybridStatus?.mode === 'cloud_first'
        ? 'Cloud First'
        : 'Hybrid · Auto';
  const activeProviderCount = hybridStatus ? hybridStatus.providers.filter((p) => p.healthy).length : null;
  const brainSummary = activeProviderCount !== null ? `${brainModeLabel} · ${activeProviderCount} active` : brainModeLabel;
  const answeredBy = hybridStatus?.last_served
    ? `${hybridStatus.last_served.label}${hybridStatus.last_served.latency_ms != null ? ` (${hybridStatus.last_served.latency_ms} ms)` : ''}`
    : stats.served;
  const activePluginsCount = plugins.filter((p) => p.enabled).length;
  const localModelOptions = Array.from(
    new Set([
      ...(hybridStatus?.ollama_models ?? []),
      ...(hybridStatus?.local_model ? [hybridStatus.local_model] : []),
      ...FALLBACK_LOCAL_MODELS,
    ]),
  );
  const providersList = hybridStatus?.providers?.length ? hybridStatus.providers : FALLBACK_PROVIDERS;

  const saveProviderKey = async (providerId: string) => {
    const rawKey = (keyDrafts[providerId] ?? '').trim();
    const isCustom = providerId === 'custom';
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
      if (rawKey) setKeyDrafts((d) => ({ ...d, [providerId]: '' }));
      setProviderFeedback((f) => ({ ...f, [providerId]: { ok: true, text: 'Saved' } }));
    } else {
      setProviderFeedback((f) => ({ ...f, [providerId]: { ok: false, text: 'Save failed' } }));
    }
  };

  const togglePlugin = async (p: PluginItem) => {
    setPluginError('');
    setPluginBusy((b) => ({ ...b, [p.id]: true }));
    try {
      const r = await fetch('/v1/aries/plugins', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
    setPluginError('');
    setPluginBusy((b) => ({ ...b, [id]: true }));
    try {
      const r = await fetch(`/v1/aries/plugins/${encodeURIComponent(id)}/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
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
    setPluginError('');
    setPluginBusy((b) => ({ ...b, [id]: true }));
    try {
      const r = await fetch(`/v1/aries/plugins/${encodeURIComponent(id)}`, {
        method: 'DELETE',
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
    setPluginError('');
    setPluginBusy((b) => ({ ...b, [tpl.id]: true }));
    try {
      const payload = { ...tpl, enabled: true };
      delete payload.builtin_template;
      const r = await fetch('/v1/aries/plugins', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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

  const submitNewPlugin = async (e: React.FormEvent) => {
    e.preventDefault();
    setPluginError('');
    const slug = newPlugin.id.trim().toLowerCase();
    if (!slug) {
      setPluginError('Plugin ID / slug is required (e.g. my-coder).');
      return;
    }
    const payload: Record<string, unknown> = {
      id: slug,
      name: newPlugin.name.trim() || slug,
      kind: newPlugin.kind,
      description: newPlugin.description.trim(),
      enabled: true,
    };
    if (newPlugin.kind === 'openai_bot') {
      payload.base_url = newPlugin.base_url.trim();
      payload.model = newPlugin.model.trim();
      if (newPlugin.system_prompt.trim()) payload.system_prompt = newPlugin.system_prompt.trim();
      if (newPlugin.secret.trim()) payload.api_key = newPlugin.secret.trim();
    } else if (newPlugin.kind === 'a2a_bot' || newPlugin.kind === 'webhook_bot') {
      payload.url = newPlugin.url.trim();
      if (newPlugin.secret.trim()) payload.token = newPlugin.secret.trim();
    } else if (newPlugin.kind === 'mcp_server') {
      if (newPlugin.url.trim()) payload.url = newPlugin.url.trim();
      else {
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
      const r = await fetch('/v1/aries/plugins', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((d as { detail?: string }).detail || `HTTP ${r.status}`);
      setNewPlugin({
        id: '',
        name: '',
        kind: newPlugin.kind,
        description: '',
        base_url: '',
        model: '',
        url: '',
        command: '',
        argsText: '',
        system_prompt: '',
        secret: '',
      });
      await refreshPlugins();
    } catch (err) {
      setPluginError((err as Error).message);
    } finally {
      setPluginBusy((b) => ({ ...b, __new__: false }));
    }
  };

  return (
    <div className={`jv jv-${phase}`} style={{ '--acc': accent } as React.CSSProperties}>
      <style>{CSS}</style>
      <div className="jv-grid" aria-hidden />

      <header className="jv-top">
        <div>
          <div className="jv-brand">A·R·I·E·S</div>
          <div className="jv-sub">NEURAL INTERFACE · ONLINE</div>
        </div>
        <div className="jv-top-right">
          <div className="jv-clock" aria-label="Current time">
            <span>{now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
            <small>{now.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}</small>
          </div>
          <button className="jv-icon" onClick={openPlugins} aria-label="AI Bots & Plugins" title="AI Bots & Plugins">
            <Plug size={18} />
          </button>
          <button className="jv-icon" onClick={openActions} aria-label="Activity log" title="Activity log">
            <History size={18} />
          </button>
          <button className="jv-icon" onClick={openSettings} aria-label="Settings" title="Settings">
            <Settings2 size={18} />
          </button>
          <button
            className={`jv-icon ${listening ? 'on' : ''}`}
            onClick={onCore}
            aria-label={phase === 'speaking' || phase === 'thinking' ? 'Interrupt Aries' : listening ? 'Stop microphone' : 'Start microphone'}
            title={phase === 'speaking' || phase === 'thinking' ? 'Interrupt (Space)' : listening ? 'Stop mic (Space)' : 'Start mic (Space)'}
          >
            {phase === 'speaking' || phase === 'thinking' ? <Square size={17} /> : listening ? <Mic size={18} /> : <MicOff size={18} />}
          </button>
        </div>
      </header>

      <main className="jv-stage">
        <aside className="jv-panel jv-log" aria-label="Transcript">
          <h2>Transcript</h2>
          <div ref={logRef} className="jv-log-body" aria-live="polite">
            {log.length === 0 && <p className="jv-hint">Press Space or tap the core, then speak. You can also type below.</p>}
            {log.map((l, i) => (
              <p key={i} className={`jv-line jv-${l.role}`}>
                <b>{l.role === 'user' ? 'You' : l.role === 'aries' ? 'Aries' : 'System'}</b>
                {l.text || <span className="jv-dots" aria-label="thinking">···</span>}
              </p>
            ))}
          </div>
        </aside>

        <div className="jv-core-wrap">
          <button
            className="jv-core"
            onClick={onCore}
            aria-label={phase === 'idle' ? 'Start listening' : phase === 'listening' ? 'Stop listening' : 'Interrupt'}
          >
            <svg viewBox="0 0 400 400" className="jv-rings" aria-hidden>
              <g className="r1"><circle cx="200" cy="200" r="192" strokeWidth="9" strokeDasharray="1.4 5.3" opacity=".55" /></g>
              <g className="r1"><circle cx="200" cy="200" r="192" strokeWidth="16" strokeDasharray="2.5 98" /></g>
              <g className="r2"><circle cx="200" cy="200" r="172" strokeWidth="2.5" strokeDasharray="290 70" /></g>
              <g className="r3"><circle cx="200" cy="200" r="156" strokeWidth="7" strokeDasharray="38 13" opacity=".3" /></g>
              <g className="r4"><circle cx="200" cy="200" r="140" strokeWidth="1.5" strokeDasharray="210 230" /></g>
              <g className="r5"><circle cx="200" cy="200" r="124" strokeWidth="3" strokeDasharray="60 120" opacity=".8" /></g>
              <circle cx="200" cy="200" r="112" strokeWidth="1" opacity=".5" />
              <g className="jv-spin"><circle cx="200" cy="200" r="132" strokeWidth="4" strokeDasharray="90 740" /></g>
            </svg>
            <canvas ref={canvasRef} className="jv-canvas" />
          </button>
          <div className="jv-status" role="status">
            <span className="jv-dot" />
            {statusText}
          </div>
          <p className="jv-live" aria-live="polite">{heardLive && `“${heardLive}”`}</p>
        </div>

        <aside className="jv-panel jv-sys" aria-label="System status">
          <h2>System</h2>
          <dl>
            <dt>Brain</dt>
            <dd title={brainSummary}>{brainSummary}</dd>
            <dt>Answered by</dt>
            <dd title={answeredBy}>{answeredBy}</dd>
            <dt>First word</dt>
            <dd>{stats.firstWord ? `${(stats.firstWord / 1000).toFixed(1)} s` : '—'}</dd>
            <dt>Plugins / Bots</dt>
            <dd>
              <button type="button" className="jv-sys-btn" onClick={openPlugins}>
                {activePluginsCount} active · Manage
              </button>
            </dd>
            <dt>Ears</dt>
            <dd>{settings.ears === 'browser' ? `Browser · ${settings.lang}` : 'Whisper · local'}</dd>
            <dt>Voice</dt>
            <dd>
              {settings.engine === 'aries'
                ? 'Aries'
                : settings.engine === 'browser'
                  ? pickBrowserVoice(settings.browserVoice)?.name.replace(/^Microsoft /, '') || 'Browser'
                  : `Kokoro · ${settings.kokoroVoice}`}
            </dd>
            <dt>Wake word</dt>
            <dd>{settings.wakeWord ? 'First question only' : 'Off'}</dd>
          </dl>

          <h2 className="jv-sub-h">Hardware</h2>
          <dl>
            <dt>CPU</dt>
            <dd>{status?.hardware ? `${Math.round(status.hardware.cpu_percent)}%` : '—'}</dd>
            <dt>RAM</dt>
            <dd>{status?.hardware ? `${status.hardware.ram_used_gb} / ${status.hardware.ram_total_gb} GB` : '—'}</dd>
            <dt>GPU</dt>
            <dd title={status?.hardware.gpu?.name || ''}>
              {status?.hardware.gpu
                ? `${status.hardware.gpu.name.replace('NVIDIA GeForce ', '')} · ${status.hardware.gpu.vram_used_gb}/${status.hardware.gpu.vram_total_gb} GB`
                : 'Integrated / CPU'}
            </dd>
            <dt>Ollama</dt>
            <dd>
              {status?.backends.ollama.reachable
                ? `Online · ${hybridStatus?.local_model ?? status.backends.ollama.local_model}`
                : 'Offline'}
            </dd>
          </dl>
        </aside>
      </main>

      <div className="jv-bottom">
        <div className="jv-chips" role="group" aria-label="Quick commands">
          {QUICK_ACTIONS.map((q) => (
            <button key={q} type="button" className="jv-chip" onClick={() => triggerPrompt(q)}>
              {q}
            </button>
          ))}
        </div>

        <form className="jv-bar" onSubmit={sendTyped}>
          <button
            type="button"
            className={`jv-mic ${listening ? 'on' : ''}`}
            onClick={onCore}
            aria-label={listening ? 'Stop listening' : 'Start listening'}
          >
            {phase === 'speaking' || phase === 'thinking' ? <Square size={18} /> : listening ? <Mic size={20} /> : <MicOff size={20} />}
          </button>
          <label className="sr-only" htmlFor="jv-input">Message Aries</label>
          <input
            id="jv-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Type a command..."
            autoComplete="off"
          />
          <button type="submit" className="jv-icon" aria-label="Send" disabled={!draft.trim()}>
            <Send size={18} />
          </button>
        </form>
      </div>

      {actions && (
        <div className="jv-scrim" onClick={() => setActions(null)}>
          <aside className="jv-drawer jv-actions" role="dialog" aria-label="Activity log" onClick={(e) => e.stopPropagation()}>
            <div className="jv-drawer-head">
              <h2>Activity</h2>
              <button className="jv-icon" onClick={() => setActions(null)} aria-label="Close activity log">
                <X size={18} />
              </button>
            </div>
            <p className="jv-hint">Every tool and plugin Aries used, newest first. Secrets are redacted.</p>
            {actions.length === 0 && <p className="jv-hint">No recorded actions yet.</p>}
            <ol>
              {actions.map((a, i) => {
                const argsText = a.args && Object.keys(a.args).length > 0 ? JSON.stringify(a.args) : '';
                return (
                  <li key={i}>
                    <div>
                      <b>{a.action}</b>
                      <time>
                        {formatActionTime(a.ts)} · {a.conversation_id}
                      </time>
                    </div>
                    {argsText && <code>{argsText}</code>}
                    <span>{a.result}</span>
                  </li>
                );
              })}
            </ol>
          </aside>
        </div>
      )}

      {showSettings && (
        <div className="jv-scrim" onClick={() => setShowSettings(false)}>
          <aside className="jv-drawer jv-drawer-wide" role="dialog" aria-label="Aries settings" onClick={(e) => e.stopPropagation()}>
            <div className="jv-drawer-head">
              <h2>Settings</h2>
              <button className="jv-icon" onClick={() => setShowSettings(false)} aria-label="Close settings">
                <X size={18} />
              </button>
            </div>

            <fieldset>
              <legend>Theme</legend>
              <div className="jv-swatches">
                {(Object.keys(ACCENTS) as Accent[]).map((k) => (
                  <button
                    key={k}
                    className={settings.accent === k ? 'on' : ''}
                    style={{ '--sw': ACCENTS[k].c } as React.CSSProperties}
                    onClick={() => update({ accent: k })}
                    aria-label={ACCENTS[k].label}
                    aria-pressed={settings.accent === k}
                    title={ACCENTS[k].label}
                  />
                ))}
              </div>
            </fieldset>

            <section className="jv-section" aria-label="Hybrid Brain & Free Cloud APIs">
              <div className="jv-section-head">
                <h3>Hybrid Brain &amp; Free Cloud APIs</h3>
                <button
                  type="button"
                  className="jv-mini-btn"
                  onClick={() => {
                    setShowSettings(false);
                    openPlugins();
                  }}
                >
                  <Plug size={14} /> Bots &amp; Plugins ({activePluginsCount})
                </button>
              </div>
              {hybridError && <p className="jv-err">{hybridError}</p>}

              <label>
                Brain Mode
                <select
                  value={hybridStatus?.mode ?? 'hybrid'}
                  onChange={(e) => void saveHybridConfig({ mode: e.target.value as HybridMode })}
                >
                  <option value="hybrid">Hybrid Auto (Free Cloud + Local)</option>
                  <option value="cloud_first">Cloud First (Fastest Free APIs)</option>
                  <option value="local_only">Local Only (100% Offline)</option>
                </select>
              </label>

              <label>
                Local Model
                <select
                  value={hybridStatus?.local_model ?? LOCAL_MODEL}
                  onChange={(e) => void saveHybridConfig({ local_model: e.target.value })}
                >
                  {localModelOptions.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </label>

              <label className="jv-check">
                <input
                  type="checkbox"
                  checked={hybridStatus?.privacy_local ?? true}
                  onChange={(e) => void saveHybridConfig({ privacy_local: e.target.checked })}
                />
                Keep private PC queries off zero-key public cloud
              </label>

              <label className="jv-check">
                <input
                  type="checkbox"
                  checked={hybridStatus?.zero_key_cloud ?? true}
                  onChange={(e) => void saveHybridConfig({ zero_key_cloud: e.target.checked })}
                />
                Enable zero-key free cloud fallback (Pollinations)
              </label>

              <div className="jv-subhead">Free Cloud APIs (Plug &amp; Play)</div>
              <div className="jv-providers">
                {providersList.map((p) => {
                  const pBusy = Boolean(providerBusy[p.id]);
                  const fb = providerFeedback[p.id];
                  const isCustom = p.id === 'custom';
                  const needsKey = !NO_KEY_PROVIDERS.has(p.id);
                  const badgeClass = p.cooldown_s > 0 ? 'warn' : p.configured ? 'ok' : 'off';
                  const badgeLabel = p.cooldown_s > 0 ? `Cooldown ${Math.ceil(p.cooldown_s)}s` : p.configured ? 'Ready' : 'Not set';
                  const keyVal = keyDrafts[p.id] ?? '';
                  return (
                    <div key={p.id} className="jv-card">
                      <div className="jv-card-top">
                        <div>
                          <strong>{p.name}</strong>
                          <span className="jv-card-meta">
                            {p.model || (isCustom ? customModel || 'custom model' : 'auto')}
                            {p.last_latency_ms != null ? ` · ${p.last_latency_ms} ms` : ''}
                          </span>
                        </div>
                        <div className="jv-card-actions">
                          <span className={`jv-badge jv-badge-${badgeClass}`}>{badgeLabel}</span>
                          {/^https?:\/\//i.test(p.free_signup_url) && (
                            <a className="jv-link" href={p.free_signup_url} target="_blank" rel="noreferrer">
                              Get key
                            </a>
                          )}
                        </div>
                      </div>

                      {isCustom && (
                        <div className="jv-row-2">
                          <input
                            className="jv-field"
                            value={customBaseUrl}
                            onChange={(e) => setCustomBaseUrl(e.target.value)}
                            placeholder="Base URL (https://.../v1/chat/completions)"
                            aria-label="Custom API Base URL"
                          />
                          <input
                            className="jv-field"
                            value={customModel}
                            onChange={(e) => setCustomModel(e.target.value)}
                            placeholder="Model ID"
                            aria-label="Custom API Model"
                          />
                        </div>
                      )}

                      <div className="jv-card-controls">
                        {needsKey && (
                          <input
                            type="password"
                            className="jv-field"
                            value={keyVal}
                            onChange={(e) => setKeyDrafts((d) => ({ ...d, [p.id]: e.target.value }))}
                            placeholder={p.configured ? '•••••••• (saved — enter new to replace)' : 'Paste API key…'}
                            aria-label={`${p.name} API key`}
                            autoComplete="off"
                          />
                        )}
                        {needsKey && (
                          <button
                            type="button"
                            className="jv-mini-btn"
                            disabled={pBusy || (!keyVal.trim() && !isCustom)}
                            onClick={() => void saveProviderKey(p.id)}
                          >
                            {pBusy ? '…' : 'Save'}
                          </button>
                        )}
                        <button
                          type="button"
                          className="jv-mini-btn"
                          disabled={pBusy}
                          onClick={() => void testHybridProvider(p.id)}
                        >
                          {pBusy ? '…' : 'Test'}
                        </button>
                      </div>

                      {fb && <p className={`jv-fb ${fb.ok ? 'ok' : 'err'}`}>{fb.text}</p>}
                    </div>
                  );
                })}
              </div>
            </section>

            <label>
              Speech recognition
              <select value={settings.ears} onChange={(e) => update({ ears: e.target.value as Settings['ears'] })}>
                <option value="browser">Instant (browser, live captions)</option>
                <option value="whisper">Private (local Whisper via desktop Orb)</option>
              </select>
            </label>

            <label>
              Language you speak
              <select value={settings.lang} onChange={(e) => update({ lang: e.target.value as Settings['lang'] })}>
                <option value="en-IN">English (India)</option>
                <option value="en-GB">English (UK)</option>
                <option value="en-US">English (US)</option>
                <option value="hi-IN">Hindi (Aries replies in Hinglish)</option>
              </select>
            </label>

            <label>
              Voice engine
              <select value={settings.engine} onChange={(e) => update({ engine: e.target.value as Settings['engine'] })}>
                <option value="aries">Aries (neural voice + browser fallback)</option>
                <option value="browser">Instant (browser neural voices)</option>
                <option value="kokoro">Kokoro (local profile)</option>
              </select>
            </label>

            {settings.engine === 'browser' ? (
              <label>
                Voice
                <select value={settings.browserVoice} onChange={(e) => update({ browserVoice: e.target.value })}>
                  <option value="">Auto (best British voice)</option>
                  {voices
                    .filter((v) => /^en/i.test(v.lang))
                    .map((v) => (
                      <option key={v.name} value={v.name}>
                        {v.name.replace(/^Microsoft /, '')} · {v.lang}
                      </option>
                    ))}
                </select>
              </label>
            ) : (
              <label>
                Voice
                <select value={settings.kokoroVoice} onChange={(e) => update({ kokoroVoice: e.target.value })}>
                  {KOKORO_VOICES.map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <label>
              Speaking speed <output>{settings.rate.toFixed(2)}×</output>
              <input type="range" min="0.7" max="1.5" step="0.05" value={settings.rate} onChange={(e) => update({ rate: Number(e.target.value) })} />
            </label>

            <label>
              Replies
              <select value={settings.replyStyle} onChange={(e) => update({ replyStyle: e.target.value as Settings['replyStyle'] })}>
                <option value="short">Short and snappy</option>
                <option value="detailed">Detailed</option>
              </select>
            </label>

            <label>
              Aries calls you
              <input value={settings.callMe} onChange={(e) => update({ callMe: e.target.value })} placeholder="sir" />
            </label>

            <label>
              Created by (stays on this PC)
              <input value={settings.creator} onChange={(e) => update({ creator: e.target.value })} placeholder="Your name" />
            </label>

            <label>
              Pause before Aries answers <output>{(settings.pauseMs / 1000).toFixed(1)} s</output>
              <input type="range" min="800" max="3000" step="100" value={settings.pauseMs} onChange={(e) => update({ pauseMs: Number(e.target.value) })} />
            </label>

            <label className="jv-check">
              <input type="checkbox" checked={settings.bargeIn} onChange={(e) => update({ bargeIn: e.target.checked })} />
              Interrupt Aries by talking over it (best with headphones)
            </label>

            <label>
              Mic sensitivity <output>{['Noisy room', 'Low', 'Normal', 'High', 'Quiet room'][settings.sensitivity - 1]}</output>
              <input type="range" min="1" max="5" step="1" value={settings.sensitivity} onChange={(e) => update({ sensitivity: Number(e.target.value) })} />
            </label>

            <label className="jv-check">
              <input type="checkbox" checked={settings.wakeWord} onChange={(e) => update({ wakeWord: e.target.checked })} />
              Say &quot;Aries&quot; to start (follow-ups within 30 s don&apos;t need it)
            </label>

            <button type="button" className="jv-reset" onClick={() => update(DEFAULTS)}>
              Reset to defaults
            </button>
          </aside>
        </div>
      )}

      {showPlugins && (
        <div className="jv-scrim" onClick={() => setShowPlugins(false)}>
          <aside className="jv-drawer jv-drawer-wide" role="dialog" aria-label="AI Bots & Plugins" onClick={(e) => e.stopPropagation()}>
            <div className="jv-drawer-head">
              <h2>AI Bots &amp; Plugins</h2>
              <button className="jv-icon" onClick={() => setShowPlugins(false)} aria-label="Close AI Bots and Plugins">
                <X size={18} />
              </button>
            </div>

            <p className="jv-hint">Say or type <code>@&lt;id&gt; &lt;question&gt;</code>, or just ask Aries normally — it delegates automatically.</p>
            {pluginError && <p className="jv-err">{pluginError}</p>}

            <section className="jv-section" aria-label="Connected AI Bots and MCP Plugins">
              <div className="jv-subhead">Connected AI Bots &amp; MCP Plugins ({plugins.length})</div>
              {plugins.length === 0 && <p className="jv-hint">No plugins connected yet. Add a template below or plug in your own.</p>}
              <div className="jv-providers">
                {plugins.map((p) => {
                  const pBusy = Boolean(pluginBusy[p.id]);
                  const testRes = pluginTests[p.id];
                  const endpointInfo = p.base_url || p.url || (p.command ? `${p.command} ${(p.args ?? []).join(' ')}`.trim() : '');
                  return (
                    <div key={p.id} className="jv-card">
                      <div className="jv-card-top">
                        <div>
                          <strong>
                            {p.name} <span className="jv-slug">@{p.id}</span>
                          </strong>
                          <span className="jv-card-meta">
                            {PLUGIN_KIND_LABELS[p.kind] || p.kind}
                            {p.model ? ` · ${p.model}` : ''}
                            {p.has_secret ? ' · key saved' : ''}
                          </span>
                        </div>
                        <span className={`jv-badge ${p.enabled ? 'jv-badge-ok' : 'jv-badge-off'}`}>
                          {p.enabled ? 'Active' : 'Disabled'}
                        </span>
                      </div>
                      {p.description && <p className="jv-card-desc">{p.description}</p>}
                      {endpointInfo && <code className="jv-card-code">{endpointInfo}</code>}

                      <div className="jv-card-controls">
                        <label className="jv-toggle">
                          <input
                            type="checkbox"
                            checked={p.enabled}
                            disabled={pBusy}
                            onChange={() => void togglePlugin(p)}
                          />
                          <span>{p.enabled ? 'Enabled' : 'Disabled'}</span>
                        </label>
                        <button type="button" className="jv-mini-btn" disabled={pBusy} onClick={() => void testPluginById(p.id)}>
                          {pBusy ? '…' : 'Test'}
                        </button>
                        <button
                          type="button"
                          className="jv-mini-btn jv-danger-btn"
                          disabled={pBusy}
                          onClick={() => void deletePluginById(p.id)}
                          aria-label={`Delete ${p.name}`}
                          title={`Delete ${p.name}`}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>

                      {testRes && (
                        <div className={`jv-fb ${testRes.ok ? 'ok' : 'err'}`}>
                          <div>
                            {testRes.ok ? 'OK' : 'Failed'} · {testRes.latency_ms} ms — {testRes.detail}
                          </div>
                          {testRes.discovered_tools && testRes.discovered_tools.length > 0 && (
                            <div className="jv-tools-list">
                              Tools ({testRes.discovered_tools.length}): {testRes.discovered_tools.join(', ')}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>

            {templates.length > 0 && (
              <section className="jv-section" aria-label="Quick-Add Templates">
                <div className="jv-subhead">Quick-Add Templates</div>
                <div className="jv-providers">
                  {templates.map((tpl) => {
                    const existing = plugins.find((p) => p.id === tpl.id);
                    const pBusy = Boolean(pluginBusy[tpl.id]);
                    return (
                      <div key={tpl.id} className="jv-card">
                        <div className="jv-card-top">
                          <div>
                            <strong>{tpl.name}</strong>
                            <span className="jv-card-meta">
                              @{tpl.id} · {PLUGIN_KIND_LABELS[tpl.kind] || tpl.kind}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="jv-mini-btn"
                            disabled={pBusy || Boolean(existing?.enabled)}
                            onClick={() => void addTemplatePlugin(tpl)}
                          >
                            {pBusy ? '…' : existing?.enabled ? 'Added' : '+ Add & Enable'}
                          </button>
                        </div>
                        {tpl.description && <p className="jv-card-desc">{tpl.description}</p>}
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            <form className="jv-section jv-plugin-form" onSubmit={submitNewPlugin}>
              <div className="jv-subhead">Plug In New AI Bot / MCP Server</div>

              <div className="jv-row-2">
                <label>
                  ID / slug
                  <input
                    className="jv-field"
                    value={newPlugin.id}
                    onChange={(e) => setNewPlugin((n) => ({ ...n, id: e.target.value }))}
                    placeholder="my-coder"
                    pattern="[a-z0-9][a-z0-9_-]{1,31}"
                    title="Lowercase letters, numbers, hyphens or underscores (2-32 chars)"
                    required
                  />
                </label>
                <label>
                  Name
                  <input
                    className="jv-field"
                    value={newPlugin.name}
                    onChange={(e) => setNewPlugin((n) => ({ ...n, name: e.target.value }))}
                    placeholder="My Coder Bot"
                  />
                </label>
              </div>

              <label>
                Kind
                <select
                  value={newPlugin.kind}
                  onChange={(e) => setNewPlugin((n) => ({ ...n, kind: e.target.value as PluginKind }))}
                >
                  <option value="openai_bot">OpenAI-Compatible Bot (openai_bot)</option>
                  <option value="a2a_bot">A2A Agent (a2a_bot)</option>
                  <option value="webhook_bot">Webhook Bot (webhook_bot)</option>
                  <option value="mcp_server">MCP Server (mcp_server)</option>
                </select>
              </label>

              <label>
                Description
                <input
                  className="jv-field"
                  value={newPlugin.description}
                  onChange={(e) => setNewPlugin((n) => ({ ...n, description: e.target.value }))}
                  placeholder="What this bot or MCP server helps Aries with"
                />
              </label>

              {newPlugin.kind === 'openai_bot' && (
                <>
                  <label>
                    Base URL
                    <input
                      className="jv-field"
                      value={newPlugin.base_url}
                      onChange={(e) => setNewPlugin((n) => ({ ...n, base_url: e.target.value }))}
                      placeholder="http://127.0.0.1:11434/v1"
                      required
                    />
                  </label>
                  <label>
                    Model
                    <input
                      className="jv-field"
                      value={newPlugin.model}
                      onChange={(e) => setNewPlugin((n) => ({ ...n, model: e.target.value }))}
                      placeholder="qwen2.5-coder:3b"
                      required
                    />
                  </label>
                  <label>
                    System Prompt (optional)
                    <textarea
                      className="jv-field jv-textarea"
                      rows={2}
                      value={newPlugin.system_prompt}
                      onChange={(e) => setNewPlugin((n) => ({ ...n, system_prompt: e.target.value }))}
                      placeholder="Role instructions for this bot…"
                    />
                  </label>
                </>
              )}

              {(newPlugin.kind === 'a2a_bot' || newPlugin.kind === 'webhook_bot') && (
                <label>
                  Endpoint URL
                  <input
                    className="jv-field"
                    value={newPlugin.url}
                    onChange={(e) => setNewPlugin((n) => ({ ...n, url: e.target.value }))}
                    placeholder="https://example.com/agent"
                    required
                  />
                </label>
              )}

              {newPlugin.kind === 'mcp_server' && (
                <>
                  <label>
                    HTTP MCP URL (leave blank for stdio command)
                    <input
                      className="jv-field"
                      value={newPlugin.url}
                      onChange={(e) => setNewPlugin((n) => ({ ...n, url: e.target.value }))}
                      placeholder="http://127.0.0.1:3001/mcp"
                    />
                  </label>
                  <div className="jv-row-2">
                    <label>
                      Stdio Command
                      <input
                        className="jv-field"
                        value={newPlugin.command}
                        onChange={(e) => setNewPlugin((n) => ({ ...n, command: e.target.value }))}
                        placeholder="npx"
                      />
                    </label>
                    <label>
                      Args (space-separated)
                      <input
                        className="jv-field"
                        value={newPlugin.argsText}
                        onChange={(e) => setNewPlugin((n) => ({ ...n, argsText: e.target.value }))}
                        placeholder="-y @modelcontextprotocol/server-github"
                      />
                    </label>
                  </div>
                </>
              )}

              <label>
                API Key / Token (optional, stored securely)
                <input
                  type="password"
                  className="jv-field"
                  value={newPlugin.secret}
                  onChange={(e) => setNewPlugin((n) => ({ ...n, secret: e.target.value }))}
                  placeholder="Bearer token or API key…"
                  autoComplete="off"
                />
              </label>

              <button type="submit" className="jv-save-btn" disabled={Boolean(pluginBusy.__new__)}>
                {pluginBusy.__new__ ? 'Saving…' : 'Plug In & Save'}
              </button>
            </form>
          </aside>
        </div>
      )}
    </div>
  );
}

const CSS = `
.jv{--bg:#070203;--panel:rgba(22,6,7,.72);--line:color-mix(in srgb,var(--acc) 28%,transparent);--text:#ffe8e4;--muted:#c49a95;
  position:fixed;inset:0;display:flex;flex-direction:column;overflow:hidden;color:var(--text);
  background:radial-gradient(ellipse at 50% 45%,color-mix(in srgb,var(--acc) 14%,#160405) 0%,var(--bg) 55%,#000 100%);
  font:15px/1.5 "Segoe UI Variable","Segoe UI",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
.jv *{box-sizing:border-box}
.jv-grid{position:absolute;inset:0;pointer-events:none;
  background-image:linear-gradient(color-mix(in srgb,var(--acc) 6%,transparent) 1px,transparent 1px),linear-gradient(90deg,color-mix(in srgb,var(--acc) 6%,transparent) 1px,transparent 1px);
  background-size:56px 56px;mask-image:radial-gradient(ellipse at center,#000 25%,transparent 75%)}
.jv-top{position:relative;display:flex;justify-content:space-between;align-items:center;padding:18px 24px}
.jv-brand{font:600 20px/1 "Cascadia Mono",Consolas,ui-monospace,monospace;letter-spacing:.42em;color:var(--acc);text-shadow:0 0 14px color-mix(in srgb,var(--acc) 60%,transparent)}
.jv-sub{margin-top:6px;font:12px/1 "Cascadia Mono",Consolas,monospace;letter-spacing:.2em;text-transform:uppercase;color:var(--muted)}
.jv-top-right{display:flex;align-items:center;gap:10px}
.jv-clock{display:flex;flex-direction:column;align-items:flex-end;margin-right:8px;font-family:"Cascadia Mono",Consolas,monospace}
.jv-clock span{font-size:22px;letter-spacing:.06em}
.jv-clock small{font-size:12px;color:var(--muted);text-transform:uppercase;letter-spacing:.15em}
.jv-icon{display:grid;place-items:center;width:44px;height:44px;border:1px solid var(--line);border-radius:10px;background:transparent;color:var(--text);cursor:pointer;transition:background .2s,border-color .2s}
.jv-icon:hover:not(:disabled){background:color-mix(in srgb,var(--acc) 14%,transparent);border-color:var(--acc)}
.jv-icon.on{background:color-mix(in srgb,var(--acc) 22%,transparent);border-color:var(--acc);color:var(--acc);box-shadow:0 0 14px color-mix(in srgb,var(--acc) 35%,transparent)}
.jv-icon:disabled{opacity:.4;cursor:default}
.jv button:focus-visible,.jv input:focus-visible,.jv select:focus-visible,.jv textarea:focus-visible,.jv a:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
.jv-stage{position:relative;flex:1;min-height:0;display:grid;grid-template-columns:minmax(240px,1fr) auto minmax(240px,1fr);gap:24px;align-items:center;padding:0 24px}
.jv-panel{align-self:stretch;margin:12px 0;display:flex;flex-direction:column;min-height:0;padding:16px 18px;border:1px solid var(--line);border-radius:14px;background:var(--panel);backdrop-filter:blur(6px);position:relative}
.jv-panel::before,.jv-panel::after{content:"";position:absolute;width:14px;height:14px;border-color:var(--acc);border-style:solid}
.jv-panel::before{top:-1px;left:-1px;border-width:2px 0 0 2px;border-top-left-radius:14px}
.jv-panel::after{bottom:-1px;right:-1px;border-width:0 2px 2px 0;border-bottom-right-radius:14px}
.jv-panel h2{margin:0 0 12px;font:600 12px/1 "Cascadia Mono",Consolas,monospace;letter-spacing:.3em;text-transform:uppercase;color:var(--acc)}
.jv-log{max-height:calc(100vh - 210px)}
.jv-log-body{overflow-y:auto;display:flex;flex-direction:column;gap:12px;padding-right:6px;scrollbar-width:thin;scrollbar-color:var(--line) transparent}
.jv-line{margin:0;font-size:15px;line-height:1.55;white-space:pre-wrap}
.jv-line b{display:block;font:600 11px/1.6 "Cascadia Mono",Consolas,monospace;letter-spacing:.2em;text-transform:uppercase;color:var(--muted)}
.jv-aries b{color:var(--acc)}
.jv-system{color:#ffb4a8;font-size:13px}
.jv-hint{margin:0;color:var(--muted);font-size:14px}
.jv-hint code{font:12px/1.4 "Cascadia Mono",Consolas,monospace;color:var(--acc)}
.jv-dots{animation:jv-blink 1s steps(2) infinite}
.jv-sys{align-self:center;margin:0}
.jv-sub-h{margin-top:18px!important}
.jv-sys .jv-hint{grid-column:1/-1;text-align:left;white-space:normal;font-size:13px}
.jv-sys dl{display:grid;grid-template-columns:auto 1fr;gap:10px 14px;margin:0;font-size:14px}
.jv-sys dt{color:var(--muted);font:12px/1.6 "Cascadia Mono",Consolas,monospace;letter-spacing:.12em;text-transform:uppercase}
.jv-sys dd{margin:0;text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.jv-sys-btn{padding:0;border:0;background:transparent;color:var(--acc);font:inherit;cursor:pointer;text-decoration:underline;text-underline-offset:3px}
.jv-sys-btn:hover{opacity:.85}
.jv-core-wrap{display:flex;flex-direction:column;align-items:center;gap:14px}
.jv-core{position:relative;width:min(54vh,44vw,500px);aspect-ratio:1;padding:0;border:0;border-radius:50%;background:none;cursor:pointer}
.jv-rings{position:absolute;inset:0;width:100%;height:100%;fill:none;stroke:var(--acc);overflow:visible;filter:drop-shadow(0 0 6px color-mix(in srgb,var(--acc) 55%,transparent))}
.jv-rings g{transform-origin:200px 200px;will-change:transform}
.jv-canvas{position:absolute;inset:0;width:100%;height:100%}
.r1{animation:jv-rot 120s linear infinite}
.r2{animation:jv-rot 40s linear infinite reverse}
.r3{animation:jv-rot 70s linear infinite}
.r4{animation:jv-rot 22s linear infinite reverse}
.r5{animation:jv-rot 30s linear infinite}
.jv-spin{opacity:0;transition:opacity .3s}
.jv-thinking .jv-spin{opacity:1;animation:jv-rot 1.1s linear infinite}
.jv-thinking .r2,.jv-thinking .r4{animation-duration:6s}
.jv-idle .jv-rings{opacity:.12}
.jv-rings{transition:opacity .4s;opacity:.22}
.jv-status{display:flex;align-items:center;gap:10px;font:600 13px/1 "Cascadia Mono",Consolas,monospace;letter-spacing:.35em;text-transform:uppercase;color:var(--acc)}
.jv-live{min-height:1.6em;max-width:min(560px,80vw);margin:0;text-align:center;font-size:17px;color:var(--text);opacity:.9}
.jv-dot{width:8px;height:8px;border-radius:50%;background:var(--acc);box-shadow:0 0 10px var(--acc)}
.jv-listening .jv-dot,.jv-speaking .jv-dot{animation:jv-blink 1.2s ease-in-out infinite}
.jv-bottom{position:relative;display:flex;flex-direction:column;gap:8px;width:min(760px,calc(100% - 32px));margin:0 auto 18px}
.jv-chips{display:flex;flex-wrap:wrap;justify-content:center;gap:8px}
.jv-chip{padding:5px 12px;border:1px solid var(--line);border-radius:999px;background:var(--panel);color:var(--muted);font:12px/1.3 "Cascadia Mono",Consolas,monospace;letter-spacing:.04em;cursor:pointer;transition:border-color .2s,color .2s,background .2s}
.jv-chip:hover{border-color:var(--acc);color:var(--text);background:color-mix(in srgb,var(--acc) 14%,transparent)}
.jv-bar{position:relative;display:flex;gap:10px;align-items:center;width:100%;padding:8px;border:1px solid var(--line);border-radius:16px;background:var(--panel);backdrop-filter:blur(6px)}
.jv-bar input{flex:1;min-width:0;height:44px;padding:0 12px;border:0;background:transparent;color:var(--text);font:16px/1 inherit}
.jv-bar input::placeholder{color:var(--muted)}
.jv-bar input:focus-visible{outline:none}
.jv-bar:focus-within{border-color:var(--acc)}
.jv-mic{display:grid;place-items:center;width:48px;height:48px;border-radius:12px;border:1px solid var(--line);background:transparent;color:var(--muted);cursor:pointer;transition:all .2s}
.jv-mic.on{background:var(--acc);color:#001018;border-color:var(--acc);box-shadow:0 0 18px color-mix(in srgb,var(--acc) 60%,transparent)}
.jv-scrim{position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;justify-content:flex-end;z-index:10;animation:jv-fade .2s ease-out}
.jv-drawer{width:min(380px,100%);height:100%;overflow-y:auto;display:flex;flex-direction:column;gap:18px;padding:20px 22px;background:#061118;border-left:1px solid var(--line);animation:jv-slide .25s ease-out}
.jv-drawer-wide{width:min(500px,100%)}
.jv-drawer-head{display:flex;justify-content:space-between;align-items:center}
.jv-actions{width:min(520px,100%)}
.jv-actions ol{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
.jv-actions li{display:flex;flex-direction:column;gap:4px;padding:10px 12px;border:1px solid var(--line);border-radius:8px;font-size:13px;line-height:1.45;color:var(--muted);overflow-wrap:anywhere}
.jv-actions li div{display:flex;justify-content:space-between;gap:8px}
.jv-actions b{color:var(--acc);font-weight:600}
.jv-actions time{font-size:12px}
.jv-actions code{font:12px/1.4 "Cascadia Mono",Consolas,monospace;color:var(--text,#cfe)}
.jv-drawer h2{margin:0;font:600 13px/1 "Cascadia Mono",Consolas,monospace;letter-spacing:.3em;text-transform:uppercase;color:var(--acc)}
.jv-drawer label,.jv-drawer fieldset{display:flex;flex-direction:column;gap:8px;margin:0;padding:0;border:0;font-size:14px;color:var(--muted)}
.jv-drawer legend{margin-bottom:8px}
.jv-drawer output{float:right;color:var(--text)}
.jv-drawer select,.jv-drawer label>input:not([type]){height:44px;padding:0 10px;border:1px solid var(--line);border-radius:10px;background:#0a1a22;color:var(--text);font-size:15px}
.jv-drawer input[type=range]{accent-color:var(--acc);height:28px}
.jv-check{flex-direction:row!important;align-items:center;gap:12px!important;min-height:44px;color:var(--text)!important}
.jv-check input{width:20px;height:20px;accent-color:var(--acc)}
.jv-swatches{display:flex;gap:12px;flex-wrap:wrap}
.jv-swatches button{width:44px;height:44px;border-radius:50%;border:2px solid transparent;background:var(--sw);cursor:pointer;box-shadow:0 0 12px color-mix(in srgb,var(--sw) 50%,transparent)}
.jv-swatches button.on{border-color:#fff}
.jv-reset{height:44px;border:1px solid var(--line);border-radius:10px;background:transparent;color:var(--muted);cursor:pointer}
.jv-reset:hover{color:var(--text);border-color:var(--acc)}
.jv-section{display:flex;flex-direction:column;gap:12px;padding-top:6px;border-top:1px solid var(--line)}
.jv-section-head{display:flex;justify-content:space-between;align-items:center;gap:8px}
.jv-section h3{margin:0;font:600 12px/1.2 "Cascadia Mono",Consolas,monospace;letter-spacing:.2em;text-transform:uppercase;color:var(--acc)}
.jv-subhead{font:600 11px/1.2 "Cascadia Mono",Consolas,monospace;letter-spacing:.18em;text-transform:uppercase;color:var(--muted);margin-top:4px}
.jv-providers{display:flex;flex-direction:column;gap:10px}
.jv-card{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:rgba(10,26,34,.75)}
.jv-card-top{display:flex;justify-content:space-between;align-items:flex-start;gap:10px}
.jv-card-top strong{display:block;font-size:14px;color:var(--text)}
.jv-slug{font:400 12px/1 "Cascadia Mono",Consolas,monospace;color:var(--acc)}
.jv-card-meta{display:block;font:11px/1.35 "Cascadia Mono",Consolas,monospace;color:var(--muted);margin-top:2px;overflow-wrap:anywhere}
.jv-card-desc{margin:0;font-size:13px;color:var(--muted);line-height:1.4}
.jv-card-code{font:11px/1.35 "Cascadia Mono",Consolas,monospace;color:var(--text);opacity:.85;overflow-wrap:anywhere}
.jv-card-actions{display:flex;align-items:center;gap:8px;flex-shrink:0}
.jv-badge{font:600 10px/1 "Cascadia Mono",Consolas,monospace;letter-spacing:.08em;text-transform:uppercase;padding:4px 7px;border-radius:6px;border:1px solid currentColor;white-space:nowrap}
.jv-badge-ok{color:#3dffa8}
.jv-badge-warn{color:#ffc247}
.jv-badge-off{color:var(--muted)}
.jv-link{font-size:12px;color:var(--acc);text-decoration:underline;text-underline-offset:2px;white-space:nowrap}
.jv-card-controls{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.jv-field{width:100%;min-width:0;flex:1;height:38px;padding:0 10px;border:1px solid var(--line);border-radius:8px;background:#0a1a22;color:var(--text);font-size:13px}
.jv-textarea{height:auto;padding:8px 10px;resize:vertical;font-family:inherit}
.jv-row-2{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.jv-mini-btn{display:inline-flex;align-items:center;gap:6px;height:38px;padding:0 12px;border:1px solid var(--line);border-radius:8px;background:color-mix(in srgb,var(--acc) 10%,transparent);color:var(--text);font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap}
.jv-mini-btn:hover:not(:disabled){border-color:var(--acc);background:color-mix(in srgb,var(--acc) 20%,transparent)}
.jv-mini-btn:disabled{opacity:.45;cursor:default}
.jv-danger-btn{color:#ff6b7a;background:rgba(255,42,31,.08)}
.jv-danger-btn:hover:not(:disabled){border-color:#ff4d5e;background:rgba(255,42,31,.2)}
.jv-save-btn{height:42px;border:1px solid var(--acc);border-radius:10px;background:color-mix(in srgb,var(--acc) 22%,transparent);color:var(--text);font-size:14px;font-weight:600;cursor:pointer}
.jv-save-btn:hover:not(:disabled){background:color-mix(in srgb,var(--acc) 32%,transparent)}
.jv-save-btn:disabled{opacity:.5;cursor:default}
.jv-toggle{display:inline-flex!important;flex-direction:row!important;align-items:center;gap:8px!important;margin-right:auto;color:var(--text)!important;font-size:13px!important;cursor:pointer}
.jv-toggle input{width:17px;height:17px;accent-color:var(--acc)}
.jv-fb{margin:0;font-size:12px;line-height:1.4;overflow-wrap:anywhere}
.jv-fb.ok{color:#3dffa8}
.jv-fb.err,.jv-err{margin:0;font-size:12px;color:#ff6b7a;line-height:1.4}
.jv-tools-list{margin-top:4px;font:11px/1.4 "Cascadia Mono",Consolas,monospace;color:var(--muted)}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
@keyframes jv-rot{to{transform:rotate(360deg)}}
@keyframes jv-blink{50%{opacity:.35}}
@keyframes jv-fade{from{opacity:0}}
@keyframes jv-slide{from{transform:translateX(30px);opacity:0}}
@media (max-width:1023px){
  .jv-stage{grid-template-columns:1fr;grid-template-rows:auto 1fr;padding:0 16px;gap:8px}
  .jv-sys{display:none}
  .jv-log{order:2;max-height:26vh;margin:0}
  .jv-core{width:min(68vw,42vh)}
  .jv-clock{display:none}
}
@media (prefers-reduced-motion:reduce){
  .jv-rings g,.jv-dots,.jv-dot{animation:none!important}
  .jv-scrim,.jv-drawer{animation:none}
}
`;
