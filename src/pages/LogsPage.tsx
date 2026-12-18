import { useCallback, useEffect, useState } from 'react';
import { Download, RefreshCw, Search, ShieldCheck } from 'lucide-react';

interface ActionRow {
  id: string;
  ts: number;
  channel: string;
  tool: string;
  args: string;
  result: string;
}

interface BusEventRow {
  id: string;
  type: string;
  ts: number;
  source: string;
  payload: Record<string, unknown>;
}

const CHANNEL_FILTERS = ['all', 'hud', 'chat', 'slack', 'telegram', 'agent', 'workflow', 'knowledge', 'apps', 'security', 'safety'] as const;

export function LogsPage() {
  const [viewTab, setViewTab] = useState<'audit' | 'bus'>('audit');
  const [actions, setActions] = useState<ActionRow[]>([]);
  const [busEvents, setBusEvents] = useState<BusEventRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [channel, setChannel] = useState<(typeof CHANNEL_FILTERS)[number]>('all');
  const [query, setQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const [r, evRes] = await Promise.all([
        fetch('/api/edith/actions?limit=300'),
        fetch('/api/edith/events?limit=150'),
      ]);
      if (r.ok) {
        const d = (await r.json()) as { actions?: ActionRow[] };
        setActions(d.actions ?? []);
      }
      if (evRes.ok) {
        const evJson = (await evRes.json()) as { events?: BusEventRow[] };
        setBusEvents(evJson.events ?? []);
      }
    } catch {
      // ignore transient error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  useEffect(() => {
    if (viewTab !== 'bus' || typeof EventSource === 'undefined') return;
    const es = new EventSource('/api/edith/events/stream');
    es.onmessage = (msg) => {
      try {
        const parsed = JSON.parse(msg.data) as { snapshot?: BusEventRow[]; event?: BusEventRow };
        if (parsed.snapshot) {
          setBusEvents(parsed.snapshot);
        } else if (parsed.event) {
          setBusEvents((prev) => [parsed.event!, ...prev].slice(0, 200));
        }
      } catch {
        // ignore parse errors
      }
    };
    return () => es.close();
  }, [viewTab]);

  const q = query.trim().toLowerCase();
  const filtered = actions.filter((a) => {
    if (channel !== 'all' && a.channel !== channel) return false;
    if (!q) return true;
    return (
      a.tool.toLowerCase().includes(q) ||
      a.channel.toLowerCase().includes(q) ||
      a.args.toLowerCase().includes(q) ||
      a.result.toLowerCase().includes(q)
    );
  });

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(filtered, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `edith-logs-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight">Activity &amp; Safety Logs</h2>
          <p className="text-sm mt-0.5" style={{ color: 'var(--color-text-secondary)' }}>
            Auditable ledger of tool runs, Slack tasks, security posture checks, and redacted payloads.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadLogs()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-medium cursor-pointer"
            style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={exportJson}
            disabled={filtered.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-medium cursor-pointer disabled:opacity-40"
            style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}
          >
            <Download size={13} />
            <span>Export JSON</span>
          </button>
        </div>
      </div>

      {/* View Tabs */}
      <div className="flex items-center gap-2 border-b pb-3" style={{ borderColor: 'var(--color-border)' }}>
        <button
          type="button"
          onClick={() => setViewTab('audit')}
          className="px-3.5 py-2 rounded-xl text-xs font-semibold border cursor-pointer"
          style={{
            borderColor: viewTab === 'audit' ? 'var(--color-accent)' : 'var(--color-border)',
            background: viewTab === 'audit' ? 'var(--color-accent-subtle)' : 'var(--color-surface)',
            color: viewTab === 'audit' ? 'var(--color-accent)' : 'var(--color-text-secondary)',
          }}
        >
          Activity &amp; Safety Ledger ({actions.length})
        </button>
        <button
          type="button"
          onClick={() => setViewTab('bus')}
          className="px-3.5 py-2 rounded-xl text-xs font-semibold border cursor-pointer"
          style={{
            borderColor: viewTab === 'bus' ? 'var(--color-accent)' : 'var(--color-border)',
            background: viewTab === 'bus' ? 'var(--color-accent-subtle)' : 'var(--color-surface)',
            color: viewTab === 'bus' ? 'var(--color-accent)' : 'var(--color-text-secondary)',
          }}
        >
          Live EventBus Stream ({busEvents.length})
        </button>
      </div>

      {viewTab === 'bus' ? (
        <div className="hud-panel divide-y" style={{ borderColor: 'var(--color-border)' }}>
          {busEvents.length === 0 ? (
            <div className="p-8 text-center text-sm" style={{ color: 'var(--color-text-secondary)' }}>
              Listening for EventBus emissions…
            </div>
          ) : (
            busEvents.map((ev) => (
              <div key={ev.id} className="p-4 flex flex-wrap items-start justify-between gap-3 text-xs">
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="flex items-center gap-2 hud-mono">
                    <span className="font-semibold" style={{ color: 'var(--color-accent)' }}>
                      {ev.type}
                    </span>
                    <span style={{ color: 'var(--color-text-tertiary)' }}>[{ev.source}]</span>
                  </div>
                  <pre className="hud-mono whitespace-pre-wrap break-all text-[11px]" style={{ color: 'var(--color-text-secondary)' }}>
                    {JSON.stringify(ev.payload)}
                  </pre>
                </div>
                <span className="hud-mono shrink-0" style={{ color: 'var(--color-text-tertiary)' }}>
                  {new Date(ev.ts).toLocaleTimeString()}
                </span>
              </div>
            ))
          )}
        </div>
      ) : (
        <>
      {/* Filters & Search */}
      <div className="hud-panel p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {CHANNEL_FILTERS.map((ch) => (
            <button
              key={ch}
              type="button"
              onClick={() => setChannel(ch)}
              className="px-2.5 py-1.5 rounded-lg text-xs font-medium uppercase hud-mono border cursor-pointer"
              style={{
                borderColor: channel === ch ? 'var(--color-accent)' : 'var(--color-border)',
                background: channel === ch ? 'var(--color-accent-subtle)' : 'transparent',
                color: channel === ch ? 'var(--color-accent)' : 'var(--color-text-secondary)',
              }}
            >
              {ch}
            </button>
          ))}
        </div>

        <div
          className="flex items-center gap-2 px-3 py-1.5 rounded-xl border w-full sm:w-72"
          style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg)' }}
        >
          <Search size={14} style={{ color: 'var(--color-text-tertiary)' }} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by tool, channel, or result…"
            className="w-full bg-transparent outline-none text-xs"
          />
        </div>
      </div>

      {/* Privacy Notice */}
      <div className="flex items-center gap-2 text-xs px-1" style={{ color: 'var(--color-text-tertiary)' }}>
        <ShieldCheck size={14} style={{ color: 'var(--color-accent)' }} />
        <span>
          API keys, OTP codes, and payment card digits are automatically masked with [REDACTED_*] before storage. Showing{' '}
          {filtered.length} entries.
        </span>
      </div>

      {/* Logs List */}
      <div className="hud-panel divide-y" style={{ borderColor: 'var(--color-border)' }}>
        {filtered.length === 0 ? (
          <div className="p-8 text-center text-sm" style={{ color: 'var(--color-text-secondary)' }}>
            {loading ? 'Loading audit log entries…' : 'No matching log entries found.'}
          </div>
        ) : (
          filtered.map((row) => {
            const expanded = expandedId === row.id;
            const dateStr = new Date(row.ts * 1000).toLocaleString([], {
              month: 'short',
              day: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            });
            return (
              <div key={row.id} className="p-4 hover:bg-black/5 dark:hover:bg-white/[0.02] transition-colors">
                <button
                  type="button"
                  onClick={() => setExpandedId(expanded ? null : row.id)}
                  className="w-full text-left flex flex-wrap items-center justify-between gap-3 cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="text-xs hud-mono font-semibold" style={{ color: 'var(--color-accent)' }}>
                      {row.tool}
                    </span>
                    <span className="text-[11px] hud-mono uppercase" style={{ color: 'var(--color-text-tertiary)' }}>
                      [{row.channel}]
                    </span>
                    <span className="text-xs truncate max-w-xl" style={{ color: 'var(--color-text-secondary)' }}>
                      {row.result}
                    </span>
                  </div>
                  <span className="text-xs hud-mono shrink-0" style={{ color: 'var(--color-text-tertiary)' }}>
                    {dateStr}
                  </span>
                </button>

                {expanded && (
                  <div
                    className="mt-3 p-3 rounded-xl border space-y-2 text-xs"
                    style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg-secondary)' }}
                  >
                    <div>
                      <div className="hud-label mb-1">Arguments</div>
                      <pre className="hud-mono whitespace-pre-wrap break-all text-xs">{row.args || '{}'}</pre>
                    </div>
                    <div>
                      <div className="hud-label mb-1">Output</div>
                      <pre className="hud-mono whitespace-pre-wrap break-all text-xs">{row.result}</pre>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
        </>
      )}
    </div>
  );
}
