import fs from 'fs';
import path from 'path';
import { BUILTIN_APPS, type InstalledApp } from '../lib/appsCatalog';
import type { RiskTier } from '../lib/edithSafety';
import {
  DEFAULT_COMPUTER_POLICY,
  sanitizeComputerPolicyPatch,
  type AppNoteItem,
  type ComputerPolicy,
  type ComputerTaskItem,
  type LatencyBreakdown,
} from '../lib/computerUse';
import { DEFAULT_INSTANCE_POLICY, type InstancePermissionPolicy } from '../lib/instanceGuard';
import { VOICE_ENROLL_PHRASES } from '../lib/voicePrint';

export interface MemoryItem {
  id: string;
  text: string;
  category: string;
  createdAt: number;
}

export interface ReminderItem {
  id: string;
  title: string;
  dueAt: number;
  status: 'pending' | 'fired' | 'dismissed';
  createdAt: number;
}

export interface CalendarEvent {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  date: string;
  location?: string;
}

export interface EmailDraft {
  id: string;
  to: string;
  subject: string;
  body: string;
  status: 'draft' | 'pending_approval' | 'sent';
  createdAt: number;
}

export interface ActionLogEntry {
  id: string;
  ts: number;
  channel: string;
  tool: string;
  args: string;
  result: string;
  redacted?: boolean;
}

export interface ApprovalItem {
  id: string;
  action_type: string;
  tier: RiskTier;
  description: string;
  payload: Record<string, unknown>;
  scopeKey?: string;
  created_at: number;
  status: 'pending' | 'approved' | 'denied';
  result?: string;
  resolvedAt?: number;
}

export interface ReconFinding {
  severity: 'critical' | 'high' | 'medium' | 'low' | 'info';
  title: string;
  target: string;
  detail: string;
}

export interface SlackEventLog {
  id: string;
  ts: number;
  kind: 'mention' | 'dm' | 'slash' | 'simulated';
  user: string;
  channel: string;
  prompt: string;
  reply: string;
  toolsUsed: string[];
  postedToSlack: boolean;
  durationMs: number;
}

export interface EdithState {
  bootedAt: number;
  memories: MemoryItem[];
  reminders: ReminderItem[];
  calendar: CalendarEvent[];
  drafts: EmailDraft[];
  actions: ActionLogEntry[];
  approvals: ApprovalItem[];
  apps: InstalledApp[];
  slackEvents: SlackEventLog[];
  instancePolicy: InstancePermissionPolicy;
  computerPolicy: ComputerPolicy;
  computerTasks: ComputerTaskItem[];
  appNotes: AppNoteItem[];
  computerLatencies: LatencyBreakdown[];
  telemetry: {
    totalCalls: number;
    lastReplyMs: number;
  };
  voiceprint: {
    enrolled: boolean;
    vectors: number[][];
    phrases: string[];
  };
}

const DATA_DIR = path.resolve(process.cwd(), '.edith-data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function createInitialState(): EdithState {
  const now = Date.now();
  const today = todayIsoDate();
  return {
    bootedAt: now,
    memories: [
      {
        id: 'mem-1',
        text: 'E.D.I.T.H. neural HUD supports instant voice replies, Vision mode, Apps, and Slack Socket Mode.',
        category: 'system',
        createdAt: now - 3600_000,
      },
      {
        id: 'mem-2',
        text: 'Sensitive credentials, OTPs, and Luhn-valid card numbers are redacted locally before model inference.',
        category: 'security',
        createdAt: now - 1800_000,
      },
      {
        id: 'mem-3',
        text: 'Outbound emails, webhooks, and security recon scans require operator approval via the Approval Bell.',
        category: 'policy',
        createdAt: now - 900_000,
      },
    ],
    reminders: [
      {
        id: 'rem-1',
        title: 'Review E.D.I.T.H. Apps & Slack bot schedule',
        dueAt: now + 45 * 60_000,
        status: 'pending',
        createdAt: now - 600_000,
      },
    ],
    calendar: [
      {
        id: 'cal-1',
        title: 'Architecture Sync & Systems Briefing',
        startTime: '10:00',
        endTime: '10:45',
        date: today,
        location: 'Tactical Briefing Room',
      },
      {
        id: 'cal-2',
        title: 'Security Posture & Redaction Audit',
        startTime: '14:30',
        endTime: '15:15',
        date: today,
        location: 'Lab Console',
      },
    ],
    drafts: [],
    actions: [
      {
        id: 'act-init',
        ts: Math.floor(now / 1000) - 120,
        channel: 'system',
        tool: 'edith_boot',
        args: '{}',
        result: 'E.D.I.T.H. neural core initialized with safety redaction and apps registry.',
      },
    ],
    approvals: [],
    apps: BUILTIN_APPS.map((a) => ({ ...a })),
    slackEvents: [],
    instancePolicy: { ...DEFAULT_INSTANCE_POLICY, sessionGrants: [] },
    computerPolicy: {
      ...DEFAULT_COMPUTER_POLICY,
      allowedDomains: [...DEFAULT_COMPUTER_POLICY.allowedDomains],
      blockedDomains: [...DEFAULT_COMPUTER_POLICY.blockedDomains],
      allowedApps: [...DEFAULT_COMPUTER_POLICY.allowedApps],
      excludedApps: [...DEFAULT_COMPUTER_POLICY.excludedApps],
      plannerSlot: { ...DEFAULT_COMPUTER_POLICY.plannerSlot },
      decisionSlot: { ...DEFAULT_COMPUTER_POLICY.decisionSlot },
      sttSlot: { ...DEFAULT_COMPUTER_POLICY.sttSlot },
      ttsSlot: { ...DEFAULT_COMPUTER_POLICY.ttsSlot },
      realtimeSlot: { ...DEFAULT_COMPUTER_POLICY.realtimeSlot },
    },
    computerTasks: [],
    appNotes: [],
    computerLatencies: [],
    telemetry: {
      totalCalls: 0,
      lastReplyMs: 0,
    },
    voiceprint: {
      enrolled: false,
      vectors: [],
      phrases: VOICE_ENROLL_PHRASES,
    },
  };
}

