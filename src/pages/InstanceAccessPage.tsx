import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle,
  Cpu,
  FileCode2,
  FilePlus2,
  Folder,
  History,
  Lock,
  Play,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import type { InstancePermissionPolicy, PermissionMode } from '../lib/instanceGuard';

interface DirEntry {
  name: string;
  path: string;
  kind: 'dir' | 'file';
  size: number;
  modifiedAt: string;
  restricted?: boolean;
}

interface ProcessRow {
  pid: string;
  cpu: string;
  mem: string;
  command: string;
}

interface ProcessSummary {
  platform?: string;
  hostname?: string;
  workspaceRoot?: string;
  nodeVersion?: string;
  pid?: number;
  uptimeSec?: number;
  loadAvg?: number[];
  memoryMb?: number;
  processes?: ProcessRow[];
  note?: string;
}

interface ApprovalRow {
  id: string;
  action_type: string;
  tier: 'low' | 'medium' | 'high' | 'critical';
  description: string;
  payload: Record<string, unknown>;
  scopeKey?: string;
  created_at: number;
  status: 'pending' | 'approved' | 'denied';
  result?: string;
  resolvedAt?: number;
}

interface ExecResult {
  ok?: boolean;
  exitCode?: number;
  program?: string;
  args?: string[];
  cwd?: string;
  durationMs?: number;
  stdout?: string;
  stderr?: string;
  error?: string;
  status?: string;
  message?: string;
}

type ActiveTab = 'files' | 'command' | 'processes' | 'history';

const MODE_OPTIONS: Array<{ id: PermissionMode; label: string; desc: string }> = [
  {
    id: 'ask_all',
    label: 'Ask Everything',
    desc: 'Every read, write, process check, and command waits for your approval.',
  },
  {
    id: 'ask_writes',
    label: 'Ask Writes & Commands',
    desc: 'Reads run immediately; edits, deletes, and commands pause for permission.',
  },
  {
    id: 'trusted_session',
    label: 'Trusted Session',
    desc: 'Reads & edits run directly; commands still ask unless session-granted.',
  },
];

const TIER_COLORS: Record<string, { bg: string; color: string }> = {
  low: { bg: 'rgba(61, 220, 151, 0.12)', color: '#3ddc97' },
  medium: { bg: 'rgba(245, 165, 36, 0.14)', color: '#f5a524' },
  high: { bg: 'rgba(255, 107, 107, 0.16)', color: '#ff6b6b' },
  critical: { bg: 'rgba(220, 38, 38, 0.22)', color: '#ff4d5e' },
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function parentPath(rel: string): string {
  const clean = rel.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!clean || clean === '.') return '.';
  const idx = clean.lastIndexOf('/');
  return idx <= 0 ? '.' : clean.slice(0, idx);
}

