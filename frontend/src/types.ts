export type OrbState = "idle" | "thinking" | "hearing" | "speaking";

export interface AudioSignal {
  amplitude: number;
  wordPulse: number;
  pitchRatio: number;
  speakingWord: string;
}

export interface ToolTrace {
  readonly name: string;
  readonly args: Record<string, string>;
  readonly status: "running" | "done";
  readonly summary?: string;
}

export interface ToolCardData {
  readonly title: string;
  readonly cardType: string;
  readonly payload: Record<string, unknown>;
}

export interface PendingConfirmation {
  readonly kind: "ntfy" | "lock";
  readonly prompt: string;
  readonly resolved?: "approved" | "denied";
}

export interface Message {
  readonly role: "user" | "assistant";
  readonly content: string;
  readonly tools?: readonly ToolTrace[];
  readonly cards?: readonly ToolCardData[];
  readonly confirmation?: PendingConfirmation;
}

export interface SessionMeta {
  readonly id: string;
  readonly title: string;
  readonly updated_at: string;
  readonly message_count: number;
}

export interface MemoryItem {
  readonly key: string;
  readonly value: string;
  readonly category: string;
  readonly updated_at: string;
}

export interface ActionLogEntry {
  readonly ts: string;
  readonly conversation_id: string;
  readonly action: string;
  readonly result: string;
}

export interface SkillMeta {
  readonly id: string;
  readonly name: string;
  readonly prompt: string;
  readonly description: string;
}

export interface StatusData {
  readonly agent: string;
  readonly version: string;
  readonly ntfy_configured: boolean;
  readonly memories_count?: number;
  readonly sessions_count?: number;
  readonly backends: {
    readonly omniroute: { readonly reachable: boolean; readonly combo: string };
    readonly gemini: { readonly configured: boolean; readonly model: string };
    readonly ollama: { readonly reachable: boolean; readonly local_model: string; readonly models?: readonly string[] };
  };
  readonly hardware: {
    readonly cpu_percent: number;
    readonly cpu_cores?: number;
    readonly ram_used_gb: number;
    readonly ram_total_gb: number;
    readonly ram_percent?: number;
    readonly gpu: {
      readonly name: string;
      readonly vram_used_gb: number;
      readonly vram_total_gb: number;
      readonly utilization_percent: number;
    } | null;
  };
}

export interface AriesSettings {
  readonly routing_mode: "auto" | "omniroute" | "gemini" | "ollama";
  readonly omniroute_model: string;
  readonly gemini_model: string;
  readonly local_model: string;
  readonly vision_model: string;
  readonly home_city: string;
  readonly voice_enabled: boolean;
  readonly physics_mode: "gravity" | "sand" | "orbit";
  readonly ntfy_topic: string;
  readonly gemini_configured: boolean;
}

export type StreamEvent =
  | { readonly type: "token"; readonly text: string }
  | { readonly type: "tool_start"; readonly name: string; readonly args: Record<string, string> }
  | {
      readonly type: "tool_end";
      readonly name: string;
      readonly summary: string;
      readonly card_type?: string | null;
      readonly payload?: Record<string, unknown> | null;
    }
  | { readonly type: "confirmation"; readonly kind: "ntfy" | "lock"; readonly prompt: string }
  | { readonly type: "done"; readonly text: string; readonly confirmation_pending: boolean; readonly session_id?: string };
