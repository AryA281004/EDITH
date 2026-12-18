import { useEffect, useState } from 'react';
import { useAppStore } from '../lib/store';

interface PulseState {
  status: 'online' | 'thinking' | 'working' | 'offline';
  activeAgents: number;
}

export function SystemPulse() {
  const isStreaming = useAppStore((s) => s.isStreaming);
  const [pulse, setPulse] = useState<PulseState>({ status: 'online', activeAgents: 0 });

  useEffect(() => {
    let active = true;
    const check = async () => {
      try {
        const res = await fetch('/api/edith/agents');
        if (!active) return;
        if (!res.ok) {
          setPulse({ status: 'offline', activeAgents: 0 });
          return;
        }
        const data = (await res.json()) as { runs?: { status?: string }[] };
        const running = (data.runs || []).filter(
          (r) => r.status === 'running' || r.status === 'queued',
        ).length;
        setPulse({
          status: running > 0 ? 'working' : 'online',
          activeAgents: running,
        });
      } catch {
        if (active) setPulse({ status: 'offline', activeAgents: 0 });
      }
    };

    void check();
    const id = setInterval(() => void check(), 6000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);

  const effectiveStatus = isStreaming ? 'thinking' : pulse.status;

  if (effectiveStatus === 'thinking' || effectiveStatus === 'working') {
    return (
      <div
        className="fixed top-0 left-0 right-0 z-50 h-[3px] overflow-hidden pointer-events-none"
        style={{ background: 'var(--color-accent-subtle)' }}
        aria-label={`E.D.I.T.H. ${effectiveStatus}${pulse.activeAgents > 0 ? ` (${pulse.activeAgents} agents)` : ''}`}
      >
        <div
          className="h-full w-1/3 pulse-travel"
          style={{
            background: 'linear-gradient(90deg, transparent, var(--color-accent), transparent)',
            boxShadow: '0 0 12px var(--color-accent)',
          }}
        />
      </div>
    );
  }

  return (
    <div
      className="fixed top-0 left-0 right-0 z-50 h-[2px] pointer-events-none transition-colors duration-300"
      style={{
        background: effectiveStatus === 'offline' ? '#ef4444' : 'var(--color-accent)',
        opacity: effectiveStatus === 'offline' ? 0.6 : 0.4,
      }}
      aria-label={`E.D.I.T.H. ${effectiveStatus}`}
    />
  );
}
