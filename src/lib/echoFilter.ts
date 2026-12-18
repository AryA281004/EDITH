/**
 * E.D.I.T.H. Speech Echo Filtering, Wake Word, Barge-In & Speech Sanitizer
 * Pure module — ported from OpenUltron and adapted for E.D.I.T.H.
 */

export const STOP_WORDS_REGEX =
  /^\s*(ok(ay)?\s+)?((e\.?d\.?i\.?t\.?h\.?|edith)\s+)?(stop|wait|hold on|enough|shut up|quiet|cancel|ruko|bas|chup)\b[\s.!,]*(edith|please)?[\s.!]*$/i;

export const WAKE_WORD_REGEX =
  /\b(e\.?\s*d\.?\s*i\.?\s*t\.?\s*h\.?|edith|edis|edit|hey edith)\b/i;

export const NEW_CHAT_REGEX =
  /^\W*(edith\W+)?(start (a )?)?(new|fresh) (conversation|chat)\W*$|^\W*(edith\W+)?forget (this|our) (conversation|chat)\W*$/i;

export const LEARN_VOICE_REGEX =
  /\b(learn|train on|record|set up|remember) my voice\b/i;

export function isStopCommand(heard: string): boolean {
  return STOP_WORDS_REGEX.test(heard);
}

export function extractWakeWord(heard: string): { matched: boolean; stripped: string } {
  const m = WAKE_WORD_REGEX.exec(heard);
  if (!m) return { matched: false, stripped: heard.trim() };
  const stripped = heard
    .replace(new RegExp(`^.*?${WAKE_WORD_REGEX.source}[,.!?]?\\s*`, 'i'), '')
    .trim();
  return { matched: true, stripped: stripped || 'Yes?' };
}

function normWord(w: string): string {
  return w.toLowerCase().replace(/[^a-z0-9']/g, '');
}

function sameStem(a: string, b: string): boolean {
  return a === b || (a.length >= 4 && b.startsWith(a.slice(0, 4)));
}

/** Checks if `heard` significantly overlaps with recently spoken E.D.I.T.H. output. */
export function isPastEcho(heard: string, recentUtterances: string[]): boolean {
  const words = (heard.toLowerCase().match(/[a-z0-9']+/g) ?? []).filter((w) => w.length > 3);
  if (words.length < 3) return false;
  for (const prev of recentUtterances) {
    const reply = prev.toLowerCase().match(/[a-z0-9']+/g) ?? [];
    if (!reply.length) continue;
    const hits = words.filter((w) => reply.some((r) => sameStem(w, r))).length;
    if (hits / words.length >= 0.65) return true;
  }
  return false;
}

/** True when what the mic heard is likely E.D.I.T.H.'s own voice playing back. */
export function isEchoText(
  heard: string,
  currentSpoken: string,
  recentUtterances: string[],
  isActiveOrRecent: boolean,
  isListeningPhase: boolean,
): boolean {
  if (!isActiveOrRecent) {
    return isPastEcho(heard, recentUtterances);
  }
  if (
    isListeningPhase &&
    /^\s*(send|yes|yeah|ok|cancel|no|nope|haan|nahi|stop)\b/i.test(heard)
  ) {
    return false;
  }
  const reply: string[] = currentSpoken.toLowerCase().match(/[a-z0-9']+/g) ?? [];
  const all: string[] = heard.toLowerCase().match(/[a-z0-9']+/g) ?? [];
  const words = all.filter((w) => w.length > 3);
  if (!words.length) return all.length > 0 && all.every((w) => reply.includes(w));
  if (!reply.length) return false;
  return words.filter((w) => reply.some((r) => sameStem(w, r))).length / words.length >= 0.5;
}

/** Strips runs of 3+ words from `heard` that match E.D.I.T.H.'s active spoken output. */
export function stripEchoText(heard: string, currentSpoken: string, isRecent: boolean): string {
  if (!isRecent || !currentSpoken) return heard;
  const reply = (currentSpoken.match(/\S+/g) ?? []).map(normWord).filter(Boolean);
  const toks = heard.match(/\S+/g) ?? [];
  const words = toks.map(normWord);
  const cut = new Array<boolean>(toks.length).fill(false);

  for (let i = 0; i < toks.length; i++) {
    for (let j = 0; j < reply.length; j++) {
      let k = 0;
      while (i + k < toks.length && j + k < reply.length && sameStem(words[i + k], reply[j + k])) {
        k++;
      }
      if (k >= 3) {
        for (let n = i; n < i + k; n++) cut[n] = true;
      }
    }
  }
  return toks.filter((_, n) => !cut[n]).join(' ').trim();
}

/** True when user speaks 3+ new non-echo words over E.D.I.T.H. to interrupt (barge-in). */
export function isBargeIn(heard: string, currentSpoken: string): boolean {
  const words = (heard.toLowerCase().match(/[a-z0-9']+/g) ?? []).filter((w) => w.length > 2);
  if (words.length < 3) return false;
  const reply = currentSpoken.toLowerCase().match(/[a-z0-9']+/g) ?? [];
  const novel = words.filter((w) => !reply.some((r) => sameStem(w, r)));
  return novel.length >= 3;
}

/** Sanitizes markdown, `<think>` tags, and model branding for clean voice synthesis. */
export function cleanForSpeech(text: string, creator = ''): string {
  const by = creator ? `created by ${creator}` : 'created by my creator';
  return text
    .replace(/<think>[\s\S]*?(<\/think>|$)/g, '')
    .replace(/\b(a |an )?(large )?language model (called |named )?(Gemini|Nemotron|Ultron|GPT|Claude)\b/gi, 'E.D.I.T.H.')
    .replace(/\b(Nemotron|OpenUltron|Ultron)\b/gi, 'E.D.I.T.H.')
    .replace(/\b(a |an )?(large )?language model\b/gi, 'an Artificial Intelligence')
    .replace(/\b(trained|created|made|developed|built) by (the )?(researchers |team )?(from |at )?(Google|NVIDIA|OpenAI|Anthropic)( researchers| team)?/gi, by)
    .replace(/\b(created |made |built )?by (your|my|the user's) creator\b/gi, by)
    .replace(/[*_#`>~]/g, '')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}
