/**
 * Server-side Slack Bot runner, outbound Socket Mode WebSocket client,
 * autonomous E.D.I.T.H. tool-calling executor, and Slack Web API delivery.
 * Reads SLACK_BOT_TOKEN, SLACK_APP_TOKEN, and SLACK_SIGNING_SECRET strictly from process.env.
 */

import { GoogleGenAI } from '@google/genai';
import { shouldEnableActionTools } from '../lib/appsCatalog';
import { redactSecrets } from '../lib/edithSafety';
import { selectProviderAndModel } from '../lib/providers';
import { formatForSlackMrkdwn, isAllowedSlackResponseUrl, stripSlackCommandText } from '../lib/slack';
import { loadState, recordAction, saveState, type SlackEventLog } from './db';
import { hasNvidiaKey, streamNvidiaChatTurn, type NvidiaMessage } from './nvidia';
import { EDITH_FUNCTION_TOOLS, executeToolCall } from './tools';

export interface SlackSocketStatus {
  enabled: boolean;
  state: 'disconnected' | 'connecting' | 'connected' | 'error';
  lastError?: string;
  connectedAt?: number;
}

export function hasSlackBotToken(): boolean {
  return Boolean(process.env.SLACK_BOT_TOKEN?.trim());
}

export function hasSlackAppToken(): boolean {
  return Boolean(process.env.SLACK_APP_TOKEN?.trim());
}

let activeSocket: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt = 0;
let socketStatus: SlackSocketStatus = {
  enabled: hasSlackAppToken(),
  state: 'disconnected',
};

export function getSlackSocketStatus(): SlackSocketStatus {
  return {
    ...socketStatus,
    enabled: hasSlackAppToken(),
  };
}

function clearReconnectTimer() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function scheduleSocketReconnect(delayMs?: number) {
  clearReconnectTimer();
  if (!hasSlackAppToken()) return;
  const backoff = delayMs ?? Math.min(30_000, 4_000 * Math.max(1, reconnectAttempt + 1));
  reconnectAttempt += 1;
  reconnectTimer = setTimeout(() => {
    void connectSlackSocket();
  }, backoff);
}

