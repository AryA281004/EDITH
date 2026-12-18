import fs from 'fs';
import os from 'os';
import { isSafePublicUrl, stripHtmlToText } from '../lib/appsCatalog';
import { evaluateToolRisk, redactSecrets } from '../lib/edithSafety';
import { computeBrainSpeedScore, computeSystemHealthScore } from '../lib/localContext';
import { loadState, recordAction, saveState, type ReconFinding } from './db';
import { eventBus } from './eventBus';
import { ingestContentIntoSource, searchKnowledge } from './knowledgeStore';
import { callNvidiaSystemOne, hasNvidiaKey } from './nvidia';

export const EDITH_FUNCTION_TOOLS = [
  {
    type: 'function' as const,
    name: 'remember_fact',
    description: 'Store an important personal fact, preference, or project detail in E.D.I.T.H. long-term memory.',
    parameters: {
      type: 'object',
      properties: {
        fact: { type: 'string', description: 'The fact or note to remember.' },
        category: { type: 'string', description: 'Category such as personal, project, preference, or note.' },
      },
      required: ['fact'],
    },
  },
  {
    type: 'function' as const,
    name: 'recall_memories',
    description: 'Search stored E.D.I.T.H. memories matching a query or return recent memories.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keyword or topic to search in memory.' },
      },
    },
  },
  {
    type: 'function' as const,
    name: 'forget_memory',
    description: 'Delete a stored memory matching a keyword or phrase.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Phrase or keyword identifying the memory to remove.' },
      },
      required: ['query'],
    },
  },
  {
    type: 'function' as const,
    name: 'set_reminder',
    description: 'Set a timed reminder for the user.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'What to remind the user about.' },
        in_minutes: { type: 'number', description: 'Minutes from now when the reminder should fire.' },
      },
      required: ['title'],
    },
  },
  {
    type: 'function' as const,
    name: 'list_reminders',
    description: 'List active or upcoming reminders.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function' as const,
    name: 'get_calendar_events',
    description: 'Read upcoming calendar events from the workspace schedule.',
    parameters: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'Optional YYYY-MM-DD date filter.' },
      },
    },
  },
  {
    type: 'function' as const,
    name: 'create_calendar_event',
    description: 'Add a new event to the workspace calendar.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Title of the event.' },
        start_time: { type: 'string', description: 'Start time in HH:MM 24h format.' },
        end_time: { type: 'string', description: 'End time in HH:MM 24h format.' },
        location: { type: 'string', description: 'Optional location or link.' },
      },
      required: ['title', 'start_time'],
    },
  },
  {
    type: 'function' as const,
    name: 'draft_email',
    description: 'Create an email draft. Never sends automatically without explicit send_email approval.',
    parameters: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Recipient email address.' },
        subject: { type: 'string', description: 'Email subject.' },
        body: { type: 'string', description: 'Email message body.' },
      },
      required: ['to', 'subject', 'body'],
    },
  },
  {
    type: 'function' as const,
    name: 'send_email',
    description: 'Request approval to send an outbound email. Always enters the Approval Gate before dispatch.',
    parameters: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Recipient email address.' },
        subject: { type: 'string', description: 'Email subject.' },
        body: { type: 'string', description: 'Email message body.' },
      },
      required: ['to', 'subject', 'body'],
    },
  },
  {
    type: 'function' as const,
    name: 'run_system_check',
    description: 'Check live CPU, RAM, uptime, voiceprint, and armed apps status.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function' as const,
    name: 'security_recon_scan',
    description: 'Request approval to inspect HTTP security headers and posture for an authorized target domain.',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Authorized hostname or URL to inspect (e.g. example.com).' },
      },
      required: ['target'],
    },
  },
  {
    type: 'function' as const,
    name: 'calculate',
    description: 'Evaluate a numeric mathematical expression accurately.',
    parameters: {
      type: 'object',
      properties: {
        expression: { type: 'string', description: 'Arithmetic expression such as (42 * 1.18) + 15.' },
      },
      required: ['expression'],
    },
  },
  {
    type: 'function' as const,
    name: 'get_weather',
    description: 'Fetch real-time weather telemetry (temperature, wind, humidity, forecast) for any city.',
    parameters: {
      type: 'object',
      properties: {
        location: { type: 'string', description: 'City name such as Tokyo, London, New York, or Mumbai.' },
      },
      required: ['location'],
    },
  },
  {
    type: 'function' as const,
    name: 'fetch_webpage',
    description: 'Fetch and read plain-text contents from a public https webpage URL.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Public https:// URL to fetch and read.' },
      },
      required: ['url'],
    },
  },
  {
    type: 'function' as const,
    name: 'github_lookup',
    description: 'Look up live GitHub repository telemetry (stars, description, language, issues) or search repos.',
    parameters: {
      type: 'object',
      properties: {
        repo_or_query: { type: 'string', description: 'Repo slug like owner/name or a search term.' },
      },
      required: ['repo_or_query'],
    },
  },
  {
    type: 'function' as const,
    name: 'get_market_price',
    description: 'Get live cryptocurrency or currency exchange market rates.',
    parameters: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'Asset symbol or name like bitcoin, ethereum, solana, or usd/inr.' },
        vs_currency: { type: 'string', description: 'Quote currency such as usd, eur, or inr (defaults to usd).' },
      },
      required: ['symbol'],
    },
  },
  {
    type: 'function' as const,
    name: 'wiki_lookup',
    description: 'Fetch a concise factual summary from Wikipedia for a topic or entity.',
    parameters: {
      type: 'object',
      properties: {
        topic: { type: 'string', description: 'Topic, person, technology, or place to look up.' },
      },
      required: ['topic'],
    },
  },
  {
    type: 'function' as const,
    name: 'run_custom_app',
    description: 'Execute or launch an installed custom Webhook or Web App Launcher installed in E.D.I.T.H. Apps.',
    parameters: {
      type: 'object',
      properties: {
        app_id_or_name: { type: 'string', description: 'Installed app ID or app name (e.g. YouTube Media Launcher).' },
        query: { type: 'string', description: 'Payload text or search query to send to the app.' },
      },
      required: ['app_id_or_name'],
    },
  },
  {
    type: 'function' as const,
    name: 'search_knowledge',
    description: 'Search indexed Data Sources & Knowledge Store chunks for documents, notes, crawled web pages, or GitHub READMEs.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query to match against indexed Knowledge Store chunks.' },
        top_k: { type: 'number', description: 'Maximum matching chunks to return (default 4).' },
      },
      required: ['query'],
    },
  },
  {
    type: 'function' as const,
    name: 'ingest_knowledge',
    description: 'Index a new note or document snippet into the E.D.I.T.H. Knowledge Store for future semantic retrieval.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Descriptive title for this knowledge entry.' },
        content: { type: 'string', description: 'Document or note text to chunk and index.' },
      },
      required: ['title', 'content'],
    },
  },
];

