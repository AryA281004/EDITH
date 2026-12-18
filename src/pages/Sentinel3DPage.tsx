import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { AudioLines, SlidersHorizontal, ChevronDown, ChevronUp } from 'lucide-react';
import { SentinelCanvas, type SentinelCameraPreset } from '../components/SentinelCanvas';
import type { HudPhase } from '../lib/orbStates';

const THEME_OPTIONS = [
  { id: 'crimson', label: 'Stark Crimson', color: '#ff2a1f' },
  { id: 'cyan', label: 'E.D.I.T.H. Cyan', color: '#3ee6ff' },
  { id: 'gold', label: 'Mark Gold', color: '#ffc247' },
  { id: 'emerald', label: 'Emerald', color: '#3dffa8' },
  { id: 'violet', label: 'Violet', color: '#b388ff' },
] as const;

const PHASE_OPTIONS: Array<{ id: HudPhase; label: string }> = [
  { id: 'idle', label: 'Standby' },
  { id: 'listening', label: 'Listening' },
  { id: 'thinking', label: 'Thinking' },
  { id: 'speaking', label: 'Speaking' },
];

const CAMERA_PRESETS: Array<{ id: SentinelCameraPreset; label: string }> = [
  { id: 'hero', label: 'Hero Bust' },
  { id: 'wide', label: 'Wide Terrain' },
  { id: 'core', label: 'Cranial Core' },
  { id: 'orbit', label: 'Auto Orbit' },
];

export function Sentinel3DPage() {
  const navigate = useNavigate();
  const [accentIdx, setAccentIdx] = useState(0);
  const [phase, setPhase] = useState<HudPhase>('listening');
  const [preset, setPreset] = useState<SentinelCameraPreset>('hero');
  const [wireframeDensity, setWireframeDensity] = useState(1);
  const [controlsOpen, setControlsOpen] = useState(true);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest('input, select, textarea')) return;
      if (e.key.toLowerCase() === 'h') {
        setControlsOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const currentTheme = THEME_OPTIONS[accentIdx];
  const simulatedAudio = phase === 'speaking' ? 0.72 : phase === 'thinking' ? 0.55 : phase === 'listening' ? 0.25 : 0.08;

  return (
    <div
      className="relative w-full h-full min-h-[540px] overflow-hidden select-none"
      style={{ background: '#030306', color: '#eef2f7' }}
    >
      {/* Full-viewport interactive Sentinel 3D canvas */}
      <SentinelCanvas
        accent={currentTheme.color}
        phase={phase}
        audioLevel={simulatedAudio}
        wireframeDensity={wireframeDensity}
        cameraPreset={preset}
        interactive={true}
      />

      {/* Top Overlay Header (no backdrop-filter to preserve crisp WebGL FPS) */}
      <div className="absolute top-4 left-5 right-5 z-10 flex items-start justify-between pointer-events-none">
        <div className="pointer-events-auto">
          <div
            className="font-display text-sm sm:text-base font-bold tracking-[0.28em] uppercase"
            style={{ color: currentTheme.color }}
          >
            Sentinel 3D Core
          </div>
          <div className="text-xs hud-mono mt-0.5 text-slate-400">
            Awaken Avatar · Drag to rotate bust · Press H to toggle controls
          </div>
        </div>

        <button
          type="button"
          onClick={() => navigate('/')}
          className="pointer-events-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border cursor-pointer"
          style={{
            background: 'rgba(8, 10, 16, 0.88)',
            borderColor: 'rgba(255, 255, 255, 0.16)',
            color: '#f8fafc',
          }}
        >
          <AudioLines size={13} style={{ color: currentTheme.color }} />
          <span>Voice HUD</span>
        </button>
      </div>

      {/* Single Collapsible Bottom Control Dock */}
      <div className="absolute bottom-5 left-1/2 -translate-x-1/2 z-10 w-[min(780px,calc(100%-24px))]">
        {!controlsOpen ? (
          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => setControlsOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border text-xs font-semibold cursor-pointer"
              style={{
                background: 'rgba(8, 10, 16, 0.9)',
                borderColor: 'rgba(255, 255, 255, 0.16)',
              }}
            >
              <SlidersHorizontal size={13} style={{ color: currentTheme.color }} />
              <span>Show Controls</span>
              <ChevronUp size={13} />
            </button>
          </div>
        ) : (
          <div
            className="rounded-2xl border p-3.5 space-y-3"
            style={{
              background: 'rgba(8, 10, 16, 0.9)',
              borderColor: 'rgba(255, 255, 255, 0.15)',
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Theme Swatches */}
              <div className="flex items-center gap-2">
                <span className="text-[11px] hud-mono uppercase text-slate-400 mr-1">Theme</span>
                {THEME_OPTIONS.map((t, idx) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setAccentIdx(idx)}
                    aria-label={t.label}
                    aria-pressed={accentIdx === idx}
                    className="w-6 h-6 rounded-full cursor-pointer transition-transform"
                    style={{
                      background: t.color,
                      border: accentIdx === idx ? '2px solid #ffffff' : '2px solid transparent',
                      transform: accentIdx === idx ? 'scale(1.12)' : 'scale(1)',
                    }}
                  />
                ))}
              </div>

              {/* Phase Simulation */}
              <div className="flex items-center gap-1 flex-wrap">
                {PHASE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setPhase(opt.id)}
                    className="px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer border"
                    style={{
                      borderColor: phase === opt.id ? currentTheme.color : 'rgba(255,255,255,0.12)',
                      background: phase === opt.id ? 'rgba(255,255,255,0.08)' : 'transparent',
                      color: phase === opt.id ? '#ffffff' : '#94a3b8',
                    }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => setControlsOpen(false)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs text-slate-300 border border-white/15 cursor-pointer hover:text-white"
                aria-label="Hide controls"
              >
                <span>Hide</span>
                <ChevronDown size={13} />
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/10">
              {/* Camera Presets */}
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[11px] hud-mono uppercase text-slate-400 mr-1">Camera</span>
                {CAMERA_PRESETS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setPreset(c.id)}
                    className="px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer border"
                    style={{
                      borderColor: preset === c.id ? currentTheme.color : 'rgba(255,255,255,0.12)',
                      background: preset === c.id ? 'rgba(255,255,255,0.08)' : 'transparent',
                      color: preset === c.id ? '#ffffff' : '#94a3b8',
                    }}
                  >
                    {c.label}
                  </button>
                ))}
              </div>

              {/* Terrain Wireframe Density */}
              <label className="flex items-center gap-2 text-xs text-slate-300">
                <span className="text-[11px] hud-mono uppercase text-slate-400">Terrain</span>
                <input
                  type="range"
                  min={0.2}
                  max={1.6}
                  step={0.1}
                  value={wireframeDensity}
                  onChange={(e) => setWireframeDensity(Number(e.target.value))}
                  style={{ accentColor: currentTheme.color }}
                />
              </label>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