async function connectSlackSocket(): Promise<SlackSocketStatus> {
  clearReconnectTimer();
  const appToken = process.env.SLACK_APP_TOKEN?.trim();
  if (!appToken) {
    socketStatus = { enabled: false, state: 'disconnected' };
    return getSlackSocketStatus();
  }

  if (typeof globalThis.WebSocket !== 'function') {
    socketStatus = {
      enabled: true,
      state: 'error',
      lastError: 'WebSocket runtime unavailable',
    };
    return getSlackSocketStatus();
  }

  if (activeSocket) {
    const prev = activeSocket;
    activeSocket = null;
    try {
      prev.close();
    } catch {
      // ignore close errors on stale socket
    }
  }

  socketStatus = { enabled: true, state: 'connecting' };

  try {
    const openRes = await fetch('https://slack.com/api/apps.connections.open', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${appToken}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
    });
    const openData = (await openRes.json().catch(() => ({ ok: false, error: `HTTP ${openRes.status}` }))) as {
      ok?: boolean;
      url?: string;
      error?: string;
    };

    if (!openData.ok || !openData.url) {
      const errCode = openData.error || 'apps.connections.open failed';
      socketStatus = {
        enabled: true,
        state: 'error',
        lastError: redactSecrets(errCode).redacted,
      };
      const fatalAuthErrors = new Set(['invalid_auth', 'not_authed', 'token_revoked', 'account_inactive', 'missing_scope']);
      if (!fatalAuthErrors.has(errCode)) {
        scheduleSocketReconnect();
      }
      return getSlackSocketStatus();
    }

    const ws = new WebSocket(openData.url);
    activeSocket = ws;

    ws.addEventListener('message', (event) => {
      let rawStr = '';
      if (typeof event.data === 'string') {
        rawStr = event.data;
      } else if (event.data instanceof ArrayBuffer) {
        rawStr = Buffer.from(event.data).toString('utf8');
      } else if (ArrayBuffer.isView(event.data)) {
        rawStr = Buffer.from(event.data.buffer).toString('utf8');
      }
      if (!rawStr) return;

      let msg: {
        envelope_id?: string;
        type?: string;
        reason?: string;
        payload?: {
          event?: {
            type?: string;
            bot_id?: string;
            subtype?: string;
            text?: string;
            user?: string;
            channel?: string;
            ts?: string;
            thread_ts?: string;
          };
          text?: string;
          user_name?: string;
          user_id?: string;
          channel_id?: string;
          response_url?: string;
        };
      };

      try {
        msg = JSON.parse(rawStr) as typeof msg;
      } catch {
        return;
      }

      if (msg.envelope_id && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ envelope_id: msg.envelope_id }));
      }

      if (msg.type === 'hello') {
        reconnectAttempt = 0;
        socketStatus = {
          enabled: true,
          state: 'connected',
          connectedAt: Date.now(),
        };
        recordAction('slack', 'socket_connected', {}, 'Connected outbound to Slack Socket Mode');
        return;
      }

      if (msg.type === 'disconnect') {
        if (ws === activeSocket) {
          activeSocket = null;
        }
        try {
          ws.close();
        } catch {
          // ignore
        }
        scheduleSocketReconnect(1500);
        return;
      }

      if (msg.type === 'events_api') {
        const ev = msg.payload?.event;
        if (!ev || ev.bot_id || ev.subtype === 'bot_message' || !ev.text) return;
        if (ev.type !== 'app_mention' && ev.type !== 'message') return;

        void runSlackEdithCommand({
          rawText: ev.text,
          kind: ev.type === 'app_mention' ? 'mention' : 'dm',
          user: ev.user || 'slack-user',
          channel: ev.channel || '',
          threadTs: ev.thread_ts || ev.ts,
          postLiveToSlack: true,
        });
        return;
      }

      if (msg.type === 'slash_commands' && msg.payload) {
        const p = msg.payload;
        void runSlackEdithCommand({
          rawText: String(p.text || 'status'),
          kind: 'slash',
          user: String(p.user_name || p.user_id || 'slack-user'),
          channel: String(p.channel_id || ''),
          responseUrl: String(p.response_url || ''),
          postLiveToSlack: Boolean(p.channel_id),
        });
      }
    });

    ws.addEventListener('error', () => {
      if (ws === activeSocket) {
        socketStatus = {
          enabled: true,
          state: 'error',
          lastError: 'WebSocket connection interrupted',
        };
      }
    });

    ws.addEventListener('close', () => {
      if (ws === activeSocket) {
        activeSocket = null;
        if (socketStatus.state !== 'error') {
          socketStatus = { enabled: true, state: 'disconnected' };
        }
        scheduleSocketReconnect();
      }
    });

    return getSlackSocketStatus();
  } catch (err) {
    socketStatus = {
      enabled: true,
      state: 'error',
      lastError: redactSecrets((err as Error).message || 'Socket Mode connection error').redacted,
    };
    scheduleSocketReconnect();
    return getSlackSocketStatus();
  }
}

export async function startSlackSocketMode(): Promise<SlackSocketStatus> {
  if (!hasSlackAppToken()) {
    socketStatus = { enabled: false, state: 'disconnected' };
    return getSlackSocketStatus();
  }
  return connectSlackSocket();
}

export async function reconnectSlackSocketMode(): Promise<SlackSocketStatus> {
  reconnectAttempt = 0;
  return connectSlackSocket();
}

