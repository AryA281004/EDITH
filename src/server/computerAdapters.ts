/**
 * Modular Computer-Use Execution Adapters (ZERO imports from other src/server/* modules
 * to prevent ESM circular initialization).
 *
 * 1. PlaywrightBrowserAdapter — real headless Chromium with #1/#2/#3 DOM stamping,
 *    string-form page.evaluate (immune to tsx/esbuild __name injection), held-key tracking,
 *    safe dry_run/guide simulation, and background/drive execution.
 * 2. WindowsCompanionBridge — authenticated WebSocket + HTTP bridge (Bearer secret +
 *    HMAC-SHA256 command signing) for the real Windows native Python companion helper.
 *    Reports honestly as `not_attached` inside headless Linux containers.
 * 3. ScreenObserverStatus — describes browser getDisplayMedia/upload frame perception.
 */

import crypto from 'crypto';
import fs from 'fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import {
  computeElementIdentityHash,
  computeFrameSignature,
  denormalizeCoordinate,
  isAppExcluded,
  normalizeBoundingBox,
  resolveExecutionSpeedProfile,
  revalidateElementRef,
  sanitizeScreenText,
  sanitizeUrlForLog,
  type ActiveAppInfo,
  type ComputerActionRequest,
  type ComputerAdapterKind,
  type ComputerPolicy,
  type DetectedElement,
  type MonitorInfo,
  type ScreenObservation,
  type ScreenTabInfo,
} from '../lib/computerUse';
import { shortenHudStatus } from '../lib/computerLive';

export interface ExecutionResult {
  ok: boolean;
  simulated?: boolean;
  adapter: ComputerAdapterKind;
  message: string;
  errorCode?: string;
  data?: Record<string, unknown>;
  durationMs: number;
  settleMs?: number;
  settleReason?: string;
}

// ---------------------------------------------------------------------------
// 1. Headless Chromium Adapter (playwright-core)
// ---------------------------------------------------------------------------

function resolveChromiumPath(): string | undefined {
  const candidates = [
    process.env.EDITH_CHROMIUM_PATH,
    '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ].filter(Boolean) as string[];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      // ignore
    }
  }
  return undefined;
}

export class PlaywrightBrowserAdapter {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private lastFrameHash: string | null = null;
  private lastDialogs: string[] = [];
  private lastErrors: string[] = [];
  private heldKeys = new Set<string>();
  private heldButtons = new Set<string>();
  private lastCursor = { x: 640, y: 360 };
  private lastElements: DetectedElement[] = [];

  async isReady(): Promise<boolean> {
    return Boolean(this.page && !this.page.isClosed());
  }

  getHeldState(): { keys: string[]; buttons: string[] } {
    return { keys: Array.from(this.heldKeys), buttons: Array.from(this.heldButtons) };
  }

  getLastElements(): DetectedElement[] {
    return this.lastElements;
  }

