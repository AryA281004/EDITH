'use strict';
/**
 * Adaptive screen settle wait adapted from Freefall (MIT).
 *
 * Reference: https://github.com/walidboulanouar/freefall
 * src/freefall/brain/settle.py — MIT License (c) Walid Boulanouar.
 *
 * Replaces fixed sleeps after actions with a bounded, interruptible polling loop:
 * - Waits briefly for an initial reaction before declaring the screen unchanged.
 * - Keeps checking until the screen has been quiet for ~300 ms.
 * - Keeps waiting while busy (busy cursor, progress bar/spinner, or newly opened window).
 * - Compares 8x6 grid regions so tiny or constant noise (blinking caret, clock, video)
 *   does not hold up settling.
 * - For open_app / open_url, waits until the target window reaches the foreground.
 * - Hard caps: 3 s for normal actions, 10 s for opening apps and pages. Never hangs.
 * - Exits immediately (<25 ms slice) when isInterrupted() returns true.
 */

const REGION_COLS = 8;
const REGION_ROWS = 6;
const QUIET_MS = 300;
const OPEN_WINDOW_SETTLE_MS = 350;
const INITIAL_REACTION_MS = 220;
const POLL_MS = 60;
const INTERRUPT_SLICE_MS = 25;
const NORMAL_MAX_MS = 3000;
const LAUNCH_MAX_MS = 10000;

const BUSY_ROLES = new Set([
  'progressbar',
  'progress bar',
  'busy',
  'spinner',
  'axbusyindicator',
  'axprogressindicator',
]);

const BUSY_KEYWORDS = ['loading', 'please wait', 'working on it', 'updating'];

const BROWSER_NAMES = ['chrome', 'msedge', 'edge', 'firefox', 'brave', 'opera', 'vivaldi'];

const APP_ALIASES = {
  vscode: ['code', 'visual studio code'],
  'vs code': ['code', 'visual studio code'],
  edge: ['msedge', 'microsoft edge'],
  calc: ['calculator', 'calc', 'applicationframehost'],
  calculator: ['calculator', 'calc', 'applicationframehost'],
  settings: ['systemsettings', 'settings', 'applicationframehost'],
  store: ['winstore', 'microsoft store', 'applicationframehost'],
  whatsapp: ['whatsapp'],
  chrome: ['chrome', 'google chrome'],
  notepad: ['notepad'],
  explorer: ['explorer', 'file explorer'],
  spotify: ['spotify'],
};

function hasBusyIndicator(elements) {
  if (!Array.isArray(elements) || elements.length === 0) return false;
  for (const el of elements) {
    if (!el || typeof el !== 'object') continue;
    const role = String(el.role || '').trim().toLowerCase();
    if (BUSY_ROLES.has(role)) return true;
    const name = String(el.name || el.label || '').trim().toLowerCase();
    if ((role === 'status' || role === 'text' || role === 'label') && BUSY_KEYWORDS.some((kw) => name.includes(kw))) {
      return true;
    }
  }
  return false;
}

/**
 * Compute an 8x6 array of FNV-1a 32-bit region hashes from a BGRA/RGBA raw pixel buffer.
 * Samples pixels sparsely inside each tile for low CPU cost.
 */
function computeRegionHashesFromBGRA(buf, width, height, cols = REGION_COLS, rows = REGION_ROWS) {
  if (!buf || !width || !height || width < cols || height < rows) return [];
  const hashes = new Array(cols * rows);
  const tileW = width / cols;
  const tileH = height / rows;
  const stepX = Math.max(1, Math.floor(tileW / 8));
  const stepY = Math.max(1, Math.floor(tileH / 8));

  for (let r = 0; r < rows; r += 1) {
    const y0 = Math.floor(r * tileH);
    const y1 = Math.min(height, Math.floor((r + 1) * tileH));
    for (let c = 0; c < cols; c += 1) {
      const x0 = Math.floor(c * tileW);
      const x1 = Math.min(width, Math.floor((c + 1) * tileW));
      let h = 0x811c9dc5;
      for (let y = y0; y < y1; y += stepY) {
        const rowOff = y * width * 4;
        for (let x = x0; x < x1; x += stepX) {
          const i = rowOff + x * 4;
          if (i + 2 >= buf.length) continue;
          // Quantize lowest 2 bits to ignore sub-pixel/compression shimmer
          h ^= buf[i] & 0xfc;
          h = Math.imul(h, 0x01000193) >>> 0;
          h ^= buf[i + 1] & 0xfc;
          h = Math.imul(h, 0x01000193) >>> 0;
          h ^= buf[i + 2] & 0xfc;
          h = Math.imul(h, 0x01000193) >>> 0;
        }
      }
      hashes[r * cols + c] = h.toString(16).padStart(8, '0');
    }
  }
  return hashes;
}

