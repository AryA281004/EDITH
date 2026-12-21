/**
 * E.D.I.T.H. Instance Access Guard & Permission Policy Engine (Pure Module)
 * Handles workspace path confinement, secret path blocking, safe command
 * tokenization (no shell=true injection), and configurable permission gating.
 * Zero runtime side effects — runnable identically on server and node:test.
 */

import path from 'path';
import type { RiskTier } from './edithSafety';

export type PermissionMode = 'ask_all' | 'ask_writes' | 'trusted_session';

export interface InstancePermissionPolicy {
  mode: PermissionMode;
  allowFilesystemRead: boolean;
  allowFilesystemWrite: boolean;
  allowShellExec: boolean;
  allowProcessInspect: boolean;
  sessionGrants: string[];
  updatedAt: number;
}

export const DEFAULT_INSTANCE_POLICY: InstancePermissionPolicy = {
  mode: 'ask_writes',
  allowFilesystemRead: true,
  allowFilesystemWrite: true,
  allowShellExec: true,
  allowProcessInspect: true,
  sessionGrants: [],
  updatedAt: 0,
};

export const INSTANCE_TOOLS = new Set([
  'instance_list_dir',
  'instance_find_files',
  'instance_read_file',
  'instance_write_file',
  'instance_delete_file',
  'instance_processes',
  'instance_exec',
]);

export function isInstanceTool(toolName: string): boolean {
  return INSTANCE_TOOLS.has(toolName);
}

/**
 * Resolves a user-supplied path strictly within `baseRoot` using path.resolve
 * and a trailing path.sep boundary check to prevent directory traversal.
 */
export function resolveConfinedPath(
  baseRoot: string,
  targetPath = '.',
): { ok: true; resolved: string; relative: string } | { ok: false; reason: string } {
  const normRoot = path.resolve(baseRoot);
  const raw = (targetPath || '.').trim();
  if (!raw || raw === '.') {
    return { ok: true, resolved: normRoot, relative: '.' };
  }
  if (raw.includes('\0')) {
    return { ok: false, reason: 'Null byte not permitted in file path' };
  }
  const candidate = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(normRoot, raw);
  if (candidate !== normRoot && !candidate.startsWith(normRoot + path.sep)) {
    return { ok: false, reason: `Path "${raw}" escapes authorized instance workspace (${normRoot})` };
  }
  const relative = path.relative(normRoot, candidate) || '.';
  return { ok: true, resolved: candidate, relative };
}

const SENSITIVE_FILE_PATTERNS: RegExp[] = [
  /(^|\/)\.env(\.(?!example$)[^/]+)?$/i,
  /(^|\/)\.edith-env\.json$/i,
  /\.(pem|key|p12|pfx|keystore)$/i,
  /(^|\/)id_(rsa|ed25519|ecdsa)(\.pub)?$/i,
  /(^|\/)\.git\/(config|credentials)$/i,
  /(^|\/)\.edith-data(\/|$)/i,
];

/** Blocks direct inspection or tampering of credential / runtime secret files. */
export function isSensitiveSecretPath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
  return SENSITIVE_FILE_PATTERNS.some((re) => re.test(normalized));
}