export function computeMachineStats() {
  const s = loadState();
  const totalMem = os.totalmem() / (1024 * 1024 * 1024);
  const freeMem = os.freemem() / (1024 * 1024 * 1024);
  const usedMem = Math.max(0.2, totalMem - freeMem);
  const cpus = os.cpus();
  const cpuCount = cpus.length || 1;
  const load1 = os.loadavg()[0] ?? 0.25;
  const cpuPct = Math.min(98, Math.max(4, Math.round((load1 / cpuCount) * 100) || 14));
  const ramPct = Math.round((usedMem / totalMem) * 100);

  let diskFreePct = 72;
  try {
    const stat = fs.statfsSync(process.cwd());
    if (stat && stat.blocks > 0) {
      diskFreePct = Math.max(1, Math.min(99, Math.round((stat.bavail / stat.blocks) * 100)));
    }
  } catch {
    // Fallback cleanly if statfsSync is restricted
  }

  const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());
  const hasNvidia = hasNvidiaKey();
  const hasAiLink = hasNvidia || hasGemini;
  const enabledAppsCount = s.apps.filter((a) => a.enabled).length;
  const cpuHeadroom = Math.max(0, 100 - cpuPct);
  const memoryFree = Math.max(0, 100 - ramPct);
  const brainLink = hasAiLink ? 100 : 0;
  const brainSpeed = hasAiLink ? computeBrainSpeedScore(s.telemetry.lastReplyMs) : 0;
  const health = computeSystemHealthScore({
    cpuPct,
    ramPct,
    diskFreePct,
    hasAiLink,
  });

  return {
    cpu: cpuPct,
    cpuHeadroom,
    ram_used: Number(usedMem.toFixed(1)),
    ram_total: Number(totalMem.toFixed(1)),
    ram_pct: ramPct,
    memoryFree,
    diskFree: diskFreePct,
    brainLink,
    brainSpeed,
    health,
    uptime_s: Math.floor((Date.now() - s.bootedAt) / 1000),
    reply_ms: s.telemetry.lastReplyMs,
    totalCalls: s.telemetry.totalCalls,
    hostArch: `${os.platform()} · ${os.arch()}`,
    cpuModel: (cpus[0]?.model || 'Neural Compute Unit').trim(),
    model: hasNvidia ? 'nvidia/nemotron-3.5-lightning-30b-a3b' : 'gemini-3.5-flash-lite',
    providers: { nvidia: hasNvidia, gemini: hasGemini },
    appsArmed: enabledAppsCount,
    appsTotal: s.apps.length,
    memoriesCount: s.memories.length,
    remindersPending: s.reminders.filter((r) => r.status === 'pending').length,
    actions: s.actions.slice(0, 8),
    voiceEnrolled: s.voiceprint.enrolled,
    pendingApprovals: s.approvals.filter((a) => a.status === 'pending').length,
  };
}

