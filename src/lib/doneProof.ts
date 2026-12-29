/**
 * Derived from Freefall (https://github.com/walidboulanouar/freefall), MIT License.
 * Copyright (c) Walid Boulanouar. Adapted for E.D.I.T.H. pinpoint completion verification.
 *
 * Pure completion-proof engine catching premature `done` claims across:
 * - WhatsApp / Slack / Discord / Email messaging (unsent text, wrong contact header, sent evidence)
 * - Browser navigation (address typed without Enter)
 * - System Settings toggles (ON/OFF opposite of goal)
 * - Media playback (pause/play button opposite of goal)
 * - Copy/paste & Calculator arithmetic mismatches
 * - Plus all state guards (timer mismatch, Reminders 0, Calendar popover, glued text, reply in Subject)
 */

import { evaluateDoneStateGuard, type DetectedElement, type ScreenObservation } from './computerUse';

export interface DoneProofAction {
  action?: string;
  targetLabel?: string;
  rawCommand?: string;
  text?: string;
  key?: string;
  keys?: string[];
}

export interface DoneProofResult {
  allowed: boolean;
  code?: string;
  reason: string;
}

const SEND_TASK_RE = /\b(send|reply|respond|message|msg|text|dm|whatsapp|email|mail|post|tweet|comment|chat|search|find|look up)\b/i;
const DRAFT_ONLY_RE = /\b(draft|compose|write a draft|prepare a message|don't send|do not send|without sending)\b/i;
const GOTO_TASK_RE = /\b(?:go\s+to|visit|navigate\s+to|open)\b.*?(?:https?:\/\/|\b[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:\/|\b))/i;
const TURN_ON_RE = /\b(turn on|enable|switch on|activate|check|tick)\b/i;
const TURN_OFF_RE = /\b(turn off|disable|switch off|deactivate|uncheck|untick)\b/i;
const PAUSE_TASK_RE = /\b(pause|stop playing|mute)\b/i;
const PLAY_TASK_RE = /\b(play|resume|unmute)\b/i;
const COPY_PASTE_RE = /\bcopy\b.*\bpaste\b/i;
const MSG_TARGET_RE = /\b(?:message|msg|text|dm|chat\s+with)\s+([a-z][a-z0-9._'-]{1,28})(?:\s+(?:on|via|in|saying|that|with|hi|hello|hey|msg|message)\b|$)/gi;
const MSG_STOP_NAMES = new Set(['him', 'her', 'them', 'someone', 'anyone', 'app', 'box', 'bar', 'on', 'in', 'to', 'and', 'via', 'from', 'using', 'the', 'my', 'please', 'whatsapp', 'discord', 'slack', 'telegram', 'teams', 'messages']);
const ADDRESS_HINTS = ['address', 'url', 'search or enter', 'omnibox', 'location'];
const MATH_OP_RE = /(-?\d+(?:\.\d+)?)\s*([+\-*/x×÷])\s*(-?\d+(?:\.\d+)?)/;

function elName(el: DetectedElement): string {
  return String(el.label || el.name || '').trim();
}

function elRole(el: DetectedElement): string {
  return String(el.role || '').trim().toLowerCase();
}

function isSendKey(key?: string): boolean {
  const k = String(key || '').trim().toLowerCase();
  return k === 'enter' || k === 'return';
}

function checkWrongChatRecipient(task: string, obs: ScreenObservation): DoneProofResult | null {
  if (!/\b(whatsapp|discord|slack|telegram|teams|messages|dm|msg|message)\b/i.test(task)) return null;
  let recipientRaw = '';
  MSG_TARGET_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MSG_TARGET_RE.exec(task)) !== null) {
    const candidate = m[1].trim();
    if (candidate.length >= 2 && !MSG_STOP_NAMES.has(candidate.toLowerCase())) {
      recipientRaw = candidate;
      break;
    }
  }
  if (!recipientRaw) return null;
  const target = recipientRaw.toLowerCase();

  const isChatApp = /\b(whatsapp|discord|slack|telegram|teams|messages)\b/i.test(
    `${obs.activeApp?.appName || ''} ${obs.title || obs.activeApp?.windowTitle || ''}`,
  );
  if (!isChatApp) return null;

  const headerBlob = [
    obs.title || obs.activeApp?.windowTitle || '',
    ...obs.elements
      .filter((e) => e.box.y <= 180 && e.box.x >= 180)
      .map((e) => `${e.label || ''} ${e.name || ''}`),
  ]
    .join(' ')
    .toLowerCase();

  if (headerBlob.trim() && !headerBlob.includes(target)) {
    return {
      allowed: false,
      code: 'off_target_window',
      reason: `Active chat header does not appear to match recipient "${recipientRaw}" yet — open the right chat before sending.`,
    };
  }
  return null;
}

function checkUnsentText(
  task: string,
  actions: ReadonlyArray<DoneProofAction>,
  elements: ReadonlyArray<DetectedElement>,
): DoneProofResult | null {
  if (!SEND_TASK_RE.test(task) || DRAFT_ONLY_RE.test(task)) return null;

  let lastTypeIdx = -1;
  for (let i = actions.length - 1; i >= 0; i--) {
    const k = String(actions[i].action || '').toLowerCase();
    if ((k === 'type' || k === 'type_text' || k === 'type_element') && String(actions[i].text || '').trim()) {
      lastTypeIdx = i;
      break;
    }
  }
  if (lastTypeIdx === -1) return null;

  const typedText = String(actions[lastTypeIdx].text || '').trim();
  if (typedText.includes('\n') || typedText.includes('\r')) return null;

  for (let i = lastTypeIdx + 1; i < actions.length; i++) {
    const a = actions[i];
    const k = String(a.action || '').toLowerCase();
    if (k === 'click' || k === 'click_element' || k === 'double_click') return null;
    if (k === 'press_key' && isSendKey(a.key)) return null;
    if (k === 'hotkey' && (a.keys || []).some((tok) => isSendKey(tok))) return null;
  }

  const needle = typedText.toLowerCase();
  const stuck = elements.find(
    (e) =>
      ['edit', 'textbox', 'searchbox', 'combobox'].includes(elRole(e)) &&
      String(e.value || '').toLowerCase().includes(needle),
  );
  if (stuck) {
    return {
      allowed: false,
      code: 'unsent_text',
      reason: `The text typed into "${elName(stuck) || 'message box'}" is still in the box: it was not sent yet.`,
    };
  }
  return null;
}

function checkAddressNotSubmitted(
  task: string,
  actions: ReadonlyArray<DoneProofAction>,
): DoneProofResult | null {
  if (!GOTO_TASK_RE.test(task)) return null;

  let lastTypeIdx = -1;
  for (let i = actions.length - 1; i >= 0; i--) {
    const k = String(actions[i].action || '').toLowerCase();
    if ((k === 'type' || k === 'type_text' || k === 'type_element') && String(actions[i].text || '').trim()) {
      lastTypeIdx = i;
      break;
    }
  }
  if (lastTypeIdx === -1) return null;

  const typed = actions[lastTypeIdx];
  if (String(typed.text || '').includes('\n')) return null;

  let isAddr = ADDRESS_HINTS.some((h) => String(typed.targetLabel || '').toLowerCase().includes(h));
  if (!isAddr && lastTypeIdx > 0) {
    const prev = actions[lastTypeIdx - 1];
    const prevKeys = new Set((prev.keys || []).map((k) => String(k).toLowerCase()));
    const prevKey = String(prev.key || '').toLowerCase();
    if (
      (prevKeys.has('l') && (prevKeys.has('control') || prevKeys.has('ctrl'))) ||
      (prevKeys.has('d') && prevKeys.has('alt')) ||
      prevKey === 'f6'
    ) {
      isAddr = true;
    }
  }
  if (!isAddr) return null;

  for (let i = lastTypeIdx + 1; i < actions.length; i++) {
    const a = actions[i];
    const k = String(a.action || '').toLowerCase();
    if (k === 'open_url' || k === 'click' || k === 'click_element' || (k === 'press_key' && isSendKey(a.key))) {
      return null;
    }
  }
  return {
    allowed: false,
    code: 'address_not_submitted',
    reason: 'The address was typed but Enter was never pressed — the page has not been loaded.',
  };
}

function checkToggleAgainstGoal(
  task: string,
  elements: ReadonlyArray<DetectedElement>,
): DoneProofResult | null {
  const wantOn = TURN_ON_RE.test(task) && !TURN_OFF_RE.test(task);
  const wantOff = TURN_OFF_RE.test(task) && !TURN_ON_RE.test(task);
  if (!wantOn && !wantOff) return null;

  const stop = new Set(['turn', 'switch', 'enable', 'disable', 'open', 'settings', 'setting', 'please', 'the', 'and']);
  const words = (task.toLowerCase().match(/[a-z0-9]{3,}/g) || []).filter((w) => !stop.has(w));
  if (!words.length) return null;

  for (const el of elements) {
    if (!['switch', 'toggle', 'togglebutton', 'checkbox'].includes(elRole(el))) continue;
    const nm = elName(el).toLowerCase();
    if (!words.some((w) => nm.includes(w))) continue;
    const v = String(el.value || '').toLowerCase();
    const isOn = ['on', 'true', '1', 'checked', 'enabled'].includes(v);
    const isOff = ['off', 'false', '0', 'unchecked', 'disabled'].includes(v);
    if (wantOn && isOff) {
      return {
        allowed: false,
        code: 'toggle_against_goal',
        reason: `"${elName(el)}" is still OFF even though you asked to turn it ON.`,
      };
    }
    if (wantOff && isOn) {
      return {
        allowed: false,
        code: 'toggle_against_goal',
        reason: `"${elName(el)}" is still ON even though you asked to turn it OFF.`,
      };
    }
  }
  return null;
}

function checkMediaAgainstGoal(
  task: string,
  elements: ReadonlyArray<DetectedElement>,
): DoneProofResult | null {
  const wantPause = PAUSE_TASK_RE.test(task);
  const wantPlay = PLAY_TASK_RE.test(task);
  if (wantPause === wantPlay) return null;
  const btns = elements
    .filter((e) => elRole(e) === 'button' || elRole(e) === 'togglebutton')
    .map((e) => elName(e).toLowerCase());
  if (wantPause && btns.some((n) => n === 'pause' || n === 'pause playback')) {
    return {
      allowed: false,
      code: 'media_against_goal',
      reason: 'Media still shows a "Pause" button, meaning playback is still running.',
    };
  }
  if (wantPlay && btns.some((n) => n === 'play' || n === 'play playback') && !btns.some((n) => n.includes('pause'))) {
    return {
      allowed: false,
      code: 'media_against_goal',
      reason: 'Media still shows a "Play" button, meaning playback has not started.',
    };
  }
  return null;
}

function checkCopyNotPasted(
  task: string,
  actions: ReadonlyArray<DoneProofAction>,
): DoneProofResult | null {
  if (!COPY_PASTE_RE.test(task)) return null;
  let sawCopy = false;
  let sawPaste = false;
  for (const a of actions) {
    if (String(a.action || '').toLowerCase() !== 'hotkey') continue;
    const keys = new Set((a.keys || []).map((k) => String(k).toLowerCase()));
    if (keys.has('c') && (keys.has('control') || keys.has('ctrl'))) sawCopy = true;
    else if (sawCopy && keys.has('v') && (keys.has('control') || keys.has('ctrl'))) sawPaste = true;
  }
  if (sawCopy && !sawPaste) {
    return {
      allowed: false,
      code: 'copy_not_pasted',
      reason: 'Text was copied but never pasted.',
    };
  }
  return null;
}

function checkArithmeticMismatch(
  task: string,
  activeApp: string,
  elements: ReadonlyArray<DetectedElement>,
): DoneProofResult | null {
  if (!/calc/i.test(activeApp)) return null;
  const m = MATH_OP_RE.exec(task.replace(/,/g, ''));
  if (!m) return null;
  const a = Number(m[1]);
  const op = m[2];
  const b = Number(m[3]);
  let expected: number;
  if (op === '+') expected = a + b;
  else if (op === '-') expected = a - b;
  else if (op === '*' || op === 'x' || op === '×') expected = a * b;
  else if (op === '/' || op === '÷') {
    if (b === 0) return null;
    expected = a / b;
  } else {
    return null;
  }
  for (const el of elements) {
    const raw = String(el.value || el.name || '').replace(/[^0-9.-]/g, '');
    if (!raw || raw === '-' || raw === '.') continue;
    const num = Number(raw);
    if (Number.isFinite(num) && Math.abs(num - expected) <= 1e-4) return null;
  }
  const expStr = Number.isInteger(expected) ? String(expected) : expected.toPrecision(4);
  return {
    allowed: false,
    code: 'arithmetic_mismatch',
    reason: `Calculator display does not show the expected result (${expStr}) yet.`,
  };
}

export function runDoneProofs(opts: {
  task: string;
  observation?: ScreenObservation | null;
  recentActions?: ReadonlyArray<DoneProofAction>;
}): DoneProofResult {
  const base = evaluateDoneStateGuard({
    task: opts.task,
    observation: opts.observation,
    recentActions: opts.recentActions,
  });
  if (!base.allowed) return base;

  const obs = opts.observation;
  if (!obs) return { allowed: true, reason: 'No observation available.' };

  const actions = opts.recentActions || [];
  const elements = obs.elements || [];

  return (
    checkWrongChatRecipient(opts.task, obs) ||
    checkUnsentText(opts.task, actions, elements) ||
    checkAddressNotSubmitted(opts.task, actions) ||
    checkToggleAgainstGoal(opts.task, elements) ||
    checkMediaAgainstGoal(opts.task, elements) ||
    checkCopyNotPasted(opts.task, actions) ||
    checkArithmeticMismatch(opts.task, obs.activeApp?.appName || '', elements) || {
      allowed: true,
      reason: 'All completion proofs passed.',
    }
  );
}
