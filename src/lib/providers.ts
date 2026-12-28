/**
 * Pure provider routing, model catalog, and SystemOne decision result parsing.
 * Zero environment or runtime side effects — testable under Node unit tests.
 */

export type AiProvider = 'nvidia' | 'gemini';
export type ProviderPreference = 'auto' | AiProvider;

export interface ModelDefinition {
  id: string;
  label: string;
  provider: AiProvider;
  tier: string;
  desc: string;
  supportsVision?: boolean;
  supportsJsonSchema?: boolean;
  supportsTools?: boolean;
  supportsRealtimeAudio?: boolean;
  speedTier?: 'instant' | 'fast' | 'balanced' | 'deep';
}

export const ALL_MODELS: ModelDefinition[] = [
  {
    id: 'nvidia/nemotron-3-ultra-550b-a55b',
    label: 'Nemotron 3 Ultra 550B',
    provider: 'nvidia',
    tier: 'NVIDIA Ultra',
    desc: 'Flagship 550B MoE reasoning model with thinking enabled',
    supportsVision: false,
    supportsJsonSchema: true,
    supportsTools: true,
    speedTier: 'deep',
  },
  {
    id: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    label: 'Nemotron 3.5 Super VL 120B',
    provider: 'nvidia',
    tier: 'NVIDIA Vision',
    desc: 'Multimodal vision-language model for desktop & browser screen perception',
    supportsVision: true,
    supportsJsonSchema: true,
    supportsTools: true,
    speedTier: 'balanced',
  },
  {
    id: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    label: 'Nemotron 3.5 Lightning 30B',
    provider: 'nvidia',
    tier: 'NVIDIA Fast',
    desc: 'Fast NVIDIA NIM reasoning & tool execution (~1.5s)',
    supportsVision: false,
    supportsJsonSchema: true,
    supportsTools: true,
    speedTier: 'fast',
  },
  {
    id: 'nvidia/nemotron-3.5-bolt-e4b',
    label: 'Nemotron 3.5 Bolt E4B',
    provider: 'nvidia',
    tier: 'NVIDIA Edge',
    desc: 'Compact low-latency NVIDIA model for quick HUD replies',
    supportsVision: false,
    supportsJsonSchema: true,
    supportsTools: true,
    speedTier: 'instant',
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite',
    provider: 'gemini',
    tier: 'Gemini Fast',
    desc: 'Sub-second Gemini streaming & Search grounding',
    supportsVision: true,
    supportsJsonSchema: true,
    supportsTools: true,
    speedTier: 'fast',
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    provider: 'gemini',
    tier: 'Gemini Reasoning',
    desc: 'Deeper Gemini reasoning (free-tier daily request cap)',
    supportsVision: true,
    supportsJsonSchema: true,
    supportsTools: true,
    speedTier: 'deep',
  },
];

export function isNvidiaModel(modelId?: string): boolean {
  return Boolean(modelId && (modelId.startsWith('nvidia/') || modelId.startsWith('qwen/') || modelId.startsWith('meta/')));
}

export function isGeminiModel(modelId?: string): boolean {
  return Boolean(modelId && modelId.startsWith('gemini-'));
}

export function modelSupportsVision(modelId?: string): boolean {
  if (!modelId) return false;
  const known = ALL_MODELS.find((m) => m.id === modelId);
  if (known) return Boolean(known.supportsVision);
  const lower = modelId.toLowerCase();
  return (
    lower.includes('vl') ||
    lower.includes('vision') ||
    lower.includes('gpt-4o') ||
    lower.includes('gpt-4.1') ||
    lower.includes('gpt-5') ||
    lower.includes('claude-3') ||
    lower.includes('claude-4') ||
    lower.includes('sonnet') ||
    lower.includes('gemini-') ||
    lower.includes('llava') ||
    lower.includes('qwen2.5-vl') ||
    lower.includes('pixtral')
  );
}

/**
 * Picks a vision-capable model without breaking the existing auto-mode NVIDIA VL preference.
 */
export function selectVisionModel(opts: {
  requestedModel?: string;
  preferredProvider?: ProviderPreference;
  hasNvidia: boolean;
  hasGemini: boolean;
}): { provider: AiProvider | null; model: string; fallbackUsed: boolean } {
  const { requestedModel, preferredProvider = 'auto', hasNvidia, hasGemini } = opts;
  if (requestedModel && modelSupportsVision(requestedModel)) {
    if (isNvidiaModel(requestedModel) && hasNvidia) {
      return { provider: 'nvidia', model: requestedModel, fallbackUsed: false };
    }
    if (isGeminiModel(requestedModel) && hasGemini) {
      return { provider: 'gemini', model: requestedModel, fallbackUsed: false };
    }
  }
  return selectProviderAndModel({
    requestedModel: modelSupportsVision(requestedModel) ? requestedModel : undefined,
    preferredProvider,
    hasNvidia,
    hasGemini,
    hasImage: true,
  });
}

/**
 * Resolves which provider & model to use given what keys are available on the server.
 * Neither provider is strictly required if the other is present.
 */