export async function runSafeReconScan(targetRaw: string): Promise<{ findings: ReconFinding[]; counts: Record<string, number> }> {
  const cleanHost = targetRaw.replace(/^https?:\/\//i, '').split('/')[0].trim() || 'example.com';
  const url = `https://${cleanHost}`;
  const findings: ReconFinding[] = [];

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    const res = await fetch(url, { method: 'HEAD', signal: controller.signal });
    clearTimeout(timer);

    const headers = res.headers;
    if (!headers.get('strict-transport-security')) {
      findings.push({
        severity: 'medium',
        title: 'Missing Strict-Transport-Security (HSTS) header',
        target: cleanHost,
        detail: 'HSTS header was not observed on HTTPS response.',
      });
    }
    if (!headers.get('content-security-policy')) {
      findings.push({
        severity: 'medium',
        title: 'Missing Content-Security-Policy header',
        target: cleanHost,
        detail: 'No CSP directive returned in response headers.',
      });
    }
    if (!headers.get('x-frame-options')) {
      findings.push({
        severity: 'low',
        title: 'Missing X-Frame-Options clickjacking defense',
        target: cleanHost,
        detail: 'Header X-Frame-Options not detected.',
      });
    }
    const serverHeader = headers.get('server');
    if (serverHeader) {
      findings.push({
        severity: 'info',
        title: `Server banner exposed: ${serverHeader}`,
        target: cleanHost,
        detail: 'HTTP Server header reveals platform fingerprint.',
      });
    }
    findings.push({
      severity: 'info',
      title: `HTTPS reachable (HTTP ${res.status})`,
      target: cleanHost,
      detail: 'TLS endpoint responded to passive header audit.',
    });
  } catch {
    findings.push({
      severity: 'info',
      title: `Passive posture audit queued (offline/unreachable: ${cleanHost})`,
      target: cleanHost,
      detail: 'Network probe timed out or target unreachable from container.',
    });
  }

  const counts: Record<string, number> = {};
  for (const f of findings) counts[f.severity] = (counts[f.severity] || 0) + 1;

  recordAction('security', 'security_recon_scan', { target: cleanHost }, `Found ${findings.length} posture items on ${cleanHost}`);
  return { findings, counts };
}

function safeMathEval(expr: string): number {
  const sanitized = expr.replace(/[^0-9+\-*/().%\s]/g, '');
  if (!sanitized.trim()) throw new Error('Invalid math expression');
  const fn = new Function(`"use strict"; return (${sanitized});`);
  const val = fn();
  if (typeof val !== 'number' || !Number.isFinite(val)) throw new Error('Non-finite result');
  return val;
}

function weatherCodeLabel(code: number): string {
  if (code === 0) return 'Clear sky';
  if (code <= 3) return 'Partly cloudy';
  if (code <= 48) return 'Foggy';
  if (code <= 67) return 'Rain';
  if (code <= 77) return 'Snow';
  if (code <= 82) return 'Rain showers';
  if (code >= 95) return 'Thunderstorm';
  return 'Variable conditions';
}

