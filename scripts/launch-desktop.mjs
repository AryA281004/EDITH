#!/usr/bin/env node
import { spawnSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const desktopDir = path.join(rootDir, 'desktop');
const rustDir = path.join(desktopDir, 'rust-os-agent');
const binDir = path.join(desktopDir, 'bin');
const args = process.argv.slice(2);
const wantBuild = args.includes('--build');
const wantRustBuild = wantBuild || args.includes('--build-rust');
const passArgs = args.filter((a) => a !== '--build' && a !== '--build-rust');

const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const exeName = process.platform === 'win32' ? 'edith-os-agent.exe' : 'edith-os-agent';
const compiledRustBin = path.join(rustDir, 'target', 'release', exeName);
const stagedRustBin = path.join(binDir, exeName);

function ensureRustEngineBuilt() {
  const cargoCheck = spawnSync('cargo', ['--version'], { stdio: 'ignore' });
  if (cargoCheck.status !== 0) {
    console.log('[E.D.I.T.H. Desktop] Rust cargo not found on PATH — using PowerShell UIA fallback (install Rust from https://rustup.rs for native Rust speed).');
    return;
  }

  if (wantRustBuild || !fs.existsSync(compiledRustBin)) {
    console.log('[E.D.I.T.H. Desktop] Compiling native Rust OS engine (edith-os-agent)...');
    const buildRes = spawnSync('cargo', ['build', '--release'], { cwd: rustDir, stdio: 'inherit' });
    if (buildRes.status !== 0) {
      console.warn('[E.D.I.T.H. Desktop] Rust build failed; falling back to PowerShell UIA worker.');
      return;
    }
  }

  if (fs.existsSync(compiledRustBin)) {
    fs.mkdirSync(binDir, { recursive: true });
    fs.copyFileSync(compiledRustBin, stagedRustBin);
    console.log(`[E.D.I.T.H. Desktop] Staged native Rust OS engine -> ${stagedRustBin}`);
  }
}

if (!fs.existsSync(path.join(desktopDir, 'node_modules', 'electron'))) {
  console.log('[E.D.I.T.H. Desktop] Installing Electron desktop dependencies in ./desktop ...');
  const install = spawnSync(npmCmd, ['install'], { cwd: desktopDir, stdio: 'inherit' });
  if (install.status !== 0) process.exit(install.status ?? 1);
}

ensureRustEngineBuilt();

if (wantBuild) {
  console.log('[E.D.I.T.H. Desktop] Building root web & server bundle...');
  const rootBuild = spawnSync(npmCmd, ['run', 'build'], { cwd: rootDir, stdio: 'inherit' });
  if (rootBuild.status !== 0) process.exit(rootBuild.status ?? 1);

  console.log('[E.D.I.T.H. Desktop] Packaging Windows .exe installer & portable build...');
  const winBuild = spawnSync(npmCmd, ['run', 'build:win'], { cwd: desktopDir, stdio: 'inherit' });
  process.exit(winBuild.status ?? 1);
}

const child = spawn(npmCmd, ['start', '--', ...passArgs], { cwd: desktopDir, stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 0));