const DISALLOWED_SHELL_META = /[;&|`$<>()\r\n]/;

/**
 * Safely tokenizes a single command string into `program` and `args[]`
 * for `execFile(..., { shell: false })`. Rejects shell chaining/subshells
 * so arbitrary command injection payloads cannot run.
 */
export function tokenizeSafeCommand(
  rawCommand: string,
): { ok: true; program: string; args: string[] } | { ok: false; reason: string } {
  const trimmed = (rawCommand || '').trim();
  if (!trimmed) {
    return { ok: false, reason: 'Command cannot be empty' };
  }

  const tokens: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < trimmed.length) {
        cur += trimmed[++i];
      } else if (ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '\\' && i + 1 < trimmed.length) {
      cur += trimmed[++i];
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur.length > 0) {
        tokens.push(cur);
        cur = '';
      }
      continue;
    }
    if (DISALLOWED_SHELL_META.test(ch)) {
      return {
        ok: false,
        reason: `Shell operator "${ch}" is blocked for direct execution. Run one structured command at a time without pipes or chaining.`,
      };
    }
    cur += ch;
  }

  if (quote) {
    return { ok: false, reason: 'Unterminated quote in command' };
  }
  if (cur.length > 0) tokens.push(cur);
  if (tokens.length === 0) {
    return { ok: false, reason: 'No executable program specified' };
  }

  const [program, ...args] = tokens;
  if (!/^[A-Za-z0-9_./+-]+$/.test(program)) {
    return { ok: false, reason: `Unsafe executable name: ${program}` };
  }
  if (program === 'sh' || program === 'bash' || program === 'zsh' || program === 'dash' || program === 'eval') {
    return {
      ok: false,
      reason: `Direct subshell invocation (${program}) is blocked; invoke the target binary directly instead.`,
    };
  }

  return { ok: true, program, args };
}

/**
 * Generates a compact session permission grant key (e.g. "instance_exec:git",
 * "instance_write_file", "instance_read") when the operator picks "Allow for Session".
 */
export function buildApprovalScopeKey(toolName: string, args: Record<string, unknown> = {}): string {
  if (toolName === 'instance_exec') {
    const rawCmd = String(args.command || args.program || '').trim();
    const first = rawCmd.split(/\s+/)[0]?.split('/').pop() || 'cmd';
    return `instance_exec:${first.toLowerCase()}`;
  }
  if (toolName === 'instance_list_dir' || toolName === 'instance_find_files' || toolName === 'instance_read_file') {
    return 'instance_read';
  }
  return toolName;
}

export interface InstancePermissionEvaluation {
  blocked: boolean;
  requiresApproval: boolean;
  tier: RiskTier;
  scopeKey: string;
  description: string;
  blockReason?: string;
}

/**
 * Evaluates an instance tool call against the active operator permission policy.
 */
export function evaluateInstancePermission(
  toolName: string,
  args: Record<string, unknown> = {},
  policy: InstancePermissionPolicy = DEFAULT_INSTANCE_POLICY,
): InstancePermissionEvaluation {
  const scopeKey = buildApprovalScopeKey(toolName, args);

  // 1. Check hard capability switches configured by operator
  if (
    (toolName === 'instance_list_dir' || toolName === 'instance_find_files' || toolName === 'instance_read_file') &&
    !policy.allowFilesystemRead
  ) {
    return {
      blocked: true,
      requiresApproval: false,
      tier: 'medium',
      scopeKey,
      description: `Read access blocked by operator policy (${toolName})`,
      blockReason: 'Filesystem read access is currently disabled in Instance Access permissions.',
    };
  }
  if ((toolName === 'instance_write_file' || toolName === 'instance_delete_file') && !policy.allowFilesystemWrite) {
    return {
      blocked: true,
      requiresApproval: false,
      tier: 'high',
      scopeKey,
      description: `Write/delete access blocked by operator policy (${toolName})`,
      blockReason: 'Filesystem write/delete access is currently disabled in Instance Access permissions.',
    };
  }
  if (toolName === 'instance_exec' && !policy.allowShellExec) {
    return {
      blocked: true,
      requiresApproval: false,
      tier: 'critical',
      scopeKey,
      description: 'Command execution blocked by operator policy',
      blockReason: 'Command execution is currently disabled in Instance Access permissions.',
    };
  }
  if (toolName === 'instance_processes' && !policy.allowProcessInspect) {
    return {
      blocked: true,
      requiresApproval: false,
      tier: 'low',
      scopeKey,
      description: 'Process inspection blocked by operator policy',
      blockReason: 'Process inspection is currently disabled in Instance Access permissions.',
    };
  }

  // 2. Build exact human-readable action description & risk tier
  let tier: RiskTier = 'low';
  let description = `Run ${toolName}`;

  if (toolName === 'instance_list_dir') {
    const p = String(args.path || '.');
    description = `List workspace directory: ${p}`;
  } else if (toolName === 'instance_find_files') {
    const q = String(args.query || '*');
    description = `Search workspace files matching "${q}"`;
  } else if (toolName === 'instance_read_file') {
    const p = String(args.path || '');
    description = `Read file: ${p}`;
  } else if (toolName === 'instance_processes') {
    description = 'Inspect live instance processes & listening ports';
  } else if (toolName === 'instance_write_file') {
    tier = 'high';
    const p = String(args.path || 'file');
    const bytes = String(args.content || '').length;
    description = `Write file "${p}" (${bytes} chars, mode: ${String(args.mode || 'overwrite')})`;
  } else if (toolName === 'instance_delete_file') {
    tier = 'critical';
    const p = String(args.path || 'file');
    description = `Delete file from instance: "${p}"`;
  } else if (toolName === 'instance_exec') {
    tier = 'high';
    const cmdText = String(
      args.command ||
        [args.program, ...(Array.isArray(args.args) ? args.args : [])].filter(Boolean).join(' ') ||
        'command',
    );
    description = `Run command in instance: ${cmdText}`;
  }

  // 3. Evaluate permission mode + session grants
  const grants = new Set(policy.sessionGrants || []);
  const hasGrant = grants.has(scopeKey) || grants.has(toolName);

  // Deletions NEVER auto-approve without explicit per-action confirmation
  if (toolName === 'instance_delete_file') {
    return {
      blocked: false,
      requiresApproval: true,
      tier: 'critical',
      scopeKey,
      description,
    };
  }

  if (policy.mode === 'ask_all') {
    return {
      blocked: false,
      requiresApproval: !hasGrant,
      tier,
      scopeKey,
      description,
    };
  }

  const isReadTool =
    toolName === 'instance_list_dir' ||
    toolName === 'instance_find_files' ||
    toolName === 'instance_read_file' ||
    toolName === 'instance_processes';

  if (policy.mode === 'ask_writes') {
    return {
      blocked: false,
      requiresApproval: isReadTool ? false : !hasGrant,
      tier,
      scopeKey,
      description,
    };
  }

  // 'trusted_session': reads & writes allowed when capability enabled; shell exec still asks unless session-granted
  if (toolName === 'instance_exec') {
    return {
      blocked: false,
      requiresApproval: !hasGrant,
      tier,
      scopeKey,
      description,
    };
  }

  return {
    blocked: false,
    requiresApproval: false,
    tier,
    scopeKey,
    description,
  };
}