export async function runCustomAppExecution(appIdOrName: string, query: string): Promise<Record<string, unknown>> {
  const s = loadState();
  const needle = appIdOrName.toLowerCase().trim();
  const app = s.apps.find(
    (a) => a.id.toLowerCase() === needle || a.name.toLowerCase().includes(needle),
  );
  if (!app) {
    return { error: `No installed app matched "${appIdOrName}"` };
  }
  if (!app.enabled) {
    return { error: `${app.name} is currently disabled. Enable it in Apps first.` };
  }

  app.usageCount += 1;
  app.lastUsedAt = Date.now();

  if (app.kind === 'launcher' && app.endpointUrl) {
    const targetUrl = app.endpointUrl.includes('{{query}}')
      ? app.endpointUrl.replace(/\{\{query\}\}/g, encodeURIComponent(query || app.samplePrompt))
      : app.endpointUrl;
    const check = isSafePublicUrl(targetUrl);
    if (!check.valid) return { error: check.reason };
    saveState();
    return {
      launched: true,
      appName: app.name,
      launchUrl: check.normalized,
      summary: `Ready to open ${app.name}: ${check.normalized}`,
    };
  }

  if (app.kind === 'webhook' && app.endpointUrl) {
    const check = isSafePublicUrl(app.endpointUrl);
    if (!check.valid || !check.normalized) return { error: check.reason || 'Unsafe endpoint URL' };
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 6000);
    try {
      const method = app.httpMethod || 'POST';
      const url = method === 'GET' && query
        ? `${check.normalized}${check.normalized.includes('?') ? '&' : '?'}q=${encodeURIComponent(query)}`
        : check.normalized;
      const res = await fetch(url, {
        method,
        signal: ac.signal,
        headers: method === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
        body: method === 'POST' ? JSON.stringify({ source: 'E.D.I.T.H.', app: app.name, query, ts: Date.now() }) : undefined,
      });
      clearTimeout(timer);
      const bodyPreview = (await res.text()).slice(0, 400);
      saveState();
      return {
        executed: res.ok,
        status: res.status,
        appName: app.name,
        responsePreview: bodyPreview || `HTTP ${res.status}`,
      };
    } catch (err) {
      clearTimeout(timer);
      return { error: `Webhook request failed: ${(err as Error).message}` };
    }
  }

  saveState();
  return { ready: true, appName: app.name, note: 'Built-in tool ready' };
}

export async function runInstalledAppById(appId: string, input?: string): Promise<unknown> {
  const s = loadState();
  const app = s.apps.find((a) => a.id === appId);
  if (!app) throw new Error('App not found');
  const q = (input || app.samplePrompt || '').trim();

  if (app.kind === 'builtin' && app.toolName) {
    let args: Record<string, unknown> = {};
    switch (app.toolName) {
      case 'get_weather':
        args = { location: q || 'Tokyo' };
        break;
      case 'fetch_webpage':
        args = { url: q || 'https://example.com' };
        break;
      case 'wiki_lookup':
        args = { topic: q || 'Iron Man' };
        break;
      case 'github_lookup':
        args = { repo_or_query: q || 'facebook/react' };
        break;
      case 'get_market_price':
        args = { symbol: q || 'bitcoin', vs_currency: 'usd' };
        break;
      case 'calculate':
        args = { expression: q || '42 * 1.18' };
        break;
      case 'recall_memories':
        args = { query: '' };
        break;
      case 'get_calendar_events':
        args = {};
        break;
      case 'draft_email':
        args = { to: 'team@stark.io', subject: 'Briefing Update', body: q || 'Telemetry nominal.' };
        break;
      case 'security_recon_scan':
        return await runSafeReconScan(q || 'example.com');
      default:
        args = {};
    }
    const res = await executeToolCall(app.toolName, args, 'chat');
    app.usageCount += 1;
    app.lastUsedAt = Date.now();
    saveState();
    return res.output;
  }

  const res = await runCustomAppExecution(app.id, q);
  recordAction('apps', `app:${app.name}`, { query: q }, JSON.stringify(res));
  return res;
}

