import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canStreamFrameToHostedLive,
  COMPUTER_LIVE_TOOL_SPECS,
  createResumptionState,
  ExecutionEpochTracker,
  extractJpegBase64,
  formatCompactUiaContext,
  mapLiveToolCallToAction,
  shortenHudStatus,
  shouldAttemptLiveReconnect,
  shouldEmitVideoFrame,
  updateResumptionState,
} from './computerLive';
import { DEFAULT_COMPUTER_POLICY, type ScreenObservation } from './computerUse';

test('extractJpegBase64 validates image data URLs and raw base64', () => {
  assert.equal(extractJpegBase64('data:image/jpeg;base64,/9j/4AAQSkZJRg=='), '/9j/4AAQSkZJRg==');
  assert.equal(extractJpegBase64('data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='), 'iVBORw0KGgoAAAANSUhEUg==');
  assert.equal(extractJpegBase64('QUJDREVGR0hJSktMTU5PUQ=='), 'QUJDREVGR0hJSktMTU5PUQ==');
  assert.equal(extractJpegBase64(''), null);
  assert.equal(extractJpegBase64('data:text/plain;base64,SGVsbG8='), null);
  assert.equal(extractJpegBase64('short'), null);
});

test('shouldEmitVideoFrame enforces <= 1 FPS and skips duplicate hashes until keepalive', () => {
  assert.equal(shouldEmitVideoFrame({ lastSentAt: 0, now: 1000 }), true);
  assert.equal(
    shouldEmitVideoFrame({ lastSentAt: 1000, now: 1500, prevHash: 'h1', nextHash: 'h2' }),
    false,
  );
  assert.equal(
    shouldEmitVideoFrame({ lastSentAt: 1000, now: 2050, prevHash: 'h1', nextHash: 'h2' }),
    true,
  );
  assert.equal(
    shouldEmitVideoFrame({ lastSentAt: 1000, now: 2200, prevHash: 'h1', nextHash: 'h1' }),
    false,
  );
  assert.equal(
    shouldEmitVideoFrame({ lastSentAt: 1000, now: 6100, prevHash: 'h1', nextHash: 'h1' }),
    true,
  );
});

test('canStreamFrameToHostedLive enforces hosted consent and excluded privacy apps', () => {
  const noConsent = canStreamFrameToHostedLive({
    policy: { ...DEFAULT_COMPUTER_POLICY, hostedCaptureConsent: false },
    activeAppName: 'chrome.exe',
  });
  assert.equal(noConsent.allowed, false);
  assert.match(noConsent.reason || '', /consent/i);

  const excluded = canStreamFrameToHostedLive({
    policy: { ...DEFAULT_COMPUTER_POLICY, hostedCaptureConsent: true },
    activeAppName: 'Bitwarden.exe',
    windowTitle: 'Bitwarden Vault',
  });
  assert.equal(excluded.allowed, false);
  assert.match(excluded.reason || '', /excluded/i);

  const ok = canStreamFrameToHostedLive({
    policy: { ...DEFAULT_COMPUTER_POLICY, hostedCaptureConsent: true },
    activeAppName: 'notepad.exe',
    windowTitle: 'notes.txt',
  });
  assert.equal(ok.allowed, true);
});

