import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  AudioLines,
  Blocks,
  Bot,
  Box,
  Check,
  Cpu,
  Database,
  Disc3,
  Hash,
  LayoutDashboard,
  MessageSquare,
  Monitor,
  ScrollText,
  Search,
  Settings,
  Shield,
  Sparkles,
  X,
} from 'lucide-react';
import { ALL_MODELS, type ProviderPreference } from '../lib/providers';
import { useAppStore } from '../lib/store';

interface ModelWithAvailability {
  id: string;
  label: string;
  provider: 'nvidia' | 'gemini';
  tier: string;
  desc: string;
  available: boolean;
}

const QUICK_ROUTES = [
  { path: '/', label: 'E.D.I.T.H. Neural Voice HUD', icon: AudioLines },
  { path: '/dashboard', label: 'Operator Dashboard & Weather', icon: LayoutDashboard },
  { path: '/sentinel', label: 'Sentinel 3D Core', icon: Box },
  { path: '/chat', label: 'Workspace Chat', icon: MessageSquare },
  { path: '/agents', label: 'Agents, Skills & Workflows', icon: Bot },
  { path: '/data-sources', label: 'Data Sources & Knowledge Store', icon: Database },
  { path: '/apps', label: 'E.D.I.T.H. Apps & Custom Actions', icon: Blocks },
  { path: '/instance', label: 'Skydive Instance Access & Permissions', icon: Shield },
  { path: '/computer', label: 'Computer Use (Freefall Engine)', icon: Monitor },
  { path: '/spotify', label: 'Spotify Music Control & Playlists', icon: Disc3 },
  { path: '/slack', label: 'Slack & Telegram Channels', icon: Hash },
  { path: '/logs', label: 'Activity Logs & Live EventBus', icon: ScrollText },
  { path: '/settings', label: 'Settings & Component Registry', icon: Settings },
];

