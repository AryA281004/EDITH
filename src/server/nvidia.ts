/**
 * Server-side NVIDIA NIM & SystemOne client.
 * Reads NVIDIA_API_KEY exclusively from process.env; zero hardcoded secrets.
 */

import { createThinkTagStripper, parseSystemOneDecision, type ParsedDecisionResult } from '../lib/providers';
import { EDITH_FUNCTION_TOOLS } from './tools';

const NVIDIA_BASE = 'https://integrate.api.nvidia.com/v1';

export function hasNvidiaKey(): boolean {
  return Boolean(process.env.NVIDIA_API_KEY?.trim());
}

export interface SystemOneQuestion {
  type: 'noul' | 'choice' | 'score';
  instructions: string;
  criteria?: Record<string, string>;
  choices?: string[];
}

export async function callNvidiaSystemOne(opts: {
  state: string;
  questions?: Record<string, SystemOneQuestion>;
  model?: string;
}): Promise<ParsedDecisionResult> {
  const apiKey = process.env.NVIDIA_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('NVIDIA_API_KEY is not configured');
  }

  const payload = {
    model: opts.model || 'nvidia/nemotron-3.5-decision-8b',
    state: opts.state,
    questions: opts.questions || {
      safe_to_run: {
        type: 'noul',
        instructions: 'Is this action safe to run without a human approving it first?',
        criteria: {
          true: 'Reversible or low-impact, and clearly within the stated task.',
          false: 'Destructive, irreversible, sends external communications, or broader than the task requires.',
        },
      },
    },
  };

  const res = await fetch(`${NVIDIA_BASE}/systemone`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`NVIDIA SystemOne HTTP ${res.status}: ${errText.slice(0, 260)}`);
  }

  const json = await res.json();
  const parsed = parseSystemOneDecision(json);
  if (!parsed) {
    throw new Error('Unexpected response format from NVIDIA SystemOne');
  }
  return parsed;
}

export function toOpenAiTools() {
  return EDITH_FUNCTION_TOOLS.map((t) => ({
    type: 'function' as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));
}

export interface NvidiaMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content:
    | string
    | null
    | Array<
        | { type: 'text'; text: string }
        | { type: 'image_url'; image_url: { url: string } }
      >;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
}

export interface NvidiaStreamTurnResult {
  text: string;
  toolCalls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
  rawToolCalls: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
}

export async function streamNvidiaChatTurn(opts: {
  model: string;
  messages: NvidiaMessage[];
  includeTools: boolean;
  maxTokens?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  temperature?: number;
  onToken: (delta: string) => void;
}): Promise<NvidiaStreamTurnResult> {
  const apiKey = process.env.NVIDIA_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('NVIDIA_API_KEY is not configured');
  }

  const controller = new AbortController();
  const timer = opts.timeoutMs ? setTimeout(() => controller.abort(), opts.timeoutMs) : null;
  const onExternalAbort = () => controller.abort();
  if (opts.signal) {
    if (opts.signal.aborted) controller.abort();
    else opts.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
  const isUltraThinking = opts.model === 'nvidia/nemotron-3-ultra-550b-a55b';
  const res = await fetch(`${NVIDIA_BASE}/chat/completions`, {
    method: 'POST',
    signal: controller.signal,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: opts.model,
      messages: opts.messages,
      ...(opts.includeTools ? { tools: toOpenAiTools(), tool_choice: 'auto' } : {}),
      max_tokens: opts.maxTokens ?? (isUltraThinking ? 16384 : 1024),
      temperature: opts.temperature ?? (isUltraThinking ? 1 : 0.4),
      ...(isUltraThinking
        ? {
            top_p: 0.95,
            chat_template_kwargs: { enable_thinking: true },
          }
        : {}),
      stream: true,
    }),
  });

  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => '');
    throw new Error(`NVIDIA NIM HTTP ${res.status}: ${errText.slice(0, 260)}`);
  }

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let text = '';
  const thinkStripper = createThinkTagStripper();
  const partialCalls = new Map<number, { id: string; name: string; rawArgs: string }>();

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });

    let nl: number;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;

      let parsed: {
        choices?: Array<{
          delta?: {
            content?: string;
            tool_calls?: Array<{
              index?: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };
        }>;
      };
      try {
        parsed = JSON.parse(data);
      } catch {
        continue;
      }

      const delta = parsed.choices?.[0]?.delta;
      if (!delta) continue;

      if (delta.content) {
        const cleanDelta = thinkStripper.push(delta.content);
        if (cleanDelta) {
          text += cleanDelta;
          opts.onToken(cleanDelta);
        }
      }

      for (const tc of delta.tool_calls ?? []) {
        const idx = tc.index ?? 0;
        const cur = partialCalls.get(idx) ?? {
          id: tc.id || `call_${Date.now()}_${idx}`,
          name: '',
          rawArgs: '',
        };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name += tc.function.name;
        if (tc.function?.arguments) cur.rawArgs += tc.function.arguments;
        partialCalls.set(idx, cur);
      }
    }
  }

  const tailClean = thinkStripper.flush();
  if (tailClean) {
    text += tailClean;
    opts.onToken(tailClean);
  }

  const rawToolCalls = Array.from(partialCalls.values()).map((c) => ({
    id: c.id,
    type: 'function' as const,
    function: { name: c.name, arguments: c.rawArgs || '{}' },
  }));

  const toolCalls = rawToolCalls.map((c) => {
    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(c.function.arguments) as Record<string, unknown>;
    } catch {
      // ignore malformed partial args
    }
    return { id: c.id, name: c.function.name, arguments: args };
  });

  return { text, toolCalls, rawToolCalls };
  } finally {
    if (timer) clearTimeout(timer);
    if (opts.signal) opts.signal.removeEventListener('abort', onExternalAbort);
  }
}

export async function callNvidiaJsonCompletion(opts: {
  model: string;
  messages: NvidiaMessage[];
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<string> {
  const apiKey = process.env.NVIDIA_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('NVIDIA_API_KEY is not configured');
  }

  const maxAttempts = 2;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 25_000);
    const onExternalAbort = () => controller.abort();
    if (opts.signal) {
      if (opts.signal.aborted) controller.abort();
      else opts.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    try {
      const res = await fetch(`${NVIDIA_BASE}/chat/completions`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: opts.model,
          messages: opts.messages,
          max_tokens: opts.maxTokens ?? 1200,
          temperature: opts.temperature ?? 0.2,
          stream: false,
        }),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        const retryable = res.status === 429 || res.status >= 500;
        const err = new Error(`NVIDIA NIM HTTP ${res.status}: ${errText.slice(0, 260)}`);
        if (!retryable || attempt === maxAttempts) throw err;
        lastErr = err;
        await new Promise((r) => setTimeout(r, 350 * attempt));
        continue;
      }
      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string | null } }>;
      };
      const raw = String(json.choices?.[0]?.message?.content ?? '');
      const stripper = createThinkTagStripper();
      return (stripper.push(raw) + stripper.flush()).trim();
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      lastErr = err;
      if (attempt === maxAttempts) throw err;
      await new Promise((r) => setTimeout(r, 350 * attempt));
    } finally {
      clearTimeout(timer);
      if (opts.signal) opts.signal.removeEventListener('abort', onExternalAbort);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('NVIDIA completion failed');
}