  private async ensurePage(): Promise<Page> {
    if (this.page && !this.page.isClosed()) return this.page;
    const executablePath = resolveChromiumPath();
    this.browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    });
    this.context = await this.browser.newContext({
      viewport: { width: 1280, height: 720 },
      acceptDownloads: false,
    });
    this.page = await this.context.newPage();
    this.page.setDefaultTimeout(12_000);
    this.page.on('dialog', async (d) => {
      this.lastDialogs.push(`${d.type()}: ${d.message().slice(0, 160)}`);
      if (this.lastDialogs.length > 5) this.lastDialogs.shift();
      await d.dismiss().catch(() => {});
    });
    this.page.on('pageerror', (err) => {
      this.lastErrors.push(String(err.message || err).slice(0, 180));
      if (this.lastErrors.length > 5) this.lastErrors.shift();
    });
    return this.page;
  }

  async observe(policy: ComputerPolicy, opts?: { includeScreenshot?: boolean }): Promise<ScreenObservation> {
    const page = await this.ensurePage();
    const url = page.url();
    const title = await page.title().catch(() => '');
    const vp = page.viewportSize() || { width: 1280, height: 720 };

    // String-form page.evaluate avoids esbuild/tsx injecting __name() helpers inside Chromium
    const rawDom = (await page.evaluate(`
      (function () {
        var vw = window.innerWidth || 1280;
        var vh = window.innerHeight || 720;
        var selectorList = 'a[href], button, input, textarea, select, [role="button"], [role="link"], [role="textbox"], [role="searchbox"], [role="tab"], [contenteditable="true"]';
        var nodes = Array.prototype.slice.call(document.querySelectorAll(selectorList));
        var items = [];
        for (var i = 0; i < nodes.length && items.length < 80; i++) {
          var el = nodes[i];
          var rect = el.getBoundingClientRect();
          if (rect.width < 4 || rect.height < 4) continue;
          if (rect.bottom < 0 || rect.right < 0 || rect.top > vh || rect.left > vw) continue;
          var style = window.getComputedStyle(el);
          if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) continue;
          var tag = (el.tagName || '').toLowerCase();
          var inputType = (el.getAttribute('type') || '').toLowerCase();
          var isPassword = inputType === 'password' || /password|passcode|otp|cvv/i.test((el.getAttribute('name') || '') + ' ' + (el.getAttribute('autocomplete') || ''));
          var role = el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'button' ? 'button' : tag === 'textarea' ? 'textbox' : tag === 'select' ? 'combobox' : tag === 'input' ? (inputType === 'search' ? 'searchbox' : inputType === 'submit' ? 'button' : 'textbox') : 'element');
          var rawName = (el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || tag).replace(/\\s+/g, ' ').trim().slice(0, 90);
          var id = el.id ? '#' + el.id : '';
          var sel = id || (el.getAttribute('data-testid') ? '[data-testid="' + el.getAttribute('data-testid') + '"]' : '');
          if (!sel) {
            var nth = 1;
            var sib = el.previousElementSibling;
            while (sib) { if (sib.tagName === el.tagName) nth++; sib = sib.previousElementSibling; }
            sel = tag + ':nth-of-type(' + nth + ')';
          }
          var actions = ['click', 'focus'];
          if (tag === 'input' || tag === 'textarea' || el.isContentEditable) actions.push('type');
          items.push({
            id: 'dom-' + (items.length + 1),
            role: role,
            name: rawName,
            label: rawName || role,
            value: isPassword ? '' : (typeof el.value === 'string' ? el.value.slice(0, 60) : ''),
            selector: sel,
            box: { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) },
            enabled: !el.disabled && el.getAttribute('aria-disabled') !== 'true',
            focused: document.activeElement === el,
            interactive: true,
            isPassword: isPassword,
            inputType: inputType,
            href: tag === 'a' ? (el.getAttribute('href') || '').slice(0, 200) : '',
            availableActions: actions
          });
        }
        var bodyText = (document.body && document.body.innerText ? document.body.innerText : '').replace(/\\s+/g, ' ').trim().slice(0, 3500);
        return {
          items: items,
          bodyText: bodyText,
          loading: document.readyState !== 'complete'
        };
      })()
    `)) as {
      items: Array<Omit<DetectedElement, 'index' | 'handle' | 'normalizedBox' | 'identityHash'>>;
      bodyText: string;
      loading: boolean;
    };

    const sanitizedText = sanitizeScreenText(rawDom.bodyText || '');
    const elements: DetectedElement[] = (rawDom.items || []).map((item, i) => {
      const idx = i + 1;
      const safeLabel = item.isPassword ? '[Password Field]' : sanitizeScreenText(item.label).text;
      const el: DetectedElement = {
        ...item,
        index: idx,
        handle: `#${idx}`,
        label: safeLabel,
        name: item.isPassword ? '[Password Field]' : sanitizeScreenText(item.name).text,
        value: item.isPassword ? '' : item.value ? sanitizeScreenText(item.value).text : undefined,
        normalizedBox: normalizeBoundingBox(item.box, vp.width, vp.height),
        appName: 'Chromium',
        windowTitle: title,
        identityHash: '',
      };
      el.identityHash = computeElementIdentityHash({
        role: el.role,
        name: el.name,
        appName: 'Chromium',
        selector: el.selector,
        box: el.box,
      });
      return el;
    });

    this.lastElements = elements;

    let screenshotDataUrl: string | undefined;
    if (opts?.includeScreenshot !== false) {
      const buf = await page.screenshot({ type: 'jpeg', quality: 68, fullPage: false }).catch(() => null);
      if (buf) {
        screenshotDataUrl = `data:image/jpeg;base64,${buf.toString('base64')}`;
      }
    }

    const frameHash = computeFrameSignature(screenshotDataUrl || `${url}|${title}|${elements.length}|${sanitizedText.text.slice(0, 500)}`);
    const changed = this.lastFrameHash !== frameHash;
    this.lastFrameHash = frameHash;

    const tabs: ScreenTabInfo[] = this.context
      ? await Promise.all(
          this.context.pages().map(async (p, idx) => ({
            index: idx,
            title: await p.title().catch(() => 'Tab'),
            url: sanitizeUrlForLog(p.url()) || p.url(),
            active: p === page,
          })),
        )
      : [];

    const activeApp: ActiveAppInfo = {
      appName: 'Chromium',
      windowTitle: title || url || 'about:blank',
      url: sanitizeUrlForLog(url) || url,
    };

    const obs: ScreenObservation = {
      id: `obs-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      ts: Date.now(),
      source: screenshotDataUrl ? 'browser_screenshot' : 'browser_dom',
      adapter: 'browser',
      activeApp,
      url: sanitizeUrlForLog(url) || url,
      title,
      viewport: { width: vp.width, height: vp.height, dpr: 1 },
      tabs,
      screenshotDataUrl,
      frameHash,
      changedFromPrevious: changed,
      loading: rawDom.loading,
      dialogs: [...this.lastDialogs],
      errors: [...this.lastErrors],
      summary: `${title || url || 'Blank page'} — ${elements.length} interactive elements`,
      visibleText: sanitizedText.text,
      elements,
      redactedTypes: sanitizedText.redactedTypes,
      captureScope: policy.captureScope,
      excludedAppsApplied: policy.excludedApps,
    };
    this.lastDialogs = [];
    this.lastErrors = [];
    return obs;
  }

  async execute(
    action: ComputerActionRequest,
    policy: ComputerPolicy,
    opts?: { simulateOnly?: boolean; expectedElement?: DetectedElement | null },
  ): Promise<ExecutionResult> {
    const t0 = Date.now();
    const page = await this.ensurePage();
    const vp = page.viewportSize() || { width: 1280, height: 720 };

    if (opts?.simulateOnly) {
      return {
        ok: true,
        simulated: true,
        adapter: 'browser',
        message: `[${policy.mode.toUpperCase()}] Simulated "${action.rawCommand || action.action}" — zero input injected.`,
        durationMs: Date.now() - t0,
      };
    }

    try {
      // Element-handle actions ALWAYS revalidate against fresh DOM right before acting
      if (action.elementIndex !== undefined && (action.action === 'click_element' || action.action === 'focus_element' || action.action === 'type_element')) {
        const fresh = await this.observe(policy, { includeScreenshot: false });
        const check = revalidateElementRef(action.elementIndex, opts?.expectedElement ?? this.lastElements.find((e) => e.index === action.elementIndex), fresh);
        if (!check.ok) {
          return { ok: false, adapter: 'browser', message: check.reason, durationMs: Date.now() - t0 };
        }
        const el = check.element;
        const cx = Math.round(el.box.x + el.box.w / 2);
        const cy = Math.round(el.box.y + el.box.h / 2);

        if (action.action === 'click_element') {
          await page.mouse.click(cx, cy, { button: action.button || 'left', clickCount: action.clickCount || 1 });
          this.lastCursor = { x: cx, y: cy };
          return { ok: true, adapter: 'browser', message: `Clicked #${el.index} ("${el.label}")`, durationMs: Date.now() - t0 };
        }
        if (action.action === 'focus_element') {
          await page.mouse.click(cx, cy);
          this.lastCursor = { x: cx, y: cy };
          return { ok: true, adapter: 'browser', message: `Focused #${el.index} ("${el.label}")`, durationMs: Date.now() - t0 };
        }
        if (action.action === 'type_element') {
          const speed = resolveExecutionSpeedProfile(policy.executionSpeed);
          await page.mouse.click(cx, cy);
          this.lastCursor = { x: cx, y: cy };
          if (action.text) {
            await page.keyboard.type(action.text, { delay: speed.typingCharDelayMs });
          }
          return { ok: true, adapter: 'browser', message: `Typed ${action.text?.length || 0} chars into #${el.index} ("${el.label}")`, durationMs: Date.now() - t0 };
        }
      }

      const speedProfile = resolveExecutionSpeedProfile(policy.executionSpeed);

      switch (action.action) {
        case 'open_url': {
          if (!action.url) return { ok: false, adapter: 'browser', message: 'Missing URL', durationMs: Date.now() - t0 };
          await page.goto(action.url, { waitUntil: 'domcontentloaded', timeout: 15_000 });
          return { ok: true, adapter: 'browser', message: `Navigated to ${page.url()}`, data: { url: page.url() }, durationMs: Date.now() - t0 };
        }
        case 'move': {
          const pt = denormalizeCoordinate(action.x ?? this.lastCursor.x, action.y ?? this.lastCursor.y, vp.width, vp.height, action.normalized);
          await page.mouse.move(pt.x, pt.y);
          this.lastCursor = pt;
          return { ok: true, adapter: 'browser', message: `Moved cursor to (${pt.x}, ${pt.y})`, durationMs: Date.now() - t0 };
        }
        case 'click':
        case 'double_click':
        case 'right_click': {
          const pt = denormalizeCoordinate(action.x ?? this.lastCursor.x, action.y ?? this.lastCursor.y, vp.width, vp.height, action.normalized);
          const btn = action.action === 'right_click' ? 'right' : action.button || 'left';
          const count = action.action === 'double_click' ? 2 : action.clickCount || 1;
          await page.mouse.click(pt.x, pt.y, { button: btn, clickCount: count });
          this.lastCursor = pt;
          return { ok: true, adapter: 'browser', message: `${action.action} at (${pt.x}, ${pt.y})`, durationMs: Date.now() - t0 };
        }
        case 'drag': {
          const p1 = denormalizeCoordinate(action.x ?? 0, action.y ?? 0, vp.width, vp.height, action.normalized);
          const p2 = denormalizeCoordinate(action.x2 ?? p1.x, action.y2 ?? p1.y, vp.width, vp.height, action.normalized);
          await page.mouse.move(p1.x, p1.y);
          await page.mouse.down();
          this.heldButtons.add('left');
          await page.mouse.move(p2.x, p2.y, { steps: speedProfile.dragSteps });
          await page.mouse.up();
          this.heldButtons.delete('left');
          this.lastCursor = p2;
          return { ok: true, adapter: 'browser', message: `Dragged (${p1.x},${p1.y}) -> (${p2.x},${p2.y})`, durationMs: Date.now() - t0 };
        }
        case 'scroll': {
          const pt = denormalizeCoordinate(action.x ?? 640, action.y ?? 360, vp.width, vp.height, action.normalized);
          await page.mouse.move(pt.x, pt.y);
          await page.mouse.wheel(action.dx ?? 0, action.dy ?? 420);
          return { ok: true, adapter: 'browser', message: `Scrolled dx=${action.dx ?? 0}, dy=${action.dy ?? 420}`, durationMs: Date.now() - t0 };
        }
        case 'type_text': {
          await page.keyboard.type(action.text || '', { delay: speedProfile.typingCharDelayMs });
          return { ok: true, adapter: 'browser', message: `Typed ${action.text?.length || 0} chars`, durationMs: Date.now() - t0 };
        }
        case 'press_key': {
          if (!action.key) return { ok: false, adapter: 'browser', message: 'Missing key', durationMs: Date.now() - t0 };
          await page.keyboard.press(action.key);
          return { ok: true, adapter: 'browser', message: `Pressed ${action.key}`, durationMs: Date.now() - t0 };
        }
        case 'hotkey': {
          const keys = action.keys || [];
          if (!keys.length) return { ok: false, adapter: 'browser', message: 'Missing hotkey tokens', durationMs: Date.now() - t0 };
          const chord = keys.join('+');
          await page.keyboard.press(chord);
          return { ok: true, adapter: 'browser', message: `Pressed hotkey ${chord}`, durationMs: Date.now() - t0 };
        }
        case 'hold_key': {
          if (!action.key) return { ok: false, adapter: 'browser', message: 'Missing key', durationMs: Date.now() - t0 };
          await page.keyboard.down(action.key);
          this.heldKeys.add(action.key);
          return { ok: true, adapter: 'browser', message: `Holding key ${action.key}`, durationMs: Date.now() - t0 };
        }
        case 'release_key': {
          if (!action.key) return { ok: false, adapter: 'browser', message: 'Missing key', durationMs: Date.now() - t0 };
          await page.keyboard.up(action.key);
          this.heldKeys.delete(action.key);
          return { ok: true, adapter: 'browser', message: `Released key ${action.key}`, durationMs: Date.now() - t0 };
        }
        case 'wait': {
          const ms = Math.min(10_000, Math.max(50, action.waitMs ?? 500));
          await page.waitForTimeout(ms);
          return { ok: true, adapter: 'browser', message: `Waited ${ms}ms`, durationMs: Date.now() - t0 };
        }
        case 'extract_content': {
          const text = String(await page.evaluate(`(document.body && document.body.innerText ? document.body.innerText : '').slice(0, 6000)`));
          const safe = sanitizeScreenText(text).text;
          return { ok: true, adapter: 'browser', message: `Extracted ${safe.length} chars`, data: { text: safe }, durationMs: Date.now() - t0 };
        }
        case 'go_back': {
          await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
          return { ok: true, adapter: 'browser', message: `Went back to ${page.url()}`, durationMs: Date.now() - t0 };
        }
        case 'reload': {
          await page.reload({ waitUntil: 'domcontentloaded' });
          return { ok: true, adapter: 'browser', message: 'Reloaded page', durationMs: Date.now() - t0 };
        }
        case 'switch_tab': {
          const pages = this.context?.pages() || [];
          const target = pages[action.tabIndex ?? 0];
          if (!target) return { ok: false, adapter: 'browser', message: `Tab ${action.tabIndex} not found`, durationMs: Date.now() - t0 };
          this.page = target;
          await target.bringToFront();
          return { ok: true, adapter: 'browser', message: `Switched to tab ${action.tabIndex}`, durationMs: Date.now() - t0 };
        }
        case 'close_tab': {
          const pages = this.context?.pages() || [];
          const idx = action.tabIndex ?? pages.indexOf(page);
          const target = pages[idx];
          if (!target) return { ok: false, adapter: 'browser', message: 'Tab not found', durationMs: Date.now() - t0 };
          if (pages.length <= 1) {
            await target.goto('about:blank');
          } else {
            await target.close();
            this.page = this.context?.pages()[0] || null;
          }
          return { ok: true, adapter: 'browser', message: `Closed tab ${idx}`, durationMs: Date.now() - t0 };
        }
        case 'download_file': {
          return { ok: false, adapter: 'browser', message: 'Downloads require operator approval and Windows Companion or manual save.', durationMs: Date.now() - t0 };
        }
        case 'open_app':
        case 'open_file':
        case 'search_files':
        case 'list_apps':
        case 'list_windows':
        case 'focus_window':
        case 'minimize_window':
        case 'maximize_window':
        case 'restore_window':
        case 'close_window':
        case 'clipboard_read':
        case 'clipboard_write':
        case 'media_key':
        case 'set_volume':
        case 'system_info':
        case 'lock_screen':
          return {
            ok: false,
            adapter: 'browser',
            message: `Action "${action.action}" requires E.D.I.T.H. Desktop running and connected on Windows.`,
            durationMs: Date.now() - t0,
          };
        default:
          return { ok: true, adapter: 'browser', message: `Handled ${action.action}`, durationMs: Date.now() - t0 };
      }
    } catch (err) {
      return { ok: false, adapter: 'browser', message: (err as Error).message || 'Browser execution error', durationMs: Date.now() - t0 };
    }
  }

  async releaseAllHeld(): Promise<string[]> {
    const released: string[] = [];
    if (this.page && !this.page.isClosed()) {
      for (const key of Array.from(this.heldKeys)) {
        await this.page.keyboard.up(key).catch(() => {});
        released.push(`key:${key}`);
      }
      for (const btn of Array.from(this.heldButtons)) {
        await this.page.mouse.up({ button: btn as 'left' | 'right' | 'middle' }).catch(() => {});
        released.push(`button:${btn}`);
      }
    }
    this.heldKeys.clear();
    this.heldButtons.clear();
    return released;
  }

  async close(): Promise<void> {
    await this.releaseAllHeld();
    await this.browser?.close().catch(() => {});
    this.browser = null;
    this.context = null;
    this.page = null;
  }
}