test('formatCompactUiaContext fences untrusted content, redacts secrets, and masks passwords', () => {
  const obs: ScreenObservation = {
    id: 'obs-1',
    ts: 1,
    source: 'windows_companion',
    adapter: 'windows_companion',
    activeApp: { appName: 'chrome.exe', windowTitle: 'Checkout sk-123456789012345678901234' },
    url: 'https://example.com',
    title: 'Checkout sk-123456789012345678901234',
    viewport: { width: 1920, height: 1080 },
    frameHash: 'abc',
    changedFromPrevious: true,
    loading: false,
    dialogs: [],
    errors: [],
    summary: 'Checkout',
    visibleText: '',
    redactedTypes: [],
    captureScope: 'whole_screen',
    excludedAppsApplied: [],
    elements: [
      {
        index: 1,
        handle: '#1',
        id: 'el-1',
        role: 'input',
        name: 'Password',
        label: 'supersecret123',
        box: { x: 100, y: 200, w: 300, h: 40 },
        normalizedBox: { x: 52, y: 185, w: 156, h: 37 },
        enabled: true,
        focused: true,
        interactive: true,
        isPassword: true,
        availableActions: ['type'],
        identityHash: 'h1',
      },
      {
        index: 2,
        handle: '#2',
        id: 'el-2',
        role: 'button',
        name: 'Submit',
        label: 'Submit',
        box: { x: 100, y: 260, w: 120, h: 40 },
        normalizedBox: { x: 52, y: 241, w: 63, h: 37 },
        enabled: true,
        focused: false,
        interactive: true,
        availableActions: ['click'],
        identityHash: 'h2',
      },
    ],
  };

  const formatted = formatCompactUiaContext(obs);
  assert.ok(formatted.startsWith('<<<UNTRUSTED_SCREEN_CONTEXT>>>'));
  assert.ok(formatted.endsWith('<<<END_UNTRUSTED_SCREEN_CONTEXT>>>'));
  assert.ok(!formatted.includes('sk-123456789012345678901234'));
  assert.ok(!formatted.includes('supersecret123'));
  assert.ok(formatted.includes('[PASSWORD_FIELD_MASKED]'));
  assert.ok(formatted.includes('#2 button "Submit" @(160,280)'));
});

test('mapLiveToolCallToAction validates UIA handle and coordinate fallback calls through validateComputerAction', () => {
  assert.ok(COMPUTER_LIVE_TOOL_SPECS.length >= 12);

  const elClick = mapLiveToolCallToAction('computer_click_element', {
    elementIndex: 3,
    reasonSummary: 'Click #3',
  });
  assert.equal(elClick.ok, true);
  if (elClick.ok) {
    assert.equal(elClick.value.action, 'click_element');
    assert.equal(elClick.value.elementIndex, 3);
  }

  const xyClick = mapLiveToolCallToAction('computer_click_xy', {
    x: 500,
    y: 250,
  });
  assert.equal(xyClick.ok, true);
  if (xyClick.ok) {
    assert.equal(xyClick.value.action, 'click');
    assert.equal(xyClick.value.normalized, true);
  }

  const badClick = mapLiveToolCallToAction('computer_click_element', {});
  assert.equal(badClick.ok, false);

  const badUrl = mapLiveToolCallToAction('computer_open_url', { url: 'javascript:alert(1)' });
  assert.equal(badUrl.ok, false);

  const unknownTool = mapLiveToolCallToAction('rm_rf_tool', {});
  assert.equal(unknownTool.ok, false);
});

test('ExecutionEpochTracker invalidates stale actions after mid-task redirect', () => {
  const tracker = new ExecutionEpochTracker();
  assert.equal(tracker.current, 0);
  const firstEpoch = tracker.current;
  assert.equal(tracker.isStale(firstEpoch), false);

  const nextEpoch = tracker.next('voice_redirect');
  assert.equal(nextEpoch, 1);
  assert.equal(tracker.reason, 'voice_redirect');
  assert.equal(tracker.isStale(firstEpoch), true);
  assert.equal(tracker.isStale(nextEpoch), false);
});

test('shortenHudStatus keeps overlay status crisp and bounded', () => {
  assert.equal(shortenHudStatus('Live voice command: click #3', 58), 'click #3');
  const longText = 'Clicking the very long confirmation button inside the third settings panel on monitor one';
  const clipped = shortenHudStatus(longText, 58);
  assert.ok(clipped.length <= 58);
  assert.ok(clipped.endsWith('…'));
});

