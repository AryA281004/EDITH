/**
 * TypeScript mirror of Freefall's core brain, tips, and safety helpers so the
 * Express orchestrator enforces the same guarantees as the Python Win32 agent.
 *
 * Derived from Freefall (https://github.com/walidboulanouar/freefall), MIT License.
 */

export interface FreefallElementLike {
  id?: number | string;
  role?: string;
  controlType?: string;
  label?: string;
  title?: string;
  name?: string;
  value?: string;
  enabled?: boolean;
  isPassword?: boolean;
}

const CHECK_RE =
  /\b(?:i(?:'ll| will)\s+(?:check|verify|confirm|look|see|make sure)|let me\s+(?:check|verify|confirm|look|see)|checking\s+(?:the|if|whether|to see))\b/i;
const BY_ACTION_RE =
  /\b(?:by\s+(?:clicking|pressing|typing|opening|scrolling)|now\s+clicking|clicking|pressing)\b/i;
const NOT_YET_RE =
  /\b(?:not\s+(?:yet|done|finished|complete|sent|saved|opened)|still\s+(?:need(?:s)?\s+to|loading|waiting|working|open(?:ing)?)|next\s+i(?:'ll| will)\s+\w+|haven't\s+(?:sent|saved|clicked|typed|opened|finished|completed))\b/i;

export function pendingStepFromWords(latestProse: string): string | null {
  const sentences = (latestProse || '')
    .split(/[.!?\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of sentences) {
    const m = s.match(CHECK_RE);
    if (m && m.index !== undefined && !BY_ACTION_RE.test(s.slice(m.index))) {
      return "the planner's last words say it will check the result first";
    }
    if (NOT_YET_RE.test(s)) {
      return "the planner's last words say a part is not done yet";
    }
  }
  return null;
}

const RESULTS_ONLY_RE =
  /\b(?:search\s+)?results?\s+(?:are\s+|is\s+)?(?:now\s+)?(?:showing|shown|listed|displayed|visible|appear)|\bshowing\s+(?:the\s+)?(?:search\s+)?results\b|\b(?:list|page)\s+of\s+(?:search\s+)?results\b/i;
const ONE_THING_RE =
  /^\s*(?:please\s+)?(?:find|show(?:\s+me)?|open|locate|look\s+up|go\s+to|pull\s+up)\b/i;
const SEARCH_TASK_RE = /\b(?:search|searches|searching|results|list|all)\b/i;

export function checkResultsOnlyDone(task: string, summary: string): string | null {
  if (!task || !summary) return null;
  if (!ONE_THING_RE.test(task) || SEARCH_TASK_RE.test(task)) return null;
  if (!RESULTS_ONLY_RE.test(summary)) return null;
  return 'your summary says only the search results are showing — open the matching item first';
}

const SUBJECT_PREFIX_RE = /^\s*(?:re|fwd?|aw|wg|tr|sv|vs|rv|antw)\s*:/i;
const TASK_SUBJECT_RE = /\bsubject\b|\bbetreff\b|\bobjet\b|\basunto\b|\boggetto\b/i;
const TEXT_ROLES = new Set(['axtextfield', 'textfield', 'axtextarea', 'textarea', 'edit']);

export function isKeptMailSubject(el: FreefallElementLike | null | undefined, task: string): boolean {
  if (!el) return false;
  const role = String(el.role || el.controlType || '').toLowerCase();
  if (!TEXT_ROLES.has(role)) return false;
  const label = String(el.label || el.title || el.name || '').trim().toLowerCase().replace(/:$/, '');
  const isSubject =
    label === 'subject' ||
    el.id === 'Mail.subjectField' ||
    el.title === 'Mail.subjectField' ||
    el.label === 'Mail.subjectField';
  if (!isSubject) return false;
  if (TASK_SUBJECT_RE.test(task || '')) return false;
  return typeof el.value === 'string' && SUBJECT_PREFIX_RE.test(el.value);
}

const SYSTEM_HARD_BLOCK: Array<[string, RegExp]> = [
  ['windows_system32', /\\windows\\system32\b|\\windows\\syswow64\b/i],
  ['registry_hive', /\b(?:hklm|hkey_local_machine|regedit|reg\s+delete)\b/i],
  ['defender_disable', /\b(?:windows\s+defender|tamper\s+protection|real-time\s+protection)\b/i],
  ['uac_settings', /\b(?:user\s+account\s+control|never\s+notify)\b/i],
  ['hosts_file', /\\drivers\\etc\\hosts\b/i],
  ['password_store', /\b(?:credential\s+manager|bitwarden|1password|keepass|keychain|seed\s+phrase|recovery\s+phrase)\b/i],
];

const SYSTEM_APPROVAL: Array<[string, RegExp]> = [
  ['empty_recycle_bin', /\b(?:empty\s+recycle\s+bin|permanently\s+delete)\b/i],
  ['uninstall_app', /\b(?:uninstall|remove\s+program)\b/i],
  ['shutdown_reboot', /\b(?:shut\s*down|restart\s+(?:pc|computer|windows)|reboot|factory\s+reset)\b/i],
  ['startup_folder', /\b(?:shell:startup|startup\s+apps?|scheduled\s+task)\b/i],
  ['format_disk', /\b(?:format\s+[a-z]:|diskpart|clean\s+disk)\b/i],
];

export function classifySystemItem(
  text: string,
): { level: 'block' | 'approve'; code: string } | null {
  if (!text) return null;
  for (const [code, rx] of SYSTEM_HARD_BLOCK) {
    if (rx.test(text)) return { level: 'block', code };
  }
  for (const [code, rx] of SYSTEM_APPROVAL) {
    if (rx.test(text)) return { level: 'approve', code };
  }
  return null;
}

const REDACT_RULES: Array<[RegExp, string]> = [
  [/\bAIza[0-9A-Za-z_\-]{25,}\b/g, '[REDACTED_GOOGLE_KEY]'],
  [/\bsk-(?:proj-|ant-)?[0-9A-Za-z_\-]{20,}\b/g, '[REDACTED_API_KEY]'],
  [/\bgh[pousr]_[0-9A-Za-z]{20,}\b/g, '[REDACTED_GITHUB_TOKEN]'],
  [/\bxox[baprs]-[0-9A-Za-z\-]{10,}\b/g, '[REDACTED_SLACK_TOKEN]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED_AWS_KEY]'],
  [/\beyJ[0-9A-Za-z_\-]+\.[0-9A-Za-z_\-]+\.[0-9A-Za-z_\-]+\b/g, '[REDACTED_JWT]'],
  [/(\b(?:api[_-]?key|access[_-]?key|secret[_-]?key|key|password|passwd|secret|token|pin)\s*[:=]\s*["']?)([^\s"',;]{1,})/gi, '$1[REDACTED]'],
  [/\b(?:\d{4}[\s\-]?){3}\d{4}\b/g, '[REDACTED_CARD]'],
];

export function redactFreefallSecrets(text: string): string {
  if (!text) return text;
  let out = text;
  for (const [rx, repl] of REDACT_RULES) {
    out = out.replace(rx, repl);
  }
  return out;
}

const CONFIRM_ASK_RE =
  /\b(?:please\s+confirm|can\s+you\s+confirm|could\s+you\s+confirm|confirm\s+(?:that|before|you|if|whether)|do\s+you\s+want\s+me\s+to|would\s+you\s+like\s+me\s+to|should\s+i|shall\s+i|are\s+you\s+sure|(?:is\s+it\s+)?ok(?:ay)?\s+(?:if\s+i|to)|may\s+i)\b/i;
const USER_ASK_RE = /\b(?:please|let\s+me\s+know|tell\s+me|could\s+you|can\s+you|would\s+you|i\s+need\s+you\s+to)\b/i;
const REFUSAL_RE = /\b(?:can['’]?t|cannot|can\s+not|won['’]?t|unable|not\s+able|not\s+allowed|blocked|denied|refus\w*|need\s+your|your\s+password|your\s+code|your\s+permission)\b/i;

export function isNarrationOnlyTurn(said: string[], questionTask = false): boolean {
  if (questionTask || !said.length) return false;
  return !said.some(
    (s) =>
      s.includes('?') ||
      s.includes('¿') ||
      s.includes('？') ||
      CONFIRM_ASK_RE.test(s) ||
      USER_ASK_RE.test(s) ||
      REFUSAL_RE.test(s),
  );
}

const STOP_WORDS = new Set(['a', 'an', 'the', 'to', 'of', 'in', 'on', 'for', 'and', 'or', 'my', 'this', 'that', 'it', 'is', 'be']);
const PRESSABLE_ROLES = new Set([
  'axbutton', 'axcheckbox', 'axradiobutton', 'axmenuitem', 'axmenubutton', 'axpopupbutton',
  'axlink', 'axtab', 'axcell', 'axrow', 'button', 'link', 'tab', 'menuitem', 'cell', 'row',
  'checkbox', 'radio', 'listitem',
]);

export function guessFirstPress(task: string, elements: FreefallElementLike[]): number | null {
  const words = (s: string) =>
    new Set((s.toLowerCase().match(/\w+/g) || []).filter((w) => !STOP_WORDS.has(w)));
  const taskWords = words(task || '');
  if (!taskWords.size) return null;

  let bestScore = 0;
  let bestId: number | null = null;
  let tied = false;

  for (const el of elements.slice(0, 24)) {
    const role = String(el.role || el.controlType || '').toLowerCase();
    if (!PRESSABLE_ROLES.has(role) || el.enabled === false) continue;
    const label = String(el.label || el.title || el.name || '').trim();
    if (!label) continue;
    const elWords = words(label);
    let score = 0;
    for (const w of taskWords) if (elWords.has(w)) score++;
    if (score > bestScore) {
      bestScore = score;
      const numericId = typeof el.id === 'number' ? el.id : parseInt(String(el.id || ''), 10);
      bestId = Number.isFinite(numericId) ? numericId : null;
      tied = false;
    } else if (score > 0 && score === bestScore) {
      tied = true;
    }
  }
  return bestScore > 0 && !tied ? bestId : null;
}

const MSG_APPS = ['whatsapp', 'telegram', 'discord', 'slack', 'teams', 'messages'];
const MSG_VERB_RE =
  /\b(?:message|msg|text|dm|whatsapp|chat\s+with|send\s+(?:a\s+)?(?:message|text|msg)\s+to)\s+(?:to\s+)?([A-Za-z][A-Za-z0-9'\-]{1,30})/gi;
const MSG_STOP = new Set([
  'and', 'on', 'via', 'from', 'using', 'the', 'my', 'please', 'to', 'a', 'an',
  'whatsapp', 'telegram', 'slack', 'discord', 'teams', 'saying', 'that',
]);

export function whatsappMessagingTip(
  task: string,
  appName: string,
  windowTitle: string,
  elements: FreefallElementLike[],
): string | null {
  const hay = `${appName} ${windowTitle}`.toLowerCase();
  if (!MSG_APPS.some((a) => hay.includes(a))) return null;

  let recipient: string | null = null;
  for (const m of (task || '').matchAll(MSG_VERB_RE)) {
    const candidate = (m[1] || '').trim();
    if (candidate && !MSG_STOP.has(candidate.toLowerCase())) {
      recipient = candidate;
      break;
    }
  }

  const hasDraft = elements.some((el) => {
    const role = String(el.role || el.controlType || '').toLowerCase();
    const label = String(el.label || el.title || el.name || '').toLowerCase();
    const val = String(el.value || '').trim();
    return (
      Boolean(val) &&
      TEXT_ROLES.has(role) &&
      (label.includes('type a message') ||
        label.includes('message') ||
        label.includes('compose') ||
        label.includes('reply'))
    );
  });

  if (hasDraft) {
    const who = recipient ? ` for "${recipient}"` : '';
    return `Messaging: the compose box still holds unsent text${who}. Confirm the chat header matches before requesting Approval Bell to press Send.`;
  }
  if (recipient && !windowTitle.toLowerCase().includes(recipient.toLowerCase())) {
    return `Messaging: recipient "${recipient}" is not confirmed in the chat header yet. Search for "${recipient}", click the matching contact row, and re-observe before typing.`;
  }
  return null;
}