// ---------------------------------------------------------------------------
// 2. Signed Windows Native Companion Bridge (WS + HTTP)
// ---------------------------------------------------------------------------

export interface CompanionCommandEnvelope {
  id: string;
  ts: number;
  kind: 'action' | 'release_all' | 'observe' | 'ping' | 'cancel_pending' | 'sync_policy';
  payload: Record<string, unknown>;
  signature: string;
}

export class WindowsCompanionBridge {
  private lastHeartbeatAt = 0;
  private runtimePairingSecret = '';
  private pairingCreatedAt: number | null = null;
  private companionInfo: {
    hostName?: string;
    osVersion?: string;
    version?: string;
    clientType?: 'electron_desktop' | 'python_companion' | 'unknown';
    osEngine?: 'python_win32_uia' | 'powershell_uia' | 'unknown';
    monitors: MonitorInfo[];
    activeApp: ActiveAppInfo | null;
    capabilities: string[];
  } = {
    monitors: [],
    activeApp: null,
    capabilities: [],
  };
  private latestObservation: ScreenObservation | null = null;
  private pendingCommands: CompanionCommandEnvelope[] = [];
  private wsSend: ((json: string) => void) | null = null;
  private pendingResults = new Map<string, { resolve: (res: ExecutionResult) => void; timer: ReturnType<typeof setTimeout>; startedAt: number }>();
  private observationListeners = new Set<(obs: ScreenObservation) => void>();

