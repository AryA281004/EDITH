'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  NORMAL_MAX_MS,
  LAUNCH_MAX_MS,
  computeRegionHashesFromBGRA,
  waitUntilSettled,
} = require('./settle.cjs');

function makeRegions(fill = '00000000', overrides = {}) {
  const arr = new Array(48).fill(fill);
  for (const [idx, val] of Object.entries(overrides)) {
    arr[Number(idx)] = val;
  }
  return arr;
}

function makeFakeClock() {
  let now = 0;
  return {
    clockFn: () => now,
    sleepFn: async (ms) => {
      now += ms;
    },
  };
}

test('settle: still screen waits briefly for reaction then settles cleanly', async () => {
  const { clockFn, sleepFn } = makeFakeClock();
  const baseRegions = makeRegions('aaaaaaaa');
  const res = await waitUntilSettled(
    async () => ({
      activeApp: { hwnd: 100, appName: 'notepad', windowTitle: 'Untitled' },
      frameHash: 'h1',
      regionHashes: baseRegions,
      elements: [],
    }),
    {
      action: { action: 'click' },
      beforeActive: { hwnd: 100, appName: 'notepad', windowTitle: 'Untitled' },
      beforeHash: 'h1',
      beforeRegions: baseRegions,
      clockFn,
      sleepFn,
    },
  );
  assert.equal(res.settled, true);
  assert.equal(res.timedOut, false);
  assert.equal(res.interrupted, false);
  assert.equal(res.reason, 'settled_no_change');
  assert.ok(res.waitedMs >= 200 && res.waitedMs < 600);
});

test('settle: loading/busy cursor keeps waiting until clear and quiet for 300ms', async () => {
  const { clockFn, sleepFn } = makeFakeClock();
  const before = makeRegions('11111111');
  const after = makeRegions('22222222');
  let step = 0;
  const res = await waitUntilSettled(
    async () => {
      step += 1;
      // Busy for first 8 polls (~480ms), then changes and stays quiet
      if (step <= 4) {
        return {
          activeApp: { hwnd: 100, appName: 'chrome', windowTitle: 'Loading...' },
          regionHashes: before,
          cursorBusy: true,
          elements: [],
        };
      }
      if (step <= 8) {
        return {
          activeApp: { hwnd: 100, appName: 'chrome', windowTitle: 'Loading...' },
          regionHashes: after,
          cursorBusy: false,
          elements: [{ role: 'progressbar', name: 'Loading page' }],
        };
      }
      return {
        activeApp: { hwnd: 100, appName: 'chrome', windowTitle: 'Results' },
        regionHashes: after,
        cursorBusy: false,
        elements: [],
      };
    },
    {
      action: { action: 'click' },
      beforeActive: { hwnd: 100, appName: 'chrome', windowTitle: 'Home' },
      beforeRegions: before,
      clockFn,
      sleepFn,
    },
  );
  assert.equal(res.settled, true);
  assert.equal(res.timedOut, false);
  assert.equal(res.reason, 'settled_quiet');
  assert.equal(res.changedAfterAction, true);
  assert.ok(res.waitedMs >= 750 && res.waitedMs < NORMAL_MAX_MS);
});

test('settle: blinking caret (single-tile change) is ignored and settles promptly', async () => {
  const { clockFn, sleepFn } = makeFakeClock();
  const base = makeRegions('cccccccc');
  let tick = 0;
  const res = await waitUntilSettled(
    async () => {
      tick += 1;
      // Tile 10 toggles every frame (blinking caret); rest of screen is static
      const regions = makeRegions('cccccccc', { 10: tick % 2 === 0 ? 'ffffffff' : 'cccccccc' });
      return {
        activeApp: { hwnd: 100, appName: 'notepad', windowTitle: 'Notes' },
        frameHash: `h-${tick}`, // Whole-frame hash WOULD falsely look unstable!
        regionHashes: regions,
        elements: [],
      };
    },
    {
      action: { action: 'type_text' },
      beforeActive: { hwnd: 100, appName: 'notepad', windowTitle: 'Notes' },
      beforeHash: 'h-0',
      beforeRegions: base,
      clockFn,
      sleepFn,
    },
  );
  assert.equal(res.settled, true);
  assert.equal(res.timedOut, false);
  assert.ok(res.ignoredTinyChanges >= 1);
  assert.ok(res.waitedMs < 600);
});