export function selectProviderAndModel(opts: {
  requestedModel?: string;
  preferredProvider?: ProviderPreference;
  hasNvidia: boolean;
  hasGemini: boolean;
  hasImage?: boolean;
}): { provider: AiProvider | null; model: string; fallbackUsed: boolean } {
  const { requestedModel, preferredProvider = 'auto', hasNvidia, hasGemini, hasImage } = opts;

  if (!hasNvidia && !hasGemini) {
    return { provider: null, model: requestedModel || ALL_MODELS[0].id, fallbackUsed: false };
  }

  const pickNvidiaModel = () =>
    hasImage
      ? 'nvidia/nemotron-3.5-super-vl-120b-a12b'
      : isNvidiaModel(requestedModel)
        ? requestedModel!
        : 'nvidia/nemotron-3.5-lightning-30b-a3b';

  const pickGeminiModel = () =>
    isGeminiModel(requestedModel) ? requestedModel! : 'gemini-3.5-flash-lite';

  if (preferredProvider === 'nvidia') {
    if (hasNvidia) return { provider: 'nvidia', model: pickNvidiaModel(), fallbackUsed: false };
    return { provider: 'gemini', model: pickGeminiModel(), fallbackUsed: true };
  }

  if (preferredProvider === 'gemini') {
    if (hasGemini) return { provider: 'gemini', model: pickGeminiModel(), fallbackUsed: false };
    return { provider: 'nvidia', model: pickNvidiaModel(), fallbackUsed: true };
  }

  // Auto mode: honor explicit model family if that key is configured; otherwise prefer NVIDIA if available, else Gemini.
  if (isGeminiModel(requestedModel) && hasGemini) {
    return { provider: 'gemini', model: requestedModel!, fallbackUsed: false };
  }
  if (isNvidiaModel(requestedModel) && hasNvidia) {
    return { provider: 'nvidia', model: pickNvidiaModel(), fallbackUsed: false };
  }

  if (hasNvidia) {
    return { provider: 'nvidia', model: pickNvidiaModel(), fallbackUsed: Boolean(requestedModel && isGeminiModel(requestedModel)) };
  }

  return { provider: 'gemini', model: pickGeminiModel(), fallbackUsed: Boolean(requestedModel && isNvidiaModel(requestedModel)) };
}

export interface ParsedDecisionResult {
  safeToRun: boolean;
  confidence: number;
  yesProbability: number;
  noProbability: number;
  model: string;
  provider: 'nvidia-systemone' | 'local-fallback';
  raw?: unknown;
}

export function parseSystemOneDecision(raw: unknown): ParsedDecisionResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as {
    model?: string;
    answers?: Record<
      string,
      {
        type?: string;
        noul?: number;
        probabilities?: { yes?: number; no?: number };
        confidence?: number;
      }
    >;
  };
  const firstKey = obj.answers ? Object.keys(obj.answers)[0] : undefined;
  const ans = firstKey ? obj.answers?.[firstKey] : undefined;
  if (!ans) return null;

  const yes = Number(ans.probabilities?.yes ?? ans.noul ?? 0.5);
  const no = Number(ans.probabilities?.no ?? (1 - yes));
  const confidence = Number(ans.confidence ?? Math.max(yes, no));

  return {
    safeToRun: yes >= 0.5,
    confidence: Number(confidence.toFixed(4)),
    yesProbability: Number(yes.toFixed(4)),
    noProbability: Number(no.toFixed(4)),
    model: obj.model || 'nvidia/nemotron-3.5-decision-8b',
    provider: 'nvidia-systemone',
    raw,
  };
}

/**
 * Stateful streaming filter that removes <think>...</think> reasoning blocks
 * across arbitrary chunk boundaries without holding back normal answer text.
 */
export function createThinkTagStripper(): {
  push: (chunk: string) => string;
  flush: () => string;
} {
  let buf = '';
  let inThink = false;

  const drain = (final: boolean): string => {
    let out = '';
    while (buf.length > 0) {
      if (inThink) {
        const endIdx = buf.indexOf('</think>');
        if (endIdx === -1) {
          if (final) {
            buf = '';
          } else if (buf.length > 8) {
            buf = buf.slice(-8);
          }
          break;
        }
        buf = buf.slice(endIdx + 8);
        inThink = false;
        // Trim leading whitespace/newlines left immediately after </think>
        buf = buf.replace(/^\s+/, '');
      } else {
        const startIdx = buf.indexOf('<think>');
        if (startIdx !== -1) {
          out += buf.slice(0, startIdx);
          buf = buf.slice(startIdx + 7);
          inThink = true;
          continue;
        }
        // Hold back trailing partial '<think>' prefix until more chars arrive
        let hold = 0;
        if (!final) {
          for (let k = Math.min(6, buf.length); k >= 1; k--) {
            if ('<think>'.startsWith(buf.slice(-k))) {
              hold = k;
              break;
            }
          }
        }
        out += buf.slice(0, buf.length - hold);
        buf = hold > 0 ? buf.slice(-hold) : '';
        break;
      }
    }
    return out;
  };

  return {
    push(chunk: string): string {
      if (!chunk) return '';
      buf += chunk;
      return drain(false);
    },
    flush(): string {
      return drain(true);
    },
  };
}