  onObservation(listener: (obs: ScreenObservation) => void): () => void {
    this.observationListeners.add(listener);
    return () => {
      this.observationListeners.delete(listener);
    };
  }

  getSecret(): string {
    return process.env.EDITH_COMPANION_SECRET?.trim() || this.runtimePairingSecret || '';
  }

  generatePairingToken(): { token: string; createdAt: number } {
    this.runtimePairingSecret = crypto.randomBytes(24).toString('hex');
    this.pairingCreatedAt = Date.now();
    return { token: this.runtimePairingSecret, createdAt: this.pairingCreatedAt };
  }

  revokePairingToken(): void {
    this.runtimePairingSecret = '';
    this.pairingCreatedAt = null;
    this.pendingCommands = [];
    this.wsSend = null;
    this.lastHeartbeatAt = 0;
    this.companionInfo = { monitors: [], activeApp: null, capabilities: [] };
  }

  verifyBearer(authHeader?: string): boolean {
    const secret = this.getSecret();
    if (!secret || !authHeader) return false;
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (!match) return false;
    const provided = Buffer.from(match[1]);
    const expected = Buffer.from(secret);
    if (provided.length !== expected.length) return false;
    return crypto.timingSafeEqual(provided, expected);
  }

  signEnvelope(base: Omit<CompanionCommandEnvelope, 'signature'>): CompanionCommandEnvelope {
    const secret = this.getSecret();
    const canonical = JSON.stringify({ id: base.id, ts: base.ts, kind: base.kind, payload: base.payload });
    const sig = secret ? crypto.createHmac('sha256', secret).update(canonical).digest('hex') : '';
    return { ...base, signature: sig };
  }

