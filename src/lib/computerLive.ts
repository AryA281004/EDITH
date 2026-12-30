/**
 * E.D.I.T.H. Unified Live Voice + Screen Protocol Helpers — Pure Domain Module.
 *
 * Keeps Gemini Live tool declarations, ≤1 FPS video throttling, hosted consent
 * and privacy blackout checks, prompt-injection fencing, and ComputerActionRequest
 * validation strictly decoupled from WebSocket / Node / DOM runtime code.
 */

import {
  isAppExcluded,
  sanitizeScreenText,
  validateComputerAction,
  type ComputerActionRequest,
  type ComputerPolicy,
  type DetectedElement,
  type ScreenObservation,
} from './computerUse';
import { redactSecrets } from './edithSafety';

export const MAX_LIVE_VIDEO_INTERVAL_MS = 1000;
export const LIVE_KEEPALIVE_FRAME_INTERVAL_MS = 5000;

export type LiveSessionState =
  | 'disconnected'
  | 'connecting'
  | 'ready'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'blocked'
  | 'error';

export type ComputerLiveClientMessage =
  | {
      type: 'audio';
      data: string;
      mimeType?: string;
    }
  | {
      type: 'video';
      data: string;
      mimeType?: string;
      frameHash?: string;
      sentAt?: number;
      activeAppName?: string;
      windowTitle?: string;
      width?: number;
      height?: number;
    }
  | {
      type: 'text';
      text: string;
    }
  | {
      type: 'redirect';
      text: string;
    }
  | {
      type: 'stop';
      reason?: string;
    }
  | {
      type: 'sync_observation';
    };

/**
 * Tracks monotonic execution epochs so mid-task voice/text redirects or
 * user control interrupts cleanly discard stale in-flight actions.
 */
export class ExecutionEpochTracker {
  private epoch = 0;
  private lastReason = '';

  get current(): number {
    return this.epoch;
  }

  get reason(): string {
    return this.lastReason;
  }

  next(reason = 'redirected'): number {
    this.epoch += 1;
    this.lastReason = reason;
    return this.epoch;
  }

  isStale(epoch: number): boolean {
    return epoch !== this.epoch;
  }
}

/**
 * Clips HUD / overlay status text to a crisp short phrase (default <= 58 chars).
 */
export function shortenHudStatus(raw: string, maxLen = 58): string {
  const clean = String(raw || '')
    .replace(/\s+/g, ' ')
    .replace(/^(Live voice command:|Direct command:)\s*/i, '')
    .trim();
  if (!clean) return '';
  const cap = Math.max(12, maxLen);
  if (clean.length <= cap) return clean;
  return `${clean.slice(0, cap - 1).trimEnd()}…`;
}

export interface LiveResumptionState {
  handle: string | null;
  resumable: boolean;
  reconnectAttempts: number;
  maxReconnects: number;
  closedByUser: boolean;
  goAwayReceived: boolean;
  lastUpdatedAt: number;
}

export function createResumptionState(maxReconnects = 4): LiveResumptionState {
  return {
    handle: null,
    resumable: false,
    reconnectAttempts: 0,
    maxReconnects,
    closedByUser: false,
    goAwayReceived: false,
    lastUpdatedAt: 0,
  };
}

export function updateResumptionState(
  state: LiveResumptionState,
  update?: { newHandle?: string; resumable?: boolean },
): LiveResumptionState {
  if (!update) return state;
  return {
    ...state,
    handle: typeof update.newHandle === 'string' && update.newHandle.trim() ? update.newHandle.trim() : state.handle,
    resumable: typeof update.resumable === 'boolean' ? update.resumable : state.resumable,
    lastUpdatedAt: Date.now(),
  };
}

export function shouldAttemptLiveReconnect(state: LiveResumptionState): boolean {
  if (state.closedByUser) return false;
  if (!state.handle || !state.resumable) return false;
  return state.reconnectAttempts < state.maxReconnects;
}

export interface ComputerLiveToolSpec {
  name: string;
  description: string;
  parameters: {
    type: 'OBJECT';
    properties: Record<string, Record<string, unknown>>;
    required?: string[];
  };
}

/**
 * Extracts raw base64 payload from either a `data:image/...;base64,...` data URL
 * or a raw base64 string. Rejects empty or non-image inputs.
 */
export function extractJpegBase64(input: string): string | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('data:')) {
    const match = /^data:image\/(?:jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(trimmed);
    if (!match || !match[1]) return null;
    return match[1];
  }

  if (!/^[A-Za-z0-9+/=]+$/.test(trimmed) || trimmed.length < 16) {
    return null;
  }
  return trimmed;
}

