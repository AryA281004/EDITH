/**
 * E.D.I.T.H. Skydive Instance Operations (Server Execution Engine)
 * Executes filesystem inspection/edits, process diagnostics, and direct
 * binary commands (shell: false) inside the confined workspace root with
 * stripped secret environment variables and automatic output redaction.
 */

import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { redactSecrets } from '../lib/edithSafety';
import {
  isSensitiveSecretPath,
  resolveConfinedPath,
  tokenizeSafeCommand,
} from '../lib/instanceGuard';

const execFileAsync = promisify(execFile);

export const INSTANCE_WORKSPACE_ROOT = path.resolve(process.cwd());

const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', '.playwright-cli', '.edith-data']);
const PROTECTED_DELETE_PATHS = new Set(['.', 'src', 'package.json', 'server.ts', 'tsconfig.json', 'vite.config.ts', 'index.html', 'metadata.json']);

function verifyRealPathInsideRoot(targetResolved: string): boolean {
  try {
    const realRoot = fs.realpathSync(INSTANCE_WORKSPACE_ROOT);
    if (fs.existsSync(targetResolved)) {
      const realTarget = fs.realpathSync(targetResolved);
      return realTarget === realRoot || realTarget.startsWith(realRoot + path.sep);
    }
    const parent = path.dirname(targetResolved);
    if (fs.existsSync(parent)) {
      const realParent = fs.realpathSync(parent);
      return realParent === realRoot || realParent.startsWith(realRoot + path.sep);
    }
    return true;
  } catch {
    return false;
  }
}

export function getSanitizedChildEnv(): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (/(KEY|SECRET|TOKEN|PASSWORD|PASSCODE|CREDENTIAL|AUTH|COOKIE|PRIVATE)/i.test(k)) {
      continue;
    }
    clean[k] = v;
  }
  clean.PAGER = 'cat';
  clean.CI = 'true';
  return clean;
}

export function executeInstanceListDir(args: { path?: string } = {}) {
  const check = resolveConfinedPath(INSTANCE_WORKSPACE_ROOT, String(args.path || '.'));
  if (!check.ok) return { error: check.reason };
  if (!verifyRealPathInsideRoot(check.resolved)) {
    return { error: 'Symlink escapes authorized instance workspace' };
  }
  if (isSensitiveSecretPath(check.relative)) {
    return { error: `Access to protected directory "${check.relative}" is denied.` };
  }
  if (!fs.existsSync(check.resolved)) {
    return { error: `Directory not found: ${check.relative}` };
  }
  const stat = fs.statSync(check.resolved);
  if (!stat.isDirectory()) {
    return { error: `Not a directory: ${check.relative}` };
  }

  const dirents = fs.readdirSync(check.resolved, { withFileTypes: true });
  const entries = dirents
    .filter((d) => d.name !== '.edith-env.json')
    .map((d) => {
      const full = path.join(check.resolved, d.name);
      const rel = path.relative(INSTANCE_WORKSPACE_ROOT, full).replace(/\\/g, '/');
      let size = 0;
      let mtime = '';
      try {
        const st = fs.statSync(full);
        size = st.size;
        mtime = st.mtime.toISOString();
      } catch {
        // ignore stat failure
      }
      return {
        name: d.name,
        path: rel,
        kind: d.isDirectory() ? ('dir' as const) : ('file' as const),
        size,
        modifiedAt: mtime,
        restricted: isSensitiveSecretPath(rel),
      };
    })
    .sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

  return {
    root: INSTANCE_WORKSPACE_ROOT,
    directory: check.relative,
    count: entries.length,
    entries: entries.slice(0, 120),
    truncated: entries.length > 120,
  };
}

export function executeInstanceFindFiles(args: { query?: string; directory?: string; limit?: number } = {}) {
  const dirCheck = resolveConfinedPath(INSTANCE_WORKSPACE_ROOT, String(args.directory || '.'));
  if (!dirCheck.ok) return { error: dirCheck.reason };
  if (!verifyRealPathInsideRoot(dirCheck.resolved)) {
    return { error: 'Symlink escapes authorized instance workspace' };
  }
  const q = String(args.query || '').toLowerCase().trim();
  const limit = Math.min(100, Math.max(1, Number(args.limit || 40)));
  const matches: Array<{ path: string; size: number }> = [];

  const walk = (dir: string, depth: number) => {
    if (depth > 6 || matches.length >= limit) return;
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of items) {
      if (matches.length >= limit) break;
      if (d.isDirectory()) {
        if (IGNORED_DIRS.has(d.name)) continue;
        walk(path.join(dir, d.name), depth + 1);
      } else {
        const full = path.join(dir, d.name);
        const rel = path.relative(INSTANCE_WORKSPACE_ROOT, full).replace(/\\/g, '/');
        if (isSensitiveSecretPath(rel)) continue;
        if (!q || rel.toLowerCase().includes(q) || d.name.toLowerCase().includes(q)) {
          let size = 0;
          try {
            size = fs.statSync(full).size;
          } catch {
            // ignore
          }
          matches.push({ path: rel, size });
        }
      }
    }
  };

  walk(dirCheck.resolved, 0);
  return {
    query: q || '*',
    directory: dirCheck.relative,
    count: matches.length,
    files: matches,
  };
}