test('settle: constant playing video region is ignored once identified as repeating', async () => {
  const { clockFn, sleepFn } = makeFakeClock();
  const base = makeRegions('00000000');
  let tick = 0;
  const res = await waitUntilSettled(
    async () => {
      tick += 1;
      // 4 tiles keep animating (small video box inside stable page)
      const frameColor = tick.toString(16).padStart(8, '0');
      const regions = makeRegions('00000000', {
        5: frameColor,
        6: frameColor,
        13: frameColor,
        14: frameColor,
      });
      return {
        activeApp: { hwnd: 100, appName: 'chrome', windowTitle: 'Article' },
        regionHashes: regions,
        elements: [],
      };
    },
    {
      action: { action: 'click' },
      beforeActive: { hwnd: 100, appName: 'chrome', windowTitle: 'Article' },
      beforeRegions: base,
      clockFn,
      sleepFn,
    },
  );
  assert.equal(res.settled, true);
  assert.equal(res.timedOut, false);
  assert.ok(res.ignoredRepeatingChanges >= 1);
  assert.ok(res.waitedMs < NORMAL_MAX_MS);
});

test('settle: never-still screen hits hard 3s cap and never hangs', async () => {
  const { clockFn, sleepFn } = makeFakeClock();
  let tick = 0;
  const res = await waitUntilSettled(
    async () => {
      tick += 1;
      // Every single tile changes every frame (cannot settle)
      return {
        activeApp: { hwnd: 100, appName: 'app', windowTitle: 'Chaos' },
        regionHashes: makeRegions(tick.toString(16).padStart(8, '0')),
        elements: [],
      };
    },
    {
      action: { action: 'click' },
      beforeActive: { hwnd: 100, appName: 'app', windowTitle: 'Chaos' },
      beforeRegions: makeRegions('00000000'),
      clockFn,
      sleepFn,
    },
  );
  assert.equal(res.settled, false);
  assert.equal(res.timedOut, true);
  assert.equal(res.reason, 'max_wait_reached');
  assert.equal(res.waitedMs, NORMAL_MAX_MS);
});

test('settle: stopped (Double-Esc / user click) exits wait immediately', async () => {
  const { clockFn, sleepFn } = makeFakeClock();
  let interrupted = false;
  let tick = 0;
  const res = await waitUntilSettled(
    async () => {
      tick += 1;
      if (tick === 2) interrupted = true;
      return {
        activeApp: { hwnd: 100, appName: 'chrome', windowTitle: 'Loading' },
        regionHashes: makeRegions(tick.toString(16).padStart(8, '0')),
        cursorBusy: true,
        elements: [],
      };
    },
    {
      action: { action: 'open_app', appName: 'chrome' },
      beforeActive: { hwnd: 10, appName: 'explorer', windowTitle: 'Desktop' },
      isInterruptedFn: () => interrupted,
      clockFn,
      sleepFn,
    },
  );
  assert.equal(res.settled, false);
  assert.equal(res.interrupted, true);
  assert.equal(res.reason, 'interrupted');
  assert.ok(res.waitedMs < 200);
});

test('settle: open_app waits for target window in foreground and respects 10s cap', async () => {
  const { clockFn, sleepFn } = makeFakeClock();
  const desktop = makeRegions('10101010');
  const chrome = makeRegions('90909090');
  let tick = 0;
  const res = await waitUntilSettled(
    async () => {
      tick += 1;
      // Chrome takes ~6s to appear, then settles
      if (clockFn() < 6000) {
        return {
          activeApp: { hwnd: 10, appName: 'explorer', windowTitle: 'Desktop' },
          regionHashes: desktop,
          elements: [],
        };
      }
      return {
        activeApp: { hwnd: 202, appName: 'chrome', windowTitle: 'New Tab - Google Chrome' },
        regionHashes: chrome,
        elements: [],
      };
    },
    {
      action: { action: 'open_app', appName: 'chrome' },
      beforeActive: { hwnd: 10, appName: 'explorer', windowTitle: 'Desktop' },
      beforeRegions: desktop,
      clockFn,
      sleepFn,
    },
  );
  assert.equal(res.settled, true);
  assert.equal(res.timedOut, false);
  assert.equal(res.windowChanged, true);
  assert.ok(res.waitedMs >= 6350 && res.waitedMs < LAUNCH_MAX_MS);
});

test('computeRegionHashesFromBGRA produces 48 region hashes and detects localized changes', () => {
  const w = 64;
  const h = 36;
  const bufA = Buffer.alloc(w * h * 4, 20);
  const bufB = Buffer.from(bufA);
  // Modify only top-left tile
  for (let y = 0; y < 6; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      const i = (y * w + x) * 4;
      bufB[i] = 220;
      bufB[i + 1] = 220;
      bufB[i + 2] = 220;
    }
  }
  const hashesA = computeRegionHashesFromBGRA(bufA, w, h);
  const hashesB = computeRegionHashesFromBGRA(bufB, w, h);
  assert.equal(hashesA.length, 48);
  assert.notEqual(hashesA[0], hashesB[0]);
  assert.equal(hashesA[47], hashesB[47]);
});