export function CommandPalette() {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [models, setModels] = useState<ModelWithAvailability[]>(() =>
    ALL_MODELS.map((m) => ({ ...m, available: true })),
  );
  const [providers, setProviders] = useState<{ nvidia: boolean; gemini: boolean }>({ nvidia: false, gemini: true });

  const selectedModel = useAppStore((s) => s.selectedModel);
  const setSelectedModel = useAppStore((s) => s.setSelectedModel);
  const preferredProvider = useAppStore((s) => s.preferredProvider);
  const setPreferredProvider = useAppStore((s) => s.setPreferredProvider);
  const setCommandPaletteOpen = useAppStore((s) => s.setCommandPaletteOpen);

  useEffect(() => {
    fetch('/api/edith/models')
      .then((r) => r.json())
      .then((d: { providers?: { nvidia: boolean; gemini: boolean }; models?: ModelWithAvailability[] }) => {
        if (d.models) setModels(d.models);
        if (d.providers) setProviders(d.providers);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCommandPaletteOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setCommandPaletteOpen]);

  const q = query.toLowerCase().trim();
  const filteredModels = models.filter(
    (m) => m.label.toLowerCase().includes(q) || m.desc.toLowerCase().includes(q) || m.id.toLowerCase().includes(q),
  );
  const filteredRoutes = QUICK_ROUTES.filter((r) => r.label.toLowerCase().includes(q));

  const providerTabs: Array<{ id: ProviderPreference; label: string; status: string }> = [
    { id: 'auto', label: 'Auto Routing', status: providers.nvidia ? 'NVIDIA Primary' : providers.gemini ? 'Gemini Active' : 'Offline' },
    { id: 'nvidia', label: 'NVIDIA NIM', status: providers.nvidia ? 'Ready' : 'Fallback' },
    { id: 'gemini', label: 'Gemini API', status: providers.gemini ? 'Ready' : 'Fallback' },
  ];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-start justify-center pt-20 px-4"
      onClick={() => setCommandPaletteOpen(false)}
    >
      <div
        role="dialog"
        aria-label="Command Palette"
        className="w-full max-w-lg rounded-2xl overflow-hidden shadow-2xl border"
        style={{
          background: 'var(--color-surface)',
          borderColor: 'var(--color-border)',
          color: 'var(--color-text)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center gap-3 px-4 py-3"
          style={{ borderBottom: '1px solid var(--color-border)' }}
        >
          <Search size={16} style={{ color: 'var(--color-text-secondary)' }} />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Switch NVIDIA / Gemini model or jump to workspace view…"
            className="flex-1 bg-transparent outline-none text-sm"
          />
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(false)}
            className="p-1 rounded-lg hover:opacity-80 cursor-pointer"
            aria-label="Close command palette"
          >
            <X size={16} />
          </button>
        </div>

        <div className="max-h-[440px] overflow-y-auto p-3 space-y-4">
          {/* Provider Preference Selector */}
          <div>
            <div className="hud-label px-2 mb-1.5">Provider Routing Mode</div>
            <div className="grid grid-cols-3 gap-1.5">
              {providerTabs.map((t) => {
                const active = preferredProvider === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      setPreferredProvider(t.id);
                      if (t.id === 'auto') setSelectedModel('auto');
                    }}
                    className="px-2.5 py-2 rounded-xl border text-left transition-colors cursor-pointer"
                    style={{
                      background: active ? 'var(--color-accent-subtle)' : 'var(--color-bg-secondary)',
                      borderColor: active ? 'var(--color-accent)' : 'var(--color-border)',
                    }}
                  >
                    <div className="text-xs font-semibold">{t.label}</div>
                    <div className="text-[10px] hud-mono" style={{ color: 'var(--color-text-tertiary)' }}>
                      {t.status}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div className="hud-label px-2 mb-1.5">Active Brain Model</div>
            <div className="space-y-1">
              {!q && (
                <button
                  type="button"
                  onClick={() => {
                    setPreferredProvider('auto');
                    setSelectedModel('auto');
                    setCommandPaletteOpen(false);
                  }}
                  className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left transition-colors cursor-pointer"
                  style={{
                    background: selectedModel === 'auto' ? 'var(--color-accent-subtle)' : 'transparent',
                    border: selectedModel === 'auto' ? '1px solid var(--color-accent)' : '1px solid transparent',
                  }}
                >
                  <Sparkles size={16} style={{ color: selectedModel === 'auto' ? 'var(--color-accent)' : 'var(--color-text-secondary)' }} />
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium flex items-center gap-2">
                      <span>Auto (Best Available Provider)</span>
                      <span className="text-[11px] hud-mono" style={{ color: 'var(--color-accent)' }}>
                        {providers.nvidia ? 'NVIDIA NIM' : providers.gemini ? 'Gemini' : 'Unconfigured'}
                      </span>
                    </div>
                    <div className="text-xs truncate" style={{ color: 'var(--color-text-secondary)' }}>
                      Runs cleanly on NVIDIA NIM, Gemini API, or cross-provider failover
                    </div>
                  </div>
                  {selectedModel === 'auto' && <Check size={16} style={{ color: 'var(--color-accent)' }} />}
                </button>
              )}

              {filteredModels.map((m) => {
                const active = selectedModel === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setSelectedModel(m.id);
                      setPreferredProvider(m.provider);
                      setCommandPaletteOpen(false);
                    }}
                    className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left transition-colors cursor-pointer"
                    style={{
                      background: active ? 'var(--color-accent-subtle)' : 'transparent',
                      border: active ? '1px solid var(--color-accent)' : '1px solid transparent',
                    }}
                  >
                    <Cpu size={16} style={{ color: active ? 'var(--color-accent)' : 'var(--color-text-secondary)' }} />
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium flex items-center gap-2">
                        <span className="truncate">{m.label}</span>
                        <span className="text-[11px] hud-mono shrink-0" style={{ color: 'var(--color-text-tertiary)' }}>
                          {m.tier}
                        </span>
                        <span
                          className="text-[10px] hud-mono shrink-0"
                          style={{ color: m.available ? 'var(--color-success)' : 'var(--color-warning)' }}
                        >
                          {m.available ? 'Ready' : 'Fallback'}
                        </span>
                      </div>
                      <div className="text-xs truncate" style={{ color: 'var(--color-text-secondary)' }}>
                        {m.desc}
                      </div>
                    </div>
                    {active && <Check size={16} style={{ color: 'var(--color-accent)' }} />}
                  </button>
                );
              })}
            </div>
          </div>

          {filteredRoutes.length > 0 && (
            <div>
              <div className="hud-label px-2 mb-1.5">Navigate</div>
              <div className="space-y-1">
                {filteredRoutes.map((r) => (
                  <button
                    key={r.path}
                    type="button"
                    onClick={() => {
                      navigate(r.path);
                      setCommandPaletteOpen(false);
                    }}
                    className="w-full flex items-center gap-3 px-3 py-2 rounded-xl text-left hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
                  >
                    <r.icon size={15} style={{ color: 'var(--color-text-secondary)' }} />
                    <span className="text-sm">{r.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