  attachWebSocket(sendFn: (json: string) => void): () => void {
    this.wsSend = sendFn;
    this.lastHeartbeatAt = Date.now();
    return () => {
      if (this.wsSend === sendFn) this.wsSend = null;
    };
  }

  isAttached(): boolean {
    return Boolean(this.wsSend) || (this.lastHeartbeatAt > 0 && Date.now() - this.lastHeartbeatAt < 15_000);
  }

  getStatus() {
    const attached = this.isAttached();
    return {
      status: attached ? ('attached' as const) : ('not_attached' as const),
      transport: this.wsSend ? 'websocket' : attached ? 'http_poll' : 'none',
      clientType: attached ? (this.companionInfo.clientType || 'unknown') : 'none',
      osEngine: attached ? (this.companionInfo.osEngine || 'unknown') : 'none',
      secretConfigured: Boolean(this.getSecret()),
      runtimePairingActive: Boolean(this.runtimePairingSecret),
      pairingCreatedAt: this.pairingCreatedAt,
      lastHeartbeatAt: this.lastHeartbeatAt || null,
      hostName: this.companionInfo.hostName || null,
      osVersion: this.companionInfo.osVersion || null,
      version: this.companionInfo.version || null,
      monitors: this.companionInfo.monitors,
      activeApp: this.companionInfo.activeApp,
      capabilities: this.companionInfo.capabilities,
      queuedCommands: this.pendingCommands.length,
    };
  }