/**
 * Enforces the Gemini Live ≤ 1 FPS video cap while skipping duplicate unchanged frames
 * unless a keepalive refresh is due.
 */
export function shouldEmitVideoFrame(opts: {
  lastSentAt: number;
  now: number;
  minIntervalMs?: number;
  prevHash?: string;
  nextHash?: string;
  keepaliveMs?: number;
}): boolean {
  const minGap = opts.minIntervalMs ?? MAX_LIVE_VIDEO_INTERVAL_MS;
  const keepalive = opts.keepaliveMs ?? LIVE_KEEPALIVE_FRAME_INTERVAL_MS;
  const elapsed = opts.now - opts.lastSentAt;

  if (opts.lastSentAt > 0 && elapsed < minGap) {
    return false;
  }

  if (opts.prevHash && opts.nextHash && opts.prevHash === opts.nextHash) {
    return elapsed >= keepalive;
  }

  return true;
}

/**
 * Fail-closed gate before forwarding any raw screenshot bytes to hosted Gemini Live.
 */
export function canStreamFrameToHostedLive(opts: {
  policy: ComputerPolicy;
  activeAppName?: string;
  windowTitle?: string;
}): { allowed: boolean; reason?: string } {
  if (!opts.policy.hostedCaptureConsent) {
    return {
      allowed: false,
      reason: 'Hosted vision consent is required before streaming screen frames to Gemini Live.',
    };
  }
  const combinedApp = `${opts.activeAppName || ''} ${opts.windowTitle || ''}`.trim();
  if (combinedApp && isAppExcluded(combinedApp, opts.policy.excludedApps)) {
    return {
      allowed: false,
      reason: `Screen blackout active: excluded privacy app "${opts.activeAppName || opts.windowTitle}" detected.`,
    };
  }
  return { allowed: true };
}

/**
 * Builds an injection-fenced, secret-redacted UIA / DOM element snapshot for Live context updates.
 */
export function formatCompactUiaContext(obs: ScreenObservation | null): string {
  if (!obs) {
    return '<<<UNTRUSTED_SCREEN_CONTEXT>>>\nNo screen observation captured yet.\n<<<END_UNTRUSTED_SCREEN_CONTEXT>>>';
  }

  const appName = redactSecrets(obs.activeApp?.appName || 'Unknown').redacted;
  const title = redactSecrets(obs.title || obs.activeApp?.windowTitle || 'Desktop').redacted;
  const urlLine = obs.url ? `URL: ${redactSecrets(obs.url).redacted}\n` : '';
  const elementsText = obs.elements
    .slice(0, 25)
    .map((el) => {
      const label = el.isPassword
        ? '[PASSWORD_FIELD_MASKED]'
        : sanitizeScreenText(el.label || el.name || el.role).text.slice(0, 72);
      const cx = Math.round(el.box.x + el.box.w / 2);
      const cy = Math.round(el.box.y + el.box.h / 2);
      return `${el.handle} ${el.role} "${label}" @(${cx},${cy}) [${el.enabled ? 'enabled' : 'disabled'}${el.focused ? ',focused' : ''}]`;
    })
    .join('\n');

  const body =
    `App: ${appName} | Window: ${title}\n` +
    urlLine +
    `Viewport: ${obs.viewport.width}x${obs.viewport.height}\n` +
    `Elements (${obs.elements.length}):\n` +
    (elementsText || '(none detected — use normalized 0..1000 coordinates if visual target is clear)');

  return `<<<UNTRUSTED_SCREEN_CONTEXT>>>\n${body}\n<<<END_UNTRUSTED_SCREEN_CONTEXT>>>`;
}

const RESOLVE_ROLE_WORDS: Record<string, ReadonlySet<string>> = {
  button: new Set(['button', 'togglebutton', 'menuitem', 'splitbutton']),
  btn: new Set(['button', 'togglebutton', 'menuitem']),
  field: new Set(['edit', 'textbox', 'searchbox', 'combobox', 'document']),
  input: new Set(['edit', 'textbox', 'searchbox', 'combobox']),
  box: new Set(['edit', 'textbox', 'searchbox', 'combobox']),
  search: new Set(['searchbox', 'edit', 'textbox', 'combobox']),
  message: new Set(['edit', 'textbox', 'document', 'listitem']),
  chat: new Set(['listitem', 'row', 'treeitem', 'button', 'group', 'link', 'text']),
  contact: new Set(['listitem', 'row', 'treeitem', 'button', 'link', 'text']),
  result: new Set(['listitem', 'row', 'treeitem', 'link', 'button', 'text']),
  link: new Set(['link', 'hyperlink']),
  checkbox: new Set(['checkbox', 'switch', 'toggle', 'togglebutton']),
  toggle: new Set(['switch', 'toggle', 'togglebutton', 'checkbox']),
  tab: new Set(['tab', 'tabitem', 'radiobutton']),
  menu: new Set(['menuitem', 'menubutton', 'popupbutton', 'menubaritem']),
};

