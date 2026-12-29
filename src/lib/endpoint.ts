/**
 * Derived from Freefall (https://github.com/walidboulanouar/freefall), MIT License.
 * Copyright (c) Walid Boulanouar. Adapted for E.D.I.T.H. voice endpointing.
 *
 * Semantic end-of-utterance helper: detects obviously incomplete spoken commands
 * so the voice loop waits briefly instead of firing mid-sentence.
 */

const TRAILING_INCOMPLETE_TOKENS = new Set([
  // English connectors & prepositions
  'and', 'or', 'but', 'so', 'then', 'because', 'if', 'when', 'while', 'to', 'for',
  'with', 'without', 'from', 'into', 'onto', 'at', 'in', 'on', 'of', 'by', 'about',
  'the', 'a', 'an', 'my', 'your', 'this', 'that', 'these', 'those', 'click', 'type',
  'open', 'press', 'search', 'find', 'select', 'drag', 'move', 'focus', 'set',
  'scroll', 'switch', 'close',
  // Hindi / Hinglish connectors
  'aur', 'ya', 'lekin', 'phir', 'fir', 'mein', 'me', 'par', 'pe', 'ko', 'ka', 'ki',
  'ke', 'se', 'kholo', 'karo', 'likho', 'dabao', 'اور', 'और', 'या', 'फिर', 'में',
  'पर', 'को', 'का', 'की', 'के', 'से',
  // French connectors (parity with Freefall)
  'et', 'ou', 'mais', 'donc', 'puis', 'pour', 'avec', 'sans', 'dans', 'sur', 'de',
  'du', 'la', 'le', 'les', 'un', 'une',
]);

export function isTranscriptIncomplete(rawText: string): boolean {
  const clean = String(rawText || '').trim();
  if (!clean) return true;

  // Explicit trailing pause punctuation signals the speaker isn't finished.
  if (/[,:;—–\-…]$|\.\.\.$/.test(clean)) return true;

  // Unclosed quote or parenthesis.
  const doubleQuotes = (clean.match(/"/g) || []).length;
  if (doubleQuotes % 2 === 1) return true;
  const openParens = (clean.match(/\(/g) || []).length;
  const closeParens = (clean.match(/\)/g) || []).length;
  if (openParens > closeParens) return true;

  // Terminal sentence punctuation is a strong completion cue.
  if (/[.!?।]$/.test(clean)) return false;

  const words = clean
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/^[^a-z0-9\u0900-\u097f]+|[^a-z0-9\u0900-\u097f]+$/g, ''))
    .filter(Boolean);
  if (words.length === 0) return true;

  const last = words[words.length - 1];
  return TRAILING_INCOMPLETE_TOKENS.has(last);
}
