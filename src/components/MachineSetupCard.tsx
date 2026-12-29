import { AlertCircle, Check, ExternalLink, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';

export interface MachineSetupCardProps {
  osLabel: string;
  accessibilityReady: boolean;
  accessibilityHint?: string;
  screenRecordingReady: boolean;
  screenRecordingHint?: string;
  onRefresh: () => Promise<void> | void;
  isElectronDesktop: boolean;
  orbVisible: boolean;
  onToggleOrb?: () => Promise<void> | void;
}

export function detectMachineOsLabel(
  electronPlatform?: string | null,
  companionOsVersion?: string | null,
): string {
  const hint = `${electronPlatform || ''} ${companionOsVersion || ''}`.toLowerCase();
  if (hint.includes('win')) return 'Windows';
  if (hint.includes('darwin') || hint.includes('mac')) return 'macOS';
  if (hint.includes('linux')) return 'Linux';

  if (typeof navigator !== 'undefined') {
    const ua = navigator.userAgent.toLowerCase();
    if (ua.includes('win')) return 'Windows';
    if (ua.includes('mac')) return 'macOS';
    if (ua.includes('linux')) return 'Linux';
  }
  return 'Desktop';
}

export function MachineSetupCard({
  osLabel,
  accessibilityReady,
  accessibilityHint,
  screenRecordingReady,
  screenRecordingHint,
  onRefresh,
  isElectronDesktop,
  orbVisible,
  onToggleOrb,
}: MachineSetupCardProps) {
  const [refreshing, setRefreshing] = useState(false);
  const allReady = accessibilityReady && screenRecordingReady;

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      window.setTimeout(() => setRefreshing(false), 350);
    }
  };

  return (
    <section
      aria-label="Setup on this machine"
      className="rounded-2xl border px-4 py-3.5 transition-colors"
      style={{
        background: 'linear-gradient(180deg, rgba(14, 21, 31, 0.92) 0%, rgba(10, 14, 20, 0.96) 100%)',
        borderColor: 'rgba(148, 163, 184, 0.16)',
      }}
      data-testid="machine-setup-card"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          {allReady ? (
            <Check size={15} className="shrink-0 text-emerald-400" strokeWidth={2.5} aria-hidden="true" />
          ) : (
            <AlertCircle size={15} className="shrink-0 text-amber-400" strokeWidth={2.2} aria-hidden="true" />
          )}
          <div className="flex items-baseline gap-2 min-w-0 flex-wrap">
            <h2 className="text-sm font-medium tracking-normal text-slate-100" style={{ letterSpacing: '0.01em' }}>
              Setup on this machine
            </h2>
            <span className="text-xs hud-mono text-slate-400">({osLabel})</span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isElectronDesktop && onToggleOrb ? (
            <button
              type="button"
              onClick={() => void onToggleOrb()}
              aria-pressed={orbVisible}
              className="px-2.5 py-1 rounded-lg border text-[11px] hud-mono transition-colors cursor-pointer"
              style={{
                borderColor: orbVisible ? 'rgba(56, 189, 248, 0.5)' : 'rgba(148, 163, 184, 0.22)',
                background: orbVisible ? 'rgba(56, 189, 248, 0.12)' : 'transparent',
                color: orbVisible ? '#38bdf8' : '#94a3b8',
              }}
            >
              {orbVisible ? 'Orb On' : 'Show Orb'}
            </button>
          ) : (
            <Link
              to="/orb"
              className="flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] hud-mono text-slate-300 hover:text-sky-300 transition-colors"
              style={{ borderColor: 'rgba(148, 163, 184, 0.22)' }}
              title="Preview desktop Floating Orb"
            >
              <span>Floating Orb</span>
              <ExternalLink size={11} />
            </Link>
          )}

          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            aria-label="Refresh machine setup checks"
            title="Refresh machine setup checks"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800/60 transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      <ul className="mt-3 space-y-2 text-[13px]">
        <li className="flex items-center justify-between gap-3">
          <span className="flex items-center gap-2.5 min-w-0">
            {accessibilityReady ? (
              <Check size={14} className="shrink-0 text-emerald-400" strokeWidth={2.5} aria-hidden="true" />
            ) : (
              <AlertCircle size={14} className="shrink-0 text-amber-400" strokeWidth={2.1} aria-hidden="true" />
            )}
            <span className={accessibilityReady ? 'text-slate-100' : 'text-slate-300'}>
              Accessibility (click and type)
            </span>
          </span>
          {!accessibilityReady && accessibilityHint && (
            <span className="text-[11px] hud-mono text-slate-500 shrink-0 hidden sm:inline">
              {accessibilityHint}
            </span>
          )}
        </li>

        <li className="flex items-center justify-between gap-3">
          <span className="flex items-center gap-2.5 min-w-0">
            {screenRecordingReady ? (
              <Check size={14} className="shrink-0 text-emerald-400" strokeWidth={2.5} aria-hidden="true" />
            ) : (
              <AlertCircle size={14} className="shrink-0 text-amber-400" strokeWidth={2.1} aria-hidden="true" />
            )}
            <span className={screenRecordingReady ? 'text-slate-100' : 'text-slate-300'}>
              Screen Recording (see the screen)
            </span>
          </span>
          {!screenRecordingReady && screenRecordingHint && (
            <span className="text-[11px] hud-mono text-slate-500 shrink-0 hidden sm:inline">
              {screenRecordingHint}
            </span>
          )}
        </li>
      </ul>
    </section>
  );
}
