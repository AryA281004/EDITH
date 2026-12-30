const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  nativeImage,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  screen,
  session,
  shell,
} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const http = require('http');
const { spawn } = require('child_process');
const WebSocket = require('ws');
const { waitUntilSettled, computeRegionHashesFromBGRA } = require('./settle.cjs');

const DEFAULT_EXCLUDED_APPS = ['1password', 'bitwarden', 'keepass', 'lastpass', 'dashlane', 'enpass', 'roboform'];

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let launcherWindow = null;
let orbWindow = null;
let overlayWindow = null;
let orbVisible = true;
let tray = null;
let serverChild = null;
let nativeWorker = null;
let nativeEngineKind = 'none';
let nativeWorkerReady = false;
let nativeWorkerFailures = 0;
let nativeWorkerNextSpawnAt = 0;
let wsClient = null;
let heartbeatTimer = null;
let overlayHideTimer = null;
let shuttingDown = false;
let captureInFlight = false;
let lastFrameHash = '';
let lastScreenshotDataUrl = '';
let lastObservationMeta = null;
let settleAbortVersion = 0;
let currentMode = 'dry_run';
let currentSpeed = 'normal';
let captureScope = 'whole_screen';
let targetAppName = '';
let excludePasswordFields = true;
let excludedApps = [...DEFAULT_EXCLUDED_APPS];

const workerPending = new Map();

function speedToIntervalMs(speed) {
  if (speed === 'slow') return 2000;
  if (speed === 'fast') return 1000;
  return 1100;
}

function clipStatus(raw, maxLen = 58) {
  const clean = String(raw || '').replace(/\s+/g, ' ').trim();
  return clean.length <= maxLen ? clean : `${clean.slice(0, maxLen - 1)}…`;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--server' && argv[i + 1]) out.server = argv[++i];
    else if (a === '--token' && argv[i + 1]) out.token = argv[++i];
    else if (a === '--save-config') out.saveConfig = true;
    else if (a === '--clear-config') out.clearConfig = true;
  }
  return out;
}

function getConfigPath() {
  return path.join(app.getPath('userData'), 'edith-desktop.json');
}

