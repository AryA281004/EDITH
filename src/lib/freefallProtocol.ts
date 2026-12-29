/**
 * Freefall-Compatible Command Grammar, Streaming Line-by-Line Dispatcher,
 * and Zero-LLM Instant-Command Interpreter.
 *
 * Strictly parses into typed `ComputerActionRequest` objects validated by
 * `validateComputerAction` — never permits arbitrary shell execution.
 */

import {
  normalizeKeyToken,
  validateComputerAction,
  type ComputerActionRequest,
} from './computerUse';

/** Unquotes a double- or single-quoted string supporting \" and \\ escapes. */
function unquote(s: string): string {
  const t = s.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t
      .slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\'/g, "'")
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t')
      .replace(/\\\\/g, '\\');
  }
  return t;
}

/**
 * Parses a single Freefall command line into a validated `ComputerActionRequest`.
 * Returns `{ ignored: true }` for blank lines, comments (`#`), or markdown fences.
 */
export function parseCommandLine(
  rawLine: string,
):
  | { ok: true; value: ComputerActionRequest }
  | { ignored: true }
  | { ok: false; error: string; raw: string } {
  const trimmed = rawLine.trim();
  if (!trimmed || trimmed.startsWith('```') || trimmed.startsWith('//') || /^#\s/.test(trimmed)) {
    return { ignored: true };
  }

  // Strip optional leading bullet/numbering emitted by LLMs (e.g. "- click #3")
  const line = trimmed.replace(/^(?:[-*•]|\d+[.)])\s+/, '').trim();
  if (!line) return { ignored: true };

  const make = (payload: Record<string, unknown>) => {
    const res = validateComputerAction({
      rawCommand: line,
      reasonSummary: line,
      ...payload,
    });
    if (!res.ok) return { ok: false as const, error: res.error, raw: line };
    return { ok: true as const, value: res.value };
  };

  let m: RegExpMatchArray | null;

  // move X Y
  if ((m = line.match(/^move\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)$/i))) {
    return make({ action: 'move', x: Number(m[1]), y: Number(m[2]) });
  }

  // click #N
  if ((m = line.match(/^click\s+#(\d+)$/i))) {
    return make({ action: 'click_element', elementIndex: Number(m[1]), button: 'left', clickCount: 1 });
  }

  // focus #N
  if ((m = line.match(/^focus\s+#(\d+)$/i))) {
    return make({ action: 'focus_element', elementIndex: Number(m[1]) });
  }

  // type #N "text"
  if ((m = line.match(/^type\s+#(\d+)\s+("([^"\\]|\\.)*"|'([^'\\]|\\.)*')$/i))) {
    return make({ action: 'type_element', elementIndex: Number(m[1]), text: unquote(m[2]) });
  }

  // double X Y
  if ((m = line.match(/^double(?:[-_ ]?click)?\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)$/i))) {
    return make({ action: 'double_click', x: Number(m[1]), y: Number(m[2]), button: 'left', clickCount: 2 });
  }

  // right-click X Y
  if ((m = line.match(/^right[-_ ]?click\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)$/i))) {
    return make({ action: 'right_click', x: Number(m[1]), y: Number(m[2]), button: 'right', clickCount: 1 });
  }

  // click X Y [left|right|middle] [xN]
  if ((m = line.match(/^click\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)(?:\s+(left|right|middle))?(?:\s+x([1-3]))?$/i))) {
    const button = (m[3]?.toLowerCase() as 'left' | 'right' | 'middle') || 'left';
    const clickCount = m[4] ? Number(m[4]) : 1;
    const action = clickCount === 2 ? 'double_click' : button === 'right' ? 'right_click' : 'click';
    return make({ action, x: Number(m[1]), y: Number(m[2]), button, clickCount });
  }

  // drag X1 Y1 X2 Y2
  if ((m = line.match(/^drag\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)$/i))) {
    return make({
      action: 'drag',
      x: Number(m[1]),
      y: Number(m[2]),
      x2: Number(m[3]),
      y2: Number(m[4]),
    });
  }

  // scroll X Y DX DY
  if ((m = line.match(/^scroll\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)$/i))) {
    return make({
      action: 'scroll',
      x: Number(m[1]),
      y: Number(m[2]),
      dx: Number(m[3]),
      dy: Number(m[4]),
    });
  }

  // type "text"
  if ((m = line.match(/^type\s+("([^"\\]|\\.)*"|'([^'\\]|\\.)*')$/i))) {
    return make({ action: 'type_text', text: unquote(m[1]) });
  }

  // press KEY[+KEY...]
  if ((m = line.match(/^press\s+([A-Za-z0-9_+\-]+)$/i))) {
    const parts = m[1].split('+').map((p) => p.trim()).filter(Boolean);
    if (parts.length > 1) {
      return make({ action: 'hotkey', keys: parts });
    }
    return make({ action: 'press_key', key: parts[0] });
  }

  // hold KEY
  if ((m = line.match(/^hold\s+([A-Za-z0-9_]+)$/i))) {
    return make({ action: 'hold_key', key: m[1] });
  }

  // release KEY
  if ((m = line.match(/^release\s+([A-Za-z0-9_]+)$/i))) {
    return make({ action: 'release_key', key: m[1] });
  }

  // wait MS
  if ((m = line.match(/^wait\s+(\d+)$/i))) {
    return make({ action: 'wait', waitMs: Number(m[1]) });
  }

  // inspect X Y W H
  if ((m = line.match(/^inspect\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)$/i))) {
    return make({
      action: 'inspect_region',
      x: Number(m[1]),
      y: Number(m[2]),
      w: Number(m[3]),
      h: Number(m[4]),
    });
  }

  // open "URL" or open "application"
  if ((m = line.match(/^open\s+("([^"\\]|\\.)*"|'([^'\\]|\\.)*'|\S+)$/i))) {
    const target = unquote(m[1]);
    if (/^https?:\/\//i.test(target) || /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(target)) {
      const normalizedUrl = /^https?:\/\//i.test(target) ? target : `https://${target}`;
      return make({ action: 'open_url', url: normalizedUrl, expectedOutcome: `Page loads: ${normalizedUrl}` });
    }
    return make({ action: 'open_app', appName: target, expectedOutcome: `Application opens: ${target}` });
  }

  // task add "description"
  if ((m = line.match(/^task\s+add\s+("([^"\\]|\\.)*"|'([^'\\]|\\.)*')$/i))) {
    return make({ action: 'task_add', text: unquote(m[1]) });
  }

  // task activate ID
  if ((m = line.match(/^task\s+activate\s+([A-Za-z0-9_-]+)$/i))) {
    return make({ action: 'task_activate', taskId: m[1] });
  }

  // task done ID
  if ((m = line.match(/^task\s+done\s+([A-Za-z0-9_-]+)$/i))) {
    return make({ action: 'task_done', taskId: m[1] });
  }

  // note "text"
  if ((m = line.match(/^note\s+("([^"\\]|\\.)*"|'([^'\\]|\\.)*')$/i))) {
    return make({ action: 'note', text: unquote(m[1]) });
  }

  // say "text"
  if ((m = line.match(/^say\s+("([^"\\]|\\.)*"|'([^'\\]|\\.)*')$/i))) {
    return make({ action: 'say', text: unquote(m[1]) });
  }

  // done "summary"
  if ((m = line.match(/^done\s+("([^"\\]|\\.)*"|'([^'\\]|\\.)*')$/i))) {
    return make({ action: 'done', text: unquote(m[1]) });
  }

  // point "Click the Apply button"
  if ((m = line.match(/^point\s+("([^"\\]|\\.)*"|'([^'\\]|\\.)*')$/i))) {
    return make({ action: 'point', text: unquote(m[1]) });
  }

  // extract (convenience command)
  if (/^extract(?:\s+content)?$/i.test(line)) {
    return make({ action: 'extract_content', expectedOutcome: 'Page text extracted' });
  }

  // Whole-PC OS controls (validated & fail-closed)
  if (/^(?:list\s+windows|windows)$/i.test(line)) {
    return make({ action: 'list_windows', expectedOutcome: 'Visible desktop windows listed' });
  }

  if (/^(?:list\s+(?:installed\s+)?apps|apps)$/i.test(line)) {
    return make({ action: 'list_apps', expectedOutcome: 'Installed safe apps listed (Start Menu, Desktop, Registry, Store)' });
  }

  if ((m = line.match(/^(?:find|search)\s+files?\s+("([^"\\]|\\.)*"|'([^'\\]|\\.)*'|\S.+)$/i))) {
    const query = unquote(m[1]).trim();
    return make({ action: 'search_files', query, expectedOutcome: `Matching files/folders found for "${query}"` });
  }

  if ((m = line.match(/^open\s+(?:file|folder|dir)\s+("([^"\\]|\\.)*"|'([^'\\]|\\.)*'|\S.+)$/i))) {
    const filePath = unquote(m[1]).trim();
    return make({ action: 'open_file', filePath, expectedOutcome: `Opened (read/open-only): ${filePath}` });
  }

  if (/^(?:system\s+info|pc\s+(?:info|status))$/i.test(line)) {
    return make({ action: 'system_info', expectedOutcome: 'System telemetry and firewall status retrieved' });
  }

  if (/^(?:clipboard\s+read|read\s+clipboard)$/i.test(line)) {
    return make({ action: 'clipboard_read', expectedOutcome: 'Clipboard text inspected safely' });
  }

  if ((m = line.match(/^clipboard\s+write\s+("([^"\\]|\\.)*"|'([^'\\]|\\.)*')$/i))) {
    return make({ action: 'clipboard_write', text: unquote(m[1]), expectedOutcome: 'Text copied to Windows clipboard' });
  }

  if ((m = line.match(/^(?:focus|switch\s+to)\s+(?:window\s+)?("([^"\\]|\\.)*"|'([^'\\]|\\.)*'|\S+)$/i))) {
    return make({ action: 'focus_window', windowFilter: unquote(m[1]), expectedOutcome: `Focused window matching ${unquote(m[1])}` });
  }

  if ((m = line.match(/^(minimize|maximize|restore|close)\s+window(?:\s+("([^"\\]|\\.)*"|'([^'\\]|\\.)*'|\S+))?$/i))) {
    const verb = m[1].toLowerCase();
    const wf = m[2] ? unquote(m[2]) : undefined;
    const action = `${verb}_window` as 'minimize_window' | 'maximize_window' | 'restore_window' | 'close_window';
    return make({ action, ...(wf ? { windowFilter: wf } : {}), expectedOutcome: `Window ${verb} applied` });
  }

  if ((m = line.match(/^media\s+(play_pause|next|prev|mute|volume_up|volume_down)$/i))) {
    return make({ action: 'media_key', mediaAction: m[1].toLowerCase(), expectedOutcome: `Media key ${m[1].toLowerCase()} dispatched` });
  }

  if ((m = line.match(/^(?:set\s+)?volume\s+(\d{1,3})$/i))) {
    return make({ action: 'set_volume', volumeLevel: Number(m[1]), expectedOutcome: `System volume set to ${m[1]}%` });
  }

  if (/^lock\s+(?:screen|pc|workstation)$/i.test(line)) {
    return make({ action: 'lock_screen', expectedOutcome: 'Workstation locked after operator approval' });
  }

  return { ok: false, error: `Unrecognized command syntax: "${line}"`, raw: line };
}

/**
 * Stateful streaming command parser.
 * Feeds raw LLM token chunks and IMMEDIATELY emits every complete command line
 * as soon as its trailing newline arrives — never waiting for the full response!
 */
export class StreamingCommandParser {
  private buffer = '';
  private inThink = false;
  readonly emitted: ComputerActionRequest[] = [];
  readonly errors: Array<{ raw: string; error: string }> = [];

  push(chunk: string): ComputerActionRequest[] {
    if (!chunk) return [];
    this.buffer += chunk;

    // Strip complete <think>...</think> blocks cleanly
    let stripSafety = 0;
    while (stripSafety++ < 20) {
      if (this.inThink) {
        const end = this.buffer.indexOf('</think>');
        if (end === -1) {
          this.buffer = this.buffer.length > 8 ? this.buffer.slice(-8) : this.buffer;
          return [];
        }
        this.buffer = this.buffer.slice(end + 8);
        this.inThink = false;
      } else {
        const start = this.buffer.indexOf('<think>');
        if (start === -1) break;
        const end = this.buffer.indexOf('</think>', start + 7);
        if (end === -1) {
          // Process complete lines before <think>, then enter think state
          const before = this.buffer.slice(0, start);
          this.buffer = this.buffer.slice(start + 7);
          this.inThink = true;
          return this.drainLines(before, false);
        }
        this.buffer = this.buffer.slice(0, start) + this.buffer.slice(end + 8);
      }
    }

    const nlIdx = this.buffer.lastIndexOf('\n');
    if (nlIdx === -1) return [];
    const completeChunk = this.buffer.slice(0, nlIdx + 1);
    this.buffer = this.buffer.slice(nlIdx + 1);
    return this.drainLines(completeChunk, false);
  }

  flush(): ComputerActionRequest[] {
    if (this.inThink) {
      this.buffer = '';
      this.inThink = false;
      return [];
    }
    const rest = this.buffer;
    this.buffer = '';
    if (!rest.trim()) return [];
    return this.drainLines(rest, true);
  }

  private drainLines(text: string, _isFinal: boolean): ComputerActionRequest[] {
    const out: ComputerActionRequest[] = [];
    for (const rawLine of text.split(/\r?\n/)) {
      const parsed = parseCommandLine(rawLine);
      if ('ignored' in parsed) continue;
      if (parsed.ok) {
        this.emitted.push(parsed.value);
        out.push(parsed.value);
      } else {
        this.errors.push({ raw: parsed.raw, error: parsed.error });
      }
    }
    return out;
  }
}

/**
 * Local zero-LLM Instant-Command Interpreter.
 * Converts simple natural-language desktop commands directly into validated
 * `ComputerActionRequest` objects with 0ms inference latency.
 * All returned actions STILL pass through the mandatory safety engine!
 */
export function tryParseInstantCommand(
  input: string,
  lastAction?: ComputerActionRequest | null,
): ComputerActionRequest | null {
  const raw = input.trim();
  if (!raw) return null;
  const low = raw.toLowerCase().replace(/[.!?]+$/, '').trim();

  // Direct Freefall grammar syntax works as an instant command too
  if (/^(move|click|double|right[-_ ]?click|drag|scroll|press|hold|release|wait|inspect|focus|task|note|say|done|point|extract|list|windows|apps|system|clipboard|minimize|maximize|restore|close\s+window|media|set\s+volume|volume\s+\d+|lock\s+(?:screen|pc|workstation)|switch\s+to)\b/i.test(raw)) {
    const parsed = parseCommandLine(raw);
    if ('ok' in parsed && parsed.ok) {
      return { ...parsed.value, fromInstantCommand: true };
    }
  }

  const wrap = (payload: Record<string, unknown>, reason: string): ComputerActionRequest | null => {
    const res = validateComputerAction({
      rawCommand: raw,
      reasonSummary: reason,
      fromInstantCommand: true,
      ...payload,
    });
    return res.ok ? res.value : null;
  };

  // Instant whole-PC audio/media & OS info controls
  if (/^(?:volume\s+up|louder)$/i.test(low)) {
    return wrap({ action: 'media_key', mediaAction: 'volume_up' }, 'Instant volume up');
  }
  if (/^(?:volume\s+down|quieter)$/i.test(low)) {
    return wrap({ action: 'media_key', mediaAction: 'volume_down' }, 'Instant volume down');
  }
  if (/^(?:mute|unmute|mute\s+audio)$/i.test(low)) {
    return wrap({ action: 'media_key', mediaAction: 'mute' }, 'Instant toggle mute');
  }
  if (/^(?:play\s+pause|pause\s+media|resume\s+media)$/i.test(low)) {
    return wrap({ action: 'media_key', mediaAction: 'play_pause' }, 'Instant media play/pause');
  }
  if (/^(?:next\s+song|next\s+track)$/i.test(low)) {
    return wrap({ action: 'media_key', mediaAction: 'next' }, 'Instant next track');
  }
  if (/^(?:prev(?:ious)?\s+song|prev(?:ious)?\s+track)$/i.test(low)) {
    return wrap({ action: 'media_key', mediaAction: 'prev' }, 'Instant previous track');
  }

  // Scroll commands
  if (/^(scroll\s+down|page\s+down)$/i.test(low)) {
    return wrap({ action: 'scroll', x: 640, y: 360, dx: 0, dy: 420 }, 'Instant scroll down');
  }
  if (/^(scroll\s+up|page\s+up)$/i.test(low)) {
    return wrap({ action: 'scroll', x: 640, y: 360, dx: 0, dy: -420 }, 'Instant scroll up');
  }
  if (/^(scroll\s+left)$/i.test(low)) {
    return wrap({ action: 'scroll', x: 640, y: 360, dx: -360, dy: 0 }, 'Instant scroll left');
  }
  if (/^(scroll\s+right)$/i.test(low)) {
    return wrap({ action: 'scroll', x: 640, y: 360, dx: 360, dy: 0 }, 'Instant scroll right');
  }

  // Tab navigation
  if (/^(next\s+tab|switch\s+tab)$/i.test(low)) {
    return wrap({ action: 'hotkey', keys: ['Control', 'Tab'] }, 'Instant next tab');
  }
  if (/^(previous\s+tab|prev\s+tab|last\s+tab)$/i.test(low)) {
    return wrap({ action: 'hotkey', keys: ['Control', 'Shift', 'Tab'] }, 'Instant previous tab');
  }
  if (/^(new\s+tab)$/i.test(low)) {
    return wrap({ action: 'hotkey', keys: ['Control', 't'] }, 'Instant new tab');
  }

  // Zoom controls
  if (/^(zoom\s+in|bigger)$/i.test(low)) {
    return wrap({ action: 'hotkey', keys: ['Control', '='] }, 'Instant zoom in');
  }
  if (/^(zoom\s+out|smaller)$/i.test(low)) {
    return wrap({ action: 'hotkey', keys: ['Control', '-'] }, 'Instant zoom out');
  }
  if (/^(reset\s+zoom)$/i.test(low)) {
    return wrap({ action: 'hotkey', keys: ['Control', '0'] }, 'Instant reset zoom');
  }

  // Key press shortcuts: "press ctrl+t", "press enter", "hit escape"
  const pressMatch = low.match(/^(?:press|hit)\s+([a-z0-9+\- ]+)$/i);
  if (pressMatch) {
    const combo = pressMatch[1].trim().replace(/\s*\+\s*/g, '+').replace(/\s+/g, '+');
    const parts = combo.split('+').map(normalizeKeyToken).filter(Boolean);
    if (parts.length > 1) return wrap({ action: 'hotkey', keys: parts }, `Instant hotkey ${parts.join('+')}`);
    if (parts.length === 1) return wrap({ action: 'press_key', key: parts[0] }, `Instant key ${parts[0]}`);
  }

  // Mouse clicks at current cursor / focused target
  if (/^(click|left\s+click)$/i.test(low)) {
    return wrap({ action: 'click', button: 'left', clickCount: 1 }, 'Instant click');
  }
  if (/^(double\s+click|double-click)$/i.test(low)) {
    return wrap({ action: 'double_click', button: 'left', clickCount: 2 }, 'Instant double click');
  }
  if (/^(right\s+click|right-click)$/i.test(low)) {
    return wrap({ action: 'right_click', button: 'right', clickCount: 1 }, 'Instant right click');
  }

  // Natural typing: type "Hello" or type Hello
  const typeMatch = raw.match(/^type\s+("([^"\\]|\\.)*"|'([^'\\]|\\.)*'|.+)$/i);
  if (typeMatch) {
    const txt = unquote(typeMatch[1]);
    if (txt && !txt.startsWith('#')) {
      return wrap({ action: 'type_text', text: txt }, `Instant type (${txt.length} chars)`);
    }
  }

  // Search files: "find file resume", "search files invoice"
  const findFileMatch = raw.match(/^(?:find|search)\s+(?:my\s+)?files?\s+(?:named\s+|called\s+)?(.+)$/i);
  if (findFileMatch) {
    const query = unquote(findFileMatch[1]).replace(/[.!?]+$/, '').trim();
    if (query) {
      return wrap({ action: 'search_files', query }, `Instant file search "${query}"`);
    }
  }

  // Open URL, local file/folder, or installed app
  const openFileMatch = raw.match(/^open\s+(?:file|folder)\s+(.+)$/i);
  if (openFileMatch) {
    const filePath = unquote(openFileMatch[1]).trim();
    if (filePath) {
      return wrap({ action: 'open_file', filePath }, `Instant open (read-only) ${filePath}`);
    }
  }

  const openMatch = raw.match(/^(?:open|launch)\s+(.+)$/i);
  if (openMatch) {
    const target = unquote(openMatch[1]).replace(/[.!?]+$/, '').trim();
    const lowTarget = target.toLowerCase();
    if (lowTarget === 'downloads' || lowTarget === 'files' || lowTarget === 'explorer') {
      return wrap({ action: 'open_app', appName: 'explorer' }, `Instant open ${target}`);
    }
    if (/^[A-Za-z]:[\\/]/.test(target)) {
      return wrap({ action: 'open_file', filePath: target }, `Instant open (read-only) ${target}`);
    }
    if (/^https?:\/\//i.test(target) || /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(target)) {
      const url = /^https?:\/\//i.test(target) ? target : `https://${target}`;
      return wrap({ action: 'open_url', url }, `Instant open URL ${url}`);
    }
    if (/^[A-Za-z0-9._()+'& -]{1,60}$/.test(target)) {
      return wrap({ action: 'open_app', appName: lowTarget }, `Instant open app ${target}`);
    }
  }

  // Repeat / "a little more" relative to last executed action
  if (/^(again|repeat|do\s+that\s+again)$/i.test(low) && lastAction) {
    return { ...lastAction, fromInstantCommand: true, reasonSummary: `Repeat: ${lastAction.reasonSummary}` };
  }
  if (/^(a\s+little\s+more|more)$/i.test(low) && lastAction) {
    if (lastAction.action === 'scroll') {
      return {
        ...lastAction,
        dx: Math.round((lastAction.dx ?? 0) * 0.65),
        dy: Math.round((lastAction.dy ?? 0) * 0.65),
        fromInstantCommand: true,
        reasonSummary: 'Scroll a little more',
      };
    }
    return { ...lastAction, fromInstantCommand: true, reasonSummary: `A little more: ${lastAction.reasonSummary}` };
  }

  return null;
}

/** Formats a ComputerActionRequest back into readable Freefall command syntax. */
export function formatActionCommand(act: ComputerActionRequest): string {
  if (act.rawCommand) return act.rawCommand;
  switch (act.action) {
    case 'move': return `move ${act.x ?? 0} ${act.y ?? 0}`;
    case 'click_element': return `click #${act.elementIndex ?? 1}`;
    case 'focus_element': return `focus #${act.elementIndex ?? 1}`;
    case 'type_element': return `type #${act.elementIndex ?? 1} ${JSON.stringify(act.text ?? '')}`;
    case 'click': return `click ${act.x ?? 0} ${act.y ?? 0} ${act.button ?? 'left'}`;
    case 'double_click': return `double ${act.x ?? 0} ${act.y ?? 0}`;
    case 'right_click': return `right-click ${act.x ?? 0} ${act.y ?? 0}`;
    case 'drag': return `drag ${act.x ?? 0} ${act.y ?? 0} ${act.x2 ?? 0} ${act.y2 ?? 0}`;
    case 'scroll': return `scroll ${act.x ?? 0} ${act.y ?? 0} ${act.dx ?? 0} ${act.dy ?? 0}`;
    case 'type_text': return `type ${JSON.stringify(act.text ?? '')}`;
    case 'press_key': return `press ${act.key ?? ''}`;
    case 'hotkey': return `press ${(act.keys ?? []).join('+')}`;
    case 'hold_key': return `hold ${act.key ?? ''}`;
    case 'release_key': return `release ${act.key ?? ''}`;
    case 'wait': return `wait ${act.waitMs ?? 500}`;
    case 'inspect_region': return `inspect ${act.x ?? 0} ${act.y ?? 0} ${act.w ?? 200} ${act.h ?? 150}`;
    case 'open_url': return `open ${JSON.stringify(act.url ?? '')}`;
    case 'open_app': return `open ${JSON.stringify(act.appName ?? '')}`;
    case 'search_files': return `find file ${JSON.stringify(act.query ?? '')}`;
    case 'open_file': return `open file ${JSON.stringify(act.filePath ?? '')}`;
    case 'task_add': return `task add ${JSON.stringify(act.text ?? '')}`;
    case 'task_activate': return `task activate ${act.taskId ?? ''}`;
    case 'task_done': return `task done ${act.taskId ?? ''}`;
    case 'note': return `note ${JSON.stringify(act.text ?? '')}`;
    case 'say': return `say ${JSON.stringify(act.text ?? '')}`;
    case 'done': return `done ${JSON.stringify(act.text ?? '')}`;
    case 'point': return `point ${JSON.stringify(act.text ?? '')}`;
    case 'list_windows': return 'list windows';
    case 'focus_window': return `focus window ${JSON.stringify(act.windowFilter ?? '')}`;
    case 'minimize_window': return `minimize window ${JSON.stringify(act.windowFilter ?? '')}`.trim();
    case 'maximize_window': return `maximize window ${JSON.stringify(act.windowFilter ?? '')}`.trim();
    case 'restore_window': return `restore window ${JSON.stringify(act.windowFilter ?? '')}`.trim();
    case 'close_window': return `close window ${JSON.stringify(act.windowFilter ?? '')}`.trim();
    case 'clipboard_read': return 'clipboard read';
    case 'clipboard_write': return `clipboard write ${JSON.stringify(act.text ?? '')}`;
    case 'media_key': return `media ${act.mediaAction ?? 'play_pause'}`;
    case 'set_volume': return `set volume ${act.volumeLevel ?? 50}`;
    case 'list_apps': return 'list apps';
    case 'system_info': return 'system info';
    case 'lock_screen': return 'lock screen';
    default: return act.action;
  }
}