export function executeInstanceReadFile(args: { path: string; startLine?: number; endLine?: number }) {
  const check = resolveConfinedPath(INSTANCE_WORKSPACE_ROOT, String(args.path || ''));
  if (!check.ok) return { error: check.reason };
  if (!verifyRealPathInsideRoot(check.resolved)) {
    return { error: 'Symlink escapes authorized instance workspace' };
  }
  if (isSensitiveSecretPath(check.relative)) {
    return { error: `Access to protected secret/state file "${check.relative}" is denied.` };
  }
  if (!fs.existsSync(check.resolved)) {
    return { error: `File not found: ${check.relative}` };
  }
  const st = fs.statSync(check.resolved);
  if (!st.isFile()) {
    return { error: `Target is not a regular file: ${check.relative}` };
  }
  if (st.size > 512 * 1024) {
    return { error: `File exceeds 512KB read limit (${st.size} bytes). Use command head/tail or grep with permission.` };
  }

  const raw = fs.readFileSync(check.resolved, 'utf-8');
  const lines = raw.split('\n');
  const totalLines = lines.length;
  const start = Math.max(1, Number(args.startLine || 1));
  const end = Math.min(totalLines, Math.max(start, Number(args.endLine || Math.min(totalLines, start + 199))));
  const slice = lines.slice(start - 1, end).join('\n');
  const scrubbed = redactSecrets(slice);

  return {
    path: check.relative,
    size: st.size,
    totalLines,
    startLine: start,
    endLine: end,
    redacted: scrubbed.foundTypes.length > 0,
    content: scrubbed.redacted.slice(0, 14_000),
  };
}

export function executeInstanceWriteFile(args: { path: string; content: string; mode?: 'overwrite' | 'append' }) {
  const check = resolveConfinedPath(INSTANCE_WORKSPACE_ROOT, String(args.path || ''));
  if (!check.ok) return { error: check.reason };
  if (!verifyRealPathInsideRoot(check.resolved)) {
    return { error: 'Symlink escapes authorized instance workspace' };
  }
  if (check.relative === '.' || isSensitiveSecretPath(check.relative)) {
    return { error: `Cannot modify protected path: "${check.relative}"` };
  }

  const text = String(args.content ?? '');
  if (text.length > 256 * 1024) {
    return { error: 'File content exceeds 256KB per-write safety limit' };
  }

  const parentDir = path.dirname(check.resolved);
  if (!fs.existsSync(parentDir)) {
    fs.mkdirSync(parentDir, { recursive: true });
  }

  const mode = args.mode === 'append' ? 'append' : 'overwrite';
  if (mode === 'append') {
    fs.appendFileSync(check.resolved, text, 'utf-8');
  } else {
    fs.writeFileSync(check.resolved, text, 'utf-8');
  }

  const finalStat = fs.statSync(check.resolved);
  return {
    written: true,
    path: check.relative,
    mode,
    bytesWritten: Buffer.byteLength(text, 'utf-8'),
    totalSize: finalStat.size,
  };
}

export function executeInstanceDeleteFile(args: { path: string }) {
  const check = resolveConfinedPath(INSTANCE_WORKSPACE_ROOT, String(args.path || ''));
  if (!check.ok) return { error: check.reason };
  if (!verifyRealPathInsideRoot(check.resolved)) {
    return { error: 'Symlink escapes authorized instance workspace' };
  }
  const relClean = check.relative.replace(/\\/g, '/');
  if (PROTECTED_DELETE_PATHS.has(relClean) || isSensitiveSecretPath(relClean)) {
    return { error: `Core workspace target "${relClean}" cannot be deleted via instance_delete_file.` };
  }
  if (!fs.existsSync(check.resolved)) {
    return { error: `File not found: ${relClean}` };
  }
  const st = fs.statSync(check.resolved);
  if (st.isDirectory()) {
    return { error: `Refusing recursive directory delete on "${relClean}". Delete individual files explicitly.` };
  }
  fs.unlinkSync(check.resolved);
  return { deleted: true, path: relClean };
}