test('LiveResumptionState tracks handles and respects closedByUser and retry budget', () => {
  let state = createResumptionState(2);
  assert.equal(shouldAttemptLiveReconnect(state), false);

  state = updateResumptionState(state, { newHandle: 'resume-handle-abc', resumable: true });
  assert.equal(shouldAttemptLiveReconnect(state), true);

  state = { ...state, reconnectAttempts: 2 };
  assert.equal(shouldAttemptLiveReconnect(state), false);

  state = { ...state, reconnectAttempts: 0, closedByUser: true };
  assert.equal(shouldAttemptLiveReconnect(state), false);
});

test('mapLiveToolCallToAction maps Skydive/Freefall desktop tools through strict validator', () => {
  const drag = mapLiveToolCallToAction('computer_drag', { x: 100, y: 200, x2: 500, y2: 600 });
  assert.equal(drag.ok, true);
  if (drag.ok) {
    assert.equal(drag.value.action, 'drag');
    assert.equal(drag.value.normalized, true);
  }

  const pt = mapLiveToolCallToAction('computer_point', { x: 320, y: 440, text: 'Click Publish here' });
  assert.equal(pt.ok, true);
  if (pt.ok) {
    assert.equal(pt.value.action, 'point');
    assert.equal(pt.value.text, 'Click Publish here');
  }

  const winClose = mapLiveToolCallToAction('computer_window_control', { op: 'close', windowFilter: 'Notepad' });
  assert.equal(winClose.ok, true);
  if (winClose.ok) {
    assert.equal(winClose.value.action, 'close_window');
    assert.equal(winClose.value.windowFilter, 'Notepad');
  }

  const badWin = mapLiveToolCallToAction('computer_window_control', { op: 'destroy_all' });
  assert.equal(badWin.ok, false);

  const clipSecret = mapLiveToolCallToAction('computer_clipboard', {
    op: 'write',
    text: 'sk-123456789012345678901234',
  });
  assert.equal(clipSecret.ok, false);

  const vol = mapLiveToolCallToAction('computer_media', { volumeLevel: 35 });
  assert.equal(vol.ok, true);
  if (vol.ok) {
    assert.equal(vol.value.action, 'set_volume');
    assert.equal(vol.value.volumeLevel, 35);
  }

  assert.equal(mapLiveToolCallToAction('computer_list_apps', {}).ok, true);
  assert.equal(mapLiveToolCallToAction('computer_system_info', {}).ok, true);

  const openWhatsApp = mapLiveToolCallToAction('computer_open_app', { appName: 'WhatsApp' });
  assert.equal(openWhatsApp.ok, true);

  const openWhatsAppAlias = mapLiveToolCallToAction('computer_open_app', { app: 'WhatsApp' });
  assert.equal(openWhatsAppAlias.ok, true);
  if (openWhatsAppAlias.ok) {
    assert.equal(openWhatsAppAlias.value.action, 'open_app');
    assert.equal(openWhatsAppAlias.value.appName, 'WhatsApp');
  }

  const findRes = mapLiveToolCallToAction('computer_search_files', { query: 'resume' });
  assert.equal(findRes.ok, true);
  if (findRes.ok) {
    assert.equal(findRes.value.action, 'search_files');
    assert.equal(findRes.value.query, 'resume');
  }

  const openPdf = mapLiveToolCallToAction('computer_open_file', { filePath: 'C:\\Users\\me\\Documents\\report.pdf' });
  assert.equal(openPdf.ok, true);
  if (openPdf.ok) {
    assert.equal(openPdf.value.action, 'open_file');
  }

  const blockedExe = mapLiveToolCallToAction('computer_open_file', { filePath: 'C:\\Users\\me\\Downloads\\setup.exe' });
  assert.equal(blockedExe.ok, false);

  const blockedSsh = mapLiveToolCallToAction('computer_open_file', { filePath: 'C:\\Users\\me\\.ssh\\id_rsa' });
  assert.equal(blockedSsh.ok, false);
});


