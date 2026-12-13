import { FormEvent, useEffect, useState } from "react";
import { Activity, Bell, Brain, Check, Cpu, Database, Edit2, Plus, ScrollText, Sliders, Trash2, X } from "lucide-react";
import type { ActionLogEntry, AriesSettings, MemoryItem, StatusData } from "../types";

export type InspectorTab = "telemetry" | "memory" | "audit" | "settings";

interface InspectorDrawerProps {
  readonly open: boolean;
  readonly tab: InspectorTab;
  readonly onTabChange: (tab: InspectorTab) => void;
  readonly onClose: () => void;
  readonly status: StatusData | null;
  readonly memories: readonly MemoryItem[];
  readonly actions: readonly ActionLogEntry[];
  readonly settings: AriesSettings | null;
  readonly onAddMemory: (key: string, value: string, category: string) => Promise<void>;
  readonly onDeleteMemory: (key: string) => Promise<void>;
  readonly onSaveSettings: (patch: Record<string, unknown>) => Promise<void>;
  readonly onTestNtfy: () => Promise<string>;
}

function MeterBar({ label, value, max, unit }: { readonly label: string; readonly value: number; readonly max: number; readonly unit: string }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <div className="meter-row">
      <div className="meter-meta">
        <span>{label}</span>
        <span className="mono">{value}{unit} / {max}{unit} ({pct}%)</span>
      </div>
      <div className="meter-track">
        <div className={`meter-fill ${pct > 85 ? "hot" : ""}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function InspectorDrawer({
  open,
  tab,
  onTabChange,
  onClose,
  status,
  memories,
  actions,
  settings,
  onAddMemory,
  onDeleteMemory,
  onSaveSettings,
  onTestNtfy,
}: InspectorDrawerProps) {
  const [memKey, setMemKey] = useState("");
  const [memVal, setMemVal] = useState("");
  const [memCat, setMemCat] = useState("general");
  const [editingKey, setEditingKey] = useState<string | null>(null);

  const [routingMode, setRoutingMode] = useState<AriesSettings["routing_mode"]>("auto");
  const [omniModel, setOmniModel] = useState("ultron-free");
  const [geminiModel, setGeminiModel] = useState("gemini-2.5-flash");
  const [localModel, setLocalModel] = useState("qwen3.5:2b");
  const [visionModel, setVisionModel] = useState("qwen3.5:2b");
  const [homeCity, setHomeCity] = useState("Hyderabad");
  const [ntfyTopic, setNtfyTopic] = useState("");
  const [geminiKey, setGeminiKey] = useState("");
  const [savedFlag, setSavedFlag] = useState(false);
  const [ntfyStatus, setNtfyStatus] = useState("");

  useEffect(() => {
    if (!settings) return;
    setRoutingMode(settings.routing_mode);
    setOmniModel(settings.omniroute_model);
    setGeminiModel(settings.gemini_model);
    setLocalModel(settings.local_model);
    setVisionModel(settings.vision_model);
    setHomeCity(settings.home_city);
    setNtfyTopic(settings.ntfy_topic);
  }, [settings]);

  if (!open) return null;

  const submitMemory = async (e: FormEvent) => {
    e.preventDefault();
    if (!memKey.trim() || !memVal.trim()) return;
    await onAddMemory(memKey.trim(), memVal.trim(), memCat);
    setMemKey("");
    setMemVal("");
    setEditingKey(null);
  };

  const startEditMemory = (m: MemoryItem) => {
    setMemKey(m.key);
    setMemVal(m.value);
    setMemCat(m.category);
    setEditingKey(m.key);
  };

  const submitSettings = async (e: FormEvent) => {
    e.preventDefault();
    const patch: Record<string, unknown> = {
      routing_mode: routingMode,
      omniroute_model: omniModel,
      gemini_model: geminiModel,
      local_model: localModel,
      vision_model: visionModel,
      home_city: homeCity,
      ntfy_topic: ntfyTopic,
    };
    if (geminiKey.trim()) patch.gemini_api_key = geminiKey.trim();
    await onSaveSettings(patch);
    setGeminiKey("");
    setSavedFlag(true);
    setTimeout(() => setSavedFlag(false), 1800);
  };

  const handleNtfyTest = async () => {
    setNtfyStatus("Sending...");
    const msg = await onTestNtfy();
    setNtfyStatus(msg);
    setTimeout(() => setNtfyStatus(""), 3000);
  };

  const ollamaModels = status?.backends.ollama.models ?? [];

  return (
    <aside className="inspector-drawer" aria-label="System Inspector">
      <div className="drawer-head">
        <div className="drawer-tabs">
          <button
            type="button"
            className={`tab-btn ${tab === "telemetry" ? "active" : ""}`}
            onClick={() => onTabChange("telemetry")}
            title="System Telemetry"
          >
            <Activity size={13} /> Stats
          </button>
          <button
            type="button"
            className={`tab-btn ${tab === "memory" ? "active" : ""}`}
            onClick={() => onTabChange("memory")}
            title="Memory Vault"
          >
            <Brain size={13} /> Mem ({memories.length})
          </button>
          <button
            type="button"
            className={`tab-btn ${tab === "audit" ? "active" : ""}`}
            onClick={() => onTabChange("audit")}
            title="Security Audit Log"
          >
            <ScrollText size={13} /> Audit
          </button>
          <button
            type="button"
            className={`tab-btn ${tab === "settings" ? "active" : ""}`}
            onClick={() => onTabChange("settings")}
            title="Aries Settings"
          >
            <Sliders size={13} /> Config
          </button>
        </div>
        <button type="button" className="icon-btn compact" onClick={onClose} title="Close Inspector">
          <X size={15} />
        </button>
      </div>

      <div className="drawer-body">
        {tab === "telemetry" && (
          <div className="panel-stack">
            <section className="inspector-card">
              <h3><Cpu size={14} /> Compute &amp; Memory</h3>
              <MeterBar
                label="CPU Load"
                value={Math.round(status?.hardware.cpu_percent ?? 0)}
                max={100}
                unit="%"
              />
              <MeterBar
                label="System RAM"
                value={status?.hardware.ram_used_gb ?? 0}
                max={status?.hardware.ram_total_gb ?? 1}
                unit="GB"
              />
              {status?.hardware.gpu && (
                <>
                  <MeterBar
                    label={status.hardware.gpu.name.replace("NVIDIA GeForce ", "")}
                    value={status.hardware.gpu.vram_used_gb}
                    max={status.hardware.gpu.vram_total_gb}
                    unit="GB"
                  />
                  <MeterBar
                    label="GPU Utilization"
                    value={status.hardware.gpu.utilization_percent}
                    max={100}
                    unit="%"
                  />
                </>
              )}
            </section>

            <section className="inspector-card">
              <h3><Database size={14} /> Routing Tiers ({settings?.routing_mode ?? "auto"})</h3>
              <div className="tier-list">
                <div className="tier-row">
                  <span>1. OmniRoute</span>
                  <span className={`badge ${status?.backends.omniroute.reachable ? "ok" : "warn"}`}>
                    {status?.backends.omniroute.reachable ? status.backends.omniroute.combo : "OFFLINE"}
                  </span>
                </div>
                <div className="tier-row">
                  <span>2. Direct Gemini</span>
                  <span className={`badge ${status?.backends.gemini.configured ? "ok" : "muted"}`}>
                    {status?.backends.gemini.configured ? status.backends.gemini.model : "UNCONFIGURED"}
                  </span>
                </div>
                <div className="tier-row">
                  <span>3. Local Ollama</span>
                  <span className={`badge ${status?.backends.ollama.reachable ? "ok" : "warn"}`}>
                    {status?.backends.ollama.reachable ? status.backends.ollama.local_model : "OFFLINE"}
                  </span>
                </div>
              </div>
            </section>
          </div>
        )}

        {tab === "memory" && (
          <div className="panel-stack">
            <form className="memory-form" onSubmit={(e) => void submitMemory(e)}>
              <input
                value={memKey}
                onChange={(e) => setMemKey(e.target.value)}
                placeholder="Key (e.g. soc_siem)"
              />
              <input
                value={memVal}
                onChange={(e) => setMemVal(e.target.value)}
                placeholder="Value (e.g. Microsoft Sentinel)"
              />
              <div className="memory-form-row">
                <select value={memCat} onChange={(e) => setMemCat(e.target.value)}>
                  <option value="general">general</option>
                  <option value="soc">soc</option>
                  <option value="infra">infra</option>
                  <option value="profile">profile</option>
                </select>
                <button type="submit" className="chip-btn">
                  <Plus size={13} /> {editingKey ? "Update Fact" : "Save Fact"}
                </button>
              </div>
            </form>

            <div className="memory-list">
              {memories.length === 0 ? (
                <p className="empty-hint">No persistent facts saved yet. Add one above or ask ARIES AI to remember something.</p>
              ) : (
                memories.map((m) => (
                  <div key={m.key} className="memory-item">
                    <div className="memory-meta">
                      <span className="badge muted">{m.category}</span>
                      <strong>{m.key}</strong>
                      <button
                        type="button"
                        className="trash-btn"
                        onClick={() => startEditMemory(m)}
                        title={`Edit ${m.key}`}
                      >
                        <Edit2 size={12} />
                      </button>
                      <button
                        type="button"
                        className="trash-btn"
                        onClick={() => void onDeleteMemory(m.key)}
                        title={`Delete ${m.key}`}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                    <p>{m.value}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {tab === "audit" && (
          <div className="audit-list">
            {actions.length === 0 ? (
              <p className="empty-hint">No recorded actions yet.</p>
            ) : (
              actions.map((a, idx) => (
                <div key={`${a.ts}-${idx}`} className="audit-item">
                  <div className="audit-head">
                    <span className="badge ok">{a.action}</span>
                    <span className="mono">{a.ts.slice(11, 19)}</span>
                  </div>
                  <p>{a.result}</p>
                </div>
              ))
            )}
          </div>
        )}

        {tab === "settings" && (
          <form className="panel-stack settings-form" onSubmit={(e) => void submitSettings(e)}>
            <section className="inspector-card">
              <h3><Sliders size={14} /> Inference Source &amp; Routing</h3>
              <label className="field-label">
                Routing Priority
                <select value={routingMode} onChange={(e) => setRoutingMode(e.target.value as AriesSettings["routing_mode"])}>
                  <option value="auto">Auto (OmniRoute → Gemini → Ollama)</option>
                  <option value="omniroute">OmniRoute First</option>
                  <option value="gemini">Direct Gemini First</option>
                  <option value="ollama">Local-Only Privacy (Ollama)</option>
                </select>
              </label>
              <label className="field-label">
                OmniRoute Combo
                <input value={omniModel} onChange={(e) => setOmniModel(e.target.value)} />
              </label>
              <label className="field-label">
                Gemini Model
                <input value={geminiModel} onChange={(e) => setGeminiModel(e.target.value)} />
              </label>
              <label className="field-label">
                Local Ollama Model
                {ollamaModels.length > 0 ? (
                  <select value={localModel} onChange={(e) => setLocalModel(e.target.value)}>
                    {ollamaModels.map((m) => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </select>
                ) : (
                  <input value={localModel} onChange={(e) => setLocalModel(e.target.value)} />
                )}
              </label>
              <label className="field-label">
                Local Vision Model
                <input value={visionModel} onChange={(e) => setVisionModel(e.target.value)} />
              </label>
              <label className="field-label">
                Gemini API Key {settings?.gemini_configured ? "(Configured)" : "(Optional)"}
                <input
                  type="password"
                  value={geminiKey}
                  onChange={(e) => setGeminiKey(e.target.value)}
                  placeholder="AIza... (saved locally)"
                />
              </label>
            </section>

            <section className="inspector-card">
              <h3><Bell size={14} /> Location &amp; Mobile Alerts</h3>
              <label className="field-label">
                Home City (Weather)
                <input value={homeCity} onChange={(e) => setHomeCity(e.target.value)} />
              </label>
              <label className="field-label">
                ntfy Topic
                <input
                  value={ntfyTopic}
                  onChange={(e) => setNtfyTopic(e.target.value)}
                  placeholder="your-ntfy-topic"
                />
              </label>
              <div className="settings-actions">
                <button type="button" className="chip-btn" onClick={() => void handleNtfyTest()}>
                  <Bell size={12} /> Test ntfy
                </button>
                <button type="submit" className="send-btn compact-save">
                  {savedFlag ? <><Check size={13} /> Saved</> : "Save Settings"}
                </button>
              </div>
              {ntfyStatus && <p className="empty-hint">{ntfyStatus}</p>}
            </section>
          </form>
        )}
      </div>
    </aside>
  );
}