export async function executeInstanceProcesses() {
  const processes: Array<{ pid: string; cpu: string; mem: string; command: string }> = [];
  try {
    const { stdout } = await execFileAsync(
      'ps',
      ['-eo', 'pid,%cpu,%mem,comm', '--sort=-%cpu'],
      { shell: false, timeout: 4000, env: getSanitizedChildEnv() },
    );
    const lines = stdout.trim().split('\n').slice(1, 21);
    for (const line of lines) {
      const parts = line.trim().split(/\s+/);
      if (parts.length >= 4) {
        processes.push({
          pid: parts[0],
          cpu: parts[1],
          mem: parts[2],
          command: parts.slice(3).join(' '),
        });
      }
    }
  } catch {
    try {
      const { stdout } = await execFileAsync('ps', ['-ef'], {
        shell: false,
        timeout: 4000,
        env: getSanitizedChildEnv(),
      });
      for (const line of stdout.trim().split('\n').slice(1, 21)) {
        processes.push({ pid: '-', cpu: '-', mem: '-', command: redactSecrets(line.trim()).redacted.slice(0, 120) });
      }
    } catch {
      // ignore if ps is restricted
    }
  }

  return {
    platform: `${os.platform()} ${os.release()} (${os.arch()})`,
    hostname: os.hostname(),
    workspaceRoot: INSTANCE_WORKSPACE_ROOT,
    nodeVersion: process.version,
    pid: process.pid,
    uptimeSec: Math.round(process.uptime()),
    loadAvg: os.loadavg().map((n) => Number(n.toFixed(2))),
    memoryMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
    processes,
  };
}

export async function executeInstanceExec(args: {
  command?: string;
  program?: string;
  args?: string[];
  cwd?: string;
}) {
  const cwdCheck = resolveConfinedPath(INSTANCE_WORKSPACE_ROOT, String(args.cwd || '.'));
  if (!cwdCheck.ok) return { error: cwdCheck.reason };
  if (!verifyRealPathInsideRoot(cwdCheck.resolved)) {
    return { error: 'Working directory escapes authorized instance workspace' };
  }

  let program = '';
  let cmdArgs: string[] = [];

  if (args.program && typeof args.program === 'string') {
    const progCheck = tokenizeSafeCommand(args.program);
    if (!progCheck.ok || progCheck.args.length > 0) {
      return { error: progCheck.ok ? 'Pass executable name without extra tokens in program' : progCheck.reason };
    }
    program = progCheck.program;
    cmdArgs = Array.isArray(args.args)
      ? args.args.map((a) => String(a))
      : [];
    if (cmdArgs.some((a) => a.includes('\0'))) {
      return { error: 'Null byte not permitted in command arguments' };
    }
  } else {
    const parsed = tokenizeSafeCommand(String(args.command || ''));
    if (!parsed.ok) return { error: parsed.reason };
    program = parsed.program;
    cmdArgs = parsed.args;
  }

  const t0 = Date.now();
  try {
    const { stdout, stderr } = await execFileAsync(program, cmdArgs, {
      shell: false,
      cwd: cwdCheck.resolved,
      env: getSanitizedChildEnv(),
      timeout: 15_000,
      maxBuffer: 512 * 1024,
    });
    const cleanOut = redactSecrets(stdout || '').redacted.slice(0, 12_000);
    const cleanErr = redactSecrets(stderr || '').redacted.slice(0, 4_000);
    return {
      ok: true,
      exitCode: 0,
      program,
      args: cmdArgs,
      cwd: cwdCheck.relative,
      durationMs: Date.now() - t0,
      stdout: cleanOut || '(no output)',
      stderr: cleanErr || undefined,
    };
  } catch (err) {
    const e = err as { code?: number | string; stdout?: string; stderr?: string; message?: string };
    const cleanOut = redactSecrets(String(e.stdout || '')).redacted.slice(0, 8_000);
    const cleanErr = redactSecrets(String(e.stderr || e.message || 'Execution failed')).redacted.slice(0, 4_000);
    return {
      ok: false,
      exitCode: typeof e.code === 'number' ? e.code : 1,
      program,
      args: cmdArgs,
      cwd: cwdCheck.relative,
      durationMs: Date.now() - t0,
      stdout: cleanOut,
      stderr: cleanErr,
    };
  }
}