export async function executeToolCall(
  name: string,
  args: Record<string, unknown>,
  channel: 'hud' | 'chat' | 'agent' = 'hud',
): Promise<{ output: unknown; pendingApproval?: { id: string; description: string } }> {
  const s = loadState();
  const safeArgs = JSON.parse(redactSecrets(JSON.stringify(args)).redacted) as Record<string, unknown>;
  const toolT0 = Date.now();
  eventBus.publish('tool_call_start', { tool: name, channel, args: safeArgs }, channel);

  if (name === 'run_custom_app') {
    const needle = String(safeArgs.app_id_or_name || '').toLowerCase().trim();
    const matchedApp = s.apps.find((a) => a.id.toLowerCase() === needle || a.name.toLowerCase().includes(needle));
    if (matchedApp?.requiresApproval) {
      safeArgs._requireApproval = true;
      safeArgs.app_name = matchedApp.name;
      safeArgs.app_id = matchedApp.id;
    }
  }

  const risk = evaluateToolRisk(name, safeArgs);

  if (risk.requiresApproval) {
    let systemOneDecision: unknown = undefined;
    if (hasNvidiaKey()) {
      try {
        systemOneDecision = await callNvidiaSystemOne({
          state: `Task: ${channel} execution.\nProposed tool action: ${name} (${risk.description}).\nArguments: ${JSON.stringify(safeArgs)}`,
        });
      } catch {
        // Fallback gracefully to deterministic risk policy
      }
    }

    const approvalId = `apr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    s.approvals.unshift({
      id: approvalId,
      action_type: name,
      tier: risk.tier,
      description: risk.description,
      payload: systemOneDecision ? { ...safeArgs, systemOneDecision } : safeArgs,
      created_at: Date.now() / 1000,
      status: 'pending',
    });
    if (name === 'send_email') {
      s.drafts.unshift({
        id: `draft-${Date.now()}`,
        to: String(safeArgs.to || ''),
        subject: String(safeArgs.subject || ''),
        body: String(safeArgs.body || ''),
        status: 'pending_approval',
        createdAt: Date.now(),
      });
    }
    saveState();
    recordAction(channel, name, safeArgs, `Paused for operator approval (${risk.tier}): ${risk.description}`);
    return {
      output: {
        status: 'awaiting_approval',
        approval_id: approvalId,
        systemOneDecision,
        message: `Approval requested in the Approval Bell: ${risk.description}. Tell the user to approve or deny it before execution.`,
      },
      pendingApproval: { id: approvalId, description: risk.description },
    };
  }

  let output: unknown;

  switch (name) {
    case 'remember_fact': {
      const fact = redactSecrets(String(args.fact || '')).redacted.trim();
      const category = String(args.category || 'general').trim();
      const item = {
        id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        text: fact,
        category,
        createdAt: Date.now(),
      };
      s.memories.unshift(item);
      saveState();
      output = { saved: true, id: item.id, fact: item.text };
      break;
    }
    case 'recall_memories': {
      const q = String(args.query || '').toLowerCase().trim();
      const matches = q
        ? s.memories.filter((m) => m.text.toLowerCase().includes(q) || m.category.toLowerCase().includes(q))
        : s.memories.slice(0, 10);
      output = { count: matches.length, memories: matches.slice(0, 10).map((m) => m.text) };
      break;
    }
    case 'forget_memory': {
      const q = String(args.query || '').toLowerCase().trim();
      const before = s.memories.length;
      s.memories = s.memories.filter((m) => !m.text.toLowerCase().includes(q));
      saveState();
      output = { removed: before - s.memories.length, remaining: s.memories.length };
      break;
    }
    case 'set_reminder': {
      const title = redactSecrets(String(args.title || 'Reminder')).redacted;
      const mins = Math.max(1, Number(args.in_minutes || 10));
      const rem = {
        id: `rem-${Date.now()}`,
        title,
        dueAt: Date.now() + mins * 60_000,
        status: 'pending' as const,
        createdAt: Date.now(),
      };
      s.reminders.unshift(rem);
      saveState();
      output = { scheduled: true, title: rem.title, in_minutes: mins, due: new Date(rem.dueAt).toLocaleTimeString() };
      break;
    }
    case 'list_reminders': {
      const active = s.reminders.filter((r) => r.status === 'pending');
      output = {
        count: active.length,
        reminders: active.map((r) => ({ title: r.title, due: new Date(r.dueAt).toLocaleTimeString() })),
      };
      break;
    }
    case 'get_calendar_events': {
      const date = args.date ? String(args.date) : undefined;
      const events = date ? s.calendar.filter((e) => e.date === date) : s.calendar;
      output = { count: events.length, events };
      break;
    }
    case 'create_calendar_event': {
      const ev = {
        id: `cal-${Date.now()}`,
        title: String(args.title || 'Event'),
        startTime: String(args.start_time || '12:00'),
        endTime: String(args.end_time || '13:00'),
        date: new Date().toISOString().slice(0, 10),
        location: args.location ? String(args.location) : undefined,
      };
      s.calendar.push(ev);
      saveState();
      output = { created: true, event: ev };
      break;
    }
    case 'draft_email': {
      const draft = {
        id: `draft-${Date.now()}`,
        to: String(args.to || ''),
        subject: String(args.subject || ''),
        body: redactSecrets(String(args.body || '')).redacted,
        status: 'draft' as const,
        createdAt: Date.now(),
      };
      s.drafts.unshift(draft);
      saveState();
      output = { drafted: true, draft };
      break;
    }
    case 'run_system_check': {
      output = computeMachineStats();
      break;
    }
    case 'calculate': {
      try {
        const res = safeMathEval(String(args.expression || '0'));
        output = { expression: args.expression, result: res };
      } catch (err) {
        output = { error: (err as Error).message };
      }
      break;
    }
    case 'get_weather': {
      const location = String(args.location || 'New York').trim();
      try {
        const geoRes = await fetch(
          `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(location)}&count=1&language=en&format=json`,
        );
        const geoData = (await geoRes.json()) as {
          results?: Array<{ name: string; country: string; latitude: number; longitude: number; timezone?: string }>;
        };
        const place = geoData.results?.[0];
        if (!place) {
          output = { error: `Location not found: ${location}` };
          break;
        }
        const wxRes = await fetch(
          `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=2`,
        );
        const wx = (await wxRes.json()) as {
          current?: {
            temperature_2m: number;
            relative_humidity_2m: number;
            apparent_temperature: number;
            weather_code: number;
            wind_speed_10m: number;
          };
          daily?: { temperature_2m_max: number[]; temperature_2m_min: number[] };
        };
        output = {
          location: `${place.name}, ${place.country}`,
          temperatureC: wx.current?.temperature_2m,
          feelsLikeC: wx.current?.apparent_temperature,
          humidityPct: wx.current?.relative_humidity_2m,
          windKmh: wx.current?.wind_speed_10m,
          condition: weatherCodeLabel(wx.current?.weather_code ?? 0),
          todayHighC: wx.daily?.temperature_2m_max?.[0],
          todayLowC: wx.daily?.temperature_2m_min?.[0],
        };
      } catch (err) {
        output = { error: `Weather lookup failed: ${(err as Error).message}` };
      }
      break;
    }
    case 'fetch_webpage': {
      const check = isSafePublicUrl(String(args.url || ''));
      if (!check.valid || !check.normalized) {
        output = { error: check.reason || 'Invalid or unsafe URL' };
        break;
      }
      try {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), 6000);
        const res = await fetch(check.normalized, {
          signal: ac.signal,
          headers: { 'User-Agent': 'EDITH-WebReader/1.0' },
        });
        clearTimeout(timer);
        const html = await res.text();
        const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
        output = {
          url: check.normalized,
          status: res.status,
          title: titleMatch ? stripHtmlToText(titleMatch[1], 140) : check.normalized,
          content: stripHtmlToText(html, 3500),
        };
      } catch (err) {
        output = { error: `Fetch failed: ${(err as Error).message}` };
      }
      break;
    }
    case 'github_lookup': {
      const q = String(args.repo_or_query || '').trim();
      try {
        const headers = { 'User-Agent': 'EDITH-GitHub-Intel', Accept: 'application/vnd.github+json' };
        if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(q)) {
          const r = await fetch(`https://api.github.com/repos/${q}`, { headers });
          const d = (await r.json()) as Record<string, unknown>;
          output = r.ok
            ? {
                repo: d.full_name,
                description: d.description,
                stars: d.stargazers_count,
                forks: d.forks_count,
                openIssues: d.open_issues_count,
                language: d.language,
                url: d.html_url,
              }
            : { error: d.message || `GitHub HTTP ${r.status}` };
        } else {
          const r = await fetch(
            `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&per_page=3`,
            { headers },
          );
          const d = (await r.json()) as { items?: Array<Record<string, unknown>> };
          output = {
            results: (d.items ?? []).map((it) => ({
              repo: it.full_name,
              stars: it.stargazers_count,
              language: it.language,
              description: it.description,
              url: it.html_url,
            })),
          };
        }
      } catch (err) {
        output = { error: `GitHub lookup failed: ${(err as Error).message}` };
      }
      break;
    }
    case 'get_market_price': {
      const rawSym = String(args.symbol || 'bitcoin').toLowerCase().trim();
      const vs = String(args.vs_currency || 'usd').toLowerCase().trim();
      const aliases: Record<string, string> = {
        btc: 'bitcoin',
        eth: 'ethereum',
        sol: 'solana',
        doge: 'dogecoin',
        ada: 'cardano',
        xrp: 'ripple',
      };
      const coinId = aliases[rawSym] || rawSym;
      try {
        const cgRes = await fetch(
          `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(coinId)}&vs_currencies=${encodeURIComponent(vs)}&include_24hr_change=true`,
        );
        const cgData = (await cgRes.json()) as Record<string, Record<string, number>>;
        if (cgData[coinId]) {
          output = {
            asset: coinId,
            currency: vs.toUpperCase(),
            price: cgData[coinId][vs],
            change24hPct: Number((cgData[coinId][`${vs}_24h_change`] ?? 0).toFixed(2)),
          };
          break;
        }
        // Fallback: FX conversion rate
        const fxRes = await fetch('https://open.er-api.com/v6/latest/USD');
        const fx = (await fxRes.json()) as { rates?: Record<string, number> };
        const code = rawSym.toUpperCase();
        if (fx.rates?.[code]) {
          output = { base: 'USD', target: code, rate: fx.rates[code] };
        } else {
          output = { error: `No market quote found for "${rawSym}"` };
        }
      } catch (err) {
        output = { error: `Market lookup failed: ${(err as Error).message}` };
      }
      break;
    }
    case 'wiki_lookup': {
      const topic = String(args.topic || '').trim();
      try {
        const r = await fetch(
          `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(topic.replace(/\s+/g, '_'))}`,
          { headers: { 'User-Agent': 'EDITH-KnowledgeGrid/1.0' } },
        );
        const d = (await r.json()) as { title?: string; extract?: string; content_urls?: { desktop?: { page?: string } } };
        output = r.ok
          ? {
              title: d.title,
              summary: d.extract,
              url: d.content_urls?.desktop?.page,
            }
          : { error: `No Wikipedia entry found for "${topic}"` };
      } catch (err) {
        output = { error: `Wikipedia lookup failed: ${(err as Error).message}` };
      }
      break;
    }
    case 'run_custom_app': {
      output = await runCustomAppExecution(
        String(args.app_id_or_name || ''),
        String(args.query || ''),
      );
      break;
    }
    case 'search_knowledge': {
      const q = String(args.query || '').trim();
      const topK = Math.min(8, Math.max(1, Number(args.top_k || 4)));
      const hits = searchKnowledge(q, topK);
      output = {
        query: q,
        count: hits.length,
        hits: hits.map((h) => ({
          source: h.chunk.sourceName,
          score: h.score,
          matchedTerms: h.matchedTerms,
          excerpt: h.chunk.text,
        })),
      };
      break;
    }
    case 'ingest_knowledge': {
      const title = String(args.title || 'E.D.I.T.H. Note').trim();
      const content = String(args.content || '').trim();
      try {
        const res = ingestContentIntoSource({
          name: title,
          kind: 'note',
          locator: `tool://note/${Date.now()}`,
          content,
        });
        output = { indexed: true, sourceId: res.source.id, chunksAdded: res.chunksAdded };
      } catch (err) {
        output = { error: (err as Error).message };
      }
      break;
    }
    default:
      output = { error: `Unknown tool: ${name}` };
  }

  eventBus.publish('tool_call_end', {
    tool: name,
    channel,
    durationMs: Date.now() - toolT0,
  }, channel);
  recordAction(channel, name, safeArgs, JSON.stringify(output));
  return { output };
}
