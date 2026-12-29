import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { EXECUTION_MODE_META, type ExecutionMode } from '../lib/computerUse';

type OrbVisualState = 'idle' | 'active' | 'approval' | 'paused';

export function FloatingOrbPage() {
  const navigate = useNavigate();
  const [orbState, setOrbState] = useState<OrbVisualState>('idle');
  const [mode, setMode] = useState<ExecutionMode>('dry_run');
  const [tooltip, setTooltip] = useState('E.D.I.T.H. — Click for Quick Bar, right-click for Voice');
  const isElectron = typeof window !== 'undefined' && Boolean(window.edithDesktop?.isDesktopApp);

  const pollStatus = useCallback(async () => {
    try {
      const [statusRes, aprRes] = await Promise.all([
        fetch('/api/computer/status'),
        fetch('/api/edith/approvals'),
      ]);
      let hasApproval = false;
      if (aprRes.ok) {
        const aprData = (await aprRes.json()) as {
          approvals?: Array<{ action_type?: string }>;
        };
        hasApproval = (aprData.approvals || []).some((a) => a.action_type === 'computer_action');
      }
      if (statusRes.ok) {
        const data = (await statusRes.json()) as {
          policy?: { mode?: ExecutionMode };
          session?: { phase?: string; statusMessage?: string } | null;
        };
        const currentMode = data.policy?.mode || 'dry_run';
        setMode(currentMode);
        const phase = data.session?.phase || '';
        if (hasApproval || phase === 'awaiting_approval') {
          setOrbState('approval');
          setTooltip('E.D.I.T.H. — Approval required (click to review)');
        } else if (phase === 'paused') {
          setOrbState('paused');
          setTooltip('E.D.I.T.H. — Paused');
        } else if (phase === 'running' || phase === 'observing' || phase === 'acting') {
          setOrbState('active');
          setTooltip(data.session?.statusMessage || `E.D.I.T.H. — Active (${EXECUTION_MODE_META[currentMode].label})`);
        } else {
          setOrbState('idle');
          setTooltip(`E.D.I.T.H. (${EXECUTION_MODE_META[currentMode].label}) — Click for Quick Bar, right-click for Voice`);
        }
      }
    } catch {
      // keep previous visual state silently
    }
  }, []);

  useEffect(() => {
    void pollStatus();
    const id = window.setInterval(() => void pollStatus(), 2000);
    return () => window.clearInterval(id);
  }, [pollStatus]);

  const handleClick = () => {
    if (window.edithDesktop?.toggleLauncher) {
      void window.edithDesktop.toggleLauncher('toggle_visibility');
    } else {
      navigate('/computer');
    }
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    if (window.edithDesktop?.toggleLauncher) {
      void window.edithDesktop.toggleLauncher('toggle_live');
    } else {
      navigate('/launcher');
    }
  };

  const palette =
    orbState === 'approval'
      ? { ring: '#f59e0b', core: 'radial-gradient(circle at 35% 30%, #fde68a 0%, #f59e0b 48%, #78350f 100%)', glow: 'rgba(245, 158, 11, 0.45)' }
      : orbState === 'active'
        ? { ring: '#38bdf8', core: 'radial-gradient(circle at 35% 30%, #bae6fd 0%, #38bdf8 48%, #0c4a6e 100%)', glow: 'rgba(56, 189, 248, 0.5)' }
        : orbState === 'paused'
          ? { ring: '#94a3b8', core: 'radial-gradient(circle at 35% 30%, #cbd5e1 0%, #64748b 50%, #1e293b 100%)', glow: 'rgba(148, 163, 184, 0.25)' }
          : { ring: '#34d399', core: 'radial-gradient(circle at 35% 30%, #67e8f9 0%, #0284c7 45%, #0a101d 100%)', glow: 'rgba(56, 189, 248, 0.28)' };

  return (
    <div
      className="w-screen h-screen flex items-center justify-center bg-transparent select-none overflow-hidden"
      style={
        isElectron
          ? ({ WebkitAppRegion: 'drag' } as React.CSSProperties)
          : undefined
      }
      data-testid="floating-orb-surface"
    >
      <div
        className="relative flex items-center justify-center rounded-full p-2"
        style={{
          boxShadow: `0 0 22px ${palette.glow}`,
          borderRadius: '9999px',
        }}
      >
        <span
          aria-hidden="true"
          className={`absolute inset-1 rounded-full border-2 ${orbState === 'active' || orbState === 'approval' ? 'animate-ping opacity-35' : 'opacity-45'}`}
          style={{ borderColor: palette.ring }}
        />

        <button
          type="button"
          onClick={handleClick}
          onContextMenu={handleContextMenu}
          title={tooltip}
          aria-label={`E.D.I.T.H. Floating Orb (${orbState}, ${mode})`}
          className="relative w-12 h-12 rounded-full border border-white/25 cursor-pointer transition-transform hover:scale-105 active:scale-95 focus:outline-none focus:ring-2 focus:ring-sky-400"
          style={{
            background: palette.core,
            ...(isElectron ? ({ WebkitAppRegion: 'no-drag' } as React.CSSProperties) : {}),
          }}
        >
          <span
            aria-hidden="true"
            className="absolute inset-2 rounded-full border border-white/40"
          />
          <span
            aria-hidden="true"
            className="block w-2.5 h-2.5 rounded-full mx-auto bg-white/90 shadow-sm"
          />
        </button>
      </div>
    </div>
  );
}
