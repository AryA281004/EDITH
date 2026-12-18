import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  Activity,
  ArrowRight,
  Blocks,
  Box,
  CloudSun,
  Compass,
  Cpu,
  HardDrive,
  MapPin,
  Mic,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wind,
} from 'lucide-react';
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { toast } from 'sonner';
import {
  computeBrainSpeedScore,
  computeSystemHealthScore,
  EDITH_CAPABILITIES,
  type LocalWeatherSnapshot,
} from '../lib/localContext';

interface DashboardStats {
  cpu: number;
  cpuHeadroom: number;
  ram_used: number;
  ram_total: number;
  memoryFree: number;
  diskFree: number;
  brainLink: number;
  brainSpeed: number;
  health: number;
  uptime_s: number;
  reply_ms: number;
  totalCalls: number;
  model: string;
  voiceEnrolled?: boolean;
  pendingApprovals?: number;
  appsArmed?: number;
  appsTotal?: number;
  memoriesCount?: number;
  remindersPending?: number;
  hostArch?: string;
  cpuModel?: string;
  actions?: Array<{ id: string; ts: number; channel: string; tool: string; args: string; result: string }>;
}

interface LocalContextResponse {
  weather: LocalWeatherSnapshot;
  operator: {
    memoriesCount: number;
    remindersPending: number;
    calendarCount?: number;
    upcomingEvents?: Array<{ id: string; title: string; startTime: string; endTime: string; date: string }>;
    pendingApprovals: number;
    appsArmed: number;
    appsTotal: number;
    slackConnected: boolean;
    telegramConfigured?: boolean;
    agentsCount?: number;
    knowledgeChunksCount?: number;
    workflowsCount?: number;
    eventBusCount?: number;
    recentActionsCount: number;
  };
}

const CITY_KEY = 'edith.city';

