/**
 * Deterministic sub-20ms voice reflexes and low-latency streaming clause splitter.
 * Pure module — testable under Node unit tests with zero side effects.
 */

export interface InstantReflexResult {
  reply: string;
  toolName?: string;
}

function safeEvalArithmetic(expr: string): number | null {
  const cleaned = expr.replace(/[^0-9+\-*/().%\s]/g, '').trim();
  if (!cleaned || !/[+\-*/]/.test(cleaned)) return null;
  try {
    const fn = new Function(`"use strict"; return (${cleaned});`);
    const val = fn();
    if (typeof val === 'number' && Number.isFinite(val)) {
      return Number(val.toFixed(6));
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Resolves ultra-common voice HUD queries instantaneously on the server
 * without waiting on a cold LLM roundtrip. Returns null for everything else.
 */
export function tryInstantVoiceReflex(rawPrompt: string, callMe = 'sir'): InstantReflexResult | null {
  const text = rawPrompt.trim();
  if (!text) return null;
  const lower = text.toLowerCase().replace(/[?!.]+$/g, '').trim();

  if (/^(?:hey|hi|hello|yo|greetings)(?:[,\s]+(?:edith|e\.d\.i\.t\.h\.?))?$/.test(lower) || /^(?:edith|e\.d\.i\.t\.h\.?)$/.test(lower)) {
    return { reply: `Online and listening, ${callMe}.` };
  }

  if (/^(?:good\s+(?:morning|afternoon|evening)|morning|evening)(?:[,\s]+(?:edith|e\.d\.i\.t\.h\.?))?$/.test(lower)) {
    return { reply: `Systems online and standing by, ${callMe}.` };
  }

  if (/^(?:are you there|you there|edith are you up|can you hear me|status check)$/.test(lower)) {
    return { reply: `Right here, ${callMe}. All systems nominal.` };
  }

  if (/^(?:thanks|thank you|appreciate it)(?:[,\s]+(?:edith|e\.d\.i\.t\.h\.?))?$/.test(lower)) {
    return { reply: `Anytime, ${callMe}.` };
  }

  if (/^(what('?s| is) the time|tell me the time|current time|time right now)$/.test(lower)) {
    const nowStr = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return { reply: `It is ${nowStr}, ${callMe}.`, toolName: 'instant_clock' };
  }

  if (/^(what('?s| is) today'?s date|what day is it|current date|today'?s date)$/.test(lower)) {
    const dateStr = new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
    return { reply: `Today is ${dateStr}, ${callMe}.`, toolName: 'instant_clock' };
  }

  const mathMatch = /^(?:what is |calculate |compute |eval )?([0-9.\s]+(?:\s*(?:\+|-|\*|x|times|plus|minus|divided by|over|\/)\s*[0-9.\s]+)+)$/.exec(lower);
  if (mathMatch) {
    const normalized = mathMatch[1]
      .replace(/\btimes\b|\bx\b/g, '*')
      .replace(/\bplus\b/g, '+')
      .replace(/\bminus\b/g, '-')
      .replace(/\bdivided by\b|\bover\b/g, '/');
    const val = safeEvalArithmetic(normalized);
    if (val !== null) {
      return { reply: `That comes to ${val}, ${callMe}.`, toolName: 'calculate' };
    }
  }

  return null;
}

/**
 * Extracts the earliest natural spoken clause once buffer exceeds minChars
 * so voice playback starts almost immediately as tokens arrive.
 */
export function extractSpeakableChunk(pending: string, minChars = 48): { spoken: string; rest: string } | null {
  const sentenceMatch = pending.match(/^([\s\S]*?[.!?…।])(?:\s+|$)/);
  const clauseMatch = pending.match(/^([\s\S]*?[,;:])(?:\s+)/);

  const sentenceValid = sentenceMatch && sentenceMatch[1].trim().length >= 8 ? sentenceMatch : null;
  let clauseValid = clauseMatch && clauseMatch[1].trim().length >= minChars ? clauseMatch : null;

  // Never split right before a short sentence-ending tail like ", sir." or ", boss."
  if (clauseValid && sentenceValid && sentenceValid[0].length - clauseValid[0].length <= 18) {
    clauseValid = null;
  }

  if (clauseValid && (!sentenceValid || clauseValid[0].length <= sentenceValid[0].length)) {
    return {
      spoken: clauseValid[1].trim(),
      rest: pending.slice(clauseValid[0].length),
    };
  }
  if (sentenceValid) {
    return {
      spoken: sentenceValid[1].trim(),
      rest: pending.slice(sentenceValid[0].length),
    };
  }
  return null;
}