export async function postSlackMessage(opts: {
  channel: string;
  text: string;
  threadTs?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const token = process.env.SLACK_BOT_TOKEN?.trim();
  if (!token) return { ok: false, error: 'SLACK_BOT_TOKEN not configured' };

  const res = await fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify({
      channel: opts.channel,
      text: formatForSlackMrkdwn(opts.text),
      ...(opts.threadTs ? { thread_ts: opts.threadTs } : {}),
    }),
  });
  const data = (await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }))) as {
    ok?: boolean;
    error?: string;
  };
  return { ok: Boolean(data.ok), error: data.error };
}

export async function postSlackResponseUrl(responseUrl: string, text: string): Promise<boolean> {
  if (!isAllowedSlackResponseUrl(responseUrl)) return false;
  const res = await fetch(responseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({
      response_type: 'in_channel',
      replace_original: false,
      text: formatForSlackMrkdwn(text),
    }),
  });
  return res.ok;
}

function getSlackGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function buildSlackSystemInstruction(memoryFacts: string[], customApps: string[]): string {
  const memBlock = memoryFacts.length ? `\nKnown user facts:\n${memoryFacts.map((f) => `- ${f}`).join('\n')}` : '';
  const appBlock = customApps.length
    ? `\nInstalled user custom apps & launchers (invoke via run_custom_app):\n${customApps.map((a) => `- ${a}`).join('\n')}`
    : '';
  return (
    "Your name is E.D.I.T.H. (Even Dead, I'm The Hero), responding inside the user's Slack workspace. " +
    'Be sharp, capable, and helpful—execute real tools whenever asked (weather, GitHub, webpages, Wikipedia, crypto/FX prices, memory vault, reminders, calendar events, email drafts, security checks, calculations, and installed custom apps/webhooks). ' +
    'Format replies clearly for Slack (concise bullets, bold *highlights*, no raw HTML). ' +
    'If a sensitive action requires Approval Bell sign-off (outbound email send, recon scan, or approval-gated app), explain that it was staged in the Approval Bell for operator review.' +
    memBlock +
    appBlock +
    `\nCurrent server time: ${new Date().toLocaleString()}.`
  );
}