  recordHeartbeat(body: Record<string, unknown>, policy: ComputerPolicy): void {
    this.lastHeartbeatAt = Date.now();
    if (typeof body.hostName === 'string') this.companionInfo.hostName = body.hostName.slice(0, 80);
    if (typeof body.osVersion === 'string') this.companionInfo.osVersion = body.osVersion.slice(0, 80);
    if (typeof body.version === 'string') this.companionInfo.version = body.version.slice(0, 40);
    if (body.clientType === 'electron_desktop' || body.clientType === 'python_companion') {
      this.companionInfo.clientType = body.clientType;
    } else if (!this.companionInfo.clientType) {
      this.companionInfo.clientType = 'python_companion';
    }
    if (body.osEngine === 'python_win32_uia' || body.osEngine === 'powershell_uia') {
      this.companionInfo.osEngine = body.osEngine;
    }
    if (Array.isArray(body.monitors)) {
      this.companionInfo.monitors = body.monitors.slice(0, 8) as MonitorInfo[];
    }
    if (Array.isArray(body.capabilities)) {
      this.companionInfo.capabilities = body.capabilities.map(String).slice(0, 20);
    }
    if (body.activeApp && typeof body.activeApp === 'object') {
      const a = body.activeApp as ActiveAppInfo;
      if (!isAppExcluded(a.appName || '', policy.excludedApps)) {
        this.companionInfo.activeApp = a;
      }
    }
    if (body.observation && typeof body.observation === 'object') {
      const obs = body.observation as ScreenObservation;
      if (!isAppExcluded(obs.activeApp?.appName || '', policy.excludedApps)) {
        const nextObs: ScreenObservation = { ...obs, adapter: 'windows_companion', source: 'windows_companion', ts: Date.now() };
        this.latestObservation = nextObs;
        for (const listener of this.observationListeners) {
          try {
            listener(nextObs);
          } catch {
            // isolate subscriber errors
          }
        }
      }
    }
  }

