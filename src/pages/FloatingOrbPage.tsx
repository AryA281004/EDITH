import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { ACCENTS, type Accent } from '../components/hud/HudMeters';
import { EXECUTION_MODE_META, type ExecutionMode } from '../lib/computerUse';
import { NeuralOrb } from '../lib/neuralOrb';
import { OrbParams, type OrbState } from '../lib/orbStates';

type OrbVisualState = 'idle' | 'active' | 'approval' | 'paused';

const HUD_SETTINGS_KEY = 'edith.hud.settings.v6';

function readHudAccentHex(): string {
  try {
    const raw = localStorage.getItem(HUD_SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { accent?: string };
      if (parsed.accent && parsed.accent in ACCENTS) {
        return ACCENTS[parsed.accent as Accent].c;
      }
    }
  } catch {
    // ignore storage errors
  }
  return ACCENTS.crimson.c;
}

const STATE_TO_NEURAL: Record<OrbVisualState, OrbState> = {
  idle: 'idle',
  active: 'tool',
  approval: 'wake',
  paused: 'idle',
};

interface Particle2D {
  x: number;
  y: number;
  z: number;
  phase: number;
  size: number;
}

function makeParticleCloud(count = 260): Particle2D[] {
  const pts: Particle2D[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i += 1) {
    const y = 1 - (i / (count - 1)) * 2;
    const radius = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = golden * i;
    const jitter = 0.86 + ((i * 73) % 100) / 360;
    pts.push({
      x: Math.cos(theta) * radius * jitter,
      y: y * jitter,
      z: Math.sin(theta) * radius * jitter,
      phase: (i * 0.37) % (Math.PI * 2),
      size: i % 9 === 0 ? 1.7 : i % 3 === 0 ? 1.15 : 0.75,
    });
  }
  return pts;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function drawParticleFallback(
  ctx: CanvasRenderingContext2D,
  size: number,
  tSec: number,
  particles: Particle2D[],
  accent: string,
  state: OrbVisualState,
): void {
  ctx.clearRect(0, 0, size, size);
  const cx = size / 2;
  const cy = size / 2;
  const speed = state === 'active' ? 1.25 : state === 'approval' ? 0.95 : state === 'paused' ? 0.16 : 0.42;
  const pulse =
    state === 'active'
      ? 1 + 0.08 * Math.sin(tSec * 5.2)
      : state === 'approval'
        ? 1 + 0.09 * Math.sin(tSec * 4.1)
        : 1 + 0.03 * Math.sin(tSec * 2.1);
  const rBase = size * 0.27 * pulse;
  const [cr, cg, cb] = hexToRgb(accent);

  // Soft transparent atmospheric glow
  const glow = ctx.createRadialGradient(cx, cy, rBase * 0.05, cx, cy, rBase * 1.9);
  glow.addColorStop(0, `rgba(${cr}, ${cg}, ${cb}, ${state === 'paused' ? 0.32 : 0.62})`);
  glow.addColorStop(0.38, `rgba(${cr}, ${cg}, ${cb}, ${state === 'paused' ? 0.12 : 0.24})`);
  glow.addColorStop(1, `rgba(${cr}, ${cg}, ${cb}, 0)`);
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(cx, cy, rBase * 1.9, 0, Math.PI * 2);
  ctx.fill();

  const yaw = tSec * speed;
  const pitch = 0.35 + 0.14 * Math.sin(tSec * 0.7);
  const cyw = Math.cos(yaw);
  const syw = Math.sin(yaw);
  const cpt = Math.cos(pitch);
  const spt = Math.sin(pitch);

  const projected: Array<{ sx: number; sy: number; depth: number; size: number; a: number }> = [];
  for (let i = 0; i < particles.length; i += 1) {
    const p = particles[i];
    const warp = state === 'active' ? 0.08 * Math.sin(tSec * 4.5 + p.phase) : 0.025 * Math.sin(tSec * 1.8 + p.phase);
    const px = p.x * (1 + warp);
    const py = p.y * (1 + warp);
    const pz = p.z * (1 + warp);

    const x1 = px * cyw + pz * syw;
    const z1 = -px * syw + pz * cyw;
    const y2 = py * cpt - z1 * spt;
    const z2 = py * spt + z1 * cpt;

    const persp = 3.2 / (3.2 - z2);
    const sx = cx + x1 * rBase * persp;
    const sy = cy + y2 * rBase * persp;
    const depth = (z2 + 1.2) / 2.4;
    const alpha = Math.max(0.08, Math.min(1, 0.18 + depth * depth * (state === 'paused' ? 0.55 : 0.92)));
    projected.push({ sx, sy, depth, size: p.size * (0.7 + depth * 0.75), a: alpha });
  }

  projected.sort((a, b) => a.depth - b.depth);
  for (let i = 0; i < projected.length; i += 1) {
    const q = projected[i];
    const boost = q.depth > 0.7 ? 95 : q.depth > 0.45 ? 45 : 0;
    const pr = Math.min(255, cr + boost);
    const pg = Math.min(255, cg + boost);
    const pb = Math.min(255, cb + boost);
    ctx.fillStyle = `rgba(${pr}, ${pg}, ${pb}, ${q.a.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(q.sx, q.sy, q.size, 0, Math.PI * 2);
    ctx.fill();
  }

  // Hot white core sparkle like the NeuralOrb center
  const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, rBase * 0.42);
  core.addColorStop(0, `rgba(255, 255, 255, ${state === 'paused' ? 0.25 : 0.65})`);
  core.addColorStop(0.5, `rgba(${cr}, ${cg}, ${cb}, ${state === 'paused' ? 0.12 : 0.28})`);
  core.addColorStop(1, `rgba(${cr}, ${cg}, ${cb}, 0)`);
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(cx, cy, rBase * 0.42, 0, Math.PI * 2);
  ctx.fill();
}

export function FloatingOrbPage() {
  const navigate = useNavigate();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const orbStateRef = useRef<OrbVisualState>('idle');
  const accentRef = useRef<string>(readHudAccentHex());
  const [orbState, setOrbState] = useState<OrbVisualState>('idle');
  const [mode, setMode] = useState<ExecutionMode>('dry_run');
  const [consentGranted, setConsentGranted] = useState(false);
  const [tooltip, setTooltip] = useState('E.D.I.T.H. — Click for Quick Bar, right-click for Voice');
  const isElectron = typeof window !== 'undefined' && Boolean(window.edithDesktop?.isDesktopApp);

  useEffect(() => {
    orbStateRef.current = orbState;
  }, [orbState]);

  useEffect(() => {
    const syncAccent = () => {
      accentRef.current = readHudAccentHex();
    };
    window.addEventListener('storage', syncAccent);
    const id = window.setInterval(syncAccent, 3000);
    return () => {
      window.removeEventListener('storage', syncAccent);
      window.clearInterval(id);
    };
  }, []);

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
          policy?: { mode?: ExecutionMode; hostedCaptureConsent?: boolean };
          session?: { phase?: string; statusMessage?: string } | null;
        };
        const currentMode = data.policy?.mode || 'dry_run';
        const consent = Boolean(data.policy?.hostedCaptureConsent);
        setMode(currentMode);
        setConsentGranted(consent);
        const phase = data.session?.phase || '';
        const flags = [
          currentMode === 'dry_run' ? 'DRY-RUN' : '',
          !consent ? 'VISION OFF' : '',
        ].filter(Boolean).join(' · ');
        const suffix = flags ? ` [${flags}]` : '';
        if (hasApproval || phase === 'awaiting_approval') {
          setOrbState('approval');
          setTooltip(`E.D.I.T.H. — Approval required${suffix}`);
        } else if (phase === 'paused') {
          setOrbState('paused');
          setTooltip(`E.D.I.T.H. — Paused${suffix}`);
        } else if (
          phase === 'observe' ||
          phase === 'plan' ||
          phase === 'validate' ||
          phase === 'execute' ||
          phase === 'verify'
        ) {
          setOrbState('active');
          setTooltip((data.session?.statusMessage || `E.D.I.T.H. — Active (${EXECUTION_MODE_META[currentMode].label})`) + suffix);
        } else {
          setOrbState('idle');
          setTooltip(`E.D.I.T.H. (${EXECUTION_MODE_META[currentMode].label})${suffix} — Click for Quick Bar, right-click for Voice`);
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

  // WebGL2 NeuralOrb particle-cloud loop (with automatic 2D particle-cloud fallback)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const webglOrb = NeuralOrb.create(canvas, { maxGrains: 18_000, maxDust: 1_800 });
    const ctx2d = webglOrb ? null : canvas.getContext('2d');
    const fallbackCloud = webglOrb ? null : makeParticleCloud(260);
    const orbParams = new OrbParams(0.32);

    let raf = 0;
    let lastT = 0;
    let stateSince = 0;
    let prevState: OrbVisualState = 'idle';

    const frame = (nowMs: number) => {
      raf = requestAnimationFrame(frame);
      const st = orbStateRef.current;
      if (st !== prevState) {
        prevState = st;
        stateSince = nowMs;
      }

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cssSize = canvas.clientWidth || 120;
      const targetPx = Math.round(cssSize * dpr);
      if (canvas.width !== targetPx || canvas.height !== targetPx) {
        canvas.width = targetPx;
        canvas.height = targetPx;
      }

      const tSec = nowMs / 1000;
      const dt = lastT ? (nowMs - lastT) / 1000 : 0.016;
      lastT = nowMs;
      const accent =
        st === 'approval' ? '#f59e0b' : st === 'paused' ? '#94a3b8' : accentRef.current;

      if (webglOrb && !webglOrb.contextLost) {
        const neuralState = STATE_TO_NEURAL[st];
        const energyPulse =
          st === 'active'
            ? 0.28 + 0.18 * Math.sin(tSec * 4.8)
            : st === 'approval'
              ? 0.25 + 0.22 * Math.sin(tSec * 4.2)
              : st === 'paused'
                ? 0
                : 0.06 + 0.04 * Math.sin(tSec * 1.9);
        canvas.dataset.orbRenderer = 'webgl2-neural';
        webglOrb.render({
          t: tSec,
          dt,
          params: orbParams.step(neuralState, dt),
          stateAge: (nowMs - stateSince) / 1000,
          amp: st === 'active' ? energyPulse : 0,
          listen: st === 'approval' ? energyPulse : st === 'idle' ? energyPulse * 0.6 : 0,
          peak: st === 'active' || st === 'approval' ? energyPulse * 0.85 : 0.04,
          bands: [energyPulse * 0.55, energyPulse * 0.4, energyPulse * 0.3],
          sinceWake: st === 'approval' ? (nowMs - stateSince) / 1000 : -1,
          sinceDone: -1,
          accent,
        });
        return;
      }

      if (ctx2d && fallbackCloud) {
        canvas.dataset.orbRenderer = '2d-particle-cloud';
        ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawParticleFallback(ctx2d, cssSize, tSec, fallbackCloud, accent, st);
      }
    };

    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      webglOrb?.dispose();
    };
  }, []);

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

  const warnTag = mode === 'dry_run' ? 'DRY' : !consentGranted ? 'BLIND' : null;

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
      <div className="relative w-[120px] h-[120px] flex items-center justify-center">
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          data-testid="floating-neural-orb-canvas"
          className="w-[120px] h-[120px] pointer-events-none block"
          style={{
            maskImage: 'radial-gradient(circle at center, #000 56%, transparent 98%)',
            WebkitMaskImage: 'radial-gradient(circle at center, #000 56%, transparent 98%)',
          }}
        />

        <button
          type="button"
          onClick={handleClick}
          onContextMenu={handleContextMenu}
          title={tooltip}
          aria-label={`E.D.I.T.H. Floating Orb (${orbState}, ${mode}, vision=${consentGranted ? 'on' : 'off'})`}
          className="absolute w-14 h-14 rounded-full cursor-pointer transition-transform hover:scale-105 active:scale-95 focus:outline-none focus:ring-2 focus:ring-sky-400/70 bg-transparent border-0"
          style={
            isElectron
              ? ({ WebkitAppRegion: 'no-drag' } as React.CSSProperties)
              : undefined
          }
        />

        {warnTag && (
          <span
            aria-hidden="true"
            className="absolute bottom-1 left-1/2 -translate-x-1/2 px-1.5 py-[1px] rounded text-[8px] font-bold tracking-wider pointer-events-none"
            style={{
              background: 'rgba(10, 14, 23, 0.92)',
              color: '#fbbf24',
              border: '1px solid rgba(251, 191, 36, 0.5)',
            }}
          >
            {warnTag}
          </span>
        )}
      </div>
    </div>
  );
}