function loadSavedConfig() {
  try {
    const raw = fs.readFileSync(getConfigPath(), 'utf8');
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function saveConfig(cfg) {
  fs.mkdirSync(path.dirname(getConfigPath()), { recursive: true });
  fs.writeFileSync(getConfigPath(), JSON.stringify(cfg, null, 2), 'utf8');
}

const cli = parseArgs(process.argv.slice(1));
if (cli.clearConfig) {
  try { fs.unlinkSync(getConfigPath()); } catch {}
}

const savedCfg = loadSavedConfig();
const remoteServerUrl = cli.server || savedCfg.serverUrl || '';
const runtimeToken = cli.token || savedCfg.token || '';

if (cli.saveConfig && remoteServerUrl && runtimeToken) {
  saveConfig({ serverUrl: remoteServerUrl, token: runtimeToken });
}

const isRemoteMode = Boolean(remoteServerUrl && runtimeToken);
const sessionSecret = isRemoteMode ? runtimeToken : crypto.randomBytes(24).toString('hex');
let activeServerUrl = isRemoteMode ? remoteServerUrl.replace(/\/+$/, '') : 'http://127.0.0.1:3000';

function verifyEnvelopeSignature(envelope) {
  if (!envelope || typeof envelope.signature !== 'string' || !sessionSecret) return false;
  try {
    const canonical = JSON.stringify({
      id: envelope.id,
      ts: envelope.ts,
      kind: envelope.kind,
      payload: envelope.payload,
    });
    const expected = crypto.createHmac('sha256', sessionSecret).update(canonical).digest('hex');
    const a = Buffer.from(envelope.signature, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function isExcludedProcess(name) {
  const lower = String(name || '').toLowerCase();
  if (!lower) return false;
  return excludedApps.some((p) => p && lower.includes(String(p).toLowerCase()));
}

function resolvePythonExecutable() {
  const candidates = [];
  if (process.env.EDITH_PYTHON_EXECUTABLE) {
    candidates.push({ cmd: process.env.EDITH_PYTHON_EXECUTABLE, prefixArgs: [] });
  }
  const venvDirs = [
    path.join(__dirname, 'python-os-agent', '.venv'),
    path.join(process.resourcesPath || __dirname, 'python-os-agent', '.venv'),
  ];
  for (const dir of venvDirs) {
    const pyExe = process.platform === 'win32'
      ? path.join(dir, 'Scripts', 'python.exe')
      : path.join(dir, 'bin', 'python');
    if (fs.existsSync(pyExe)) {
      candidates.push({ cmd: pyExe, prefixArgs: [] });
    }
  }
  if (process.platform === 'win32') {
    candidates.push({ cmd: 'py', prefixArgs: ['-3'] });
    candidates.push({ cmd: 'python', prefixArgs: [] });
  } else {
    candidates.push({ cmd: 'python3', prefixArgs: [] });
    candidates.push({ cmd: 'python', prefixArgs: [] });
  }

  const { spawnSync } = require('child_process');
  for (const cand of candidates) {
    try {
      const check = spawnSync(cand.cmd, [...cand.prefixArgs, '-c', 'import sys; print(sys.executable)'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 2500,
      });
      if (check.status === 0 && String(check.stdout || '').trim()) {
        return cand;
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

function resolvePythonAgentScript() {
  const candidates = [
    path.join(__dirname, 'python-os-agent', 'agent.py'),
    path.join(process.resourcesPath || __dirname, 'python-os-agent', 'agent.py'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function stopNativeWorker() {
  const proc = nativeWorker;
  if (!proc) return;
  nativeWorker = null;
  const pid = proc.pid;
  try {
    if (proc.stdin && !proc.stdin.destroyed && proc.stdin.writable) {
      proc.stdin.end();
    }
  } catch {}
  try {
    proc.kill();
  } catch {}
  if (process.platform === 'win32' && Number.isInteger(pid) && pid > 0) {
    try {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        detached: true,
      });
      killer.on('error', () => {});
      killer.unref();
    } catch {}
  }
}

function startWindowsNativeWorker() {
  if (process.platform !== 'win32' || nativeWorker || shuttingDown) return;
  if (Date.now() < nativeWorkerNextSpawnAt) return;
  nativeWorkerReady = false;

  const pyScript = resolvePythonAgentScript();
  const pyExec = pyScript ? resolvePythonExecutable() : null;

  if (pyScript && pyExec) {
    nativeEngineKind = 'python_win32_uia';
    nativeWorker = spawn(pyExec.cmd, [...pyExec.prefixArgs, '-u', pyScript], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
      },
    });
  } else {
    const scriptPath = fs.existsSync(path.join(__dirname, 'win-native-agent.ps1'))
      ? path.join(__dirname, 'win-native-agent.ps1')
      : path.join(process.resourcesPath || __dirname, 'win-native-agent.ps1');

    if (!fs.existsSync(scriptPath)) return;

    nativeEngineKind = 'powershell_uia';
    nativeWorker = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
  }

  let stdoutBuf = '';
  nativeWorker.stderr.on('data', (chunk) => {
    const text = chunk.toString('utf8').trim();
    if (text) console.error(`[E.D.I.T.H. ${nativeEngineKind}]`, text);
  });
  nativeWorker.stdout.on('data', (chunk) => {
    stdoutBuf += chunk.toString('utf8');
    const lines = stdoutBuf.split(/\r?\n/);
    stdoutBuf = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.ready && msg.engine) {
          nativeEngineKind = String(msg.engine);
          nativeWorkerReady = true;
          nativeWorkerFailures = 0;
          nativeWorkerNextSpawnAt = 0;
          continue;
        }
        if (msg.event === 'emergency_stop') {
          settleAbortVersion += 1;
          const reason = String(msg.reason || 'Global Double-Esc from native OS hook');
          updateOverlay({ annotations: [], statusMessage: `STOPPED — ${reason}` });
          if (wsClient && wsClient.readyState === WebSocket.OPEN) {
            wsClient.send(JSON.stringify({ type: 'emergency_stop', reason }));
          }
          continue;
        }
        if (msg.event === 'user_interrupt') {
          settleAbortVersion += 1;
          const reason = String(msg.reason || 'Physical pointer/keyboard input detected');
          updateOverlay({
            annotations: [],
            statusMessage: 'YIELDED — Control returned to you',
            mode: currentMode,
            speed: currentSpeed,
          });
          if (wsClient && wsClient.readyState === WebSocket.OPEN) {
            wsClient.send(JSON.stringify({ type: 'user_interrupt', reason }));
          }
          continue;
        }
        if (msg.event === 'hold_to_talk_start' || msg.event === 'hold_to_talk_end') {
          const pttAction = msg.event === 'hold_to_talk_start' ? 'ptt_start' : 'ptt_end';
          if (launcherWindow && !launcherWindow.isDestroyed()) {
            if (pttAction === 'ptt_start' && !launcherWindow.isVisible()) {
              launcherWindow.showInactive();
            }
            launcherWindow.webContents.send('edith:launcher-trigger', {
              action: pttAction,
              reason: String(msg.reason || ''),
            });
          }
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('edith:launcher-trigger', {
              action: pttAction,
              reason: String(msg.reason || ''),
            });
          }
          continue;
        }
        if (msg.id && workerPending.has(msg.id)) {
          const pending = workerPending.get(msg.id);
          workerPending.delete(msg.id);
          clearTimeout(pending.timer);
          pending.resolve(msg.result);
        }
      } catch {
        // ignore non-JSON debug output
      }
    }
  });

  nativeWorker.on('exit', () => {
    nativeWorker = null;
    if (!shuttingDown && !nativeWorkerReady) {
      nativeWorkerFailures += 1;
      const delays = [2000, 5000, 15000, 30000];
      const waitMs = delays[Math.min(nativeWorkerFailures - 1, delays.length - 1)];
      nativeWorkerNextSpawnAt = Date.now() + waitMs;
    }
    nativeWorkerReady = false;
    for (const [, p] of workerPending) {
      clearTimeout(p.timer);
      p.resolve({ ok: false, message: 'Windows native agent exited' });
    }
    workerPending.clear();
  });
}

function callNativeWorker(op, payload = {}) {
  if (process.platform !== 'win32') {
    return Promise.resolve({
      ok: false,
      adapter: 'windows_companion',
      message: `OS input injection requires Windows (current host: ${process.platform}). Screen capture via Electron desktopCapturer remains active.`,
    });
  }
  startWindowsNativeWorker();
  if (!nativeWorker || !nativeWorker.stdin.writable) {
    return Promise.resolve({ ok: false, adapter: 'windows_companion', message: 'Windows native worker unavailable.' });
  }
  const id = `wk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      workerPending.delete(id);
      resolve({ ok: false, adapter: 'windows_companion', message: 'Native worker timed out.' });
    }, 8000);
    workerPending.set(id, { resolve, timer });
    nativeWorker.stdin.write(`${JSON.stringify({ id, op, payload })}\n`);
  });
}

async function captureDesktopObservation(options = {}) {
  const forceScreenshot = Boolean(options && options.forceScreenshot);
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  const monitors = displays.map((d, idx) => ({
    id: `mon-${d.id}`,
    name: d.label || `Display ${idx + 1}`,
    width: d.bounds.width,
    height: d.bounds.height,
    primary: d.id === primary.id,
  }));

  let uiaInfo = { activeApp: null, elements: [], excluded: false, windows: [], monitors: [] };
  if (process.platform === 'win32') {
    const raw = await callNativeWorker('observe', {
      mode: currentMode,
      includeScreenshot: true,
      forceScreenshot,
      excludedApps,
      captureScope,
      targetAppName,
      excludePasswordFields,
    });
    if (raw && (raw.activeApp || Array.isArray(raw.elements))) uiaInfo = raw;
  }

  const resolvedMonitors =
    Array.isArray(uiaInfo.monitors) && uiaInfo.monitors.length > 0
      ? uiaInfo.monitors
      : monitors;

  const activeName = uiaInfo?.activeApp?.appName || '';
  if (uiaInfo.excluded || isExcludedProcess(activeName)) {
    lastObservationMeta = {
      activeApp: { appName: activeName || 'excluded', windowTitle: '[Redacted Excluded App]' },
      frameHash: '',
      regionHashes: [],
      excluded: true,
    };
    return {
      monitors: resolvedMonitors,
      activeApp: { appName: activeName || 'excluded', windowTitle: '[Redacted Excluded App]' },
      observation: {
        ts: Date.now(),
        title: '[Redacted Excluded App]',
        appName: activeName,
        source: 'windows_companion',
        adapter: 'windows_companion',
        viewport: { width: primary.bounds.width, height: primary.bounds.height },
        elements: [],
        excludedReason: 'Privacy blocklist match',
      },
    };
  }

  let screenshotDataUrl = '';
  let changed = false;
  let frameHash = uiaInfo.frameHash || '';
  let regionHashes = Array.isArray(uiaInfo.regionHashes) ? uiaInfo.regionHashes : [];

  if (uiaInfo.engine === 'python_win32_uia') {
    changed = Boolean(uiaInfo.frameChanged);
    if (uiaInfo.screenshotDataUrl) {
      screenshotDataUrl = uiaInfo.screenshotDataUrl;
      lastScreenshotDataUrl = screenshotDataUrl;
      if (frameHash) lastFrameHash = frameHash;
    } else if (forceScreenshot || !lastScreenshotDataUrl) {
      // Fall back to Electron desktopCapturer when Python returned metadata only
      // (e.g. unchanged static screen or Pillow missing).
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: 1280, height: 720 },
      });
      const screenSrc = sources[0];
      if (screenSrc && screenSrc.thumbnail && !screenSrc.thumbnail.isEmpty()) {
        const jpeg = screenSrc.thumbnail.toJPEG(78);
        const hash = crypto.createHash('sha1').update(jpeg).digest('hex');
        changed = hash !== lastFrameHash;
        lastFrameHash = hash;
        frameHash = hash;
        screenshotDataUrl = `data:image/jpeg;base64,${jpeg.toString('base64')}`;
        lastScreenshotDataUrl = screenshotDataUrl;
        if (regionHashes.length === 0) {
          const small = screenSrc.thumbnail.resize({ width: 64, height: 36 });
          const sz = small.getSize();
          regionHashes = computeRegionHashesFromBGRA(small.toBitmap(), sz.width, sz.height);
        }
      } else if (forceScreenshot && lastScreenshotDataUrl) {
        screenshotDataUrl = lastScreenshotDataUrl;
      }
    }
  } else {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1280, height: 720 },
    });
    const screenSrc = sources[0];
    if (screenSrc && screenSrc.thumbnail && !screenSrc.thumbnail.isEmpty()) {
      const jpeg = screenSrc.thumbnail.toJPEG(78);
      const hash = crypto.createHash('sha1').update(jpeg).digest('hex');
      changed = hash !== lastFrameHash;
      if (regionHashes.length === 0) {
        const small = screenSrc.thumbnail.resize({ width: 64, height: 36 });
        const sz = small.getSize();
        regionHashes = computeRegionHashesFromBGRA(small.toBitmap(), sz.width, sz.height);
      }
      if (changed || forceScreenshot || !lastScreenshotDataUrl) {
        lastFrameHash = hash;
        frameHash = hash;
        screenshotDataUrl = `data:image/jpeg;base64,${jpeg.toString('base64')}`;
        lastScreenshotDataUrl = screenshotDataUrl;
      }
    } else if (forceScreenshot && lastScreenshotDataUrl) {
      screenshotDataUrl = lastScreenshotDataUrl;
    }
  }

  const activeApp = uiaInfo.activeApp || { appName: process.platform === 'win32' ? 'Desktop' : os.platform(), windowTitle: 'Desktop Session' };
  lastObservationMeta = {
    activeApp,
    frameHash,
    regionHashes,
    excluded: false,
  };

  return {
    monitors: resolvedMonitors,
    activeApp,
    observation: {
      ts: Date.now(),
      title: activeApp.windowTitle || 'Desktop',
      appName: activeApp.appName || 'Desktop',
      source: 'windows_companion',
      adapter: 'windows_companion',
      viewport: uiaInfo.viewport || { width: primary.bounds.width, height: primary.bounds.height },
      screenshotDataUrl: screenshotDataUrl || undefined,
      frameHash: frameHash || undefined,
      activeApp,
      elements: Array.isArray(uiaInfo.elements) ? uiaInfo.elements : [],
      frameChanged: changed,
    },
  };
}

async function captureSettleSample() {
  let uiaInfo = null;
  if (process.platform === 'win32') {
    const raw = await callNativeWorker('observe', {
      mode: currentMode,
      includeScreenshot: false,
      includeRegions: true,
      excludedApps,
      captureScope,
      targetAppName,
      excludePasswordFields,
    });
    if (raw && (raw.activeApp || Array.isArray(raw.elements))) {
      uiaInfo = raw;
    }
  }

  const activeApp = uiaInfo?.activeApp || {
    appName: process.platform === 'win32' ? 'Desktop' : os.platform(),
    windowTitle: 'Desktop Session',
  };
  if (uiaInfo?.excluded || isExcludedProcess(activeApp.appName)) {
    return {
      activeApp,
      excluded: true,
      frameHash: '',
      regionHashes: [],
      elements: [],
      cursorBusy: false,
      loading: false,
    };
  }

  let regionHashes = Array.isArray(uiaInfo?.regionHashes) ? uiaInfo.regionHashes : [];
  let frameHash = uiaInfo?.frameHash || '';
  if (regionHashes.length === 0) {
    try {
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: 64, height: 36 },
      });
      const screenSrc = sources[0];
      if (screenSrc && screenSrc.thumbnail && !screenSrc.thumbnail.isEmpty()) {
        const sz = screenSrc.thumbnail.getSize();
        const bmp = screenSrc.thumbnail.toBitmap();
        regionHashes = computeRegionHashesFromBGRA(bmp, sz.width, sz.height);
        if (!frameHash) {
          frameHash = crypto.createHash('sha1').update(bmp).digest('hex');
        }
      }
    } catch {
      // keep sample metadata even if thumbnail probe fails
    }
  }

  return {
    activeApp,
    frameHash,
    regionHashes,
    elements: Array.isArray(uiaInfo?.elements) ? uiaInfo.elements : [],
    cursorBusy: Boolean(uiaInfo?.cursorBusy),
    loading: Boolean(uiaInfo?.loading),
  };
}

function checkHealth(urlStr) {
  return new Promise((resolve) => {
    const req = http.get(`${urlStr}/api/edith/health`, (res) => {
      let body = '';
      res.on('data', (c) => { body += c.toString('utf8'); });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) return resolve(false);
        try {
          const parsed = JSON.parse(body);
          resolve(Boolean(parsed && parsed.ok));
        } catch {
          resolve(false);
        }
      });
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1200, () => { req.destroy(); resolve(false); });
  });
}

async function ensureLocalServerStarted() {
  if (isRemoteMode) return;
  const alreadyUp = await checkHealth('http://127.0.0.1:3000');
  if (alreadyUp) {
    // Only reuse an existing server if user passed EDITH_COMPANION_SECRET externally; otherwise run our bundled/local server on an ephemeral port
    if (process.env.EDITH_COMPANION_SECRET) {
      activeServerUrl = 'http://127.0.0.1:3000';
      return;
    }
  }

  const rootDir = path.resolve(__dirname, '..');
  const packagedServerJs = path.join(process.resourcesPath || '', 'server.js');
  const devServerTs = path.join(rootDir, 'server.ts');
  const port = alreadyUp ? 3099 : 3000;
  activeServerUrl = `http://127.0.0.1:${port}`;

  const env = {
    ...process.env,
    PORT: String(port),
    EDITH_COMPANION_SECRET: sessionSecret,
  };

  if (fs.existsSync(packagedServerJs)) {
    env.NODE_ENV = 'production';
    serverChild = spawn(process.execPath, [packagedServerJs], { env, cwd: path.dirname(packagedServerJs), stdio: 'pipe', windowsHide: true });
  } else if (fs.existsSync(devServerTs)) {
    const tsxCli = path.join(rootDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');
    const nodeExe = process.env.EDITH_NODE_EXECUTABLE || 'node';

    if (!fs.existsSync(tsxCli)) {
      throw new Error(`Local TSX CLI not found: ${tsxCli}. Run npm install in the project root.`);
    }

    serverChild = spawn(nodeExe, [tsxCli, 'server.ts'], {
      env,
      cwd: rootDir,
      stdio: 'pipe',
      windowsHide: true,
    });

    serverChild.on('error', (error) => {
      console.error('[E.D.I.T.H. Desktop] Local server process failed:', error);
    });

    serverChild.stdout.on('data', (data) => {
      console.log('[E.D.I.T.H. Server]', data.toString());
    });

    serverChild.stderr.on('data', (data) => {
      console.error('[E.D.I.T.H. Server]', data.toString());
    });
  } else {
    throw new Error('Could not locate E.D.I.T.H. server.ts or packaged server.js');
  }

  for (let i = 0; i < 45; i += 1) {
    if (await checkHealth(activeServerUrl)) return;
    await new Promise((r) => setTimeout(r, 350));
  }
  throw new Error(`Timed out waiting for local E.D.I.T.H. server at ${activeServerUrl}`);
}

function connectCompanionSocket() {
  if (shuttingDown) return;
  const wsUrl = activeServerUrl.replace(/^http/i, 'ws') + '/api/computer/companion/ws';
  wsClient = new WebSocket(wsUrl, {
    headers: { Authorization: `Bearer ${sessionSecret}` },
  });

  let activeHeartbeatPromise = null;
  const READ_ONLY_OS_ACTIONS = new Set([
    'list_windows',
    'list_apps',
    'search_files',
    'system_info',
    'get_volume',
    'clipboard_read',
  ]);

  const runHeartbeatCapture = async () => {
    if (!wsClient || wsClient.readyState !== WebSocket.OPEN) return;
    captureInFlight = true;
    try {
      const obs = await captureDesktopObservation();
      if (!wsClient || wsClient.readyState !== WebSocket.OPEN) return;
      wsClient.send(
        JSON.stringify({
          type: 'heartbeat',
          payload: {
            hostName: os.hostname(),
            osVersion: `${os.type()} ${os.release()}`,
            version: app.getVersion(),
            clientType: 'electron_desktop',
            osEngine: nativeEngineKind,
            monitors: obs.monitors,
            activeApp: obs.activeApp,
            capabilities:
              nativeEngineKind === 'python_win32_uia'
                ? [
                    'python_win32_uia',
                    'win32_gdi_capture',
                    'win32_ll_hooks',
                    'window_management',
                    'native_clipboard',
                    'start_menu_apps',
                    'all_apps_discovery',
                    'open_only_files',
                    'search_files',
                    'media_controls',
                    'firewall_zero_ports',
                    'click_through_overlay',
                    'global_emergency_stop',
                  ]
                : [
                    'electron_desktop_capturer',
                    process.platform === 'win32' ? 'win32_sendinput' : 'screen_observer_only',
                    process.platform === 'win32' ? 'uia_handles' : 'no_uia',
                    'firewall_zero_ports',
                    'click_through_overlay',
                    'global_emergency_stop',
                  ],
            observation: obs.observation,
          },
        }),
      );
    } catch {
      // keep loop alive
    } finally {
      captureInFlight = false;
    }
  };

  const sendHeartbeat = async (force = false) => {
    if (!wsClient || wsClient.readyState !== WebSocket.OPEN) return;
    if (activeHeartbeatPromise) {
      if (!force) return;
      // Wait for any pre-action capture to finish so the forced post-action capture is strictly newer.
      await activeHeartbeatPromise.catch(() => {});
      if (!wsClient || wsClient.readyState !== WebSocket.OPEN) return;
    }
    activeHeartbeatPromise = runHeartbeatCapture();
    try {
      await activeHeartbeatPromise;
    } finally {
      activeHeartbeatPromise = null;
    }
  };

  const scheduleHeartbeat = () => {
    if (heartbeatTimer) clearTimeout(heartbeatTimer);
    if (shuttingDown || !wsClient || wsClient.readyState !== WebSocket.OPEN) return;
    heartbeatTimer = setTimeout(async () => {
      await sendHeartbeat(false);
      scheduleHeartbeat();
    }, speedToIntervalMs(currentSpeed));
  };

  wsClient.on('open', () => {
    void sendHeartbeat(true).then(() => scheduleHeartbeat());
  });

  wsClient.on('message', async (raw) => {
    try {
      const env = JSON.parse(String(raw));
      if (!verifyEnvelopeSignature(env)) {
        if (env.id && env.kind === 'action' && wsClient.readyState === WebSocket.OPEN) {
          wsClient.send(JSON.stringify({
            type: 'result',
            commandId: env.id,
            result: { ok: false, adapter: 'windows_companion', message: 'HMAC signature verification failed in Electron Desktop.', durationMs: 0 },
          }));
        }
        return;
      }

      if (env.kind === 'observe' && env.payload?.type === 'overlay_update') {
        if (typeof env.payload.mode === 'string') {
          currentMode = env.payload.mode;
        }
        if (typeof env.payload.speed === 'string') {
          const prev = currentSpeed;
          currentSpeed = env.payload.speed;
          if (prev !== currentSpeed) scheduleHeartbeat();
        }
        updateOverlay(env.payload);
        return;
      }

      if (env.kind === 'sync_policy') {
        const p = env.payload || {};
        if (typeof p.mode === 'string') currentMode = p.mode;
        if (typeof p.executionSpeed === 'string') {
          currentSpeed = p.executionSpeed;
          scheduleHeartbeat();
        }
        if (typeof p.captureScope === 'string') captureScope = p.captureScope;
        if (typeof p.targetAppName === 'string') targetAppName = p.targetAppName;
        if (typeof p.excludePasswordFields === 'boolean') excludePasswordFields = p.excludePasswordFields;
        if (Array.isArray(p.excludedApps)) {
          excludedApps = p.excludedApps.map(String).filter(Boolean);
        }
        await callNativeWorker('sync_mode', {
          mode: currentMode,
          driveActive: currentMode === 'drive',
          excludedApps,
        });
        return;
      }

      if (env.kind === 'cancel_pending') {
        settleAbortVersion += 1;
        await callNativeWorker('cancel_pending', { reason: env.payload?.reason || 'Redirected' });
        updateOverlay({
          annotations: [],
          statusMessage: clipStatus(`REDIRECTED — ${env.payload?.reason || 'New instruction'}`),
          mode: currentMode,
          speed: currentSpeed,
        });
        return;
      }

      if (env.kind === 'release_all') {
        settleAbortVersion += 1;
        await callNativeWorker('release_all', {});
        updateOverlay({ annotations: [], statusMessage: 'STOPPED — Released all keys & buttons' });
        return;
      }

      if (env.kind === 'action') {
        const t0 = Date.now();
        const startAbortVersion = settleAbortVersion;
        const beforeMeta = lastObservationMeta || {};
        const payload = { ...(env.payload || {}) };
        if (typeof payload.mode === 'string') {
          currentMode = payload.mode;
        }
        if (typeof payload.speed === 'string') {
          currentSpeed = payload.speed;
        } else {
          payload.speed = currentSpeed;
        }
        if (payload.elementIndex && !payload.targetHandle) {
          payload.targetHandle = `#${payload.elementIndex}`;
        }
        const res = await callNativeWorker('action', payload);
        const actionName = String(payload.action || '');
        let settleMs = 0;
        let settleReason = 'skipped';
        if (!READ_ONLY_OS_ACTIONS.has(actionName)) {
          if (res?.ok && !shuttingDown && settleAbortVersion === startAbortVersion) {
            const settleRes = await waitUntilSettled(captureSettleSample, {
              action: payload,
              beforeActive: beforeMeta.activeApp || {},
              beforeHash: beforeMeta.frameHash || '',
              beforeRegions: beforeMeta.regionHashes || [],
              isInterruptedFn: () => shuttingDown || settleAbortVersion !== startAbortVersion,
            });
            settleMs = settleRes.waitedMs;
            settleReason = settleRes.reason;
          } else if (settleAbortVersion !== startAbortVersion) {
            settleReason = 'interrupted';
          } else {
            settleReason = 'action_failed';
          }
          // Send the strictly fresh post-settle observation BEFORE result
          // so the server always verifies against the latest screen.
          if (!shuttingDown) {
            await sendHeartbeat(true);
          }
        }
        if (wsClient && wsClient.readyState === WebSocket.OPEN) {
          wsClient.send(
            JSON.stringify({
              type: 'result',
              commandId: env.id,
              result: {
                ok: Boolean(res?.ok),
                adapter: 'windows_companion',
                message: String(res?.message || 'Done'),
                ...(res?.errorCode ? { errorCode: String(res.errorCode) } : {}),
                data: res?.data && typeof res.data === 'object' ? res.data : undefined,
                durationMs: Date.now() - t0,
                settleMs,
                settleReason,
              },
            }),
          );
        }
      }
    } catch {
      // ignore malformed envelope
    }
  });

  wsClient.on('close', () => {
    if (heartbeatTimer) clearTimeout(heartbeatTimer);
    heartbeatTimer = null;
    if (!shuttingDown) setTimeout(connectCompanionSocket, 3000);
  });

  wsClient.on('error', () => {
    // reconnect handled in close
  });
}

function updateOverlay(payload) {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  if (overlayHideTimer) {
    clearTimeout(overlayHideTimer);
    overlayHideTimer = null;
  }

  const annotations = Array.isArray(payload?.annotations) ? payload.annotations : [];
  const statusMsg = clipStatus(payload?.statusMessage || '');
  const upper = statusMsg.toUpperCase();
  const isTransientStatus =
    upper.startsWith('STOPPED') ||
    upper.startsWith('YIELDED') ||
    upper.startsWith('REDIRECTED');
  const hasCursor = Boolean(payload?.cursor && typeof payload.cursor === 'object');
  const hasStatus = Boolean(statusMsg);

  const safePayload = {
    ...(payload || {}),
    ...(statusMsg ? { statusMessage: statusMsg } : {}),
  };
  overlayWindow.webContents.send('overlay-data', safePayload);

  if (annotations.length > 0 || hasCursor || hasStatus) {
    if (!overlayWindow.isVisible()) overlayWindow.showInactive();
    if (!annotations.length && !hasCursor && hasStatus) {
      const hideMs = isTransientStatus ? 2800 : 2400;
      overlayHideTimer = setTimeout(() => {
        if (overlayWindow && !overlayWindow.isDestroyed()) {
          overlayWindow.webContents.send('overlay-data', { annotations: [] });
          overlayWindow.hide();
        }
      }, hideMs);
    }
  } else {
    overlayWindow.hide();
  }
}

function createOverlayWindow() {
  const primary = screen.getPrimaryDisplay();
  overlayWindow = new BrowserWindow({
    x: primary.bounds.x,
    y: primary.bounds.y,
    width: primary.bounds.width,
    height: primary.bounds.height,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    show: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });
  overlayWindow.setIgnoreMouseEvents(true, { forward: true });
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  overlayWindow.loadFile(path.join(__dirname, 'overlay.html'));
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 700,
    title: 'E.D.I.T.H. Desktop',
    backgroundColor: '#0a0d14',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.loadURL(`${activeServerUrl}/computer`);
  mainWindow.on('close', (e) => {
    if (!shuttingDown && tray) {
      e.preventDefault();
      mainWindow.hide();
    }
  });
}

function createLauncherWindow() {
  const primary = screen.getPrimaryDisplay();
  const wa = primary.workArea || primary.bounds;
  const width = 600;
  const height = 228;
  const x = Math.round(wa.x + (wa.width - width) / 2);
  const y = Math.round(wa.y + wa.height - height - 20);

  launcherWindow = new BrowserWindow({
    x,
    y,
    width,
    height,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    show: false,
    title: 'E.D.I.T.H. Quick Bar',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  launcherWindow.setAlwaysOnTop(true, 'floating');
  launcherWindow.loadURL(`${activeServerUrl}/launcher`);
  launcherWindow.on('close', (e) => {
    if (!shuttingDown) {
      e.preventDefault();
      launcherWindow.hide();
    }
  });
}

function createOrbWindow() {
  const primary = screen.getPrimaryDisplay();
  const wa = primary.workArea || primary.bounds;
  const size = 124;
  const x = Math.round(wa.x + wa.width - size - 16);
  const y = Math.round(wa.y + wa.height - size - 18);

  orbWindow = new BrowserWindow({
    x,
    y,
    width: size,
    height: size,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    show: orbVisible,
    title: 'E.D.I.T.H. Orb',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  orbWindow.setAlwaysOnTop(true, 'floating');
  orbWindow.loadURL(`${activeServerUrl}/orb`);
  orbWindow.on('close', (e) => {
    if (!shuttingDown) {
      e.preventDefault();
      orbVisible = false;
      orbWindow.hide();
    }
  });
}

function setOrbWindowVisible(nextVisible) {
  orbVisible = Boolean(nextVisible);
  if (!orbWindow || orbWindow.isDestroyed()) {
    if (orbVisible) createOrbWindow();
    return orbVisible;
  }
  if (orbVisible) orbWindow.showInactive();
  else orbWindow.hide();
  return orbVisible;
}

function toggleLauncherBar(action = 'focus_input') {
  if (!launcherWindow || launcherWindow.isDestroyed()) {
    createLauncherWindow();
  }
  if (!launcherWindow) return;

  if (action === 'toggle_visibility' && launcherWindow.isVisible()) {
    launcherWindow.hide();
    return;
  }

  launcherWindow.show();
  launcherWindow.focus();
  launcherWindow.webContents.send('edith:launcher-trigger', {
    action: action === 'toggle_live' ? 'toggle_live' : 'focus_input',
  });
}

function createTray() {
  const iconSvg =
    'data:image/svg+xml;base64,' +
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#0a0d14"/><circle cx="16" cy="16" r="9" fill="none" stroke="#38bdf8" stroke-width="2.5"/><circle cx="16" cy="16" r="3" fill="#38bdf8"/></svg>',
    ).toString('base64');
  tray = new Tray(nativeImage.createFromDataURL(iconSvg));
  tray.setToolTip('E.D.I.T.H. Desktop — OS Access Active');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Quick Command Bar (Ctrl+Shift+Space)', click: () => toggleLauncherBar('focus_input') },
      { label: 'Toggle Floating Orb', click: () => setOrbWindowVisible(!orbVisible) },
      { label: 'Toggle Live Voice (Ctrl+Shift+V)', click: () => toggleLauncherBar('toggle_live') },
      { label: 'Open E.D.I.T.H. Workspace (Ctrl+Shift+O)', click: () => { mainWindow?.show(); mainWindow?.focus(); } },
      { label: 'Emergency Stop (Ctrl+Alt+Esc)', click: () => triggerGlobalStop('Tray Emergency Stop') },
      { type: 'separator' },
      { label: 'Quit E.D.I.T.H.', click: () => { shuttingDown = true; app.quit(); } },
    ]),
  );
  tray.on('double-click', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });
}

async function triggerGlobalStop(reason) {
  settleAbortVersion += 1;
  await callNativeWorker('release_all', {});
  updateOverlay({ annotations: [], statusMessage: `STOPPED — ${clipStatus(reason, 46)}` });
  if (wsClient && wsClient.readyState === WebSocket.OPEN) {
    wsClient.send(JSON.stringify({ type: 'emergency_stop', reason }));
  }
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

app.whenReady().then(async () => {
  await ensureLocalServerStarted();
  session.defaultSession.setDisplayMediaRequestHandler(
    async (_request, callback) => {
      try {
        const sources = await desktopCapturer.getSources({
          types: ['screen', 'window'],
          thumbnailSize: { width: 1280, height: 720 },
        });
        const primaryScreen = sources.find((s) => s.id.startsWith('screen:')) || sources[0];
        if (primaryScreen) {
          callback({ video: primaryScreen });
        } else {
          callback({});
        }
      } catch {
        callback({});
      }
    },
    { useSystemPicker: true },
  );
  startWindowsNativeWorker();
  createOverlayWindow();
  createLauncherWindow();
  createOrbWindow();
  createMainWindow();
  createTray();
  connectCompanionSocket();

  globalShortcut.register('CommandOrControl+Alt+Escape', () => {
    void triggerGlobalStop('Global Hotkey Ctrl+Alt+Esc');
  });
  globalShortcut.register('CommandOrControl+Shift+Space', () => {
    toggleLauncherBar('toggle_visibility');
  });
  globalShortcut.register('CommandOrControl+Shift+V', () => {
    toggleLauncherBar('toggle_live');
  });
  globalShortcut.register('CommandOrControl+Shift+O', () => {
    if (!mainWindow) return;
    if (mainWindow.isVisible() && mainWindow.isFocused()) mainWindow.hide();
    else { mainWindow.show(); mainWindow.focus(); }
  });

  ipcMain.handle('edith:desktop-status', () => ({
    isDesktopApp: true,
    platform: process.platform,
    mode: isRemoteMode ? 'remote' : 'local',
    serverUrl: activeServerUrl,
    osEngine: nativeEngineKind,
    nativeOsBridgeReady: process.platform === 'win32',
    companionAttached: Boolean(wsClient && wsClient.readyState === WebSocket.OPEN),
    excludedApps,
    currentMode,
    currentSpeed,
    orbVisible,
  }));

  ipcMain.handle('edith:capture-desktop', async () => {
    try {
      const obs = await captureDesktopObservation({ forceScreenshot: true });
      return {
        ok: true,
        dataUrl: obs.observation?.screenshotDataUrl || null,
        width: obs.observation?.viewport?.width || 1280,
        height: obs.observation?.viewport?.height || 720,
        monitors: obs.monitors,
        activeApp: obs.activeApp,
      };
    } catch (err) {
      return { ok: false, error: err?.message || 'Capture failed' };
    }
  });

  ipcMain.handle('edith:emergency-stop', async (_event, reason) => {
    await triggerGlobalStop(String(reason || 'Desktop Emergency Stop'));
    return { ok: true };
  });

  ipcMain.handle('edith:set-overlay-visible', (_event, visible) => {
    if (!overlayWindow || overlayWindow.isDestroyed()) return { ok: false };
    if (visible) overlayWindow.showInactive();
    else overlayWindow.hide();
    return { ok: true };
  });

  ipcMain.handle('edith:hide-launcher', () => {
    if (launcherWindow && !launcherWindow.isDestroyed()) launcherWindow.hide();
    return { ok: true };
  });

  ipcMain.handle('edith:toggle-launcher', (_event, action) => {
    toggleLauncherBar(String(action || 'toggle_visibility'));
    return { ok: true };
  });

  ipcMain.handle('edith:set-orb-visible', (_event, visible) => {
    const shown = setOrbWindowVisible(visible);
    return { ok: true, visible: shown };
  });

  ipcMain.handle('edith:get-orb-visible', () => ({ ok: true, visible: orbVisible }));

  ipcMain.handle('edith:open-workspace', () => {
    if (launcherWindow && !launcherWindow.isDestroyed()) launcherWindow.hide();
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
    return { ok: true };
  });

  ipcMain.handle('edith:open-external', async (_event, url) => {
    if (/^https?:\/\//i.test(String(url || ''))) {
      await shell.openExternal(String(url));
      return { ok: true };
    }
    return { ok: false, error: 'Only http/https URLs permitted' };
  });
});

app.on('before-quit', () => {
  shuttingDown = true;
  settleAbortVersion += 1;
  globalShortcut.unregisterAll();
  if (heartbeatTimer) clearTimeout(heartbeatTimer);
  if (overlayHideTimer) clearTimeout(overlayHideTimer);
  try { wsClient?.close(); } catch {}
  stopNativeWorker();
  try { serverChild?.kill(); } catch {}
});
