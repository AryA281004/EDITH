#!/usr/bin/env node
import { spawnSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const desktopDir = path.join(rootDir, 'desktop');
const args = process.argv.slice(2);
const wantBuild = args.includes('--build');
const pythonAgentDir = path.join(desktopDir, 'python-os-agent');
const pythonReqPath = path.join(pythonAgentDir, 'requirements.txt');
const pythonVenvDir = path.join(pythonAgentDir, '.venv');
const passArgs = args.filter((a) => a !== '--build');

const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function findWorkingPython() {
  const venvPy = process.platform === 'win32'
    ? path.join(pythonVenvDir, 'Scripts', 'python.exe')
    : path.join(pythonVenvDir, 'bin', 'python');
  const candidates = [];
  if (process.env.EDITH_PYTHON_EXECUTABLE) candidates.push({ cmd: process.env.EDITH_PYTHON_EXECUTABLE, prefix: [] });
  if (fs.existsSync(venvPy)) candidates.push({ cmd: venvPy, prefix: [] });
  if (process.platform === 'win32') {
    candidates.push({ cmd: 'py', prefix: ['-3'] });
    candidates.push({ cmd: 'python', prefix: [] });
  } else {
    candidates.push({ cmd: 'python3', prefix: [] });
    candidates.push({ cmd: 'python', prefix: [] });
  }
  for (const cand of candidates) {
    const res = spawnSync(cand.cmd, [...cand.prefix, '-c', 'import sys; print(sys.executable)'], {
      encoding: 'utf8',
      windowsHide: true,
    });
    if (res.status === 0 && String(res.stdout || '').trim()) {
      return { ...cand, exePath: String(res.stdout).trim(), isVenv: cand.cmd === venvPy };
    }
  }
  return null;
}

function ensurePythonEngineReady() {
  if (!fs.existsSync(path.join(pythonAgentDir, 'agent.py'))) return;
  const py = findWorkingPython();
  if (!py) {
    console.warn('[E.D.I.T.H. Desktop] Python 3 not found on PATH — install Python 3.10+ for native Python Win32/UIA control.');
    return;
  }

  const importProbe = process.platform === 'win32'
    ? 'import PIL, uiautomation, pycaw'
    : 'import PIL';
  const checkDeps = spawnSync(py.cmd, [...py.prefix, '-c', importProbe], { stdio: 'ignore', windowsHide: true });
  if (checkDeps.status === 0) {
    console.log(`[E.D.I.T.H. Desktop] Python Win32/UIA OS engine ready (${py.exePath}).`);
    return;
  }

  if (process.platform !== 'win32') return;

  console.log('[E.D.I.T.H. Desktop] Installing Python OS agent packages (Pillow, uiautomation, comtypes, pycaw)...');
  const venvPy = path.join(pythonVenvDir, 'Scripts', 'python.exe');
  if (!fs.existsSync(venvPy)) {
    const mkVenv = spawnSync(py.cmd, [...py.prefix, '-m', 'venv', pythonVenvDir], { stdio: 'inherit' });
    if (mkVenv.status === 0 && fs.existsSync(venvPy)) {
      spawnSync(venvPy, ['-m', 'pip', 'install', '--upgrade', 'pip'], { stdio: 'inherit' });
      const pipVenv = spawnSync(venvPy, ['-m', 'pip', 'install', '-r', pythonReqPath], { stdio: 'inherit' });
      if (pipVenv.status === 0) {
        console.log(`[E.D.I.T.H. Desktop] Python OS agent venv ready -> ${venvPy}`);
        return;
      }
    }
  }

  const pipUser = spawnSync(py.cmd, [...py.prefix, '-m', 'pip', 'install', '--user', '-r', pythonReqPath], {
    stdio: 'inherit',
  });
  if (pipUser.status !== 0) {
    console.warn('[E.D.I.T.H. Desktop] Could not install optional Python packages; core ctypes OS input & Electron capture will still run.');
  }
}

if (!fs.existsSync(path.join(desktopDir, 'node_modules', 'electron'))) {
  console.log('[E.D.I.T.H. Desktop] Installing Electron desktop dependencies in ./desktop ...');
  const install = spawnSync(npmCmd, ['install'], { cwd: desktopDir, stdio: 'inherit' });
  if (install.status !== 0) process.exit(install.status ?? 1);
}

ensurePythonEngineReady();

if (wantBuild) {
  console.log('[E.D.I.T.H. Desktop] Building root web & server bundle...');
  const rootBuild = spawnSync(npmCmd, ['run', 'build'], { cwd: rootDir, stdio: 'inherit' });
  if (rootBuild.status !== 0) process.exit(rootBuild.status ?? 1);

  console.log('[E.D.I.T.H. Desktop] Packaging Windows .exe installer & portable build...');
  const winBuild = spawnSync(npmCmd, ['run', 'build:win'], { cwd: desktopDir, stdio: 'inherit' });
  process.exit(winBuild.status ?? 1);
}

const child = process.platform === 'win32'
  ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm.cmd', 'start', '--', ...passArgs], {
      cwd: desktopDir,
      stdio: 'inherit',
      windowsVerbatimArguments: true,
    })
  : spawn(npmCmd, ['start', '--', ...passArgs], {
      cwd: desktopDir,
      stdio: 'inherit',
    });

child.on('error', (error) => {
  console.error('[E.D.I.T.H. Desktop] Failed to start:', error);
  process.exit(1);
});

child.on('exit', (code) => process.exit(code ?? 0));
