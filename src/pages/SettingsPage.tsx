import { useEffect, useState } from 'react';
import { Cpu, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useAppStore, type ThemeMode } from '../lib/store';

interface HealthInfo {
  ok: boolean;
  hasApiKey: boolean;
  providers?: { nvidia: boolean; gemini: boolean };
  activeProvider?: string;
  uptime_s: number;
  defaultModel: string;
}

interface RegistryComponent {
  id: string;
  category: string;
  name: string;
  status: 'online' | 'standby' | 'unconfigured';
  detail: string;
}

export function SettingsPage() {
  const { settings, preferredProvider, setPreferredProvider, updateSettings } = useAppStore();
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [registry, setRegistry] = useState<RegistryComponent[]>([]);
  const [ollamaUrl, setOllamaUrl] = useState('http://127.0.0.1:11434');
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);
  const [probingOllama, setProbingOllama] = useState(false);

  const loadRuntimeInfo = () => {
    fetch('/api/edith/health')
      .then((r) => r.json())
      .then(setHealth)
      .catch(() => {});
    fetch('/api/edith/registry')
      .then((r) => r.json())
      .then((d: { components?: RegistryComponent[]; ollama?: { baseUrl: string; models: string[] } }) => {
        if (d.components) setRegistry(d.components);
        if (d.ollama?.baseUrl) setOllamaUrl(d.ollama.baseUrl);
        if (d.ollama?.models) setOllamaModels(d.ollama.models);
      })
      .catch(() => {});
  };

  useEffect(() => {
    loadRuntimeInfo();
  }, []);

  const probeOllama = async (e: React.FormEvent) => {
    e.preventDefault();
    if (probingOllama) return;
    setProbingOllama(true);
    try {
      const r = await fetch('/api/edith/ollama/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl: ollamaUrl.trim() }),
      });
      const d = (await r.json()) as { reachable: boolean; models: string[]; error?: string };
      if (d.reachable) {
        setOllamaModels(d.models);
        toast.success(`Connected to Ollama (${d.models.length} models found)`);
      } else {
        toast.error(d.error || 'Ollama endpoint not reachable from container');
      }
      loadRuntimeInfo();
    } finally {
      setProbingOllama(false);
    }
  };

  const resetLocalPreferences = () => {
    localStorage.removeItem('edith.conversations');
    localStorage.removeItem('edith.workspace_settings');
    localStorage.removeItem('edith.selected_model');
    localStorage.removeItem('edith.preferred_provider');
    localStorage.removeItem('edith.hud.log');
    toast.success('Workspace conversations and local preferences cleared');
  };

  const nvReady = Boolean(health?.providers?.nvidia);
  const gemReady = Boolean(health?.providers?.gemini);

  return (
    <div className="p-6 max-w-4xl mx-auto space-y-6">
      <div>
        <h2 className="font-display text-2xl font-bold">Workspace Settings</h2>
        <p className="text-sm" style={{ color: 'var(--color-text-secondary)' }}>
          Configure AI provider routing, workspace appearance, and local conversation preferences.
        </p>
      </div>

      {/* Dual-Provider Runtime Health */}
      <section className="hud-panel p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Cpu size={17} style={{ color: 'var(--color-accent)' }} />
            <h3 className="font-display font-semibold text-base">Neural Runtime Status</h3>
          </div>
          <span className="text-xs hud-mono" style={{ color: health?.hasApiKey ? 'var(--color-success)' : 'var(--color-warning)' }}>
            {health?.hasApiKey ? 'ONLINE' : 'NO PROVIDER KEY'}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div
            className="p-3.5 rounded-xl border space-y-1"
            style={{ background: 'var(--color-bg-secondary)', borderColor: 'var(--color-border)' }}
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold">NVIDIA NIM &amp; SystemOne</span>
              <span className="hud-mono" style={{ color: nvReady ? 'var(--color-success)' : 'var(--color-text-tertiary)' }}>
                {nvReady ? 'CONFIGURED' : 'NOT SET'}
              </span>
            </div>
            <p style={{ color: 'var(--color-text-secondary)' }}>
              {nvReady
                ? 'Active for nemotron-3.5 chat/tools & nemotron-3.5-decision-8b.'
                : 'Optional: add NVIDIA_API_KEY in Secrets to enable NVIDIA NIM.'}
            </p>
          </div>

          <div
            className="p-3.5 rounded-xl border space-y-1"
            style={{ background: 'var(--color-bg-secondary)', borderColor: 'var(--color-border)' }}
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold">Google Gemini API</span>
              <span className="hud-mono" style={{ color: gemReady ? 'var(--color-success)' : 'var(--color-text-tertiary)' }}>
                {gemReady ? 'CONFIGURED' : 'NOT SET'}
              </span>
            </div>
            <p style={{ color: 'var(--color-text-secondary)' }}>
              {gemReady
                ? 'Active for Gemini inference, Search grounding, TTS & audio.'
                : 'Optional: add GEMINI_API_KEY in Secrets to enable Gemini & neural TTS.'}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs pt-1">
          <div>
            <div style={{ color: 'var(--color-text-tertiary)' }}>Active Routing Default</div>
            <div className="hud-mono font-semibold mt-0.5 uppercase">{health?.activeProvider ?? 'checking'}</div>
          </div>
          <div>
            <div style={{ color: 'var(--color-text-tertiary)' }}>Default Model</div>
            <div className="hud-mono font-semibold mt-0.5 truncate">{health?.defaultModel ?? 'auto'}</div>
          </div>
          <div>
            <div style={{ color: 'var(--color-text-tertiary)' }}>Server Uptime</div>
            <div className="hud-mono font-semibold mt-0.5">{health?.uptime_s ?? 0}s</div>
          </div>
        </div>
      </section>

      {/* Appearance & Behavior */}
      <section className="hud-panel p-5 space-y-4">
        <h3 className="font-display font-semibold text-base">Appearance &amp; Workspace Behavior</h3>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-sm">
          <label className="space-y-1.5">
            <span className="text-xs font-medium" style={{ color: 'var(--color-text-secondary)' }}>
              Provider Routing
            </span>
            <select
              value={preferredProvider}
              onChange={(e) => setPreferredProvider(e.target.value as 'auto' | 'nvidia' | 'gemini')}
              className="w-full px-3 py-2 rounded-xl border text-sm"
              style={{ background: 'var(--color-bg-secondary)', borderColor: 'var(--color-border)' }}
            >
              <option value="auto">Auto (Either Available)</option>
              <option value="nvidia">Prefer NVIDIA NIM</option>
              <option value="gemini">Prefer Gemini API</option>
            </select>
          </label>

          <label className="space-y-1.5">
            <span className="text-xs font-medium" style={{ color: 'var(--color-text-secondary)' }}>
              Theme Mode
            </span>
            <select
              value={settings.theme}
              onChange={(e) => updateSettings({ theme: e.target.value as ThemeMode })}
              className="w-full px-3 py-2 rounded-xl border text-sm"
              style={{ background: 'var(--color-bg-secondary)', borderColor: 'var(--color-border)' }}
            >
              <option value="dark">Dark (Tactical HUD)</option>
              <option value="light">Light (Daylight Workspace)</option>
              <option value="system">Match OS System</option>
            </select>
          </label>

          <label className="space-y-1.5">
            <span className="text-xs font-medium" style={{ color: 'var(--color-text-secondary)' }}>
              Timezone
            </span>
            <input
              type="text"
              value={settings.timezone}
              onChange={(e) => updateSettings({ timezone: e.target.value })}
              className="w-full px-3 py-2 rounded-xl border text-sm bg-transparent"
              style={{ borderColor: 'var(--color-border)' }}
            />
          </label>
        </div>

        <div className="space-y-3 pt-2">
          <label className="flex items-center justify-between gap-4 text-sm cursor-pointer">
            <span>Auto-play spoken replies in Chat</span>
            <input
              type="checkbox"
              checked={settings.voiceAutoplay}
              onChange={(e) => updateSettings({ voiceAutoplay: e.target.checked })}
              className="w-4 h-4 accent-cyan-400"
            />
          </label>
          <label className="flex items-center justify-between gap-4 text-sm cursor-pointer">
            <span>Default Deep Research grounding on Chat queries</span>
            <input
              type="checkbox"
              checked={settings.deepResearch}
              onChange={(e) => updateSettings({ deepResearch: e.target.checked })}
              className="w-4 h-4 accent-cyan-400"
            />
          </label>
        </div>
      </section>

      {/* Ollama Local / Gateway Engine Discovery + Component Registry */}
      <section className="hud-panel p-5 space-y-4">
        <div>
          <h3 className="font-display font-semibold text-base">Local / Gateway Ollama Engine &amp; Component Registry</h3>
          <p className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
            Connect an Ollama instance or OmniRoute-compatible endpoint and inspect all registered OpenUltron subsystems.
          </p>
        </div>

        <form onSubmit={(e) => void probeOllama(e)} className="flex flex-wrap gap-2">
          <input
            type="url"
            value={ollamaUrl}
            onChange={(e) => setOllamaUrl(e.target.value)}
            placeholder="http://127.0.0.1:11434"
            className="flex-1 min-w-[240px] px-3 py-2 rounded-xl border text-xs hud-mono bg-transparent outline-none"
            style={{ borderColor: 'var(--color-border)' }}
          />
          <button
            type="submit"
            disabled={probingOllama}
            className="px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-45"
            style={{ background: 'var(--color-accent)', color: 'var(--color-text-inverse)' }}
          >
            {probingOllama ? 'Probing…' : 'Discover Ollama Models'}
          </button>
        </form>

        {ollamaModels.length > 0 && (
          <div className="text-xs hud-mono" style={{ color: 'var(--color-success)' }}>
            Discovered models: {ollamaModels.join(', ')}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
          {registry.map((comp) => (
            <div
              key={comp.id}
              className="p-3 rounded-xl border space-y-1"
              style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg-secondary)' }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold truncate">{comp.name}</span>
                <span
                  className="hud-mono uppercase text-[10px] shrink-0"
                  style={{
                    color:
                      comp.status === 'online'
                        ? 'var(--color-success)'
                        : comp.status === 'standby'
                          ? 'var(--color-accent)'
                          : 'var(--color-text-tertiary)',
                  }}
                >
                  {comp.status}
                </span>
              </div>
              <div className="truncate" style={{ color: 'var(--color-text-secondary)' }}>
                {comp.detail}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Local Data Reset */}
      <section className="hud-panel p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display font-semibold text-base">Local History</h3>
          <p className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
            Clear saved briefings and local workspace preferences in this browser.
          </p>
        </div>
        <button
          type="button"
          onClick={resetLocalPreferences}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border cursor-pointer text-red-400 whitespace-nowrap"
          style={{ borderColor: 'rgba(248, 113, 113, 0.35)' }}
        >
          <Trash2 size={13} />
          <span>Reset Local History</span>
        </button>
      </section>
    </div>
  );
}