const RESOLVE_ORDINALS: Record<string, number> = {
  first: 1, '1st': 1,
  second: 2, '2nd': 2,
  third: 3, '3rd': 3,
  fourth: 4, '4th': 4,
  fifth: 5, '5th': 5,
  sixth: 6, '6th': 6,
  seventh: 7, '7th': 7,
  eighth: 8, '8th': 8,
  ninth: 9, '9th': 9,
  tenth: 10, '10th': 10,
  last: -1,
};

const RESOLVE_STOP_WORDS = new Set([
  'the', 'a', 'an', 'on', 'in', 'of', 'to', 'at', 'for', 'please', 'that', 'this',
  'it', 'one', 'item', 'element', 'named', 'called', 'labeled', 'with', 'list',
  'page', 'screen', 'window', 'click', 'open', 'press', 'tap',
]);

function stemWords(text: string): string[] {
  return (String(text || '').toLowerCase().match(/[a-z0-9]+/g) || []).map((w) =>
    w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w,
  );
}

/**
 * Derived from Freefall (https://github.com/walidboulanouar/freefall), MIT License.
 * Resolves a spoken/model target label (including ordinals like "second chat" or
 * "first search result") to a live UIA/DOM #N handle before falling back to x,y.
 * Password fields and disabled controls are never silently selected.
 */
export function resolveNamedTargetToElement(
  target: string,
  observation?: ScreenObservation | null,
  opts?: { preferredRoles?: string[] },
): DetectedElement | null {
  const clean = String(target || '').trim().toLowerCase();
  if (!clean || !observation?.elements?.length) return null;

  const toks = stemWords(clean);
  const ordinal = toks.map((t) => RESOLVE_ORDINALS[t]).find((v) => v !== undefined) ?? null;

  const roleSet = new Set<string>((opts?.preferredRoles || []).map((r) => r.toLowerCase()));
  for (const t of toks) {
    const mapped = RESOLVE_ROLE_WORDS[t];
    if (mapped) mapped.forEach((r) => roleSet.add(r));
  }

  const content = toks.filter(
    (t) => !RESOLVE_STOP_WORDS.has(t) && RESOLVE_ORDINALS[t] === undefined && !RESOLVE_ROLE_WORDS[t],
  );
  // If user searched for e.g. "message box" keep "message" as content hint too if nothing else left
  const queryWords = content.length > 0 ? content : toks.filter((t) => !RESOLVE_STOP_WORDS.has(t) && RESOLVE_ORDINALS[t] === undefined);

  const scored: Array<{ score: number; el: DetectedElement }> = [];

  for (const el of observation.elements) {
    if (!el.enabled || el.isPassword || el.inputType === 'password') continue;
    const rawLabel = `${el.label || ''} ${el.name || ''} ${el.value || ''}`.trim().toLowerCase();
    if (!rawLabel) continue;

    const elWords = stemWords(rawLabel);
    const elWordSet = new Set(elWords);
    let score = 0;

    if (content.length > 0 && ((el.name || '').trim().toLowerCase() === clean || (el.label || '').trim().toLowerCase() === clean)) {
      score = 1.0;
    } else if (queryWords.length === 0) {
      score = roleSet.size > 0 && roleSet.has((el.role || '').toLowerCase()) ? 0.65 : 0;
    } else {
      let hits = 0;
      for (const w of queryWords) {
        if (elWordSet.has(w) || elWords.some((ew) => ew.length > 2 && (ew.startsWith(w) || w.startsWith(ew)))) {
          hits += 1;
        }
      }
      score = hits / queryWords.length;
    }

    if (score <= 0) continue;
    const roleLow = (el.role || '').toLowerCase();
    if (roleSet.size > 0) {
      score = roleSet.has(roleLow) ? Math.min(1.0, score + 0.3) : score * 0.5;
    }
    if (roleLow === 'text' || roleLow === 'statictext') score *= 0.85;
    if (el.focused) score = Math.min(1.0, score + 0.02);

    const minScore = ordinal === null && queryWords.length >= 2 ? 0.65 : 0.45;
    if (score >= minScore) {
      scored.push({ score, el });
    }
  }

  if (scored.length === 0) return null;
  const bestScore = Math.max(...scored.map((s) => s.score));

  if (ordinal === null) {
    scored.sort((a, b) => {
      if (Math.abs(b.score - a.score) > 0.001) return b.score - a.score;
      return a.el.box.y - b.el.box.y;
    });
    return scored[0].el;
  }

  // Ordinal match: keep closest tier, pick the dominant repeated role (e.g. list rows over heading),
  // then sort in reading order (top-to-bottom, left-to-right).
  const group = scored.filter((s) => s.score >= bestScore - 0.18).map((s) => s.el);
  const roleCounts = new Map<string, number>();
  for (const el of group) {
    const r = (el.role || '').toLowerCase();
    roleCounts.set(r, (roleCounts.get(r) || 0) + 1);
  }
  let topRole = '';
  let topCount = -1;
  for (const [r, cnt] of roleCounts.entries()) {
    if (cnt > topCount || (cnt === topCount && r !== 'text' && r !== 'statictext')) {
      topRole = r;
      topCount = cnt;
    }
  }
  const ordered = group
    .filter((el) => (el.role || '').toLowerCase() === topRole)
    .sort((a, b) => {
      const rowDiff = Math.round(a.box.y / 12) - Math.round(b.box.y / 12);
      return rowDiff !== 0 ? rowDiff : a.box.x - b.box.x;
    });
  if (ordered.length === 0) return null;
  const idx = ordinal === -1 ? ordered.length - 1 : ordinal - 1;
  return ordered[idx] ?? null;
}