/**
 * Compare previous and current 8x6 region hashes.
 * Ignores:
 * - tiny single-tile changes (e.g. blinking caret or clock digits),
 * - tiles already marked as constantly changing (e.g. playing video / animated badge).
 */
function classifyRegionChange(prevRegions, nextRegions, repeatingTiles, tileChangeCounts) {
  if (!Array.isArray(prevRegions) || !Array.isArray(nextRegions) || prevRegions.length === 0 || nextRegions.length === 0) {
    return { meaningful: false, changedTiles: [], ignoredTiny: false, ignoredRepeating: false, hasRegionData: false };
  }
  const len = Math.min(prevRegions.length, nextRegions.length);
  const changedTiles = [];
  for (let i = 0; i < len; i += 1) {
    if (prevRegions[i] !== nextRegions[i]) {
      changedTiles.push(i);
      if (tileChangeCounts) {
        tileChangeCounts.set(i, (tileChangeCounts.get(i) || 0) + 1);
      }
    }
  }
  if (changedTiles.length === 0) {
    return { meaningful: false, changedTiles, ignoredTiny: false, ignoredRepeating: false, hasRegionData: true };
  }
  // Single-tile change (<= 1 tile out of 48, ~2%) is treated as blinking caret / clock noise.
  if (changedTiles.length <= 1) {
    return { meaningful: false, changedTiles, ignoredTiny: true, ignoredRepeating: false, hasRegionData: true };
  }
  // If every dirty tile is already known to be constantly changing (e.g. playing video / spinner clock)
  // treat as constant ambient motion rather than a fresh UI reaction.
  const hasNewTile = changedTiles.some((idx) => !repeatingTiles || !repeatingTiles.has(idx));
  if (!hasNewTile) {
    return { meaningful: false, changedTiles, ignoredTiny: false, ignoredRepeating: true, hasRegionData: true };
  }
  return { meaningful: true, changedTiles, ignoredTiny: false, ignoredRepeating: false, hasRegionData: true };
}

function isLaunchAction(actionName) {
  return actionName === 'open_app' || actionName === 'open_url';
}

function resolveMaxWaitMs(actionName) {
  return isLaunchAction(actionName) ? LAUNCH_MAX_MS : NORMAL_MAX_MS;
}

function isTargetWindowForeground(action, beforeActive, currentActive) {
  const act = String(action?.action || '');
  if (!isLaunchAction(act)) return true;

  const appName = String(currentActive?.appName || '').trim().toLowerCase();
  const title = String(currentActive?.windowTitle || '').trim().toLowerCase();
  const hwnd = Number(currentActive?.hwnd || 0);
  const beforeHwnd = Number(beforeActive?.hwnd || 0);
  const beforeTitle = String(beforeActive?.windowTitle || '').trim().toLowerCase();
  const hay = `${appName} ${title}`;

  if (act === 'open_app') {
    const rawTarget = String(action?.appName || action?.app || '').trim().toLowerCase();
    if (!rawTarget) return hwnd > 0 && hwnd !== beforeHwnd;
    const baseTarget = rawTarget.replace(/\.exe$/i, '').trim();
    const candidates = [baseTarget, ...(APP_ALIASES[baseTarget] || [])];
    if (candidates.some((c) => c && hay.includes(c))) return true;
    return false;
  }

  if (act === 'open_url') {
    const isBrowser = BROWSER_NAMES.some((b) => appName.includes(b) || title.includes(b));
    if (!isBrowser) return false;
    if (beforeHwnd > 0 && hwnd > 0 && hwnd !== beforeHwnd) return true;
    if (title && title !== beforeTitle) return true;
    return false;
  }

  return true;
}

/**
 * Pure act-or-wait decision with zero clock/I/O dependencies.
 */
