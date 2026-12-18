import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import {
  Blocks,
  Calculator,
  Calendar,
  CloudSun,
  Coins,
  ExternalLink,
  FolderKanban,
  Globe,
  Hash,
  Mail,
  Play,
  Plus,
  Search,
  Shield,
  Terminal,
  Trash2,
  Webhook,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { isSafePublicUrl, type AppActionKind, type AppCategory, type InstalledApp } from '../lib/appsCatalog';

const CATEGORIES: Array<{ id: 'all' | AppCategory; label: string }> = [
  { id: 'all', label: 'All Apps' },
  { id: 'intel', label: 'Intel & Web' },
  { id: 'productivity', label: 'Productivity' },
  { id: 'comms', label: 'Comms' },
  { id: 'developer', label: 'Developer' },
  { id: 'tactical', label: 'Security' },
  { id: 'custom', label: 'Custom & Launchers' },
];

const QUICK_TEMPLATES: Array<{
  name: string;
  category: AppCategory;
  kind: AppActionKind;
  endpointUrl: string;
  description: string;
  samplePrompt: string;
}> = [
  {
    name: 'Spotify Music Launcher',
    category: 'custom',
    kind: 'launcher',
    endpointUrl: 'https://open.spotify.com/search/{{query}}',
    description: 'Opens any song, artist, or playlist search directly in Spotify.',
    samplePrompt: 'AC DC Back in Black',
  },
  {
    name: 'Google Maps Navigator',
    category: 'custom',
    kind: 'launcher',
    endpointUrl: 'https://www.google.com/maps/search/?api=1&query={{query}}',
    description: 'Launches live route and location lookup in Google Maps.',
    samplePrompt: 'Queens New York',
  },
  {
    name: 'Discord Ops Webhook',
    category: 'comms',
    kind: 'webhook',
    endpointUrl: 'https://discord.com/api/webhooks/YOUR_ID/YOUR_TOKEN',
    description: 'Posts instant alerts and tactical summaries to your Discord channel.',
    samplePrompt: 'Deployment status green',
  },
  {
    name: 'HTTPBin Test Webhook',
    category: 'developer',
    kind: 'webhook',
    endpointUrl: 'https://httpbin.org/post',
    description: 'Live echo webhook endpoint for verifying E.D.I.T.H. outbound POST payloads.',
    samplePrompt: 'Test tactical ping from E.D.I.T.H.',
  },
];

function appIcon(app: InstalledApp) {
  if (app.id === 'app-weather') return CloudSun;
  if (app.id === 'app-web-reader' || app.id === 'app-search') return Globe;
  if (app.id === 'app-github') return Terminal;
  if (app.id === 'app-markets') return Coins;
  if (app.id === 'app-mail') return Mail;
  if (app.id === 'app-calendar') return Calendar;
  if (app.id === 'app-memory') return FolderKanban;
  if (app.id === 'app-calc') return Calculator;
  if (app.id === 'app-recon') return Shield;
  if (app.kind === 'webhook') return Webhook;
  return Blocks;
}

export function AppsPage() {
  const [apps, setApps] = useState<InstalledApp[]>([]);
  const [loading, setLoading] = useState(true);
  const [category, setCategory] = useState<'all' | AppCategory>('all');
  const [query, setQuery] = useState('');
  const [showAdd, setShowAdd] = useState(false);

  // Quick run state per app card
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [runningIds, setRunningIds] = useState<Record<string, boolean>>({});
  const [results, setResults] = useState<Record<string, Record<string, unknown>>>({});

  // Custom app form
  const [newName, setNewName] = useState('');
  const [newCategory, setNewCategory] = useState<AppCategory>('custom');
  const [newKind, setNewKind] = useState<AppActionKind>('launcher');
  const [newUrl, setNewUrl] = useState('');
  const [newMethod, setNewMethod] = useState<'POST' | 'GET'>('POST');
  const [newDesc, setNewDesc] = useState('');
  const [newSample, setNewSample] = useState('');
  const [newRequiresApproval, setNewRequiresApproval] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const loadApps = async () => {
    try {
      const r = await fetch('/api/edith/apps');
      if (r.ok) {
        const d = (await r.json()) as { apps: InstalledApp[] };
        setApps(d.apps ?? []);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadApps();
  }, []);

  const toggleApp = async (id: string) => {
    const r = await fetch(`/api/edith/apps/${id}/toggle`, { method: 'POST' });
    if (r.ok) {
      await loadApps();
    }
  };

  const runApp = async (app: InstalledApp) => {
    setRunningIds((s) => ({ ...s, [app.id]: true }));
    try {
      const inputVal = (inputs[app.id] ?? app.samplePrompt).trim();
      const r = await fetch(`/api/edith/apps/${app.id}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: inputVal }),
      });
      const d = (await r.json()) as { ok?: boolean; result?: Record<string, unknown>; error?: string };
      if (!r.ok) {
        toast.error(d.error || 'App execution failed');
        return;
      }
      if (d.result) {
        setResults((prev) => ({ ...prev, [app.id]: d.result! }));
      }
      toast.success(`${app.name} executed`);
      await loadApps();
    } finally {
      setRunningIds((s) => ({ ...s, [app.id]: false }));
    }
  };

  const deleteApp = async (app: InstalledApp) => {
    const r = await fetch(`/api/edith/apps/${app.id}`, { method: 'DELETE' });
    if (r.ok) {
      toast.success(`Removed ${app.name}`);
      await loadApps();
    }
  };

  const applyTemplate = (tpl: (typeof QUICK_TEMPLATES)[number]) => {
    setNewName(tpl.name);
    setNewCategory(tpl.category);
    setNewKind(tpl.kind);
    setNewUrl(tpl.endpointUrl);
    setNewDesc(tpl.description);
    setNewSample(tpl.samplePrompt);
  };

  const createCustomApp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newUrl.trim()) {
      toast.error('Please enter an app name and valid URL');
      return;
    }
    const urlCheck = isSafePublicUrl(newUrl.replace(/\{\{query\}\}/g, 'test'));
    if (!urlCheck.valid) {
      toast.error(urlCheck.reason || 'Invalid URL');
      return;
    }
    setSubmitting(true);
    try {
      const r = await fetch('/api/edith/apps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newName.trim(),
          category: newCategory,
          kind: newKind,
          endpointUrl: newUrl.trim(),
          httpMethod: newMethod,
          description: newDesc.trim() || `Custom ${newKind} integration for ${newName.trim()}.`,
          samplePrompt: newSample.trim() || newName.trim(),
          requiresApproval: newRequiresApproval,
        }),
      });
      const d = (await r.json()) as { app?: InstalledApp; error?: string };
      if (!r.ok) {
        toast.error(d.error || 'Could not install app');
        return;
      }
      setNewName('');
      setNewUrl('');
      setNewDesc('');
      setNewSample('');
      setShowAdd(false);
      toast.success(`${d.app?.name} added to E.D.I.T.H.`);
      await loadApps();
    } finally {
      setSubmitting(false);
    }
  };

  const filtered = apps.filter((a) => {
    if (category !== 'all' && a.category !== category) return false;
    if (!query.trim()) return true;
    const q = query.toLowerCase();
    return a.name.toLowerCase().includes(q) || a.description.toLowerCase().includes(q);
  });

  const armedCount = apps.filter((a) => a.enabled).length;

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight">E.D.I.T.H. Apps</h2>
          <p className="text-sm" style={{ color: 'var(--color-text-secondary)' }}>
            Arm {armedCount} of {apps.length} real-world capabilities or add your own custom apps and webhooks for E.D.I.T.H. to run on command.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Link
            to="/slack"
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold border cursor-pointer whitespace-nowrap"
            style={{ borderColor: 'var(--color-border)', color: 'var(--color-text)' }}
          >
            <Hash size={14} style={{ color: 'var(--color-accent)' }} />
            <span>Slack Bot</span>
          </Link>
          <button
            type="button"
            onClick={() => setShowAdd((s) => !s)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
            style={{
              background: 'var(--color-accent)',
              color: 'var(--color-text-inverse)',
            }}
          >
            {showAdd ? <X size={15} /> : <Plus size={15} />}
            <span>{showAdd ? 'Close' : 'Add Custom App'}</span>
          </button>
        </div>
      </div>

      {/* Add Custom App Panel */}
      {showAdd && (
        <form onSubmit={(e) => void createCustomApp(e)} className="hud-panel p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-display font-semibold text-base">Install Custom App or Webhook</h3>
              <p className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                Pick a starter template or connect any public HTTP webhook or web app launcher.
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.name}
                  type="button"
                  onClick={() => applyTemplate(tpl)}
                  className="px-2.5 py-1 rounded-lg text-xs border cursor-pointer hover:border-cyan-400/60 whitespace-nowrap"
                  style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}
                >
                  + {tpl.name}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-sm">
            <label className="space-y-1">
              <span className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                App Name
              </span>
              <input
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="e.g. Discord Ops Alert"
                className="w-full px-3 py-2 rounded-xl border text-sm bg-transparent outline-none"
                style={{ borderColor: 'var(--color-border)' }}
              />
            </label>

            <label className="space-y-1">
              <span className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                Action Mode
              </span>
              <select
                value={newKind}
                onChange={(e) => setNewKind(e.target.value as AppActionKind)}
                className="w-full px-3 py-2 rounded-xl border text-sm"
                style={{ background: 'var(--color-bg-secondary)', borderColor: 'var(--color-border)' }}
              >
                <option value="launcher">Web App Launcher (Opens URL)</option>
                <option value="webhook">HTTP Webhook / API Action</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                Category
              </span>
              <select
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value as AppCategory)}
                className="w-full px-3 py-2 rounded-xl border text-sm"
                style={{ background: 'var(--color-bg-secondary)', borderColor: 'var(--color-border)' }}
              >
                <option value="custom">Custom &amp; Launchers</option>
                <option value="comms">Comms</option>
                <option value="productivity">Productivity</option>
                <option value="developer">Developer</option>
                <option value="intel">Intel &amp; Web</option>
              </select>
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-sm">
            <label className="md:col-span-2 space-y-1">
              <span className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                {newKind === 'launcher' ? 'Launch URL (use {{query}} for dynamic input)' : 'Webhook Endpoint URL (https://...)'}
              </span>
              <input
                type="url"
                required
                value={newUrl}
                onChange={(e) => setNewUrl(e.target.value)}
                placeholder={
                  newKind === 'launcher'
                    ? 'https://open.spotify.com/search/{{query}}'
                    : 'https://httpbin.org/post'
                }
                className="w-full px-3 py-2 rounded-xl border text-xs hud-mono bg-transparent outline-none"
                style={{ borderColor: 'var(--color-border)' }}
              />
            </label>

            {newKind === 'webhook' ? (
              <label className="space-y-1">
                <span className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                  HTTP Method
                </span>
                <select
                  value={newMethod}
                  onChange={(e) => setNewMethod(e.target.value as 'POST' | 'GET')}
                  className="w-full px-3 py-2 rounded-xl border text-sm"
                  style={{ background: 'var(--color-bg-secondary)', borderColor: 'var(--color-border)' }}
                >
                  <option value="POST">POST JSON</option>
                  <option value="GET">GET Query</option>
                </select>
              </label>
            ) : (
              <label className="space-y-1">
                <span className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                  Default Query Example
                </span>
                <input
                  type="text"
                  value={newSample}
                  onChange={(e) => setNewSample(e.target.value)}
                  placeholder="e.g. Back in Black"
                  className="w-full px-3 py-2 rounded-xl border text-sm bg-transparent outline-none"
                  style={{ borderColor: 'var(--color-border)' }}
                />
              </label>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-center">
            <input
              type="text"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder="What should E.D.I.T.H. use this app for?"
              className="w-full px-3 py-2 rounded-xl border text-sm bg-transparent outline-none"
              style={{ borderColor: 'var(--color-border)' }}
            />
            <label className="flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--color-text-secondary)' }}>
              <input
                type="checkbox"
                checked={newRequiresApproval}
                onChange={(e) => setNewRequiresApproval(e.target.checked)}
                className="w-4 h-4 accent-cyan-400"
              />
              <span>Require Approval Bell confirmation before E.D.I.T.H. runs this app</span>
            </label>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="px-4 py-2 rounded-xl text-xs border cursor-pointer"
              style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-50"
              style={{ background: 'var(--color-accent)', color: 'var(--color-text-inverse)' }}
            >
              {submitting ? 'Installing…' : 'Install App'}
            </button>
          </div>
        </form>
      )}

      {/* Search & Category Filter Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 rounded-xl border" style={{ background: 'var(--color-bg-secondary)', borderColor: 'var(--color-border)' }}>
          {CATEGORIES.map((cat) => {
            const active = category === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setCategory(cat.id)}
                className="px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
                style={{
                  background: active ? 'var(--color-surface)' : 'transparent',
                  color: active ? 'var(--color-text)' : 'var(--color-text-secondary)',
                }}
              >
                {cat.label}
              </button>
            );
          })}
        </div>

        <div
          className="flex items-center gap-2 px-3 py-2 rounded-xl border w-full sm:w-64"
          style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}
        >
          <Search size={14} style={{ color: 'var(--color-text-tertiary)' }} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search apps & actions…"
            className="w-full bg-transparent outline-none text-xs"
          />
        </div>
      </div>

      {/* Apps Grid */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="hud-panel p-5 h-44 animate-pulse" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="hud-panel p-10 text-center space-y-3">
          <p className="text-sm" style={{ color: 'var(--color-text-secondary)' }}>
            No apps matched your current filter.
          </p>
          <button
            type="button"
            onClick={() => {
              setCategory('all');
              setQuery('');
            }}
            className="px-4 py-2 rounded-xl text-xs font-semibold border cursor-pointer"
            style={{ borderColor: 'var(--color-border)' }}
          >
            Reset Filter
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filtered.map((app) => {
            const Icon = appIcon(app);
            const busy = !!runningIds[app.id];
            const res = results[app.id];
            const launchUrl = typeof res?.launchUrl === 'string' ? res.launchUrl : null;

            return (
              <div key={app.id} className="hud-panel p-5 flex flex-col justify-between gap-4">
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <Icon size={18} style={{ color: app.enabled ? 'var(--color-accent)' : 'var(--color-text-tertiary)' }} className="shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <div className="text-[11px] hud-mono" style={{ color: 'var(--color-text-tertiary)' }}>
                          {app.category} · {app.kind} · {app.usageCount} runs
                        </div>
                        <h3 className="font-display font-semibold text-sm leading-snug">{app.name}</h3>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void toggleApp(app.id)}
                        className="px-2.5 py-1 rounded-lg text-xs font-medium border cursor-pointer whitespace-nowrap"
                        style={{
                          borderColor: app.enabled ? 'var(--color-accent)' : 'var(--color-border)',
                          color: app.enabled ? 'var(--color-accent)' : 'var(--color-text-tertiary)',
                        }}
                      >
                        {app.enabled ? 'Armed' : 'Paused'}
                      </button>
                      {app.kind !== 'builtin' && (
                        <button
                          type="button"
                          onClick={() => void deleteApp(app)}
                          className="p-1.5 rounded-lg border hover:text-red-400 cursor-pointer"
                          style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-tertiary)' }}
                          aria-label={`Delete ${app.name}`}
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </div>

                  <p className="text-xs leading-relaxed" style={{ color: 'var(--color-text-secondary)' }}>
                    {app.description}
                  </p>
                </div>

                <div className="space-y-2.5 pt-2" style={{ borderTop: '1px solid var(--color-border)' }}>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={inputs[app.id] ?? app.samplePrompt}
                      onChange={(e) => setInputs((p) => ({ ...p, [app.id]: e.target.value }))}
                      placeholder={app.samplePrompt}
                      aria-label={`${app.name} input`}
                      className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg text-xs border bg-transparent outline-none"
                      style={{ borderColor: 'var(--color-border)' }}
                    />
                    <button
                      type="button"
                      disabled={busy || !app.enabled}
                      onClick={() => void runApp(app)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-40 whitespace-nowrap shrink-0"
                      style={{
                        background: 'var(--color-bg-secondary)',
                        border: '1px solid var(--color-border)',
                        color: 'var(--color-text)',
                      }}
                    >
                      <Play size={12} />
                      <span>{busy ? 'Running' : 'Run'}</span>
                    </button>
                  </div>

                  {res && (
                    <div
                      data-testid={`app-result-${app.id}`}
                      className="text-[11px] hud-mono p-2.5 rounded-lg overflow-hidden space-y-1.5"
                      style={{ background: 'var(--color-bg-secondary)', color: 'var(--color-text-secondary)' }}
                    >
                      <div className="line-clamp-3 break-words">
                        {JSON.stringify(res)}
                      </div>
                      {launchUrl && (
                        <a
                          href={launchUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-semibold underline"
                          style={{ color: 'var(--color-accent)' }}
                        >
                          <span>Open Target</span>
                          <ExternalLink size={11} />
                        </a>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
