import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { Monitor, OctagonX, Pause, Play } from 'lucide-react';
import { EXECUTION_MODE_META, type ComputerSessionSnapshot } from '../lib/computerUse';

/**
 * Compact floating companion bar shown ONLY when a Computer Use session is actively
 * running, paused, or awaiting approval outside /computer.
 */
export function ComputerOverlay() {
  const navigate = useNavigate();
  const location = useLocation();
  const [session, setSession] = useState<ComputerSessionSnapshot | null>(null);

  useEffect(() => {
    let active = true;
    const poll = async () => {
      try {
        const res = await fetch('/api/computer/status');
        if (!res.ok) return;
        const data = (await res.json()) as { session?: ComputerSessionSnapshot | null };
        if (active) setSession(data.session ?? null);
      } catch {
        // ignore transient poll failures
      }
    };
    void poll();
    const id = window.setInterval(poll, 2200);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, []);

  if (location.pathname === '/computer') return null;
  if (!session) return null;
  const visiblePhases = new Set(['observe', 'understand', 'plan', 'validate', 'execute', 'verify', 'awaiting_approval', 'paused']);
  if (!visiblePhases.has(session.phase)) return null;

  const meta = EXECUTION_MODE_META[session.mode];
  if (!meta) return null;

  const handleStop = async () => {
    await fetch('/api/computer/session/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Stopped from floating overlay' }),
    });
    setSession(null);
  };

  const handleTogglePause = async () => {
    const endpoint = session.phase === 'paused' ? '/api/computer/session/resume' : '/api/computer/session/pause';
    const res = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const d = (await res.json().catch(() => null)) as { session?: ComputerSessionSnapshot } | null;
    if (d?.session) setSession(d.session);
  };

  return (
    <div
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2.5 px-3 py-2 rounded-2xl border shadow-2xl backdrop-blur-xl max-w-[92vw]"
      style={{
        background: 'var(--color-surface)',
        borderColor: meta.color,
        color: 'var(--color-text)',
      }}
    >
      <button
        type="button"
        onClick={() => navigate('/computer')}
        className="flex items-center gap-2 min-w-0 text-left cursor-pointer"
      >
        <Monitor size={15} style={{ color: meta.color }} className="shrink-0" />
        <span
          className="text-[10px] font-semibold hud-mono px-1.5 py-0.5 rounded shrink-0"
          style={{ color: meta.color, border: `1px solid ${meta.color}` }}
        >
          {meta.badge}
        </span>
        <span className="text-xs truncate max-w-[180px] sm:max-w-[260px]">
          {session.statusMessage || session.task}
        </span>
      </button>

      <button
        type="button"
        onClick={handleTogglePause}
        className="p-1.5 rounded-lg border cursor-pointer shrink-0"
        style={{ borderColor: 'var(--color-border)' }}
        aria-label={session.phase === 'paused' ? 'Resume computer session' : 'Pause computer session'}
      >
        {session.phase === 'paused' ? <Play size={13} /> : <Pause size={13} />}
      </button>

      <button
        type="button"
        onClick={handleStop}
        className="p-1.5 rounded-lg border cursor-pointer shrink-0 text-red-400"
        style={{ borderColor: 'rgba(248,113,113,0.45)' }}
        aria-label="Emergency Stop"
        title="Emergency Stop (Esc twice)"
      >
        <OctagonX size={13} />
      </button>
    </div>
  );
}