  getLatestObservation(): ScreenObservation | null {
    return this.latestObservation;
  }

  pollCommands(): CompanionCommandEnvelope[] {
    const out = this.pendingCommands.splice(0, 10);
    return out;
  }

  handleCommandResult(commandId: string, result: ExecutionResult): void {
    const pending = this.pendingResults.get(commandId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingResults.delete(commandId);
    pending.resolve(result);
  }

  async sendAction(
    action: ComputerActionRequest,
    simulateOnly = false,
    mode?: string,
    executionSpeed?: string,
    newTask?: boolean,
  ): Promise<ExecutionResult> {
    const t0 = Date.now();
    if (simulateOnly) {
      return {
        ok: true,
        simulated: true,
        adapter: 'windows_companion',
        message: `Simulated Windows action "${action.rawCommand || action.action}" (no OS input injected).`,
        durationMs: Date.now() - t0,
      };
    }
    if (!this.isAttached()) {
      return {
        ok: false,
        adapter: 'windows_companion',
        message: 'Windows Native Companion is not attached. Run windows-companion/start.ps1 on your Windows PC to enable native desktop control.',
        durationMs: Date.now() - t0,
      };
    }
    const env = this.signEnvelope({
      id: `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      ts: Date.now(),
      kind: 'action',
      payload: {
        ...(action as unknown as Record<string, unknown>),
        ...(mode ? { mode } : {}),
        ...(executionSpeed ? { speed: executionSpeed } : {}),
        ...(newTask ? { newTask: true } : {}),
      },
    });
    const actionTimeoutMs =
      action.action === 'open_app' || action.action === 'open_url' ? 16_000 : 12_000;
    return await new Promise<ExecutionResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingResults.delete(env.id);
        resolve({
          ok: false,
          adapter: 'windows_companion',
          message: 'Windows Companion command timed out.',
          durationMs: Date.now() - t0,
        });
      }, actionTimeoutMs);
      this.pendingResults.set(env.id, { resolve, timer, startedAt: t0 });
      if (this.wsSend) {
        this.wsSend(JSON.stringify(env));
      } else {
        this.pendingCommands.push(env);
      }
    });
  }

  cancelPending(reason = 'Redirected by user'): void {
    this.pendingCommands = [];
    for (const [cmdId, pending] of this.pendingResults.entries()) {
      clearTimeout(pending.timer);
      this.pendingResults.delete(cmdId);
      pending.resolve({
        ok: false,
        adapter: 'windows_companion',
        message: `Cancelled stale action: ${reason}`,
        durationMs: Date.now() - pending.startedAt,
      });
    }
    if (!this.isAttached()) return;
    const env = this.signEnvelope({
      id: `can-${Date.now()}`,
      ts: Date.now(),
      kind: 'cancel_pending',
      payload: { reason },
    });
    if (this.wsSend) {
      this.wsSend(JSON.stringify(env));
    } else {
      this.pendingCommands.push(env);
    }
  }

  pushPolicySync(policy: ComputerPolicy): void {
    if (!this.isAttached()) return;
    const env = this.signEnvelope({
      id: `pol-${Date.now()}`,
      ts: Date.now(),
      kind: 'sync_policy',
      payload: {
        mode: policy.mode,
        executionSpeed: policy.executionSpeed,
        excludedApps: policy.excludedApps,
        captureScope: policy.captureScope,
        targetAppName: policy.targetAppName,
        excludePasswordFields: policy.excludePasswordFields,
      },
    });
    if (this.wsSend) {
      this.wsSend(JSON.stringify(env));
    } else {
      this.pendingCommands.push(env);
    }
  }

  pushOverlayAnnotations(
    annotations: unknown[],
    statusMessage?: string,
    modeOrOpts?:
      | string
      | {
          mode?: string;
          speed?: string;
          cursor?: { x: number; y: number; clicking?: boolean } | null;
        },
  ): void {
    if (!this.wsSend) return;
    const opts = typeof modeOrOpts === 'string' ? { mode: modeOrOpts } : modeOrOpts || {};
    const clippedStatus = statusMessage ? shortenHudStatus(statusMessage, 58) : undefined;
    const env = this.signEnvelope({
      id: `ovl-${Date.now()}`,
      ts: Date.now(),
      kind: 'observe',
      payload: {
        type: 'overlay_update',
        annotations: annotations.slice(0, 10),
        statusMessage: clippedStatus,
        ...(opts.mode ? { mode: opts.mode } : {}),
        ...(opts.speed ? { speed: opts.speed } : {}),
        ...(opts.cursor ? { cursor: opts.cursor } : {}),
      },
    });
    this.wsSend(JSON.stringify(env));
  }

  clearAndReleaseAll(): void {
    this.pendingCommands = [];
    for (const [cmdId, pending] of this.pendingResults.entries()) {
      clearTimeout(pending.timer);
      this.pendingResults.delete(cmdId);
      pending.resolve({
        ok: false,
        adapter: 'windows_companion',
        message: 'Aborted by Emergency Stop.',
        durationMs: Date.now() - pending.startedAt,
      });
    }
    if (!this.isAttached()) return;
    const env = this.signEnvelope({
      id: `rel-${Date.now()}`,
      ts: Date.now(),
      kind: 'release_all',
      payload: { reason: 'emergency_stop' },
    });
    if (this.wsSend) {
      this.wsSend(JSON.stringify(env));
    } else {
      this.pendingCommands.push(env);
    }
  }
}

export const browserAdapter = new PlaywrightBrowserAdapter();
export const windowsCompanionBridge = new WindowsCompanionBridge();

export function getScreenObserverStatus() {
  return {
    browserDisplayMediaSupported: true,
    uploadFrameSupported: true,
    headlessLinuxEnvironment: !process.env.DISPLAY,
    chromiumAvailable: Boolean(resolveChromiumPath()),
  };
}
