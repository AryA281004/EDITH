import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Database,
  FileText,
  GitBranch,
  Globe,
  Plus,
  RefreshCw,
  Rss,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';
import type { KnowledgeChunk, KnowledgeHit, KnowledgeSource } from '../lib/openUltronCore';

interface SourcesOverview {
  sources: KnowledgeSource[];
  stats: {
    sourceCount: number;
    chunkCount: number;
    totalTokens: number;
    syncedCount: number;
  };
  recentChunks: KnowledgeChunk[];
}

export function DataSourcesPage() {
  const [data, setData] = useState<SourcesOverview | null>(null);
  const [kind, setKind] = useState<KnowledgeSource['kind']>('note');
  const [name, setName] = useState('');
  const [locator, setLocator] = useState('');
  const [content, setContent] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);

  // Knowledge Store Search
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [hits, setHits] = useState<KnowledgeHit[] | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadSources = useCallback(async () => {
    try {
      const r = await fetch('/api/edith/sources');
      if (r.ok) setData((await r.json()) as SourcesOverview);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadSources();
  }, [loadSources]);

  const handleFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setKind('file');
    setName(file.name);
    setLocator(`file://${file.name}`);
    setContent(text.slice(0, 40000));
    toast.success(`Loaded "${file.name}" (${text.length} chars)`);
  };

  const handleAddSource = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    try {
      const r = await fetch('/api/edith/sources', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim() || locator.trim() || 'Operator Document',
          kind,
          locator: locator.trim(),
          content: content.trim(),
        }),
      });
      const d = (await r.json()) as { ok?: boolean; chunksAdded?: number; error?: string };
      if (!r.ok) {
        toast.error(d.error || 'Failed to ingest source');
        return;
      }
      toast.success(`Indexed ${d.chunksAdded ?? 1} chunks into Knowledge Store`);
      setName('');
      setLocator('');
      setContent('');
      await loadSources();
    } finally {
      setSubmitting(false);
    }
  };

  const handleSync = async (id: string) => {
    setSyncingId(id);
    try {
      const r = await fetch(`/api/edith/sources/${id}/sync`, { method: 'POST' });
      const d = (await r.json()) as { chunksAdded?: number; error?: string };
      if (!r.ok) {
        toast.error(d.error || 'Sync failed');
      } else {
        toast.success(`Synced (${d.chunksAdded ?? 0} chunks)`);
      }
      await loadSources();
    } finally {
      setSyncingId(null);
    }
  };

  const handleDelete = async (id: string, title: string) => {
    const r = await fetch(`/api/edith/sources/${id}`, { method: 'DELETE' });
    if (r.ok) {
      toast.success(`Removed "${title}"`);
      await loadSources();
    }
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim() || searching) return;
    setSearching(true);
    try {
      const r = await fetch('/api/edith/knowledge/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: query.trim(), topK: 6 }),
      });
      if (r.ok) {
        const d = (await r.json()) as { hits?: KnowledgeHit[] };
        setHits(d.hits ?? []);
      }
    } finally {
      setSearching(false);
    }
  };

  const kindMeta = [
    { id: 'note', label: 'Note / Text', icon: FileText },
    { id: 'file', label: 'File Upload', icon: Upload },
    { id: 'web_url', label: 'Webpage URL', icon: Globe },
    { id: 'github_repo', label: 'GitHub Repo', icon: GitBranch },
    { id: 'rss_feed', label: 'RSS Feed', icon: Rss },
  ] as const;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight">Data Sources &amp; Knowledge Store</h2>
          <p className="text-sm mt-0.5" style={{ color: 'var(--color-text-secondary)' }}>
            OpenUltron Connector Sync Engine &amp; Ingestion Pipeline — index notes, files, web pages, and repos for E.D.I.T.H. &amp; Agents.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadSources()}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-medium cursor-pointer"
          style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}
        >
          <RefreshCw size={13} />
          <span>Refresh Store</span>
        </button>
      </div>

      {/* Store Stats Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <StatTile label="Connected Sources" value={String(data?.stats.sourceCount ?? 0)} />
        <StatTile label="Indexed Chunks" value={String(data?.stats.chunkCount ?? 0)} />
        <StatTile label="Estimated Tokens" value={String(data?.stats.totalTokens ?? 0)} />
        <StatTile label="Synced Connectors" value={String(data?.stats.syncedCount ?? 0)} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Connector Ingestion Form */}
        <section className="lg:col-span-5 hud-panel p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-base font-bold">Connect &amp; Ingest Source</h3>
            <input
              ref={fileInputRef}
              type="file"
              accept=".txt,.md,.json,.csv,.log,.ts,.py,.rs"
              className="hidden"
              onChange={(e) => void handleFilePick(e)}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer"
              style={{ borderColor: 'var(--color-border)', color: 'var(--color-accent)' }}
            >
              <Upload size={12} />
              <span>Pick File</span>
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {kindMeta.map((k) => (
              <button
                key={k.id}
                type="button"
                onClick={() => setKind(k.id)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer"
                style={{
                  borderColor: kind === k.id ? 'var(--color-accent)' : 'var(--color-border)',
                  background: kind === k.id ? 'var(--color-accent-subtle)' : 'transparent',
                  color: kind === k.id ? 'var(--color-accent)' : 'var(--color-text-secondary)',
                }}
              >
                <k.icon size={12} />
                <span>{k.label}</span>
              </button>
            ))}
          </div>

          <form onSubmit={(e) => void handleAddSource(e)} className="space-y-3 text-sm">
            <label className="block space-y-1">
              <span className="text-xs font-medium" style={{ color: 'var(--color-text-secondary)' }}>
                Source Title
              </span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={kind === 'github_repo' ? 'e.g. OpenUltron Repo' : 'e.g. Q4 Engineering Spec'}
                className="w-full px-3 py-2 rounded-xl border bg-transparent outline-none"
                style={{ borderColor: 'var(--color-border)' }}
              />
            </label>

            {kind !== 'note' && (
              <label className="block space-y-1">
                <span className="text-xs font-medium" style={{ color: 'var(--color-text-secondary)' }}>
                  {kind === 'github_repo'
                    ? 'Repository (owner/repo)'
                    : kind === 'file'
                      ? 'Filename'
                      : 'Public HTTPS URL'}
                </span>
                <input
                  type="text"
                  value={locator}
                  onChange={(e) => setLocator(e.target.value)}
                  placeholder={
                    kind === 'github_repo'
                      ? 'codeWithNitish01/OpenUltron'
                      : kind === 'web_url'
                        ? 'https://example.com/docs'
                        : kind === 'rss_feed'
                          ? 'https://hnrss.org/frontpage'
                          : 'notes.md'
                  }
                  className="w-full px-3 py-2 rounded-xl border bg-transparent outline-none hud-mono text-xs"
                  style={{ borderColor: 'var(--color-border)' }}
                  required={kind !== 'file'}
                />
              </label>
            )}

            {(kind === 'note' || kind === 'file') && (
              <label className="block space-y-1">
                <span className="text-xs font-medium" style={{ color: 'var(--color-text-secondary)' }}>
                  Document Content
                </span>
                <textarea
                  rows={5}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder="Paste architecture notes, runbooks, or upload a local file above…"
                  className="w-full px-3 py-2 rounded-xl border bg-transparent outline-none text-xs"
                  style={{ borderColor: 'var(--color-border)' }}
                  required
                />
              </label>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-45"
              style={{ background: 'var(--color-accent)', color: 'var(--color-text-inverse)' }}
            >
              <Plus size={14} />
              <span>{submitting ? 'Chunking & Indexing…' : 'Sync & Index into Knowledge Store'}</span>
            </button>
          </form>
        </section>

        {/* Knowledge Retrieval Search + Connected Sources */}
        <section className="lg:col-span-7 space-y-5">
          {/* Retrieval Tester */}
          <div className="hud-panel p-5 space-y-3">
            <div>
              <div className="hud-label">Knowledge Store Retrieval</div>
              <h3 className="font-display text-base font-bold mt-0.5">Search Indexed Chunks</h3>
            </div>
            <form onSubmit={(e) => void handleSearch(e)} className="flex gap-2">
              <div
                className="flex-1 flex items-center gap-2 px-3 py-2 rounded-xl border"
                style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg)' }}
              >
                <Search size={14} style={{ color: 'var(--color-text-tertiary)' }} />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Query Knowledge Store (e.g. NVIDIA, Slack, Sentinel, architecture)…"
                  className="w-full bg-transparent outline-none text-sm"
                />
              </div>
              <button
                type="submit"
                disabled={searching || !query.trim()}
                className="px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-45"
                style={{ background: 'var(--color-accent)', color: 'var(--color-text-inverse)' }}
              >
                {searching ? 'Searching…' : 'Search'}
              </button>
            </form>

            {hits && (
              <div data-testid="knowledge-search-results" className="space-y-2 pt-1">
                {hits.length === 0 ? (
                  <p className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                    No matching chunks found for “{query}”.
                  </p>
                ) : (
                  hits.map((h) => (
                    <div
                      key={h.chunk.id}
                      className="p-3 rounded-xl border text-xs space-y-1"
                      style={{ borderColor: 'var(--color-accent)', background: 'var(--color-bg-secondary)' }}
                    >
                      <div className="flex items-center justify-between gap-2 hud-mono">
                        <span className="font-semibold" style={{ color: 'var(--color-accent)' }}>
                          {h.chunk.sourceName} (#{h.chunk.index + 1})
                        </span>
                        <span style={{ color: 'var(--color-text-tertiary)' }}>
                          score {h.score} · terms: {h.matchedTerms.join(', ')}
                        </span>
                      </div>
                      <p className="leading-relaxed" style={{ color: 'var(--color-text-secondary)' }}>
                        {h.chunk.text}
                      </p>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>

          {/* Connected Sources List */}
          <div className="hud-panel p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Database size={16} style={{ color: 'var(--color-accent)' }} />
                <h3 className="font-display text-base font-bold">Configured Connectors</h3>
              </div>
              <span className="text-xs hud-mono" style={{ color: 'var(--color-text-tertiary)' }}>
                {data?.sources.length ?? 0} total
              </span>
            </div>

            <div className="divide-y" style={{ borderColor: 'var(--color-border)' }}>
              {(data?.sources ?? []).map((src) => (
                <div key={src.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-sm truncate">{src.name}</span>
                      <span className="hud-mono uppercase text-[11px]" style={{ color: 'var(--color-accent)' }}>
                        {src.kind}
                      </span>
                      <span
                        className="hud-mono uppercase text-[11px]"
                        style={{ color: src.status === 'error' ? '#ef4444' : '#22c55e' }}
                      >
                        {src.status}
                      </span>
                    </div>
                    <div className="hud-mono truncate mt-0.5" style={{ color: 'var(--color-text-tertiary)' }}>
                      {src.locator} · {src.chunkCount} chunks · synced{' '}
                      {src.lastSyncAt ? new Date(src.lastSyncAt).toLocaleTimeString() : 'never'}
                    </div>
                    {src.lastError && <div className="text-rose-400 mt-0.5">{src.lastError}</div>}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={syncingId === src.id}
                      onClick={() => void handleSync(src.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border cursor-pointer disabled:opacity-45"
                      style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}
                    >
                      <RefreshCw size={12} className={syncingId === src.id ? 'animate-spin' : ''} />
                      <span>Sync</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(src.id, src.name)}
                      className="p-1.5 rounded-lg border cursor-pointer text-rose-400"
                      style={{ borderColor: 'var(--color-border)' }}
                      aria-label={`Remove ${src.name}`}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

function StatTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="hud-panel p-4">
      <div className="text-xs" style={{ color: 'var(--color-text-tertiary)' }}>
        {label}
      </div>
      <div className="text-2xl font-bold hud-mono mt-1">{value}</div>
    </div>
  );
}
