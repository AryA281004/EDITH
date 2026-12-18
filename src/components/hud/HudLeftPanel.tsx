import type React from 'react';
import { ChevronDown, CloudSun, Compass, MapPin, RotateCcw } from 'lucide-react';
import { EDITH_CAPABILITIES } from '../../lib/localContext';
import type { HudLine, LeftTab, LocalContextPayload, MachineStats } from './HudMeters';

interface HudLeftPanelProps {
  leftTab: LeftTab;
  setLeftTab: (tab: LeftTab) => void;
  folded: boolean;
  onToggleFold: () => void;
  onClearTranscript: () => void;
  log: HudLine[];
  logRef: React.RefObject<HTMLDivElement | null>;
  localCtx: LocalContextPayload | null;
  stats: MachineStats | null;
  cityInput: string;
  setCityInput: (city: string) => void;
  locating: boolean;
  onDetectGps: () => void;
  onSetCity: (city: string) => void;
  onRunPrompt: (prompt: string) => void;
  onOpenDashboard: () => void;
}

export function HudLeftPanel({
  leftTab,
  setLeftTab,
  folded,
  onToggleFold,
  onClearTranscript,
  log,
  logRef,
  localCtx,
  stats,
  cityInput,
  setCityInput,
  locating,
  onDetectGps,
  onSetCity,
  onRunPrompt,
  onOpenDashboard,
}: HudLeftPanelProps) {
  const wx = localCtx?.weather;
  const op = localCtx?.operator;
  const msgCount = log.filter((l) => l.role !== 'system').length;

  const selectTab = (tab: LeftTab) => {
    setLeftTab(tab);
    if (folded) onToggleFold();
  };

  return (
    <aside className={`jv-panel jv-log ${folded ? 'jv-folded' : ''}`} aria-label="Transcript and operator briefing">
      {folded ? (
        <button
          type="button"
          className="jv-fold"
          onClick={onToggleFold}
          aria-expanded={false}
          aria-label="Expand transcript panel"
        >
          <h2>{leftTab === 'transcript' ? 'Transcript' : leftTab === 'info' ? 'Local Info' : 'What I Do'}</h2>
          <span className="jv-sum">{msgCount > 0 ? `${msgCount} msgs` : 'Standby'}</span>
          <ChevronDown className="jv-chev" size={16} aria-hidden="true" />
        </button>
      ) : (
        <div className="jv-panel-head">
          <div className="jv-tabs" role="tablist" aria-label="HUD left panel view">
            <button
              type="button"
              role="tab"
              aria-selected={leftTab === 'transcript'}
              className={leftTab === 'transcript' ? 'on' : ''}
              onClick={() => selectTab('transcript')}
            >
              Transcript
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={leftTab === 'info'}
              className={leftTab === 'info' ? 'on' : ''}
              onClick={() => selectTab('info')}
            >
              Local Info
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={leftTab === 'capabilities'}
              className={leftTab === 'capabilities' ? 'on' : ''}
              onClick={() => selectTab('capabilities')}
            >
              What I Do
            </button>
          </div>
          <div className="jv-panel-actions">
            {leftTab === 'transcript' && (
              <button
                type="button"
                className="jv-tiny-btn"
                data-testid="hud-clear-transcript"
                onClick={onClearTranscript}
                title="Clear transcript and start fresh"
                aria-label="Clear transcript and start new session"
              >
                <RotateCcw size={11} aria-hidden="true" />
                <span>New</span>
              </button>
            )}
            <button
              type="button"
              className="jv-fold-mini"
              data-testid="hud-fold-transcript"
              onClick={onToggleFold}
              aria-expanded={true}
              aria-label="Collapse transcript panel"
              title="Close panel"
            >
              <ChevronDown className="jv-chev" size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      <div className="jv-body">
        {leftTab === 'transcript' && (
          <div ref={logRef} className="jv-log-body" aria-live="polite">
            {!log.some((l) => l.role !== 'system') && (
              <p className="jv-hint">
                Press <kbd>Space</kbd> or tap the core, then speak. You can also type below.
              </p>
            )}
            {log.map((l, i) => (
              <p key={i} className={`jv-line jv-${l.role}`}>
                <b>{l.role === 'user' ? 'You' : l.role === 'edith' ? 'E.D.I.T.H.' : 'System'}</b>
                {l.text || <span className="jv-dots" aria-label="thinking">···</span>}
              </p>
            ))}
          </div>
        )}

        {leftTab === 'info' && (
          <div className="jv-info-body">
            <div className="jv-wx-card">
              <div className="jv-wx-top">
                <div className="jv-wx-loc">
                  <MapPin size={13} />
                  <span>{wx?.location || 'Detecting location…'}</span>
                </div>
                <button
                  type="button"
                  className="jv-tiny-btn"
                  onClick={onDetectGps}
                  disabled={locating}
                  title="Use exact browser GPS coordinates"
                >
                  <Compass size={12} />
                  <span>{locating ? 'Locating…' : 'GPS'}</span>
                </button>
              </div>

              {wx?.temperatureC !== undefined ? (
                <div className="jv-wx-main">
                  <div className="jv-wx-temp">
                    <CloudSun size={20} />
                    <strong>{wx.temperatureC}°C</strong>
                  </div>
                  <div className="jv-wx-meta">
                    <span>{wx.condition || 'Clear'}</span>
                    <small>
                      Feels {wx.feelsLikeC ?? wx.temperatureC}° · H:{wx.todayHighC ?? '--'}° L:{wx.todayLowC ?? '--'}°
                    </small>
                    <small>
                      Wind {wx.windKmh ?? '--'} km/h · Humidity {wx.humidityPct ?? '--'}%
                    </small>
                  </div>
                </div>
              ) : (
                <p className="jv-hint">Set a city below or allow GPS for live telemetry.</p>
              )}

              <form
                className="jv-city-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  const clean = cityInput.trim();
                  if (clean) onSetCity(clean);
                }}
              >
                <input
                  value={cityInput}
                  onChange={(e) => setCityInput(e.target.value)}
                  placeholder="Set city (e.g. San Francisco, Mumbai)"
                />
                <button type="submit" disabled={!cityInput.trim()}>
                  Set
                </button>
              </form>
            </div>

            <dl className="jv-op-dl">
              <dt>Timezone</dt>
              <dd>{wx?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone}</dd>
              <dt>Memories</dt>
              <dd>{op?.memoriesCount ?? stats?.memoriesCount ?? 0} saved</dd>
              <dt>Reminders</dt>
              <dd>{op?.remindersPending ?? stats?.remindersPending ?? 0} active</dd>
              <dt>Apps</dt>
              <dd>{op ? `${op.appsArmed}/${op.appsTotal} armed` : `${stats?.appsArmed ?? 0} armed`}</dd>
              <dt>Slack Bot</dt>
              <dd>{op?.slackConnected ? 'Socket Connected' : 'Standby'}</dd>
            </dl>
          </div>
        )}

        {leftTab === 'capabilities' && (
          <div className="jv-cap-list">
            {EDITH_CAPABILITIES.map((cap) => (
              <div key={cap.id} className="jv-cap-item">
                <div className="jv-cap-head">
                  <b>{cap.title}</b>
                  <button
                    type="button"
                    className="jv-tiny-btn"
                    onClick={() => onRunPrompt(cap.samplePrompt)}
                  >
                    Run
                  </button>
                </div>
                <p>{cap.summary}</p>
              </div>
            ))}
            <button type="button" className="jv-full-link" onClick={onOpenDashboard}>
              Open Full Dashboard &amp; Weather Brief
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