function evaluateSettle(params) {
  const {
    elapsedMs,
    maxWaitMs = NORMAL_MAX_MS,
    quietMs = QUIET_MS,
    openWindowSettleMs = OPEN_WINDOW_SETTLE_MS,
    initialReactionMs = INITIAL_REACTION_MS,
    hasBusy = false,
    busyCursor = false,
    targetReady = true,
    sawMeaningfulChange = false,
    lastChangeAgeMs = null,
    windowOpenAgeMs = null,
    hasSamples = false,
  } = params;

  if (elapsedMs >= maxWaitMs) {
    return { shouldWait: false, reason: 'max_wait_reached' };
  }
  if (!targetReady) {
    return { shouldWait: true, reason: 'awaiting_target_window' };
  }
  if (busyCursor) {
    return { shouldWait: true, reason: 'busy_cursor' };
  }
  if (hasBusy) {
    return { shouldWait: true, reason: 'busy_indicator' };
  }
  if (windowOpenAgeMs !== null && windowOpenAgeMs < openWindowSettleMs) {
    return { shouldWait: true, reason: 'window_opening' };
  }
  if (lastChangeAgeMs !== null && lastChangeAgeMs < quietMs) {
    return { shouldWait: true, reason: 'screen_changing' };
  }
  if (!hasSamples) {
    return { shouldWait: true, reason: 'awaiting_first_sample' };
  }
  if (!sawMeaningfulChange && elapsedMs < Math.min(maxWaitMs, initialReactionMs)) {
    return { shouldWait: true, reason: 'awaiting_reaction' };
  }
  return {
    shouldWait: false,
    reason: sawMeaningfulChange ? 'settled_quiet' : 'settled_no_change',
  };
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function sleepInterruptible(ms, isInterruptedFn, sleepFn) {
  let remaining = Math.max(0, ms);
  while (remaining > 0) {
    if (isInterruptedFn && isInterruptedFn()) return true;
    const slice = Math.min(remaining, INTERRUPT_SLICE_MS);
    await sleepFn(slice);
    remaining -= slice;
  }
  return Boolean(isInterruptedFn && isInterruptedFn());
}

/**
 * Bounded adaptive settle loop.
 * `observeFn()` must return a lightweight object:
 * {
 *   activeApp?: { hwnd?: number, appName?: string, windowTitle?: string },
 *   frameHash?: string,
 *   regionHashes?: string[],
 *   elements?: Array<{ role?: string, name?: string, label?: string }>,
 *   cursorBusy?: boolean,
 *   loading?: boolean,
 * }
 */
async function waitUntilSettled(observeFn, opts = {}) {
  const clockFn = opts.clockFn || (() => Date.now());
  const sleepFn = opts.sleepFn || defaultSleep;
  const isInterruptedFn = opts.isInterruptedFn || null;
  const action = opts.action || {};
  const actionName = String(action.action || '');
  const maxWaitMs = typeof opts.maxWaitMs === 'number' ? opts.maxWaitMs : resolveMaxWaitMs(actionName);
  const quietMs = typeof opts.quietMs === 'number' ? opts.quietMs : QUIET_MS;
  const openWindowSettleMs = typeof opts.openWindowSettleMs === 'number' ? opts.openWindowSettleMs : OPEN_WINDOW_SETTLE_MS;
  const initialReactionMs = typeof opts.initialReactionMs === 'number' ? opts.initialReactionMs : INITIAL_REACTION_MS;
  const pollMs = typeof opts.pollMs === 'number' ? opts.pollMs : POLL_MS;
  const beforeActive = opts.beforeActive || {};
  const beforeHash = String(opts.beforeHash || '');
  const beforeRegions = Array.isArray(opts.beforeRegions) ? opts.beforeRegions : [];

  const start = clockFn();
  let lastHash = beforeHash;
  let lastRegions = beforeRegions;
  let lastHwnd = Number(beforeActive.hwnd || 0);
  let lastTitle = String(beforeActive.windowTitle || '');
  let lastChangeTs = null;
  let windowOpenTs = null;
  let polls = 0;
  let sawMeaningfulChange = false;
  let windowChanged = false;
  let ignoredTinyChanges = 0;
  let ignoredRepeatingChanges = 0;
  const tileChangeCounts = new Map();
  const repeatingTiles = new Set();

  while (true) {
    if (isInterruptedFn && isInterruptedFn()) {
      return {
        settled: false,
        timedOut: false,
        interrupted: true,
        reason: 'interrupted',
        waitedMs: Math.max(0, Math.round(clockFn() - start)),
        polls,
        changedAfterAction: sawMeaningfulChange,
        windowChanged,
        ignoredTinyChanges,
        ignoredRepeatingChanges,
      };
    }

    const snap = (await observeFn()) || {};
    const now = clockFn();
    polls += 1;

    const curActive = snap.activeApp || {};
    const curHwnd = Number(curActive.hwnd || 0);
    const curTitle = String(curActive.windowTitle || '');
    const curHash = String(snap.frameHash || '');
    const curRegions = Array.isArray(snap.regionHashes) ? snap.regionHashes : [];
    const cursorBusy = Boolean(snap.cursorBusy);
    const hasBusy = Boolean(snap.loading) || hasBusyIndicator(snap.elements);

    const hwndChanged = curHwnd > 0 && lastHwnd > 0 && curHwnd !== lastHwnd;
    if (hwndChanged) {
      windowChanged = true;
      sawMeaningfulChange = true;
      windowOpenTs = now;
      lastChangeTs = now;
    } else if (curTitle && lastTitle && curTitle !== lastTitle) {
      sawMeaningfulChange = true;
      lastChangeTs = now;
    }

    if (curRegions.length > 0 && lastRegions.length > 0) {
      const diff = classifyRegionChange(lastRegions, curRegions, repeatingTiles, tileChangeCounts);
      // Promote any tile changing repeatedly while <= 50% of screen is active as ambient repeating motion (clock/video).
      if (diff.changedTiles.length > 0 && diff.changedTiles.length <= Math.floor(curRegions.length * 0.5)) {
        for (const idx of diff.changedTiles) {
          if ((tileChangeCounts.get(idx) || 0) >= 3) {
            repeatingTiles.add(idx);
          }
        }
      }
      if (diff.meaningful) {
        sawMeaningfulChange = true;
        lastChangeTs = now;
      } else if (diff.ignoredTiny) {
        ignoredTinyChanges += 1;
      } else if (diff.ignoredRepeating) {
        ignoredRepeatingChanges += 1;
      }
    } else if (curHash && lastHash && curHash !== lastHash) {
      sawMeaningfulChange = true;
      lastChangeTs = now;
    }

    if (curRegions.length > 0) lastRegions = curRegions;
    if (curHash) lastHash = curHash;
    if (curHwnd > 0) lastHwnd = curHwnd;
    if (curTitle) lastTitle = curTitle;

    const targetReady = isTargetWindowForeground(action, beforeActive, curActive);
    const elapsedMs = Math.max(0, now - start);

    const decision = evaluateSettle({
      elapsedMs,
      maxWaitMs,
      quietMs,
      openWindowSettleMs,
      initialReactionMs,
      hasBusy,
      busyCursor: cursorBusy,
      targetReady,
      sawMeaningfulChange,
      lastChangeAgeMs: lastChangeTs !== null ? now - lastChangeTs : null,
      windowOpenAgeMs: windowOpenTs !== null ? now - windowOpenTs : null,
      hasSamples: polls > 0,
    });

    if (!decision.shouldWait) {
      return {
        settled: decision.reason !== 'max_wait_reached',
        timedOut: decision.reason === 'max_wait_reached',
        interrupted: false,
        reason: decision.reason,
        waitedMs: Math.max(0, Math.round(elapsedMs)),
        polls,
        changedAfterAction: sawMeaningfulChange,
        windowChanged,
        ignoredTinyChanges,
        ignoredRepeatingChanges,
      };
    }

    const remaining = maxWaitMs - elapsedMs;
    if (remaining <= 0) {
      return {
        settled: false,
        timedOut: true,
        interrupted: false,
        reason: 'max_wait_reached',
        waitedMs: Math.max(0, Math.round(elapsedMs)),
        polls,
        changedAfterAction: sawMeaningfulChange,
        windowChanged,
        ignoredTinyChanges,
        ignoredRepeatingChanges,
      };
    }

    const interruptedDuringSleep = await sleepInterruptible(
      Math.min(pollMs, remaining),
      isInterruptedFn,
      sleepFn,
    );
    if (interruptedDuringSleep) {
      return {
        settled: false,
        timedOut: false,
        interrupted: true,
        reason: 'interrupted',
        waitedMs: Math.max(0, Math.round(clockFn() - start)),
        polls,
        changedAfterAction: sawMeaningfulChange,
        windowChanged,
        ignoredTinyChanges,
        ignoredRepeatingChanges,
      };
    }
  }
}

module.exports = {
  REGION_COLS,
  REGION_ROWS,
  QUIET_MS,
  OPEN_WINDOW_SETTLE_MS,
  INITIAL_REACTION_MS,
  POLL_MS,
  NORMAL_MAX_MS,
  LAUNCH_MAX_MS,
  hasBusyIndicator,
  computeRegionHashesFromBGRA,
  classifyRegionChange,
  isLaunchAction,
  resolveMaxWaitMs,
  isTargetWindowForeground,
  evaluateSettle,
  waitUntilSettled,
};
