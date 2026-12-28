import { ChevronDown } from 'lucide-react';
import { computeBrainSpeedScore, computeSystemHealthScore } from '../../lib/localContext';
import { SpotifyMiniPlayer } from '../SpotifyMiniPlayer';
import {
  ago,
  HeadroomRow,
  HealthRing,
  Meter,
  uptime,
  type HudSettings,
  type LocalContextPayload,
  type MachineStats,
} from './HudMeters';

interface HudSystemPanelProps {
  stats: MachineStats | null;
  cpuHist: number[];
  settings: HudSettings;
  statusText: string;
  sttMs: number | null;
  localCtx: LocalContextPayload | null;
  foldedSys: boolean;
  foldedNow: boolean;
  foldedSpotify: boolean;
  onFoldSys: () => void;
  onFoldNow: () => void;
  onFoldSpotify: () => void;
  onOpenInfo: () => void;
  onOpenLogs: () => void;
}

export function HudSystemPanel({
  stats,
  cpuHist,
  settings,
  statusText,
  sttMs,
  localCtx,
  foldedSys,
  foldedNow,
  foldedSpotify,
  onFoldSys,
  onFoldNow,
  onFoldSpotify,
  onOpenInfo,
  onOpenLogs,
}: HudSystemPanelProps) {
  const ramPct = stats ? Math.round((100 * stats.ram_used) / Math.max(0.1, stats.ram_total)) : 0;
  const cpuHeadroom = stats?.cpuHeadroom ?? (stats ? Math.max(0, Math.round(100 - stats.cpu)) : 0);
  const memoryFree = stats?.memoryFree ?? Math.max(0, 100 - ramPct);
  const diskFree = stats?.diskFree ?? 42;
  const brainLink = stats?.brainLink ?? 100;
  const brainSpeed = stats?.brainSpeed ?? computeBrainSpeedScore(stats?.reply_ms ?? 0);
  const healthScore =
    stats?.health ??
    computeSystemHealthScore({
      cpuPct: stats?.cpu ?? 18,
      ramPct,
      diskFreePct: diskFree,
      hasAiLink: brainLink > 0,
    });
  const wx = localCtx?.weather;

  return (
    <div className="jv-right">
      <aside className={`jv-panel jv-sys ${foldedSys ? 'jv-folded' : ''}`} aria-label="System status">
        <button type="button" className="jv-fold" onClick={onFoldSys} aria-expanded={!foldedSys}>
          <h2>System</h2>
          {foldedSys && stats && (
            <span className="jv-sum jv-sum-meters">
              <Meter mini label="CPU" pct={stats.cpu} />
              <Meter mini label="RAM" pct={ramPct} />
            </span>
          )}
          <ChevronDown className="jv-chev" size={16} aria-hidden="true" />
        </button>

        <div className="jv-body">
          <div>
            {stats && (
              <div className="jv-meters">
                <Meter label="CPU" pct={stats.cpu} value={`${Math.round(stats.cpu)}%`} spark={cpuHist} />
                <Meter label="RAM" pct={ramPct} value={`${stats.ram_used} / ${stats.ram_total} GB`} />
              </div>
            )}

            <div className="jv-health-row">
              <HealthRing pct={healthScore} />
              <div className="jv-headrooms">
                <HeadroomRow label="CPU HEADROOM" pct={cpuHeadroom} />
                <HeadroomRow label="MEMORY FREE" pct={memoryFree} />
                <HeadroomRow label="DISK FREE" pct={diskFree} />
                <HeadroomRow label="BRAIN LINK" pct={brainLink} />
                <HeadroomRow label="BRAIN SPEED" pct={brainSpeed} />
              </div>
            </div>

            <dl>
              <dt>MODEL</dt>
              <dd title={stats?.model || settings.model}>
                {settings.model === 'auto' ? stats?.model || 'Auto' : settings.model}
              </dd>
              <dt>LOCATION</dt>
              <dd>
                <button
                  type="button"
                  className="jv-dd-btn"
                  onClick={onOpenInfo}
                  title="Inspect live local weather & GPS"
                >
                  {wx?.location
                    ? `${wx.location.split(',')[0]}${wx.temperatureC !== undefined ? ` · ${wx.temperatureC}°C` : ''}`
                    : 'Detecting…'}
                </button>
              </dd>
              <dt>SPEED</dt>
              <dd>
                {!stats
                  ? 'connecting…'
                  : stats.reply_ms
                    ? `${(stats.reply_ms / 1000).toFixed(2)}s first word`
                    : 'ready'}
              </dd>
              <dt>EARS</dt>
              <dd>
                {settings.ears === 'wispr'
                  ? `Wispr Flow · 16kHz${sttMs ? ` (${sttMs}ms)` : ''}`
                  : settings.ears === 'live'
                    ? `Live · Duplex 24kHz${sttMs ? ` (${sttMs}ms)` : ''}`
                    : settings.ears === 'pinpoint'
                      ? `Vocal VAD · 16kHz${sttMs ? ` (${sttMs}ms)` : ''}`
                      : settings.ears === 'transcribe'
                        ? `Push-to-Talk · WAV${sttMs ? ` (${sttMs}ms)` : ''}`
                        : 'Browser · live'}
              </dd>
              <dt>VOICE</dt>
              <dd>{settings.engine === 'edith' ? `Neural · ${settings.geminiVoice}` : 'Browser · local'}</dd>
              <dt>UPTIME</dt>
              <dd>{stats ? uptime(stats.uptime_s) : 'connecting…'}</dd>
            </dl>
          </div>
        </div>
      </aside>

      <aside className={`jv-panel jv-now ${foldedNow ? 'jv-folded' : ''}`} aria-label="Now activity" aria-live="polite">
        <div className="jv-panel-head">
          <button type="button" className="jv-fold" onClick={onFoldNow} aria-expanded={!foldedNow}>
            <h2>Now</h2>
            <span className="jv-sum">{statusText}</span>
            <ChevronDown className="jv-chev" size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="jv-tiny-btn"
            onClick={onOpenLogs}
            title="Open full searchable activity log"
          >
            Logs
          </button>
        </div>
        <div className="jv-body">
          <div>
            <ol className="jv-feed">
              {(stats?.actions ?? []).slice(0, foldedSpotify ? 5 : 2).map((a) => (
                <li key={a.id}>
                  <b>{a.tool.replace(/_/g, ' ')}</b>
                  <time>{ago(a.ts)}</time>
                  <span title={a.result}>{a.result}</span>
                </li>
              ))}
              {!stats?.actions?.length && <li className="jv-hint">No actions yet. Ask E.D.I.T.H. to run a task.</li>}
            </ol>
          </div>
        </div>
      </aside>

      <SpotifyMiniPlayer variant="hud" folded={foldedSpotify} onToggleFold={onFoldSpotify} />
    </div>
  );
}