export function DashboardPage() {
  const navigate = useNavigate();
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [telemetrySeries, setTelemetrySeries] = useState<Array<{ time: string; cpu: number; ram: number }>>([]);
  const [localCtx, setLocalCtx] = useState<LocalContextResponse | null>(null);
  const [cityInput, setCityInput] = useState(() => {
    try {
      return localStorage.getItem(CITY_KEY) || '';
    } catch {
      return '';
    }
  });
  const [locating, setLocating] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<'all' | 'voice' | 'intel' | 'workspace' | 'safety'>('all');

  const loadStats = useCallback(async () => {
    try {
      const r = await fetch('/api/edith/stats');
      if (!r.ok) return;
      const d = (await r.json()) as DashboardStats;
      setStats(d);
      const cpuVal = Math.round(d.cpu);
      const ramPct = Math.round((100 * d.ram_used) / Math.max(0.1, d.ram_total));
      const label = new Date().toLocaleTimeString([], { hour12: false, minute: '2-digit', second: '2-digit' });
      setTelemetrySeries((prev) =>
        prev.length === 0
          ? [
              { time: '−3s', cpu: cpuVal, ram: ramPct },
              { time: label, cpu: cpuVal, ram: ramPct },
            ]
          : [...prev.slice(-23), { time: label, cpu: cpuVal, ram: ramPct }],
      );
    } catch {
      // ignore transient poll failure
    }
  }, []);

  const loadLocalContext = useCallback(async (opts?: { lat?: number; lon?: number; city?: string }) => {
    try {
      const params = new URLSearchParams();
      if (typeof opts?.lat === 'number' && typeof opts?.lon === 'number') {
        params.set('lat', String(opts.lat));
        params.set('lon', String(opts.lon));
      } else if (opts?.city?.trim()) {
        params.set('city', opts.city.trim());
      }
      const q = params.toString();
      const r = await fetch(`/api/edith/local-context${q ? `?${q}` : ''}`);
      if (!r.ok) return;
      setLocalCtx((await r.json()) as LocalContextResponse);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadStats();
    const savedCity = (() => {
      try {
        return localStorage.getItem(CITY_KEY) || '';
      } catch {
        return '';
      }
    })();
    void loadLocalContext(savedCity ? { city: savedCity } : undefined);
    const id = window.setInterval(() => void loadStats(), 3000);
    return () => clearInterval(id);
  }, [loadLocalContext, loadStats]);

  const handleGps = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      toast.info('Browser geolocation unavailable.');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        try {
          localStorage.removeItem(CITY_KEY);
        } catch {
          // ignore
        }
        setCityInput('');
        void loadLocalContext({ lat: pos.coords.latitude, lon: pos.coords.longitude });
        toast.success('GPS location updated.');
      },
      () => {
        setLocating(false);
        toast.info('GPS access denied; keeping current weather source.');
      },
      { timeout: 6000 },
    );
  };

  const handleRefreshAll = async () => {
    setRefreshing(true);
    await Promise.all([loadStats(), loadLocalContext(cityInput.trim() ? { city: cityInput.trim() } : undefined)]);
    setRefreshing(false);
  };

  const ramPct = stats ? Math.round((100 * stats.ram_used) / Math.max(0.1, stats.ram_total)) : 0;
  const diskFree = stats?.diskFree ?? 42;
  const brainLink = stats?.brainLink ?? 100;
  const brainSpeed = stats?.brainSpeed ?? computeBrainSpeedScore(stats?.reply_ms ?? 0);
  const health =
    stats?.health ??
    computeSystemHealthScore({
      cpuPct: stats?.cpu ?? 18,
      ramPct,
      diskFreePct: diskFree,
      hasAiLink: brainLink > 0,
    });

  const wx = localCtx?.weather;
  const op = localCtx?.operator;

  const filteredCapabilities =
    categoryFilter === 'all' ? EDITH_CAPABILITIES : EDITH_CAPABILITIES.filter((c) => c.category === categoryFilter);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight">Operator Dashboard</h2>
          <p className="text-sm mt-0.5" style={{ color: 'var(--color-text-secondary)' }}>
            Live local telemetry, weather coordinates, system health, and everything E.D.I.T.H. can execute for you.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleRefreshAll()}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium border cursor-pointer"
            style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}
          >
            <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/sentinel')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium border cursor-pointer"
            style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}
          >
            <Box size={13} />
            <span>Sentinel 3D</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer"
            style={{ background: 'var(--color-accent)', color: 'var(--color-text-inverse)' }}
          >
            <Mic size={13} />
            <span>Launch Voice HUD</span>
          </button>
        </div>
      </div>

      {/* Top Bento Row: Location & Weather + System Health + Operator Vault */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Local Location & Weather Card */}
        <section className="lg:col-span-4 hud-panel p-5 flex flex-col justify-between gap-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="hud-label">Local Coordinates &amp; Weather</div>
              <div className="flex items-center gap-1.5 mt-1.5 text-base font-semibold">
                <MapPin size={16} style={{ color: 'var(--color-accent)' }} />
                <span>{wx?.location || 'Detecting location…'}</span>
              </div>
              {wx?.timezone && (
                <div className="text-xs hud-mono mt-0.5" style={{ color: 'var(--color-text-tertiary)' }}>
                  {wx.timezone}
                  {wx.latitude !== undefined && wx.longitude !== undefined
                    ? ` · ${wx.latitude.toFixed(2)}, ${wx.longitude.toFixed(2)}`
                    : ''}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={handleGps}
              disabled={locating}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border cursor-pointer shrink-0"
              style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg-secondary)' }}
            >
              <Compass size={13} style={{ color: 'var(--color-accent)' }} />
              <span>{locating ? 'Locking…' : 'Use GPS'}</span>
            </button>
          </div>

          {wx?.temperatureC !== undefined ? (
            <div
              className="flex items-center justify-between px-4 py-3.5 rounded-xl border"
              style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg-secondary)' }}
            >
              <div className="flex items-center gap-3">
                <CloudSun size={28} style={{ color: 'var(--color-accent)' }} />
                <div>
                  <div className="text-3xl font-bold hud-mono leading-none">{wx.temperatureC}°C</div>
                  <div className="text-xs mt-1 font-medium">{wx.condition || 'Clear'}</div>
                </div>
              </div>
              <div className="text-right text-xs space-y-1 hud-mono" style={{ color: 'var(--color-text-secondary)' }}>
                <div>
                  H {wx.todayHighC ?? '--'}° · L {wx.todayLowC ?? '--'}°
                </div>
                <div>Feels {wx.feelsLikeC ?? wx.temperatureC}°C</div>
                <div className="inline-flex items-center gap-1 justify-end">
                  <Wind size={11} />
                  <span>
                    {wx.windKmh ?? '--'} km/h · {wx.humidityPct ?? '--'}% RH
                  </span>
                </div>
              </div>
            </div>
          ) : (
            <div
              className="px-4 py-4 rounded-xl border text-xs"
              style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}
            >
              Enter your city below or grant GPS access for real-time local atmospheric conditions.
            </div>
          )}

          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const clean = cityInput.trim();
              if (!clean) return;
              try {
                localStorage.setItem(CITY_KEY, clean);
              } catch {
                // ignore
              }
              void loadLocalContext({ city: clean });
            }}
          >
            <input
              type="text"
              value={cityInput}
              onChange={(e) => setCityInput(e.target.value)}
              placeholder="City (e.g. London, Mumbai)…"
              className="flex-1 min-w-0 px-3 py-2 rounded-xl border text-xs outline-none"
              style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg)' }}
            />
            <button
              type="submit"
              disabled={!cityInput.trim()}
              className="px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-40"
              style={{ background: 'var(--color-accent)', color: 'var(--color-text-inverse)' }}
            >
              Apply
            </button>
          </form>
        </section>

        {/* System Health & Live Telemetry Chart */}
        <section className="lg:col-span-5 hud-panel p-5 flex flex-col justify-between gap-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="hud-label">System Health &amp; Brain Telemetry</div>
              <div className="text-xs mt-1 hud-mono" style={{ color: 'var(--color-text-secondary)' }}>
                {stats?.model || 'Connecting…'} · {stats?.hostArch || 'node'}
              </div>
            </div>
            <div className="text-right">
              <div className="text-2xl font-bold hud-mono" style={{ color: 'var(--color-accent)' }}>
                {health}%
              </div>
              <div className="text-[11px] hud-mono" style={{ color: 'var(--color-text-tertiary)' }}>
                HEALTH INDEX
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
            <MetricChip icon={Cpu} label="CPU Load" value={`${Math.round(stats?.cpu ?? 0)}%`} />
            <MetricChip
              icon={Activity}
              label="Memory"
              value={stats ? `${stats.ram_used}/${stats.ram_total}G` : '--'}
            />
            <MetricChip icon={HardDrive} label="Disk Free" value={`${diskFree}%`} />
            <MetricChip icon={Sparkles} label="Brain Speed" value={`${brainSpeed}%`} />
          </div>

          <div className="h-32 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={telemetrySeries} margin={{ top: 4, right: 4, left: -24, bottom: 0 }}>
                <defs>
                  <linearGradient id="cpuArea" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="var(--color-accent)" stopOpacity={0.35} />
                    <stop offset="95%" stopColor="var(--color-accent)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <XAxis dataKey="time" tick={{ fontSize: 10, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
                <YAxis domain={[0, 100]} tick={{ fontSize: 10, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
                <Tooltip
                  contentStyle={{
                    background: 'var(--color-surface)',
                    border: '1px solid var(--color-border)',
                    borderRadius: '10px',
                    fontSize: '12px',
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="cpu"
                  name="CPU %"
                  stroke="var(--color-accent)"
                  strokeWidth={2}
                  fill="url(#cpuArea)"
                  isAnimationActive={false}
                />
                <Area
                  type="monotone"
                  dataKey="ram"
                  name="RAM %"
                  stroke="#94a3b8"
                  strokeWidth={1.5}
                  fillOpacity={0}
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </section>

        {/* Operator Vault & Channels Card */}
        <section className="lg:col-span-3 hud-panel p-5 flex flex-col justify-between gap-4">
          <div>
            <div className="hud-label">Operator Briefing</div>
            <div className="mt-3 space-y-2.5 text-xs">
              <BriefRow label="Saved Memories" value={String(op?.memoriesCount ?? stats?.memoriesCount ?? 0)} />
              <BriefRow label="Pending Reminders" value={String(op?.remindersPending ?? stats?.remindersPending ?? 0)} />
              <BriefRow
                label="Upcoming Events"
                value={String(op?.calendarCount ?? op?.upcomingEvents?.length ?? 0)}
              />
              <BriefRow
                label="Armed Apps"
                value={op ? `${op.appsArmed} / ${op.appsTotal}` : `${stats?.appsArmed ?? 0}`}
              />
              <BriefRow label="Managed Agents" value={String(op?.agentsCount ?? 4)} />
              <BriefRow label="Knowledge Chunks" value={String(op?.knowledgeChunksCount ?? 1)} />
              <BriefRow label="Workflows / Bus" value={`${op?.workflowsCount ?? 2} / ${op?.eventBusCount ?? 0}`} />
              <BriefRow label="Slack / Telegram" value={`${op?.slackConnected ? 'Live' : 'Standby'} · ${op?.telegramConfigured ? 'Live' : 'Standby'}`} />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => navigate('/agents')}
              className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl border text-xs font-medium cursor-pointer"
              style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg-secondary)' }}
            >
              <Sparkles size={13} />
              <span>Agents</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('/data-sources')}
              className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl border text-xs font-medium cursor-pointer"
              style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg-secondary)' }}
            >
              <Blocks size={13} />
              <span>Sources</span>
            </button>
          </div>
        </section>
      </div>

      {/* Capabilities Showcase: What E.D.I.T.H. Can Do */}
      <section className="hud-panel p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="hud-label">Tactical Capabilities</div>
            <h3 className="font-display text-lg font-semibold mt-0.5">What E.D.I.T.H. Can Do For You</h3>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(['all', 'voice', 'intel', 'workspace', 'safety'] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className="px-3 py-1.5 rounded-lg text-xs font-medium capitalize border cursor-pointer transition-colors"
                style={{
                  borderColor: categoryFilter === cat ? 'var(--color-accent)' : 'var(--color-border)',
                  background: categoryFilter === cat ? 'var(--color-accent-subtle)' : 'transparent',
                  color: categoryFilter === cat ? 'var(--color-accent)' : 'var(--color-text-secondary)',
                }}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
          {filteredCapabilities.map((cap) => (
            <div
              key={cap.id}
              className="p-4 rounded-xl border flex flex-col justify-between gap-3"
              style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg-secondary)' }}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-sm">{cap.title}</span>
                  <span className="text-[11px] hud-mono uppercase" style={{ color: 'var(--color-accent)' }}>
                    {cap.category}
                  </span>
                </div>
                <p className="text-xs mt-1.5 leading-relaxed" style={{ color: 'var(--color-text-secondary)' }}>
                  {cap.summary}
                </p>
              </div>

              <div className="flex items-center justify-between gap-2 pt-2 border-t" style={{ borderColor: 'var(--color-border)' }}>
                <button
                  type="button"
                  onClick={() => navigate(`/chat?prompt=${encodeURIComponent(cap.samplePrompt)}`)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold cursor-pointer"
                  style={{ color: 'var(--color-accent)' }}
                >
                  <span>Try Prompt</span>
                  <ArrowRight size={13} />
                </button>
                <button
                  type="button"
                  onClick={() => navigate(cap.route)}
                  className="text-xs font-medium cursor-pointer"
                  style={{ color: 'var(--color-text-secondary)' }}
                >
                  Open View
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Recent Tool Activity Preview */}
      <section className="hud-panel p-5 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ShieldCheck size={16} style={{ color: 'var(--color-accent)' }} />
            <h3 className="font-display text-base font-semibold">Recent Tool &amp; Safety Activity</h3>
          </div>
          <button
            type="button"
            onClick={() => navigate('/logs')}
            className="inline-flex items-center gap-1 text-xs font-semibold cursor-pointer"
            style={{ color: 'var(--color-accent)' }}
          >
            <span>View All Logs</span>
            <ArrowRight size={13} />
          </button>
        </div>

        <div className="space-y-2">
          {(stats?.actions ?? []).slice(0, 5).map((a) => (
            <div
              key={a.id}
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 rounded-xl border text-xs"
              style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg-secondary)' }}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="hud-mono font-semibold" style={{ color: 'var(--color-accent)' }}>
                  {a.tool}
                </span>
                <span className="truncate" style={{ color: 'var(--color-text-secondary)' }}>
                  {a.result}
                </span>
              </div>
              <span className="hud-mono shrink-0" style={{ color: 'var(--color-text-tertiary)' }}>
                {a.channel} · {new Date(a.ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
            </div>
          ))}
          {!stats?.actions?.length && (
            <p className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
              No tool executions recorded yet. Run a command from Voice HUD or Chat.
            </p>
          )}
        </div>
      </section>
    </div>
  );
}

function MetricChip({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof Cpu;
  label: string;
  value: string;
}) {
  return (
    <div
      className="px-3 py-2.5 rounded-xl border"
      style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg-secondary)' }}
    >
      <div className="flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--color-text-tertiary)' }}>
        <Icon size={12} />
        <span>{label}</span>
      </div>
      <div className="text-sm font-bold hud-mono mt-1">{value}</div>
    </div>
  );
}

function BriefRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span style={{ color: 'var(--color-text-secondary)' }}>{label}</span>
      <span className="font-semibold hud-mono">{value}</span>
    </div>
  );
}