export async function runSlackEdithCommand(opts: {
  rawText: string;
  kind: SlackEventLog['kind'];
  user: string;
  channel: string;
  threadTs?: string;
  responseUrl?: string;
  postLiveToSlack?: boolean;
}): Promise<SlackEventLog> {
  const t0 = Date.now();
  const cleanPrompt = redactSecrets(stripSlackCommandText(opts.rawText)).redacted || 'Status report';
  const s = loadState();
  const ai = getSlackGeminiClient();
  const hasNvidia = hasNvidiaKey();
  const hasGemini = Boolean(ai);

  const sel = selectProviderAndModel({
    preferredProvider: 'auto',
    hasNvidia,
    hasGemini,
  });

  const toolsUsed: string[] = [];
  let reply = '';
  const customAppsSummary = s.apps
    .filter((a) => a.enabled && a.kind !== 'builtin')
    .map((a) => `${a.name} (id=${a.id}, kind=${a.kind}): ${a.description}`);
  const sysPrompt = buildSlackSystemInstruction(
    s.memories.slice(0, 10).map((m) => m.text),
    customAppsSummary,
  );

  const wantsTools = shouldEnableActionTools(cleanPrompt, s.apps) || cleanPrompt.length > 3;
  const wantsWebSearch =
    /\b(news|latest|headlines|who won|today in|search the web)\b/i.test(cleanPrompt) &&
    !/\b(weather|github|bitcoin|btc|eth|crypto|wiki|wikipedia|remember|remind|calendar|email|draft|open|launch|webhook)\b/i.test(
      cleanPrompt,
    );

  try {
    if (!sel.provider) {
      reply = 'Neither NVIDIA_API_KEY nor GEMINI_API_KEY is configured in environment secrets.';
    } else if (sel.provider === 'nvidia') {
      const msgs: NvidiaMessage[] = [
        { role: 'system', content: sysPrompt },
        { role: 'user', content: cleanPrompt },
      ];
      for (let round = 0; round < 3; round++) {
        let roundText = '';
        const turn = await streamNvidiaChatTurn({
          model: sel.model,
          messages: msgs,
          includeTools: wantsTools && round < 2,
          maxTokens: 700,
          onToken: (tok) => {
            roundText += tok;
          },
        });
        if (turn.toolCalls.length === 0) {
          reply = roundText.trim() || reply;
          break;
        }
        msgs.push({ role: 'assistant', content: turn.text || null, tool_calls: turn.rawToolCalls });
        for (const call of turn.toolCalls) {
          toolsUsed.push(call.name);
          const exec = await executeToolCall(call.name, call.arguments, 'agent');
          msgs.push({
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify(exec.output),
          });
        }
      }
    } else if (ai) {
      const tools = wantsWebSearch ? [{ type: 'google_search' as const }] : EDITH_FUNCTION_TOOLS;
      let interaction = await ai.interactions.create({
        model: sel.model,
        input: cleanPrompt,
        system_instruction: sysPrompt,
        tools,
        generation_config: { thinking_level: 'minimal' },
        store: false,
      });

      for (let round = 0; round < 3; round++) {
        const calls = (interaction.steps ?? []).filter((o) => o.type === 'function_call');
        if (calls.length === 0) break;

        const resultSteps = [];
        for (const call of calls) {
          if (call.type !== 'function_call') continue;
          const fnName = call.name || '';
          toolsUsed.push(fnName);
          let parsedArgs: Record<string, unknown> = {};
          if (typeof call.arguments === 'string') {
            try {
              parsedArgs = JSON.parse(call.arguments) as Record<string, unknown>;
            } catch {
              parsedArgs = {};
            }
          } else if (call.arguments && typeof call.arguments === 'object') {
            parsedArgs = call.arguments as Record<string, unknown>;
          }
          const exec = await executeToolCall(fnName, parsedArgs, 'agent');
          resultSteps.push({
            type: 'function_result' as const,
            call_id: call.id || `call_${round}`,
            name: fnName,
            result: JSON.stringify(exec.output),
          });
        }
        interaction = await ai.interactions.create({
          model: sel.model,
          previous_interaction_id: interaction.id,
          input: resultSteps,
          system_instruction: sysPrompt,
          tools,
          generation_config: { thinking_level: 'minimal' },
          store: false,
        });
      }
      reply = (interaction.output_text || '').trim();
    }
  } catch (err) {
    reply = `E.D.I.T.H. execution error: ${(err as Error).message}`;
  }

  if (!reply) {
    reply = 'Task executed. Check the E.D.I.T.H. Workspace activity log for details.';
  }

  let postedToSlack = false;
  if (opts.responseUrl && isAllowedSlackResponseUrl(opts.responseUrl)) {
    postedToSlack = await postSlackResponseUrl(opts.responseUrl, reply);
  } else if ((opts.kind === 'mention' || opts.kind === 'dm' || opts.postLiveToSlack) && opts.channel && hasSlackBotToken()) {
    const postRes = await postSlackMessage({
      channel: opts.channel,
      text: reply,
      threadTs: opts.threadTs,
    });
    postedToSlack = postRes.ok;
  }

  const entry: SlackEventLog = {
    id: `slk-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    ts: Date.now(),
    kind: opts.kind,
    user: opts.user || 'operator',
    channel: opts.channel || '#general',
    prompt: cleanPrompt,
    reply,
    toolsUsed,
    postedToSlack,
    durationMs: Date.now() - t0,
  };

  const state = loadState();
  state.slackEvents.unshift(entry);
  if (state.slackEvents.length > 60) state.slackEvents.length = 60;
  saveState();
  recordAction(
    'slack',
    `slack:${opts.kind}`,
    { user: entry.user, channel: entry.channel, toolsUsed },
    reply.slice(0, 200),
  );
  return entry;
}
