import type React from 'react';
import type { LocalWeatherSnapshot } from '../../lib/localContext';
import type { ProviderPreference } from '../../lib/providers';

export type HudLine = { role: 'user' | 'edith' | 'system'; text: string };
export type LeftTab = 'transcript' | 'info' | 'capabilities';

export const ACCENTS = {
  crimson: { label: 'Ultron Crimson', c: '#ff2a1f' },
  cyan: { label: 'Arc Cyan', c: '#3ee6ff' },
  neon: { label: 'Neon Blue', c: '#2f9bff' },
  gold: { label: 'Mark Gold', c: '#ffc247' },
  emerald: { label: 'Emerald', c: '#3dffa8' },
  violet: { label: 'Violet', c: '#b388ff' },
  rose: { label: 'Rose Pulse', c: '#ff4d5e' },
} as const;

export type Accent = keyof typeof ACCENTS;

export const GEMINI_VOICES = [
  ['Kore', 'Kore — Calm & crisp'],
  ['Fenrir', 'Fenrir — Deep tactical'],
  ['Puck', 'Puck — Bright & brisk'],
  ['Charon', 'Charon — Measured baritone'],
  ['Zephyr', 'Zephyr — Warm & clear'],
] as const;

export type HudSettings = {
  accent: Accent;
  visualMode: 'auto' | 'orb' | 'sentinel';
  ears: 'wispr' | 'live' | 'pinpoint' | 'browser' | 'transcribe';
  lang: 'en-US' | 'en-GB' | 'en-IN' | 'hi-IN';
  engine: 'edith' | 'browser';
  browserVoice: string;
  geminiVoice: string;
  rate: number;
  provider: ProviderPreference;
  model: string;
  replyStyle: 'short' | 'detailed';
  callMe: string;
  creator: string;
  wakeWord: boolean;
  sensitivity: number;
  pauseMs: number;
  bargeIn: boolean;
  speakReplies: boolean;
  orb: 'neural' | 'classic';
};

export const HUD_DEFAULTS: HudSettings = {
  accent: 'crimson',
  visualMode: 'orb',
  ears: 'wispr',
  lang: 'en-US',
  engine: 'edith',
  browserVoice: '',
  geminiVoice: 'Kore',
  rate: 1.1,
  provider: 'auto',
  model: 'auto',
  replyStyle: 'short',
  callMe: 'sir',
  creator: '',
  wakeWord: false,
  sensitivity: 4,
  pauseMs: 320,
  bargeIn: true,
  speakReplies: true,
  orb: 'neural',
};

export interface MachineStats {
  cpu: number;
  cpuHeadroom?: number;
  ram_used: number;
  ram_total: number;
  memoryFree?: number;
  diskFree?: number;
  brainLink?: number;
  brainSpeed?: number;
  health?: number;
  uptime_s: number;
  reply_ms: number;
  totalCalls?: number;
  model: string;
  voiceEnrolled?: boolean;
  pendingApprovals?: number;
  appsArmed?: number;
  appsTotal?: number;
  memoriesCount?: number;
  remindersPending?: number;
  actions?: Array<{ id: string; ts: number; channel: string; tool: string; args: string; result: string }>;
}

export interface LocalContextPayload {
  weather: LocalWeatherSnapshot;
  operator: {
    memoriesCount: number;
    remindersPending: number;
    calendarCount?: number;
    upcomingEvents?: Array<{ id: string; title: string; startTime: string; endTime: string; date: string }>;
    pendingApprovals: number;
    appsArmed: number;
    appsTotal: number;
    slackConnected: boolean;
    recentActionsCount: number;
  };
}

export function HealthRing({ pct }: { pct: number }) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  const r = 24;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - clamped / 100);
  return (
    <div className="jv-ring-box" aria-label={`System health ${clamped} percent`}>
      <svg viewBox="0 0 64 64" className="jv-ring-svg">
        <circle cx="32" cy="32" r={r} className="jv-ring-track" />
        <circle
          cx="32"
          cy="32"
          r={r}
          className="jv-ring-fill"
          strokeDasharray={c}
          strokeDashoffset={offset}
        />
      </svg>
      <div className="jv-ring-text">
        <strong>{clamped}%</strong>
        <span>HEALTH</span>
      </div>
    </div>
  );
}

export function HeadroomRow({ label, pct }: { label: string; pct: number }) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  return (
    <div className="jv-hr-row">
      <span className="jv-hr-lbl">{label}</span>
      <span className="jv-hr-bar">
        <i style={{ width: `${clamped}%` }} />
      </span>
      <b className="jv-hr-val">{clamped}%</b>
    </div>
  );
}

export function Meter({
  label,
  pct,
  value,
  spark,
  mini,
  warn = 'high',
}: {
  label: string;
  pct: number;
  value?: string;
  spark?: number[];
  mini?: boolean;
  warn?: 'high' | 'low' | 'none';
}) {
  const p = Math.max(0, Math.min(100, pct));
  const hot = (warn === 'high' && p > 85) || (warn === 'low' && p < 30) ? ' jv-hot' : '';
  const v = { '--v': `${p}%` } as React.CSSProperties;
  if (mini) {
    return (
      <span className={`jv-mini${hot}`} title={`${label} ${Math.round(p)}%`}>
        <i>{label}</i>
        <b style={v} />
      </span>
    );
  }
  return (
    <div className={`jv-meter${hot}`}>
      <span>{label}</span>
      <b>{value}</b>
      <div className="jv-track" style={v}>
        {spark && spark.length > 1 && (
          <svg viewBox="0 0 39 10" preserveAspectRatio="none" aria-hidden="true">
            <polyline points={spark.map((x, i) => `${i + 40 - spark.length},${10 - x / 10}`).join(' ')} />
          </svg>
        )}
      </div>
    </div>
  );
}

export function uptime(s: number): string {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : m ? `${m}m ${s % 60}s` : `${s}s`;
}

export function ago(ts: number): string {
  const s = Math.max(0, Date.now() / 1000 - ts);
  return s < 60 ? `${Math.round(s)}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`;
}