function prettyJson(raw?: string): string {
  if (!raw) return '';
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

export function InstanceAccessPage() {
  const [tab, setTab] = useState<ActiveTab>('files');
  const [workspaceRoot, setWorkspaceRoot] = useState('');
  const [policy, setPolicy] = useState<InstancePermissionPolicy | null>(null);
  const [pending, setPending] = useState<ApprovalRow[]>([]);
  const [history, setHistory] = useState<ApprovalRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [updatingPolicy, setUpdatingPolicy] = useState(false);

  // Files state
  const [currentDir, setCurrentDir] = useState('.');
  const [entries, setEntries] = useState<DirEntry[]>([]);
  const [dirError, setDirError] = useState('');
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState('');
  const [fileDraftPath, setFileDraftPath] = useState('');
  const [fileDraftContent, setFileDraftContent] = useState('');
  const [fileBusy, setFileBusy] = useState(false);
  const [showWriteForm, setShowWriteForm] = useState(false);

  // Command state
  const [commandInput, setCommandInput] = useState('node -v');
  const [commandCwd, setCommandCwd] = useState('.');
  const [execBusy, setExecBusy] = useState(false);
  const [lastExecOutput, setLastExecOutput] = useState<ExecResult | null>(null);

  // Processes state
  const [procSummary, setProcSummary] = useState<ProcessSummary | null>(null);

  const loadOverview = useCallback(async (dir = currentDir) => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ path: dir });
      const r = await fetch(`/api/edith/instance/overview?${qs.toString()}`);
      if (!r.ok) return;
      const d = (await r.json()) as {
        workspaceRoot?: string;
        policy?: InstancePermissionPolicy;
        listing?: { entries?: DirEntry[]; error?: string };
        processes?: ProcessSummary;
        pendingApprovals?: ApprovalRow[];
        recentResolved?: ApprovalRow[];
      };
      if (d.workspaceRoot) setWorkspaceRoot(d.workspaceRoot);
      if (d.policy) setPolicy(d.policy);
      setEntries(d.listing?.entries ?? []);
      setDirError(d.listing?.error ?? '');
      if (d.processes) setProcSummary(d.processes);
      setPending(d.pendingApprovals ?? []);
      setHistory(d.recentResolved ?? []);
    } catch {
      toast.error('Failed to load instance status');
    } finally {
      setLoading(false);
    }
  }, [currentDir]);

  useEffect(() => {
    void loadOverview(currentDir);
    const id = window.setInterval(() => void loadOverview(currentDir), 4500);
    return () => window.clearInterval(id);
  }, [currentDir, loadOverview]);

  const updatePolicy = async (patch: Record<string, unknown>, message?: string) => {
    setUpdatingPolicy(true);
    try {
      const r = await fetch('/api/edith/instance/policy', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!r.ok) {
        toast.error('Could not update permission policy');
        return;
      }
      const d = (await r.json()) as { policy: InstancePermissionPolicy };
      setPolicy(d.policy);
      if (message) toast.success(message);
      void loadOverview(currentDir);
    } finally {
      setUpdatingPolicy(false);
    }
  };

  const resolveApproval = async (item: ApprovalRow, decision: 'approve' | 'deny', allowSession = false) => {
    try {
      const r = await fetch(`/api/edith/approvals/${item.id}/${decision}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: decision === 'approve' ? JSON.stringify({ allowSession }) : undefined,
      });
      if (!r.ok) {
        toast.error('Failed to resolve approval');
        return;
      }
      const data = (await r.json()) as { output?: ExecResult; policy?: InstancePermissionPolicy };
      if (data.policy) setPolicy(data.policy);
      if (decision === 'approve') {
        if (item.action_type === 'instance_exec' && data.output) {
          setLastExecOutput(data.output);
          setTab('command');
        } else if (item.action_type === 'instance_read_file' && data.output && typeof (data.output as { content?: unknown }).content === 'string') {
          setSelectedFile(String(item.payload.path || ''));
          setFileContent(String((data.output as { content?: string }).content || ''));
        }
        const outErr = data.output?.error;
        if (outErr) {
          toast.error(`Executed with error: ${outErr}`);
        } else {
          toast.success(
            allowSession
              ? `Approved & granted for session: ${item.scopeKey || item.action_type}`
              : `Approved & executed: ${item.description}`,
          );
        }
      } else {
        toast.info(`Denied: ${item.description}`);
      }
      void loadOverview(currentDir);
    } catch {
      toast.error('Network error while resolving permission');
    }
  };

  const openFile = async (relPath: string) => {
    setFileBusy(true);
    setSelectedFile(relPath);
    try {
      const r = await fetch('/api/edith/instance/queue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool: 'instance_read_file', args: { path: relPath, startLine: 1, endLine: 260 } }),
      });
      const d = (await r.json()) as {
        output?: { status?: string; content?: string; error?: string; message?: string };
        pendingApproval?: { id: string; description: string };
      };
      if (d.pendingApproval) {
        toast.info(`Permission required to read ${relPath}`);
        setFileContent(`Waiting for approval: ${d.pendingApproval.description}`);
        void loadOverview(currentDir);
        return;
      }
      if (d.output?.error) {
        setFileContent(`Error: ${d.output.error}`);
        return;
      }
      setFileContent(d.output?.content ?? '');
      setFileDraftPath(relPath);
      setFileDraftContent(d.output?.content ?? '');
    } finally {
      setFileBusy(false);
    }
  };

  const queueWriteFile = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = fileDraftPath.trim();
    if (!target) return;
    setFileBusy(true);
    try {
      const r = await fetch('/api/edith/instance/queue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tool: 'instance_write_file',
          args: { path: target, content: fileDraftContent, mode: 'overwrite' },
        }),
      });
      const d = (await r.json()) as {
        output?: { written?: boolean; error?: string; status?: string };
        pendingApproval?: { id: string; description: string };
      };
      if (d.pendingApproval) {
        toast.warning(`Queued for approval: ${d.pendingApproval.description}`);
      } else if (d.output?.error) {
        toast.error(d.output.error);
      } else if (d.output?.written) {
        toast.success(`Written to ${target}`);
        setShowWriteForm(false);
      }
      void loadOverview(currentDir);
    } finally {
      setFileBusy(false);
    }
  };

  const queueDeleteFile = async (relPath: string) => {
    setFileBusy(true);
    try {
      const r = await fetch('/api/edith/instance/queue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool: 'instance_delete_file', args: { path: relPath } }),
      });
      const d = (await r.json()) as {
        output?: { error?: string };
        pendingApproval?: { id: string; description: string };
      };
      if (d.pendingApproval) {
        toast.warning(`Critical delete permission queued: ${relPath}`);
      } else if (d.output?.error) {
        toast.error(d.output.error);
      }
      void loadOverview(currentDir);
    } finally {
      setFileBusy(false);
    }
  };

  const queueCommand = async (e: React.FormEvent, preset?: string) => {
    e.preventDefault();
    const cmd = (preset ?? commandInput).trim();
    if (!cmd) return;
    if (preset) setCommandInput(preset);
    setExecBusy(true);
    try {
      const r = await fetch('/api/edith/instance/queue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tool: 'instance_exec',
          args: { command: cmd, cwd: commandCwd.trim() || '.' },
        }),
      });
      const d = (await r.json()) as {
        output?: ExecResult;
        pendingApproval?: { id: string; description: string };
      };
      if (d.pendingApproval) {
        setLastExecOutput({
          status: 'awaiting_approval',
          message: `Waiting for your permission: ${d.pendingApproval.description}`,
        });
        toast.warning('Command queued — approve it below to execute');
      } else if (d.output) {
        setLastExecOutput(d.output);
        if (d.output.error) toast.error(d.output.error);
        else if (d.output.ok) toast.success(`Command completed in ${d.output.durationMs ?? 0}ms`);
      }
      void loadOverview(currentDir);
    } finally {
      setExecBusy(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <Shield size={22} style={{ color: 'var(--color-accent)' }} />
            <h2 className="font-display text-2xl font-bold">Skydive Instance Access</h2>
          </div>
          <p className="text-sm mt-1" style={{ color: 'var(--color-text-secondary)' }}>
            Full workspace file, process, and command control — gated by your live permission policy.
          </p>
          {workspaceRoot && (
            <div className="text-xs hud-mono mt-1.5" style={{ color: 'var(--color-text-tertiary)' }}>
              Scope: {workspaceRoot} · Secrets &amp; .edith-data protected
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => void loadOverview(currentDir)}
          className="flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-medium cursor-pointer hover:opacity-85"
          style={{
            background: 'var(--color-bg-secondary)',
            borderColor: 'var(--color-border)',
          }}
        >
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
          Refresh
        </button>
      </div>

      {/* Permission Policy Control Matrix */}
      <section className="hud-panel p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Lock size={16} style={{ color: 'var(--color-accent)' }} />
            <h3 className="font-display font-semibold text-base">Permission Policy</h3>
          </div>
          <span className="text-xs hud-mono" style={{ color: pending.length > 0 ? '#ff6b6b' : 'var(--color-success)' }}>
            {pending.length > 0 ? `${pending.length} ACTION${pending.length > 1 ? 'S' : ''} AWAITING APPROVAL` : 'ALL GATES CLEAR'}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {MODE_OPTIONS.map((opt) => {
            const active = policy?.mode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={updatingPolicy}
                aria-pressed={active}
                onClick={() => void updatePolicy({ mode: opt.id }, `Mode set to ${opt.label}`)}
                className="p-3.5 rounded-xl border text-left transition-colors cursor-pointer disabled:opacity-50"
                style={{
                  background: active ? 'var(--color-accent-subtle)' : 'var(--color-bg-secondary)',
                  borderColor: active ? 'var(--color-accent)' : 'var(--color-border)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold">{opt.label}</span>
                  {active && <ShieldCheck size={15} style={{ color: 'var(--color-accent)' }} />}
                </div>
                <p className="text-xs mt-1 leading-relaxed" style={{ color: 'var(--color-text-secondary)' }}>
                  {opt.desc}
                </p>
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
          {[
            { key: 'allowFilesystemRead', label: 'Filesystem Read', value: policy?.allowFilesystemRead ?? true },
            { key: 'allowFilesystemWrite', label: 'Filesystem Write', value: policy?.allowFilesystemWrite ?? true },
            { key: 'allowShellExec', label: 'Command Exec', value: policy?.allowShellExec ?? true },
            { key: 'allowProcessInspect', label: 'Process Inspect', value: policy?.allowProcessInspect ?? true },
          ].map((cap) => (
            <label
              key={cap.key}
              className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl border text-xs cursor-pointer"
              style={{
                background: 'var(--color-bg-secondary)',
                borderColor: 'var(--color-border)',
              }}
            >
              <span className="font-medium">{cap.label}</span>
              <input
                type="checkbox"
                checked={cap.value}
                disabled={updatingPolicy}
                onChange={(e) =>
                  void updatePolicy(
                    { [cap.key]: e.target.checked },
                    `${cap.label} ${e.target.checked ? 'enabled' : 'disabled'}`,
                  )
                }
                className="accent-[var(--color-accent)] w-4 h-4 cursor-pointer"
              />
            </label>
          ))}
        </div>

        {policy && policy.sessionGrants.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t" style={{ borderColor: 'var(--color-border)' }}>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="hud-label">Session Grants:</span>
              {policy.sessionGrants.map((grant) => (
                <button
                  key={grant}
                  type="button"
                  onClick={() => void updatePolicy({ revokeGrant: grant }, `Revoked ${grant}`)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border hud-mono cursor-pointer hover:opacity-80"
                  style={{
                    background: 'rgba(56, 189, 248, 0.1)',
                    borderColor: 'rgba(56, 189, 248, 0.35)',
                    color: '#38bdf8',
                  }}
                  title="Click to revoke this session grant"
                >
                  <span>{grant}</span>
                  <XCircle size={12} />
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void updatePolicy({ revokeSessionGrants: true }, 'All session grants revoked')}
              className="text-xs font-medium cursor-pointer underline underline-offset-4"
              style={{ color: '#ff6b6b' }}
            >
              Revoke All
            </button>
          </div>
        )}
      </section>

      {/* Pending Approval Queue */}
      {pending.length > 0 && (
        <section
          className="hud-panel p-5 space-y-3"
          style={{ borderColor: 'rgba(255, 107, 107, 0.45)' }}
          aria-label="Pending permission requests"
        >
          <div className="flex items-center gap-2">
            <ShieldAlert size={17} style={{ color: '#ff6b6b' }} />
            <h3 className="font-display font-semibold text-base">
              Pending Operator Approvals ({pending.length})
            </h3>
          </div>
          <div className="space-y-3">
            {pending.map((item) => {
              const tierStyle = TIER_COLORS[item.tier] ?? TIER_COLORS.medium;
              const canSession =
                Boolean(item.scopeKey) &&
                item.action_type !== 'instance_delete_file' &&
                item.action_type !== 'delete_all_memories';
              return (
                <div
                  key={item.id}
                  className="p-3.5 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  style={{ background: 'var(--color-bg-secondary)', borderColor: 'var(--color-border)' }}
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs hud-mono font-semibold" style={{ color: 'var(--color-accent)' }}>
                        {item.action_type}
                      </span>
                      <span
                        className="text-[11px] font-semibold px-1.5 py-0.5 rounded uppercase"
                        style={{ background: tierStyle.bg, color: tierStyle.color }}
                      >
                        {item.tier}
                      </span>
                    </div>
                    <p className="text-sm font-medium break-words">{item.description}</p>
                    {item.scopeKey && (
                      <div className="text-[11px] hud-mono" style={{ color: 'var(--color-text-tertiary)' }}>
                        Scope key: {item.scopeKey}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void resolveApproval(item, 'approve', false)}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
                      style={{
                        background: 'rgba(22, 163, 74, 0.16)',
                        color: '#3ddc97',
                        border: '1px solid rgba(61, 220, 151, 0.35)',
                      }}
                    >
                      <CheckCircle size={13} /> Approve Once
                    </button>
                    {canSession && (
                      <button
                        type="button"
                        onClick={() => void resolveApproval(item, 'approve', true)}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
                        style={{
                          background: 'rgba(56, 189, 248, 0.14)',
                          color: '#38bdf8',
                          border: '1px solid rgba(56, 189, 248, 0.35)',
                        }}
                      >
                        <ShieldCheck size={13} /> Allow Session
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void resolveApproval(item, 'deny', false)}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
                      style={{
                        background: 'rgba(220, 38, 38, 0.14)',
                        color: '#ff6b6b',
                        border: '1px solid rgba(255, 107, 107, 0.32)',
                      }}
                    >
                      <XCircle size={13} /> Deny
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Main Explorer Tabs */}
      <div className="flex flex-wrap gap-2 border-b pb-3" style={{ borderColor: 'var(--color-border)' }} role="tablist" aria-label="Instance explorer sections">
        {[
          { id: 'files' as const, label: 'Files', icon: Folder },
          { id: 'command' as const, label: 'Command Runner', icon: Terminal },
          { id: 'processes' as const, label: 'Processes & Runtime', icon: Cpu },
          { id: 'history' as const, label: `Permission History (${history.length})`, icon: History },
        ].map((t) => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(t.id)}
              className="flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold border cursor-pointer transition-colors"
              style={{
                background: active ? 'var(--color-accent-subtle)' : 'var(--color-bg-secondary)',
                borderColor: active ? 'var(--color-accent)' : 'var(--color-border)',
                color: active ? 'var(--color-accent)' : 'var(--color-text-secondary)',
              }}
            >
              <t.icon size={14} />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* FILES TAB */}
      {tab === 'files' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <section className="hud-panel p-4 lg:col-span-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                {currentDir !== '.' && (
                  <button
                    type="button"
                    onClick={() => setCurrentDir(parentPath(currentDir))}
                    className="p-1.5 rounded-lg border cursor-pointer"
                    style={{ borderColor: 'var(--color-border)' }}
                    aria-label="Go to parent directory"
                  >
                    <ArrowLeft size={13} />
                  </button>
                )}
                <span className="text-xs hud-mono truncate font-semibold">/{currentDir === '.' ? '' : currentDir}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowWriteForm((v) => !v);
                  if (!fileDraftPath) setFileDraftPath(currentDir === '.' ? 'notes.txt' : `${currentDir}/notes.txt`);
                }}
                className="flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer"
                style={{ borderColor: 'var(--color-border)', color: 'var(--color-accent)' }}
              >
                <FilePlus2 size={13} /> Write File
              </button>
            </div>

            {dirError && (
              <div className="text-xs p-3 rounded-lg" style={{ background: 'rgba(255, 107, 107, 0.12)', color: '#ff6b6b' }}>
                {dirError}
              </div>
            )}

            <ul className="space-y-1 max-h-[420px] overflow-y-auto">
              {entries.map((entry) => (
                <li key={entry.path} className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={entry.restricted}
                    onClick={() => {
                      if (entry.restricted) return;
                      if (entry.kind === 'dir') {
                        setCurrentDir(entry.path);
                      } else {
                        void openFile(entry.path);
                      }
                    }}
                    className="flex-1 flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left text-xs cursor-pointer hover:bg-black/5 dark:hover:bg-white/5 disabled:opacity-55 disabled:cursor-not-allowed"
                    style={{
                      background: selectedFile === entry.path ? 'var(--color-accent-subtle)' : 'transparent',
                    }}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      {entry.kind === 'dir' ? (
                        <Folder size={14} style={{ color: 'var(--color-accent)' }} />
                      ) : (
                        <FileCode2 size={14} style={{ color: entry.restricted ? '#ff6b6b' : 'var(--color-text-secondary)' }} />
                      )}
                      <span className="truncate font-medium">{entry.name}</span>
                    </span>
                    <span className="hud-mono text-[11px] shrink-0" style={{ color: 'var(--color-text-tertiary)' }}>
                      {entry.restricted ? 'locked' : entry.kind === 'dir' ? 'dir' : formatBytes(entry.size)}
                    </span>
                  </button>
                  {entry.kind === 'file' && !entry.restricted && (
                    <button
                      type="button"
                      onClick={() => void queueDeleteFile(entry.path)}
                      className="p-1.5 rounded-lg opacity-65 hover:opacity-100 cursor-pointer"
                      style={{ color: '#ff6b6b' }}
                      aria-label={`Request delete ${entry.path}`}
                      title={`Queue delete approval for ${entry.path}`}
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                </li>
              ))}
              {entries.length === 0 && !dirError && (
                <li className="text-xs py-6 text-center" style={{ color: 'var(--color-text-tertiary)' }}>
                  Empty directory
                </li>
              )}
            </ul>
          </section>

          <section className="hud-panel p-4 lg:col-span-7 space-y-3">
            {showWriteForm ? (
              <form onSubmit={queueWriteFile} className="space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="font-display font-semibold text-sm">Create or Edit Workspace File (Approval-Gated)</h4>
                  <button
                    type="button"
                    onClick={() => setShowWriteForm(false)}
                    className="text-xs cursor-pointer"
                    style={{ color: 'var(--color-text-secondary)' }}
                  >
                    Cancel
                  </button>
                </div>
                <input
                  type="text"
                  value={fileDraftPath}
                  onChange={(e) => setFileDraftPath(e.target.value)}
                  placeholder="Relative file path (e.g. notes/plan.md)"
                  className="w-full px-3 py-2 rounded-xl border text-xs hud-mono"
                  style={{ background: 'var(--color-bg-secondary)', borderColor: 'var(--color-border)' }}
                />
                <textarea
                  value={fileDraftContent}
                  onChange={(e) => setFileDraftContent(e.target.value)}
                  rows={12}
                  placeholder="File content..."
                  className="w-full px-3 py-2 rounded-xl border text-xs hud-mono resize-y"
                  style={{ background: 'var(--color-bg-secondary)', borderColor: 'var(--color-border)' }}
                />
                <button
                  type="submit"
                  disabled={fileBusy || !fileDraftPath.trim()}
                  className="px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-50"
                  style={{ background: 'var(--color-accent)', color: 'var(--color-text-inverse)' }}
                >
                  Request Write Permission
                </button>
              </form>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs hud-mono font-semibold truncate">
                    {selectedFile ? selectedFile : 'Select a file to inspect'}
                  </span>
                  {selectedFile && (
                    <button
                      type="button"
                      onClick={() => setShowWriteForm(true)}
                      className="text-xs font-medium cursor-pointer"
                      style={{ color: 'var(--color-accent)' }}
                    >
                      Edit copy
                    </button>
                  )}
                </div>
                <pre
                  className="text-xs hud-mono rounded-xl p-3.5 overflow-auto max-h-[400px] min-h-[260px] whitespace-pre-wrap break-words"
                  style={{
                    background: 'var(--color-bg-secondary)',
                    color: 'var(--color-text-secondary)',
                    border: '1px solid var(--color-border)',
                  }}
                >
                  {fileBusy
                    ? 'Reading file...'
                    : fileContent || 'Click any unlocked file on the left to inspect its redacted contents safely.'}
                </pre>
              </>
            )}
          </section>
        </div>
      )}

      {/* COMMAND RUNNER TAB */}
      {tab === 'command' && (
        <section className="hud-panel p-5 space-y-4">
          <div className="space-y-1">
            <h3 className="font-display font-semibold text-base">Direct Instance Command Runner</h3>
            <p className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
              Commands execute directly with <span className="hud-mono">shell: false</span>, stripped secret environment variables, and automatic approval gating.
            </p>
          </div>

          <form onSubmit={(e) => void queueCommand(e)} className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <div className="md:col-span-7">
              <label className="sr-only" htmlFor="skydive-cmd">Command</label>
              <input
                id="skydive-cmd"
                type="text"
                value={commandInput}
                onChange={(e) => setCommandInput(e.target.value)}
                placeholder="e.g. git status, node -v, ls -la src"
                className="w-full px-3.5 py-2.5 rounded-xl border text-xs hud-mono"
                style={{ background: 'var(--color-bg-secondary)', borderColor: 'var(--color-border)' }}
              />
            </div>
            <div className="md:col-span-3">
              <label className="sr-only" htmlFor="skydive-cwd">Working directory</label>
              <input
                id="skydive-cwd"
                type="text"
                value={commandCwd}
                onChange={(e) => setCommandCwd(e.target.value)}
                placeholder="cwd (default .)"
                className="w-full px-3.5 py-2.5 rounded-xl border text-xs hud-mono"
                style={{ background: 'var(--color-bg-secondary)', borderColor: 'var(--color-border)' }}
              />
            </div>
            <button
              type="submit"
              disabled={execBusy || !commandInput.trim()}
              className="md:col-span-2 flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-50"
              style={{ background: 'var(--color-accent)', color: 'var(--color-text-inverse)' }}
            >
              <Play size={13} /> Run
            </button>
          </form>

          <div className="flex flex-wrap gap-2">
            {['node -v', 'ls -la', 'git status', 'pwd', 'uname -a'].map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => void queueCommand({ preventDefault() {} } as React.FormEvent, preset)}
                className="px-2.5 py-1 rounded-lg border text-xs hud-mono cursor-pointer hover:opacity-85"
                style={{
                  background: 'var(--color-bg-secondary)',
                  borderColor: 'var(--color-border)',
                  color: 'var(--color-text-secondary)',
                }}
              >
                {preset}
              </button>
            ))}
          </div>

          {lastExecOutput && (
            <div
              className="p-4 rounded-xl border space-y-2"
              style={{ background: 'var(--color-bg-secondary)', borderColor: 'var(--color-border)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs hud-mono">
                <span>
                  {lastExecOutput.status === 'awaiting_approval'
                    ? 'AWAITING PERMISSION'
                    : lastExecOutput.error
                      ? 'BLOCKED / ERROR'
                      : `EXIT ${lastExecOutput.exitCode ?? 0} · ${lastExecOutput.durationMs ?? 0}ms`}
                </span>
                {lastExecOutput.program && (
                  <span style={{ color: 'var(--color-text-tertiary)' }}>
                    {lastExecOutput.program} {(lastExecOutput.args || []).join(' ')}
                  </span>
                )}
              </div>
              <pre className="text-xs hud-mono whitespace-pre-wrap break-words max-h-72 overflow-auto">
                {lastExecOutput.message || lastExecOutput.error || lastExecOutput.stdout || '(no output)'}
              </pre>
              {lastExecOutput.stderr && (
                <pre className="text-xs hud-mono whitespace-pre-wrap break-words" style={{ color: '#ff6b6b' }}>
                  {lastExecOutput.stderr}
                </pre>
              )}
            </div>
          )}
        </section>
      )}

      {/* PROCESSES TAB */}
      {tab === 'processes' && (
        <section className="hud-panel p-5 space-y-4">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
            <div className="p-3 rounded-xl border" style={{ background: 'var(--color-bg-secondary)', borderColor: 'var(--color-border)' }}>
              <div style={{ color: 'var(--color-text-tertiary)' }}>Platform</div>
              <div className="hud-mono font-semibold mt-1 truncate">{procSummary?.platform || 'n/a'}</div>
            </div>
            <div className="p-3 rounded-xl border" style={{ background: 'var(--color-bg-secondary)', borderColor: 'var(--color-border)' }}>
              <div style={{ color: 'var(--color-text-tertiary)' }}>Node Runtime</div>
              <div className="hud-mono font-semibold mt-1">{procSummary?.nodeVersion || 'n/a'} · PID {procSummary?.pid ?? '-'}</div>
            </div>
            <div className="p-3 rounded-xl border" style={{ background: 'var(--color-bg-secondary)', borderColor: 'var(--color-border)' }}>
              <div style={{ color: 'var(--color-text-tertiary)' }}>Load Average</div>
              <div className="hud-mono font-semibold mt-1">{procSummary?.loadAvg?.join(' / ') || 'n/a'}</div>
            </div>
            <div className="p-3 rounded-xl border" style={{ background: 'var(--color-bg-secondary)', borderColor: 'var(--color-border)' }}>
              <div style={{ color: 'var(--color-text-tertiary)' }}>Server RSS</div>
              <div className="hud-mono font-semibold mt-1">{procSummary?.memoryMb ?? 0} MB</div>
            </div>
          </div>

          {procSummary?.note && (
            <p className="text-xs" style={{ color: 'var(--color-warning)' }}>{procSummary.note}</p>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr style={{ borderBottom: '1px solid var(--color-border)', color: 'var(--color-text-tertiary)' }}>
                  <th className="py-2 pr-4 hud-mono">PID</th>
                  <th className="py-2 pr-4 hud-mono">CPU%</th>
                  <th className="py-2 pr-4 hud-mono">MEM%</th>
                  <th className="py-2 hud-mono">PROCESS</th>
                </tr>
              </thead>
              <tbody>
                {(procSummary?.processes ?? []).map((p, idx) => (
                  <tr key={`${p.pid}-${idx}`} style={{ borderBottom: '1px solid var(--color-border)' }}>
                    <td className="py-2 pr-4 hud-mono">{p.pid}</td>
                    <td className="py-2 pr-4 hud-mono">{p.cpu}</td>
                    <td className="py-2 pr-4 hud-mono">{p.mem}</td>
                    <td className="py-2 hud-mono break-all">{p.command}</td>
                  </tr>
                ))}
                {(procSummary?.processes ?? []).length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-6 text-center" style={{ color: 'var(--color-text-tertiary)' }}>
                      No process telemetry returned.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* PERMISSION HISTORY TAB */}
      {tab === 'history' && (
        <section className="hud-panel p-5 space-y-3">
          {history.length === 0 ? (
            <p className="text-sm py-8 text-center" style={{ color: 'var(--color-text-tertiary)' }}>
              No resolved permission decisions yet.
            </p>
          ) : (
            history.map((item) => (
              <div
                key={item.id}
                className="p-3.5 rounded-xl border space-y-2"
                style={{ background: 'var(--color-bg-secondary)', borderColor: 'var(--color-border)' }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="hud-mono font-semibold" style={{ color: 'var(--color-accent)' }}>
                    {item.action_type}
                  </span>
                  <span
                    className="font-semibold uppercase"
                    style={{ color: item.status === 'approved' ? '#3ddc97' : '#ff6b6b' }}
                  >
                    {item.status}
                  </span>
                </div>
                <p className="text-sm">{item.description}</p>
                {item.result && (
                  <pre
                    className="text-[11px] hud-mono rounded-lg p-2.5 overflow-x-auto max-h-40"
                    style={{ background: 'var(--color-bg)', color: 'var(--color-text-secondary)' }}
                  >
                    {prettyJson(item.result)}
                  </pre>
                )}
              </div>
            ))
          )}
        </section>
      )}
    </div>
  );
}
