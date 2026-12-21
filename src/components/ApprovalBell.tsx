import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router';
import { Bell, CheckCircle, XCircle, Clock, ChevronDown, ChevronUp, ShieldCheck, ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import { useAppStore } from '../lib/store';

export interface PendingApproval {
  id: string;
  action_type: string;
  tier: 'low' | 'medium' | 'high' | 'critical';
  description: string;
  payload: Record<string, unknown>;
  scopeKey?: string;
  created_at: number;
  result?: string;
}

const TIER_STYLES: Record<string, { bg: string; color: string; label: string }> = {
  low: { bg: 'rgba(61, 220, 151, 0.12)', color: '#3ddc97', label: 'Low' },
  medium: { bg: 'rgba(245, 165, 36, 0.14)', color: '#f5a524', label: 'Medium' },
  high: { bg: 'rgba(255, 107, 107, 0.15)', color: '#ff6b6b', label: 'High' },
  critical: { bg: 'rgba(220, 38, 38, 0.22)', color: '#ff4d5e', label: 'Critical' },
};

function timeAgo(unixSec: number): string {
  const s = Math.max(0, Math.floor(Date.now() / 1000 - unixSec));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3600)}h ago`;
}

export function ApprovalBell({
  inline = false,
  onResolved,
}: {
  inline?: boolean;
  onResolved?: (action: 'approved' | 'denied', item: PendingApproval, output?: unknown) => void;
}) {
  const navigate = useNavigate();
  const [approvals, setApprovals] = useState<PendingApproval[]>([]);
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [processing, setProcessing] = useState<Record<string, boolean>>({});
  const containerRef = useRef<HTMLDivElement>(null);
  const setPendingApprovalsCount = useAppStore((s) => s.setPendingApprovalsCount);

  const loadApprovals = useCallback(async () => {
    try {
      const r = await fetch('/api/edith/approvals');
      if (!r.ok) return;
      const d = (await r.json()) as { approvals: PendingApproval[] };
      const list = d.approvals ?? [];
      setApprovals(list);
      setPendingApprovalsCount(list.length);
    } catch {
      // ignore network blips during poll
    }
  }, [setPendingApprovalsCount]);

  useEffect(() => {
    void loadApprovals();
    const id = setInterval(() => void loadApprovals(), 3500);
    return () => clearInterval(id);
  }, [loadApprovals]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  const handleAction = async (
    item: PendingApproval,
    decision: 'approve' | 'deny',
    allowSession = false,
  ) => {
    setProcessing((p) => ({ ...p, [item.id]: true }));
    try {
      const r = await fetch(`/api/edith/approvals/${item.id}/${decision}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: decision === 'approve' ? JSON.stringify({ allowSession }) : undefined,
      });
      if (r.ok) {
        const data = (await r.json().catch(() => ({}))) as { output?: Record<string, unknown> };
        setApprovals((prev) => {
          const next = prev.filter((a) => a.id !== item.id);
          setPendingApprovalsCount(next.length);
          return next;
        });
        if (decision === 'approve') {
          const outErr = data.output && typeof data.output.error === 'string' ? data.output.error : '';
          if (outErr) {
            toast.error(`Executed with error: ${outErr}`);
          } else {
            toast.success(
              allowSession
                ? `Approved & granted for session: ${item.scopeKey || item.action_type}`
                : `Executed: ${item.description}`,
            );
          }
        } else {
          toast.info(`Denied: ${item.description}`);
        }
        onResolved?.(decision === 'approve' ? 'approved' : 'denied', item, data.output);
      }
    } finally {
      setProcessing((p) => ({ ...p, [item.id]: false }));
    }
  };

  const count = approvals.length;

  return (
    <div ref={containerRef} className={inline ? 'relative' : 'fixed top-3 right-3 z-40'}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="relative flex items-center justify-center w-10 h-10 rounded-xl border transition-colors cursor-pointer"
        aria-label={`Agent approvals (${count} pending)`}
        title="Approval Gate — review sensitive instance actions"
        style={{
          borderColor: count > 0 ? 'rgba(255, 107, 107, 0.5)' : 'var(--color-border)',
          background: count > 0 ? 'rgba(255, 107, 107, 0.14)' : 'var(--color-bg-secondary)',
          color: count > 0 ? '#ff6b6b' : 'var(--color-text-secondary)',
        }}
      >
        <Bell size={17} />
        {count > 0 && (
          <span
            className="absolute -top-1 -right-1 min-w-[18px] h-[18px] flex items-center justify-center rounded-full text-[10px] font-bold px-1"
            style={{ background: '#dc2626', color: '#ffffff' }}
          >
            {count > 99 ? '99+' : count}
          </span>
        )}
      </button>

      {open && (
        <div
          className="absolute right-0 top-full mt-2 w-[380px] max-w-[92vw] max-h-[500px] rounded-xl shadow-2xl overflow-hidden flex flex-col z-50"
          style={{
            background: 'var(--color-surface)',
            border: '1px solid var(--color-border)',
            color: 'var(--color-text)',
          }}
        >
          <div
            className="flex items-center justify-between px-4 py-3 shrink-0"
            style={{ borderBottom: '1px solid var(--color-border)' }}
          >
            <div className="flex items-center gap-2">
              <ShieldAlert size={14} style={{ color: 'var(--color-accent)' }} />
              <span className="text-sm font-semibold">Approval Gate</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs hud-mono" style={{ color: count > 0 ? '#ff6b6b' : 'var(--color-text-secondary)' }}>
                {count} pending
              </span>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  navigate('/instance');
                }}
                className="text-[11px] hud-mono px-2 py-0.5 rounded border cursor-pointer hover:opacity-85"
                style={{
                  borderColor: 'var(--color-border)',
                  color: 'var(--color-accent)',
                }}
              >
                Console
              </button>
            </div>
          </div>

          <div className="overflow-y-auto flex-1">
            {count === 0 ? (
              <div className="flex flex-col items-center justify-center py-9 gap-2 px-4 text-center">
                <CheckCircle size={24} style={{ color: 'var(--color-text-tertiary)', opacity: 0.5 }} />
                <span className="text-sm" style={{ color: 'var(--color-text-secondary)' }}>
                  No pending permissions
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    navigate('/instance');
                  }}
                  className="mt-1 text-xs font-medium cursor-pointer underline underline-offset-4"
                  style={{ color: 'var(--color-accent)' }}
                >
                  Open Skydive Instance Access
                </button>
              </div>
            ) : (
              approvals.map((action, idx) => {
                const tier = TIER_STYLES[action.tier] ?? TIER_STYLES.medium;
                const isExpanded = !!expanded[action.id];
                const isLoading = !!processing[action.id];
                const canAllowSession =
                  Boolean(action.scopeKey) &&
                  action.action_type !== 'instance_delete_file' &&
                  action.action_type !== 'delete_all_memories';
                return (
                  <div
                    key={action.id}
                    className="px-4 py-3"
                    style={{
                      borderBottom: idx < count - 1 ? '1px solid var(--color-border)' : 'none',
                    }}
                  >
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-xs hud-mono font-semibold" style={{ color: 'var(--color-accent)' }}>
                        {action.action_type}
                      </span>
                      <div className="flex items-center gap-2">
                        <span
                          className="text-[11px] font-semibold px-1.5 py-0.5 rounded"
                          style={{ background: tier.bg, color: tier.color }}
                        >
                          {tier.label}
                        </span>
                        <span className="text-[11px] flex items-center gap-1" style={{ color: 'var(--color-text-tertiary)' }}>
                          <Clock size={10} />
                          {timeAgo(action.created_at)}
                        </span>
                      </div>
                    </div>

                    <p className="text-sm mb-2 leading-snug break-words">{action.description}</p>

                    {typeof action.payload?.systemOneDecision === 'object' && action.payload.systemOneDecision !== null && (
                      <div
                        className="text-[11px] hud-mono px-2.5 py-1.5 rounded-lg mb-2"
                        style={{
                          background: 'rgba(245, 165, 36, 0.1)',
                          border: '1px solid rgba(245, 165, 36, 0.25)',
                          color: '#f5a524',
                        }}
                      >
                        SystemOne: {Math.round(Number((action.payload.systemOneDecision as { noProbability?: number }).noProbability ?? 0) * 100)}% risk — review recommended
                      </div>
                    )}

                    {Object.keys(action.payload ?? {}).length > 0 && (
                      <button
                        type="button"
                        className="flex items-center gap-1 text-xs mb-2 cursor-pointer"
                        style={{ color: 'var(--color-text-secondary)' }}
                        onClick={() => setExpanded((e) => ({ ...e, [action.id]: !e[action.id] }))}
                      >
                        {isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                        {isExpanded ? 'Hide payload' : 'Inspect payload'}
                      </button>
                    )}

                    {isExpanded && (
                      <pre
                        className="text-[11px] rounded-lg p-2.5 mb-2.5 overflow-x-auto max-h-40 hud-mono"
                        style={{
                          background: 'var(--color-bg-secondary)',
                          color: 'var(--color-text-secondary)',
                        }}
                      >
                        {JSON.stringify(action.payload, null, 2)}
                      </pre>
                    )}

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => void handleAction(action, 'approve', false)}
                        disabled={isLoading}
                        className="flex-1 min-w-[92px] flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-40"
                        style={{
                          background: 'rgba(22, 163, 74, 0.14)',
                          color: '#3ddc97',
                          border: '1px solid rgba(61, 220, 151, 0.28)',
                        }}
                      >
                        <CheckCircle size={13} /> Approve
                      </button>
                      {canAllowSession && (
                        <button
                          type="button"
                          onClick={() => void handleAction(action, 'approve', true)}
                          disabled={isLoading}
                          title={`Always allow ${action.scopeKey} for this session`}
                          className="flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-40"
                          style={{
                            background: 'rgba(56, 189, 248, 0.14)',
                            color: '#38bdf8',
                            border: '1px solid rgba(56, 189, 248, 0.3)',
                          }}
                        >
                          <ShieldCheck size={13} /> Session
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleAction(action, 'deny', false)}
                        disabled={isLoading}
                        className="flex-1 min-w-[78px] flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-40"
                        style={{
                          background: 'rgba(220, 38, 38, 0.14)',
                          color: '#ff6b6b',
                          border: '1px solid rgba(255, 107, 107, 0.28)',
                        }}
                      >
                        <XCircle size={13} /> Deny
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