let cachedState: EdithState | null = null;

export function loadState(): EdithState {
  if (cachedState) return cachedState;
  try {
    if (fs.existsSync(STATE_FILE)) {
      const raw = fs.readFileSync(STATE_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<EdithState>;
      const base = createInitialState();
      cachedState = {
        bootedAt: typeof parsed.bootedAt === 'number' ? parsed.bootedAt : base.bootedAt,
        memories: Array.isArray(parsed.memories) ? parsed.memories : base.memories,
        reminders: Array.isArray(parsed.reminders) ? parsed.reminders : base.reminders,
        calendar: Array.isArray(parsed.calendar) ? parsed.calendar : base.calendar,
        drafts: Array.isArray(parsed.drafts) ? parsed.drafts : base.drafts,
        actions: Array.isArray(parsed.actions) ? parsed.actions : base.actions,
        approvals: Array.isArray(parsed.approvals) ? parsed.approvals : base.approvals,
        apps: (() => {
          if (!Array.isArray(parsed.apps) || parsed.apps.length === 0) return base.apps;
          const existingIds = new Set(parsed.apps.map((a) => a.id));
          const missingBuiltins = BUILTIN_APPS.filter((b) => !existingIds.has(b.id)).map((b) => ({ ...b }));
          return missingBuiltins.length > 0 ? [...parsed.apps, ...missingBuiltins] : parsed.apps;
        })(),
        slackEvents: Array.isArray(parsed.slackEvents) ? parsed.slackEvents : base.slackEvents,
        instancePolicy: parsed.instancePolicy
          ? {
              mode: parsed.instancePolicy.mode || base.instancePolicy.mode,
              allowFilesystemRead: parsed.instancePolicy.allowFilesystemRead ?? true,
              allowFilesystemWrite: parsed.instancePolicy.allowFilesystemWrite ?? true,
              allowShellExec: parsed.instancePolicy.allowShellExec ?? true,
              allowProcessInspect: parsed.instancePolicy.allowProcessInspect ?? true,
              sessionGrants: [],
              updatedAt: parsed.instancePolicy.updatedAt ?? Date.now(),
            }
          : base.instancePolicy,
        computerPolicy: parsed.computerPolicy
          ? sanitizeComputerPolicyPatch(base.computerPolicy, parsed.computerPolicy)
          : base.computerPolicy,
        computerTasks: Array.isArray(parsed.computerTasks) ? parsed.computerTasks : base.computerTasks,
        appNotes: Array.isArray(parsed.appNotes) ? parsed.appNotes : base.appNotes,
        computerLatencies: Array.isArray(parsed.computerLatencies)
          ? parsed.computerLatencies.slice(0, 120)
          : base.computerLatencies,
        telemetry: {
          totalCalls: parsed.telemetry?.totalCalls ?? 0,
          lastReplyMs: parsed.telemetry?.lastReplyMs ?? 0,
        },
        voiceprint: parsed.voiceprint ?? base.voiceprint,
      };
      return cachedState;
    }
  } catch {
    // Recreate clean state if corrupted
  }
  cachedState = createInitialState();
  saveState();
  return cachedState;
}

export function saveState(): void {
  if (!cachedState) return;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(STATE_FILE, JSON.stringify(cachedState, null, 2), 'utf-8');
  } catch {
    // Non-fatal in read-only environments
  }
}

export function recordAction(
  channel: string,
  tool: string,
  args: unknown,
  result: string,
  redacted = false,
): ActionLogEntry {
  const s = loadState();
  const entry: ActionLogEntry = {
    id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    ts: Math.floor(Date.now() / 1000),
    channel,
    tool,
    args: typeof args === 'string' ? args : JSON.stringify(args ?? {}),
    result: result.slice(0, 400),
    redacted,
  };
  s.actions.unshift(entry);
  if (s.actions.length > 500) s.actions.length = 500;
  saveState();
  return entry;
}