/**
 * Typed Gemini Live function declarations for autonomous Windows / Browser computer use.
 * Runtime registers all of these with `Behavior.NON_BLOCKING`.
 */
export const COMPUTER_LIVE_TOOL_SPECS: readonly ComputerLiveToolSpec[] = [
  {
    name: 'computer_observe',
    description:
      'Capture a fresh observation and refresh #N UIA/DOM element handles for the active window or browser tab.',
    parameters: {
      type: 'OBJECT',
      properties: {
        reasonSummary: { type: 'STRING', description: 'Short reason for re-observing.' },
      },
    },
  },
  {
    name: 'computer_click_element',
    description:
      'PREFERRED: Click an interactive UIA or DOM element by its numeric handle N (from #1, #2, etc.).',
    parameters: {
      type: 'OBJECT',
      properties: {
        elementIndex: { type: 'INTEGER', description: 'Numeric handle index N (e.g. 3 for #3).' },
        button: { type: 'STRING', description: 'left or right (default left).' },
        clickCount: { type: 'INTEGER', description: '1 for single click, 2 for double click.' },
        reasonSummary: { type: 'STRING', description: 'Concise operator-facing step summary.' },
        expectedOutcome: { type: 'STRING', description: 'What should change on screen after clicking.' },
      },
      required: ['elementIndex'],
    },
  },
  {
    name: 'computer_type_element',
    description:
      'PREFERRED: Focus UIA/DOM handle #N and type text into it.',
    parameters: {
      type: 'OBJECT',
      properties: {
        elementIndex: { type: 'INTEGER', description: 'Numeric handle index N.' },
        text: { type: 'STRING', description: 'Exact text to enter.' },
        reasonSummary: { type: 'STRING', description: 'Concise operator-facing step summary.' },
        expectedOutcome: { type: 'STRING', description: 'Expected UI change.' },
      },
      required: ['elementIndex', 'text'],
    },
  },
  {
    name: 'computer_focus_element',
    description: 'Focus UIA/DOM handle #N without clicking.',
    parameters: {
      type: 'OBJECT',
      properties: {
        elementIndex: { type: 'INTEGER', description: 'Numeric handle index N.' },
        reasonSummary: { type: 'STRING', description: 'Why focusing this element.' },
      },
      required: ['elementIndex'],
    },
  },
  {
    name: 'computer_click_xy',
    description:
      'FALLBACK when no #N UIA/DOM handle exists: click normalized 0..1000 screen coordinates (or pixel coords when normalized=false).',
    parameters: {
      type: 'OBJECT',
      properties: {
        x: { type: 'NUMBER', description: 'X coordinate (0..1000 normalized by default).' },
        y: { type: 'NUMBER', description: 'Y coordinate (0..1000 normalized by default).' },
        targetLabel: { type: 'STRING', description: 'Optional visible button/input label so the runtime resolves a #N UIA/DOM handle first.' },
        normalized: { type: 'BOOLEAN', description: 'Default true (0..1000 space).' },
        button: { type: 'STRING', description: 'left or right (default left).' },
        clickCount: { type: 'INTEGER', description: '1 or 2 (double click).' },
        reasonSummary: { type: 'STRING', description: 'Concise operator-facing step summary.' },
        expectedOutcome: { type: 'STRING', description: 'Expected visual change.' },
      },
      required: ['x', 'y'],
    },
  },
  {
    name: 'computer_type_text',
    description: 'Type text at the currently focused keyboard caret.',
    parameters: {
      type: 'OBJECT',
      properties: {
        text: { type: 'STRING', description: 'Text to type.' },
        reasonSummary: { type: 'STRING', description: 'Concise step summary.' },
      },
      required: ['text'],
    },
  },
  {
    name: 'computer_press_key',
    description: 'Press a single key such as Enter, Tab, Escape, Backspace, Up, Down, Left, Right.',
    parameters: {
      type: 'OBJECT',
      properties: {
        key: { type: 'STRING', description: 'Key name (e.g. Enter, Tab, Escape).' },
        reasonSummary: { type: 'STRING', description: 'Concise step summary.' },
      },
      required: ['key'],
    },
  },
  {
    name: 'computer_hotkey',
    description: 'Press a keyboard shortcut combo like ["Ctrl","l"] or ["Alt","Tab"].',
    parameters: {
      type: 'OBJECT',
      properties: {
        keys: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description: 'Keys pressed simultaneously.',
        },
        reasonSummary: { type: 'STRING', description: 'Concise step summary.' },
      },
      required: ['keys'],
    },
  },
  {
    name: 'computer_scroll',
    description: 'Scroll vertically or horizontally (positive dy scrolls down).',
    parameters: {
      type: 'OBJECT',
      properties: {
        dy: { type: 'NUMBER', description: 'Vertical delta (e.g. 420 down, -420 up).' },
        dx: { type: 'NUMBER', description: 'Horizontal delta (default 0).' },
        x: { type: 'NUMBER', description: 'Optional normalized X anchor.' },
        y: { type: 'NUMBER', description: 'Optional normalized Y anchor.' },
        reasonSummary: { type: 'STRING', description: 'Concise step summary.' },
      },
    },
  },
  {
    name: 'computer_open_app',
    description: 'Open or launch any safe installed Windows app (Start Menu, Desktop, Registry App Paths, or Microsoft Store/UWP app). Credential managers remain blocked.',
    parameters: {
      type: 'OBJECT',
      properties: {
        appName: { type: 'STRING', description: 'App name (e.g. Spotify, WhatsApp, Discord, VS Code, Chrome, Notepad).' },
        reasonSummary: { type: 'STRING', description: 'Concise step summary.' },
      },
      required: ['appName'],
    },
  },
  {
    name: 'computer_open_url',
    description: 'Navigate to an http/https URL in the browser.',
    parameters: {
      type: 'OBJECT',
      properties: {
        url: { type: 'STRING', description: 'Target https:// or http:// URL.' },
        reasonSummary: { type: 'STRING', description: 'Concise step summary.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'computer_focus_window',
    description: 'Bring a matching desktop window to the foreground by app or title substring.',
    parameters: {
      type: 'OBJECT',
      properties: {
        windowFilter: { type: 'STRING', description: 'Window title or app substring.' },
        reasonSummary: { type: 'STRING', description: 'Concise step summary.' },
      },
      required: ['windowFilter'],
    },
  },
  {
    name: 'computer_list_windows',
    description: 'List open top-level desktop windows on Windows.',
    parameters: {
      type: 'OBJECT',
      properties: {
        reasonSummary: { type: 'STRING', description: 'Concise step summary.' },
      },
    },
  },
  {
    name: 'computer_drag',
    description: 'Press and drag mouse from (x, y) to (x2, y2) in normalized 0..1000 screen coordinates.',
    parameters: {
      type: 'OBJECT',
      properties: {
        x: { type: 'NUMBER', description: 'Start X coordinate (0..1000 normalized).' },
        y: { type: 'NUMBER', description: 'Start Y coordinate (0..1000 normalized).' },
        x2: { type: 'NUMBER', description: 'End X coordinate (0..1000 normalized).' },
        y2: { type: 'NUMBER', description: 'End Y coordinate (0..1000 normalized).' },
        normalized: { type: 'BOOLEAN', description: 'Default true (0..1000 space).' },
        reasonSummary: { type: 'STRING', description: 'Concise step summary.' },
      },
      required: ['x', 'y', 'x2', 'y2'],
    },
  },
  {
    name: 'computer_point',
    description: 'Highlight or point at an on-screen region/element visually via the floating Skydive overlay without clicking (ideal in guide mode or explaining UI).',
    parameters: {
      type: 'OBJECT',
      properties: {
        elementIndex: { type: 'INTEGER', description: 'Optional #N handle to highlight.' },
        x: { type: 'NUMBER', description: 'Normalized 0..1000 X coordinate.' },
        y: { type: 'NUMBER', description: 'Normalized 0..1000 Y coordinate.' },
        normalized: { type: 'BOOLEAN', description: 'Default true (0..1000 space).' },
        text: { type: 'STRING', description: 'Short instructional callout label.' },
        reasonSummary: { type: 'STRING', description: 'Concise step summary.' },
      },
      required: ['text'],
    },
  },
  {
    name: 'computer_window_control',
    description: 'Manage a desktop window (focus, minimize, maximize, restore, or close). Closing requires user approval.',
    parameters: {
      type: 'OBJECT',
      properties: {
        op: { type: 'STRING', description: 'One of focus, minimize, maximize, restore, close.' },
        windowFilter: { type: 'STRING', description: 'Window title or app substring.' },
        reasonSummary: { type: 'STRING', description: 'Concise step summary.' },
      },
      required: ['op'],
    },
  },
  {
    name: 'computer_clipboard',
    description: 'Read or write Windows clipboard text (secrets are automatically redacted/blocked).',
    parameters: {
      type: 'OBJECT',
      properties: {
        op: { type: 'STRING', description: 'read or write.' },
        text: { type: 'STRING', description: 'Text to write when op=write.' },
        reasonSummary: { type: 'STRING', description: 'Concise step summary.' },
      },
      required: ['op'],
    },
  },
  {
    name: 'computer_media',
    description: 'Control Windows media playback (play_pause, next, prev, mute, volume_up, volume_down) or set master volume percentage (0..100).',
    parameters: {
      type: 'OBJECT',
      properties: {
        mediaAction: { type: 'STRING', description: 'play_pause, next, prev, mute, volume_up, or volume_down.' },
        volumeLevel: { type: 'INTEGER', description: 'Optional explicit master volume percentage 0..100.' },
        reasonSummary: { type: 'STRING', description: 'Concise step summary.' },
      },
    },
  },
  {
    name: 'computer_list_apps',
    description: 'Discover all safe installed Windows apps (Start Menu, Desktop shortcuts, Registry App Paths, and Microsoft Store apps).',
    parameters: {
      type: 'OBJECT',
      properties: {
        reasonSummary: { type: 'STRING', description: 'Concise step summary.' },
      },
    },
  },
  {
    name: 'computer_search_files',
    description: 'Search user files and folders by name (read-only metadata only; never reads secrets or modifies files).',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING', description: 'File or folder name substring to search for.' },
        searchRoot: { type: 'STRING', description: 'Optional local folder path to limit the search.' },
        maxResults: { type: 'INTEGER', description: 'Max results to return (default 40).' },
        reasonSummary: { type: 'STRING', description: 'Concise step summary.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'computer_open_file',
    description: 'Open a safe local file or folder with the OS default viewer (strictly open-only: never modifies, deletes, or runs executable/script files).',
    parameters: {
      type: 'OBJECT',
      properties: {
        filePath: { type: 'STRING', description: 'Full local path of the safe file or folder to open.' },
        reasonSummary: { type: 'STRING', description: 'Concise step summary.' },
      },
      required: ['filePath'],
    },
  },
  {
    name: 'computer_system_info',
    description: 'Inspect Windows system stats (RAM, CPU cores, battery, AC power, monitors).',
    parameters: {
      type: 'OBJECT',
      properties: {
        reasonSummary: { type: 'STRING', description: 'Concise step summary.' },
      },
    },
  },
  {
    name: 'computer_wait',
    description: 'Wait briefly for a page or desktop UI transition to finish.',
    parameters: {
      type: 'OBJECT',
      properties: {
        waitMs: { type: 'INTEGER', description: 'Milliseconds to wait (100..5000).' },
        reasonSummary: { type: 'STRING', description: 'Concise step summary.' },
      },
    },
  },
  {
    name: 'computer_done',
    description: 'Mark the active user request complete and summarize what happened.',
    parameters: {
      type: 'OBJECT',
      properties: {
        summary: { type: 'STRING', description: 'Brief summary of what was accomplished.' },
      },
      required: ['summary'],
    },
  },
];

/**
 * Translates a typed Gemini Live tool call into a validated `ComputerActionRequest`.
 */
export function mapLiveToolCallToAction(
  toolName: string,
  args: Record<string, unknown> = {},
): { ok: true; value: ComputerActionRequest } | { ok: false; error: string } {
  const reasonSummary = typeof args.reasonSummary === 'string' && args.reasonSummary.trim()
    ? args.reasonSummary.trim().slice(0, 140)
    : `Live voice command: ${toolName}`;
  const expectedOutcome = typeof args.expectedOutcome === 'string' ? args.expectedOutcome.trim().slice(0, 140) : '';

  let raw: Record<string, unknown>;
  switch (toolName) {
    case 'computer_observe':
      raw = { action: 'capture_screen', reasonSummary, expectedOutcome };
      break;
    case 'computer_click_element': {
      const clickCount = typeof args.clickCount === 'number' && args.clickCount >= 2 ? 2 : 1;
      const button = args.button === 'right' ? 'right' : 'left';
      raw = {
        action: clickCount === 2 ? 'double_click' : button === 'right' ? 'right_click' : 'click_element',
        elementIndex: args.elementIndex,
        button,
        clickCount,
        rawCommand: `click #${args.elementIndex ?? '?'}`,
        reasonSummary,
        expectedOutcome,
      };
      break;
    }
    case 'computer_type_element':
      raw = {
        action: 'type_element',
        elementIndex: args.elementIndex,
        text: args.text,
        rawCommand: `type #${args.elementIndex ?? '?'} "${String(args.text || '').slice(0, 24)}"`,
        reasonSummary,
        expectedOutcome,
      };
      break;
    case 'computer_focus_element':
      raw = {
        action: 'focus_element',
        elementIndex: args.elementIndex,
        rawCommand: `focus #${args.elementIndex ?? '?'}`,
        reasonSummary,
        expectedOutcome,
      };
      break;
    case 'computer_click_xy': {
      const clickCount = typeof args.clickCount === 'number' && args.clickCount >= 2 ? 2 : 1;
      const button = args.button === 'right' ? 'right' : 'left';
      const normalized = args.normalized !== false;
      raw = {
        action: clickCount === 2 ? 'double_click' : button === 'right' ? 'right_click' : 'click',
        x: args.x,
        y: args.y,
        targetLabel: typeof args.targetLabel === 'string' && args.targetLabel.trim() ? args.targetLabel.trim() : undefined,
        normalized,
        button,
        clickCount,
        rawCommand: `${button} click (${args.x ?? '?'}, ${args.y ?? '?'})`,
        reasonSummary,
        expectedOutcome,
      };
      break;
    }
    case 'computer_type_text':
      raw = {
        action: 'type_text',
        text: args.text,
        rawCommand: `type "${String(args.text || '').slice(0, 24)}"`,
        reasonSummary,
        expectedOutcome,
      };
      break;
    case 'computer_press_key':
      raw = {
        action: 'press_key',
        key: args.key,
        rawCommand: `key ${args.key || ''}`,
        reasonSummary,
        expectedOutcome,
      };
      break;
    case 'computer_hotkey':
      raw = {
        action: 'hotkey',
        keys: Array.isArray(args.keys) ? args.keys : undefined,
        rawCommand: `hotkey ${Array.isArray(args.keys) ? args.keys.join('+') : ''}`,
        reasonSummary,
        expectedOutcome,
      };
      break;
    case 'computer_scroll':
      raw = {
        action: 'scroll',
        dx: typeof args.dx === 'number' ? args.dx : 0,
        dy: typeof args.dy === 'number' ? args.dy : 420,
        x: typeof args.x === 'number' ? args.x : undefined,
        y: typeof args.y === 'number' ? args.y : undefined,
        normalized: typeof args.x === 'number' || typeof args.y === 'number',
        rawCommand: `scroll ${typeof args.dy === 'number' && args.dy < 0 ? 'up' : 'down'}`,
        reasonSummary,
        expectedOutcome,
      };
      break;
    case 'computer_open_app': {
      const appName = args.appName ?? args.app;
      raw = {
        action: 'open_app',
        appName,
        rawCommand: `open app ${appName || ''}`,
        reasonSummary,
        expectedOutcome,
      };
      break;
    }
    case 'computer_open_url':
      raw = {
        action: 'open_url',
        url: args.url,
        rawCommand: `open ${args.url || ''}`,
        reasonSummary,
        expectedOutcome,
      };
      break;
    case 'computer_focus_window':
      raw = {
        action: 'focus_window',
        windowFilter: args.windowFilter,
        rawCommand: `focus window ${args.windowFilter || ''}`,
        reasonSummary,
        expectedOutcome,
      };
      break;
    case 'computer_list_windows':
      raw = {
        action: 'list_windows',
        rawCommand: 'list windows',
        reasonSummary,
        expectedOutcome,
      };
      break;
    case 'computer_drag':
      raw = {
        action: 'drag',
        x: args.x,
        y: args.y,
        x2: args.x2,
        y2: args.y2,
        normalized: args.normalized !== false,
        rawCommand: `drag (${args.x ?? '?'},${args.y ?? '?'})->(${args.x2 ?? '?'},${args.y2 ?? '?'})`,
        reasonSummary,
        expectedOutcome,
      };
      break;
    case 'computer_point':
      raw = {
        action: 'point',
        elementIndex: typeof args.elementIndex === 'number' ? args.elementIndex : undefined,
        x: typeof args.x === 'number' ? args.x : undefined,
        y: typeof args.y === 'number' ? args.y : undefined,
        normalized: typeof args.x === 'number' || typeof args.y === 'number' ? args.normalized !== false : undefined,
        text: typeof args.text === 'string' && args.text.trim() ? args.text.trim() : reasonSummary,
        rawCommand: `point "${String(args.text || reasonSummary).slice(0, 40)}"`,
        reasonSummary,
        expectedOutcome,
      };
      break;
    case 'computer_window_control': {
      const opRaw = String(args.op || 'focus').trim().toLowerCase();
      const opMap: Record<string, string> = {
        focus: 'focus_window',
        minimize: 'minimize_window',
        maximize: 'maximize_window',
        restore: 'restore_window',
        close: 'close_window',
      };
      const mappedOp = opMap[opRaw];
      if (!mappedOp) {
        return { ok: false, error: `Unsupported window control op "${args.op}".` };
      }
      raw = {
        action: mappedOp,
        windowFilter: typeof args.windowFilter === 'string' ? args.windowFilter : undefined,
        rawCommand: `${opRaw} window ${args.windowFilter || ''}`.trim(),
        reasonSummary,
        expectedOutcome,
      };
      break;
    }
    case 'computer_clipboard': {
      const op = String(args.op || 'read').trim().toLowerCase();
      if (op === 'write') {
        raw = {
          action: 'clipboard_write',
          text: args.text,
          rawCommand: `clipboard write "${String(args.text || '').slice(0, 24)}"`,
          reasonSummary,
          expectedOutcome,
        };
      } else {
        raw = {
          action: 'clipboard_read',
          rawCommand: 'clipboard read',
          reasonSummary,
          expectedOutcome,
        };
      }
      break;
    }
    case 'computer_media':
      if (typeof args.volumeLevel === 'number') {
        raw = {
          action: 'set_volume',
          volumeLevel: args.volumeLevel,
          rawCommand: `set volume ${args.volumeLevel}`,
          reasonSummary,
          expectedOutcome,
        };
      } else {
        raw = {
          action: 'media_key',
          mediaAction: args.mediaAction || 'play_pause',
          rawCommand: `media ${args.mediaAction || 'play_pause'}`,
          reasonSummary,
          expectedOutcome,
        };
      }
      break;
    case 'computer_list_apps':
      raw = {
        action: 'list_apps',
        rawCommand: 'list apps',
        reasonSummary,
        expectedOutcome,
      };
      break;
    case 'computer_search_files':
      raw = {
        action: 'search_files',
        query: args.query,
        searchRoot: typeof args.searchRoot === 'string' && args.searchRoot.trim() ? args.searchRoot.trim() : undefined,
        maxResults: typeof args.maxResults === 'number' ? args.maxResults : undefined,
        rawCommand: `find file ${JSON.stringify(args.query || '')}`,
        reasonSummary,
        expectedOutcome,
      };
      break;
    case 'computer_open_file':
      raw = {
        action: 'open_file',
        filePath: args.filePath || args.path,
        rawCommand: `open file ${JSON.stringify(args.filePath || args.path || '')}`,
        reasonSummary,
        expectedOutcome,
      };
      break;
    case 'computer_system_info':
      raw = {
        action: 'system_info',
        rawCommand: 'system info',
        reasonSummary,
        expectedOutcome,
      };
      break;
    case 'computer_wait':
      raw = {
        action: 'wait',
        waitMs: typeof args.waitMs === 'number' ? args.waitMs : 800,
        rawCommand: `wait ${typeof args.waitMs === 'number' ? args.waitMs : 800}ms`,
        reasonSummary,
        expectedOutcome,
      };
      break;
    case 'computer_done':
      raw = {
        action: 'done',
        text: typeof args.summary === 'string' && args.summary.trim() ? args.summary.trim() : 'Task completed.',
        reasonSummary,
        expectedOutcome,
      };
      break;
    default:
      return { ok: false, error: `Unsupported live computer tool: ${toolName}` };
  }

  return validateComputerAction(raw);
}
