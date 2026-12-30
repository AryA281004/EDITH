import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  Box,
  Disc3,
  Eye,
  History,
  LayoutGrid,
  Mic,
  MicOff,
  Monitor,
  Send,
  Settings2,
  Shield,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { toast } from 'sonner';
import '../styles/hud.css';
import { ApprovalBell } from '../components/ApprovalBell';
import { SentinelHead, type SentinelLoadInfo } from '../components/SentinelHead';
import {
  SentinelTransitionCanvas,
  type SentinelAnchors,
  type TransitionStateRef,
} from '../components/SentinelTransitionCanvas';
import { VisionMode } from '../components/VisionMode';
import { HudLeftPanel } from '../components/hud/HudLeftPanel';
import {
  ACCENTS,
  HUD_DEFAULTS,
  type HudLine,
  type HudSettings,
  type LeftTab,
  type LocalContextPayload,
  type MachineStats,
} from '../components/hud/HudMeters';
import { HudSettingsDrawer } from '../components/hud/HudSettingsDrawer';
import { HudSystemPanel } from '../components/hud/HudSystemPanel';
import { normalizeTranscript, prepareAudioClipForStt, sliceRingBuffer } from '../lib/audioStt';
import {
  cleanForSpeech,
  extractWakeWord,
  isBargeIn,
  isEchoText,
  isStopCommand,
  NEW_CHAT_REGEX,
  stripEchoText,
} from '../lib/echoFilter';
import { extractSpeakableChunk } from '../lib/fastReflex';
import {
  computeVocalFrameMetrics,
  extractAudioBands,
  HandyVadStateMachine,
  shouldForwardLiveAudio,
} from '../lib/handyVad';
import {
  encodeFloat32ToPcm16Base64,
  PcmAudioQueue,
  playHudCue,
  streamSpeakPcm,
} from '../lib/liveVoiceClient';
import { NeuralOrb } from '../lib/neuralOrb';
import { drawSphere, fire, makeMesh } from '../lib/neuralSphere';
import { OrbParams, resolveOrbState, splitStatusFrames, type Effort, type HudPhase, type OrbState } from '../lib/orbStates';
import { useAppStore } from '../lib/store';
import { extractVoiceSignature } from '../lib/voicePrint';

const HUD_SETTINGS_KEY = 'edith.hud.settings.v6';
const LEGACY_V5_KEY = 'edith.hud.settings.v5';
const LEGACY_V4_KEY = 'edith.hud.settings.v4';
const LEGACY_SETTINGS_KEY = 'edith.hud.settings.v3';
const HUD_LOG_KEY = 'edith.hud.log';
const HUD_FOLDED_KEY = 'edith.hud.folded.v1';
const CITY_STORAGE_KEY = 'edith.city';
const FOLLOW_UP_MS = 30_000;
const MAX_UTTERANCE_MS = 20_000;

function loadHudSettings(): HudSettings {
  try {
    const v6 = localStorage.getItem(HUD_SETTINGS_KEY);
    if (v6) return { ...HUD_DEFAULTS, ...(JSON.parse(v6) as Partial<HudSettings>) };

    const v5Raw = localStorage.getItem(LEGACY_V5_KEY);
    if (v5Raw) {
      const prev = JSON.parse(v5Raw) as Partial<HudSettings>;
      const migrated: HudSettings = {
        ...HUD_DEFAULTS,
        ...prev,
        ears: prev.ears === 'live' ? 'live' : 'wispr',
        engine: 'edith',
        speakReplies: true,
      };
      localStorage.setItem(HUD_SETTINGS_KEY, JSON.stringify(migrated));
      return migrated;
    }

    const v4Raw = localStorage.getItem(LEGACY_V4_KEY);
    if (v4Raw) {
      const prev = JSON.parse(v4Raw) as Partial<HudSettings>;
      const migrated: HudSettings = {
        ...HUD_DEFAULTS,
        ...prev,
        visualMode: prev.visualMode === 'sentinel' ? 'sentinel' : 'orb',
        ears: 'wispr',
        engine: 'edith',
        speakReplies: true,
        pauseMs: HUD_DEFAULTS.pauseMs,
        sensitivity: HUD_DEFAULTS.sensitivity,
      };
      localStorage.setItem(HUD_SETTINGS_KEY, JSON.stringify(migrated));
      return migrated;
    }

    const v3Raw = localStorage.getItem(LEGACY_SETTINGS_KEY);
    if (v3Raw) {
      const prev = JSON.parse(v3Raw) as Partial<HudSettings>;
      const migrated: HudSettings = {
        ...HUD_DEFAULTS,
        ...prev,
        visualMode: prev.visualMode === 'sentinel' ? 'sentinel' : 'orb',
        ears: 'wispr',
        engine: 'edith',
        speakReplies: true,
        pauseMs: HUD_DEFAULTS.pauseMs,
        sensitivity: HUD_DEFAULTS.sensitivity,
        accent: prev.accent && prev.accent !== 'cyan' ? prev.accent : 'crimson',
      };
      localStorage.setItem(HUD_SETTINGS_KEY, JSON.stringify(migrated));
      return migrated;
    }
    return HUD_DEFAULTS;
  } catch {
    return HUD_DEFAULTS;
  }
}

function pickBrowserVoice(name: string): SpeechSynthesisVoice | undefined {
  if (typeof speechSynthesis === 'undefined') return undefined;
  const voices = speechSynthesis.getVoices();
  if (name) return voices.find((v) => v.name === name);
  return (
    voices.find((v) => /Natural/i.test(v.name) && /^en/i.test(v.lang)) ||
    voices.find((v) => /en-GB/i.test(v.lang)) ||
    voices.find((v) => /^en/i.test(v.lang))
  );
}

const registeredWorkletContexts = new WeakSet<AudioContext>();

export function EdithHudPage() {
  const navigate = useNavigate();
  const setAppModel = useAppStore((s) => s.setSelectedModel);

  const [settings, setSettings] = useState<HudSettings>(loadHudSettings);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const update = (patch: Partial<HudSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem(HUD_SETTINGS_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      if (patch.model) setAppModel(patch.model);
      return next;
    });
  };

  const [phase, setPhase] = useState<HudPhase>('idle');
  const phaseRef = useRef<HudPhase>('idle');
  const go = useCallback((p: HudPhase) => {
    phaseRef.current = p;
    setPhase(p);
  }, []);

  const [log, setLog] = useState<HudLine[]>(() => {
    try {
      const saved = localStorage.getItem(HUD_LOG_KEY);
      if (saved) return JSON.parse(saved) as HudLine[];
    } catch {
      // ignore
    }
    return [];
  });

  const say = useCallback((line: HudLine) => {
    setLog((prev) => {
      const next = [...prev.slice(-60), line];
      try {
        localStorage.setItem(HUD_LOG_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const [leftTab, setLeftTab] = useState<LeftTab>('transcript');
  const [localCtx, setLocalCtx] = useState<LocalContextPayload | null>(null);
  const [cityInput, setCityInput] = useState(() => {
    try {
      return localStorage.getItem(CITY_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });
  const [locating, setLocating] = useState(false);

  const [draft, setDraft] = useState('');
  const [heardLive, setHeardLive] = useState('');
  const [sttMs, setSttMs] = useState<number | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [vision, setVision] = useState(false);
  const [sentinelPulse, setSentinelPulse] = useState(0);
  const [sentinelLoad, setSentinelLoad] = useState<SentinelLoadInfo>({
    stage: 'scripts',
    progress: 0,
    ready: false,
    error: null,
  });
  const [sentinelTimedOut, setSentinelTimedOut] = useState(false);
  const [sentinelReloadKey, setSentinelReloadKey] = useState(0);
  const [awakenPending, setAwakenPending] = useState(false);
  const [reducedMotion] = useState(() => {
    try {
      return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      return false;
    }
  });
  const sentinelBgRef = useRef<HTMLDivElement | null>(null);
  const transitionRef = useRef<TransitionStateRef>({
    progress: 0,
    dir: 0,
    active: false,
  });
  const anchorsRef = useRef<SentinelAnchors>({
    headCx: 0.5,
    headCy: 0.34,
    headRx: 0.085,
    headRy: 0.17,
    neckCx: 0.5,
    neckCy: 0.56,
    chestCx: 0.5,
    chestCy: 0.85,
    leftEyeX: 0.47,
    leftEyeY: 0.34,
    rightEyeX: 0.53,
    rightEyeY: 0.34,
  });

  const [stats, setStats] = useState<MachineStats | null>(null);
  const [computerMode, setComputerMode] = useState<'dry_run' | 'guide' | 'background' | 'drive'>('dry_run');
  const [computerConsent, setComputerConsent] = useState(false);
  const liveFrameTimerRef = useRef<number | null>(null);
  const computerConsentRef = useRef(false);
  const [cpuHist, setCpuHist] = useState<number[]>([]);
  const [now, setNow] = useState(() => new Date());
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [awakeUntil, setAwakeUntil] = useState(0);
  const [folded, setFolded] = useState<Record<string, boolean>>(() => {
    try {
      const saved = localStorage.getItem(HUD_FOLDED_KEY);
      if (saved) return JSON.parse(saved) as Record<string, boolean>;
    } catch {
      // ignore
    }
    return {};
  });
  const fold = (k: string) =>
    setFolded((f) => {
      const next = { ...f, [k]: !f[k] };
      try {
        localStorage.setItem(HUD_FOLDED_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });

  // Audio & recognition refs
  const coreBtnRef = useRef<HTMLButtonElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const micAnalyserRef = useRef<AnalyserNode | null>(null);
  const outAnalyserRef = useRef<AnalyserNode | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const liveWsRef = useRef<WebSocket | null>(null);
  const liveReadyRef = useRef(false);
  const sttWsRef = useRef<WebSocket | null>(null);
  const sttReadyRef = useRef(false);
  const sttTurnStartRef = useRef(0);
  const liveOutCtxRef = useRef<AudioContext | null>(null);
  const liveQueueRef = useRef<PcmAudioQueue | null>(null);
  const liveUserLineRef = useRef('');
  const liveEdithLineRef = useRef('');
  const liveTurnStartRef = useRef(0);
  const liveVoiceUntilRef = useRef(0);
  const ttsAbortRef = useRef<AbortController | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const recogRef = useRef<any>(null);
  const liveDraftRef = useRef('');
  const pcmRingRef = useRef<{ buf: Float32Array; pos: number; rate: number; stop: () => void } | null>(null);
  const handyVadRef = useRef(new HandyVadStateMachine());
  const vadFinishingRef = useRef(false);
  const levelRef = useRef(0);
  const runIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const spokenRef = useRef('');
  const saidHistoryRef = useRef<Array<{ text: string; at: number }>>([]);
  const spokeAtRef = useRef(0);
  const awakeRef = useRef(0);
  const historyRef = useRef<Array<{ role: 'user' | 'assistant'; content: string }>>([]);
  const heardRef = useRef<(said: string) => void>(() => {});
  const bargeRef = useRef<() => void>(() => {});

  const orbRef = useRef({
    effort: 'easy' as Effort,
    tools: 0,
    wakeAt: -Infinity,
    doneAt: -Infinity,
    errorAt: -Infinity,
  });

  const orbBeat = useCallback((k: 'wakeAt' | 'doneAt' | 'errorAt') => {
    orbRef.current[k] = performance.now();
  }, []);

  const markSpoke = () => {
    spokeAtRef.current = Date.now();
    if (spokenRef.current) {
      saidHistoryRef.current = [
        ...saidHistoryRef.current.filter((x) => Date.now() - x.at < 20_000),
        { text: spokenRef.current, at: Date.now() },
      ];
    }
  };

  const fetchStats = useCallback(async () => {
    try {
      const r = await fetch('/api/edith/stats');
      if (!r.ok) return;
      const d = (await r.json()) as MachineStats;
      setStats(d);
      setCpuHist((h) => [...h.slice(-38), d.cpu]);
    } catch {
      // ignore transient network failure
    }
  }, []);

  const fetchLocalContext = useCallback(async (opts?: { lat?: number; lon?: number; city?: string }) => {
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
      const data = (await r.json()) as LocalContextPayload;
      setLocalCtx(data);
    } catch {
      // ignore transient error
    }
  }, []);

  const detectGpsLocation = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      toast.info('Browser geolocation unavailable; using server location.');
      void fetchLocalContext({ city: cityInput });
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        try {
          localStorage.removeItem(CITY_STORAGE_KEY);
        } catch {
          // ignore
        }
        setCityInput('');
        void fetchLocalContext({ lat: pos.coords.latitude, lon: pos.coords.longitude });
        toast.success('GPS coordinates locked.');
      },
      () => {
        setLocating(false);
        toast.info('GPS permission declined; showing city/IP weather.');
        void fetchLocalContext({ city: cityInput });
      },
      { timeout: 6000, maximumAge: 180_000 },
    );
  }, [cityInput, fetchLocalContext]);

  useEffect(() => {
    void fetchStats();
    const id = window.setInterval(() => void fetchStats(), 3000);
    const savedCity = (() => {
      try {
        return localStorage.getItem(CITY_STORAGE_KEY) || '';
      } catch {
        return '';
      }
    })();
    void fetchLocalContext(savedCity ? { city: savedCity } : undefined);
    const locTimer = window.setInterval(() => {
      void fetchLocalContext(savedCity ? { city: savedCity } : undefined);
    }, 300_000);

    fetch('/api/edith/health')
      .then((r) => r.json())
      .then((d: { providers?: { gemini?: boolean } }) => {
        if (d.providers && !d.providers.gemini) {
          setSettings((prev) => ({
            ...prev,
            engine: prev.engine === 'edith' ? 'browser' : prev.engine,
            ears: prev.ears !== 'browser' ? 'browser' : prev.ears,
          }));
        }
      })
      .catch(() => {});

    return () => {
      clearInterval(id);
      clearInterval(locTimer);
    };
  }, [fetchLocalContext, fetchStats]);

  const ensureOutAudio = useCallback(() => {
    const outCtx = liveOutCtxRef.current ?? new AudioContext();
    liveOutCtxRef.current = outCtx;
    if (outCtx.state === 'suspended') void outCtx.resume().catch(() => {});
    if (!outAnalyserRef.current || outAnalyserRef.current.context !== outCtx) {
      const an = outCtx.createAnalyser();
      an.fftSize = 1024;
      an.smoothingTimeConstant = 0.72;
      an.connect(outCtx.destination);
      outAnalyserRef.current = an;
    }
    return { outCtx, outAnalyser: outAnalyserRef.current };
  }, []);

  const unlockAudio = useCallback(() => {
    try {
      const ctx = ctxRef.current ?? new AudioContext();
      ctxRef.current = ctx;
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
      ensureOutAudio();
    } catch {
      // ignore if AudioContext unavailable
    }
  }, [ensureOutAudio]);

  const interrupt = useCallback(() => {
    runIdRef.current++;
    abortRef.current?.abort();
    abortRef.current = null;
    ttsAbortRef.current?.abort();
    ttsAbortRef.current = null;
    liveQueueRef.current?.clear();
    try {
      sourceRef.current?.stop();
    } catch {
      // ignore
    }
    sourceRef.current = null;
    if (audioElRef.current) {
      try {
        audioElRef.current.pause();
        audioElRef.current.src = '';
      } catch {
        // ignore
      }
      audioElRef.current = null;
    }
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
    orbRef.current.tools = 0;
  }, []);

  const playAudioBlob = useCallback(async (blob: Blob, runId: number) => {
    if (runId !== runIdRef.current) return;
    try {
      const ctx = ctxRef.current ?? new AudioContext();
      ctxRef.current = ctx;
      if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
      if (ctx.state === 'running') {
        const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
        if (runId !== runIdRef.current) return;
        const src = ctx.createBufferSource();
        src.buffer = buf;
        const an = ctx.createAnalyser();
        an.fftSize = 1024;
        src.connect(an);
        an.connect(ctx.destination);
        outAnalyserRef.current = an;
        sourceRef.current = src;
        await new Promise<void>((resolve) => {
          src.onended = () => {
            if (sourceRef.current === src) sourceRef.current = null;
            resolve();
          };
          src.start();
        });
        return;
      }
    } catch {
      // Fall through to HTMLAudioElement playback
    }

    if (runId !== runIdRef.current) return;
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    audioElRef.current = audio;
    await new Promise<void>((resolve) => {
      const cleanup = () => {
        if (audioElRef.current === audio) audioElRef.current = null;
        URL.revokeObjectURL(url);
        resolve();
      };
      audio.onended = cleanup;
      audio.onerror = cleanup;
      void audio.play().catch(cleanup);
    });
  }, []);

  const playBrowserSpeech = useCallback((text: string, runId: number) => {
    if (typeof speechSynthesis === 'undefined') return Promise.resolve();
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(guard);
        resolve();
      };
      const guard = window.setTimeout(done, Math.max(4500, text.length * 140));
      const u = new SpeechSynthesisUtterance(text);
      const voice = pickBrowserVoice(settingsRef.current.browserVoice);
      if (voice) u.voice = voice;
      u.rate = settingsRef.current.rate;
      u.onend = done;
      u.onerror = done;
      if (runId !== runIdRef.current) {
        done();
        return;
      }
      speechSynthesis.speak(u);
    });
  }, []);

  const shouldUseNeuralTts = useCallback(() => {
    const s = settingsRef.current;
    if (s.engine === 'edith') return true;
    return typeof speechSynthesis === 'undefined' || speechSynthesis.getVoices().length === 0;
  }, []);

  const prefetchSpeakBlob = useCallback(async (sentence: string, force = false): Promise<Blob | null> => {
    const s = settingsRef.current;
    if (!force && !shouldUseNeuralTts()) return null;
    try {
      const ac = new AbortController();
      const timer = window.setTimeout(() => ac.abort(), 15000);
      const r = await fetch('/api/edith/speak', {
        method: 'POST',
        signal: ac.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: sentence, voice: s.geminiVoice }),
      });
      window.clearTimeout(timer);
      if (r.ok) return await r.blob();
    } catch {
      // Fallback gracefully to browser voice
    }
    return null;
  }, [shouldUseNeuralTts]);

  const speakSentence = useCallback(
    async (sentence: string, runId: number, prefetched?: Promise<Blob | null>) => {
      if (runId !== runIdRef.current) return;
      if (shouldUseNeuralTts()) {
        if (prefetched) {
          const blob = await prefetched;
          if (blob && runId === runIdRef.current) {
            await playAudioBlob(blob, runId);
            return;
          }
        }
        try {
          const { outCtx, outAnalyser } = ensureOutAudio();
          const ac = new AbortController();
          ttsAbortRef.current = ac;
          const ok = await streamSpeakPcm({
            text: sentence,
            voice: settingsRef.current.geminiVoice,
            rate: settingsRef.current.rate,
            ctx: outCtx,
            analyser: outAnalyser,
            signal: ac.signal,
            isCancelled: () => runId !== runIdRef.current,
          });
          if (ttsAbortRef.current === ac) ttsAbortRef.current = null;
          if (ok || runId !== runIdRef.current) return;
        } catch {
          // Fall back to unary WAV / browser speech
        }
        const blob = await prefetchSpeakBlob(sentence, true);
        if (blob && runId === runIdRef.current) {
          await playAudioBlob(blob, runId);
          return;
        }
      }
      await playBrowserSpeech(sentence, runId);
    },
    [ensureOutAudio, playAudioBlob, playBrowserSpeech, prefetchSpeakBlob, shouldUseNeuralTts],
  );

  const stopRecognition = useCallback(() => {
    try {
      recogRef.current?.abort();
    } catch {
      // ignore
    }
    recogRef.current = null;
  }, []);

  const isEcho = useCallback((heard: string): boolean => {
    const activeOrRecent =
      phaseRef.current === 'speaking' ||
      phaseRef.current === 'thinking' ||
      Date.now() - spokeAtRef.current < 1500;
    const recent = saidHistoryRef.current
      .filter((x) => Date.now() - x.at < 20_000)
      .map((x) => x.text);
    return isEchoText(heard, spokenRef.current, recent, activeOrRecent, phaseRef.current === 'listening');
  }, []);

  const startRecognition = useCallback(
    (captionsOnly = false): boolean => {
      if (recogRef.current) return true;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
      if (!SR) return false;

      const r = new SR();
      r.lang = settingsRef.current.lang;
      r.interimResults = true;
      r.continuous = true;
      let final = '';
      let interim = '';
      let timer: number | undefined;
      let uttFrom = -1;

      const commit = () => {
        timer = undefined;
        if (captionsOnly) return;
        const raw = `${final} ${interim}`.replace(/\s+/g, ' ').trim();
        const recent =
          phaseRef.current === 'speaking' ||
          phaseRef.current === 'thinking' ||
          Date.now() - spokeAtRef.current < 4000;
        const stripped = stripEchoText(raw, spokenRef.current, recent);
        const said = normalizeTranscript(stripped);
        final = '';
        interim = '';
        liveDraftRef.current = '';
        setHeardLive('');
        const ring = pcmRingRef.current;
        const from = uttFrom;
        uttFrom = -1;
        if (!said || isEcho(said)) return;

        if (ring && from >= 0 && stats?.voiceEnrolled) {
          const to = Math.min(ring.pos, from + ring.rate * 4);
          const len = Math.max(0, Math.floor(to - from));
          if (len >= ring.rate * 0.8) {
            const slice = sliceRingBuffer(ring.buf, ring.pos, from, from + len);
            const vector = extractVoiceSignature(slice, ring.rate);
            void fetch('/api/edith/voice/check', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ vector }),
            })
              .then((res) => res.json())
              .then((d: { owner?: boolean }) => {
                if (d.owner !== false) heardRef.current(said);
                else say({ role: 'system', text: `Ignored “${said}” (not owner voice).` });
              })
              .catch(() => heardRef.current(said));
            return;
          }
        }
        heardRef.current(said);
      };

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      r.onresult = (e: any) => {
        const ring = pcmRingRef.current;
        if (uttFrom < 0 && ring) uttFrom = Math.max(0, ring.pos - Math.round(ring.rate * 0.45));
        interim = '';
        let hasNewFinal = false;
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const t = e.results[i][0].transcript;
          if (e.results[i].isFinal) {
            final += ` ${t}`;
            hasNewFinal = true;
          } else {
            interim += t;
          }
        }
        const liveRaw = `${final} ${interim}`.replace(/\s+/g, ' ').trim();
        if (isEcho(liveRaw)) {
          final = '';
          interim = '';
          liveDraftRef.current = '';
          uttFrom = -1;
          return;
        }
        const normalizedLive = normalizeTranscript(liveRaw);
        liveDraftRef.current = normalizedLive;
        setHeardLive(normalizedLive);

        if ((phaseRef.current === 'speaking' || phaseRef.current === 'thinking') && settingsRef.current.bargeIn) {
          if (isStopCommand(normalizedLive) || isBargeIn(normalizedLive, spokenRef.current)) {
            bargeRef.current();
          }
        }

        if (!captionsOnly) {
          window.clearTimeout(timer);
          const waitMs =
            hasNewFinal && !interim.trim()
              ? Math.min(180, settingsRef.current.pauseMs)
              : settingsRef.current.pauseMs;
          timer = window.setTimeout(commit, waitMs);
        }
      };

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      r.onerror = (e: any) => {
        if (!captionsOnly && ['not-allowed', 'service-not-allowed', 'network'].includes(e.error)) {
          update({ ears: 'transcribe' });
          say({
            role: 'system',
            text: `Browser speech unavailable (${e.error}); switched to Server WAV capture.`,
          });
        }
      };

      r.onend = () => {
        if (recogRef.current === r) recogRef.current = null;
        const mode = settingsRef.current.ears;
        const wantSr = mode === 'browser' || mode === 'pinpoint';
        if (streamRef.current && wantSr && !vadFinishingRef.current) {
          window.setTimeout(() => {
            if (streamRef.current && (settingsRef.current.ears === 'browser' || settingsRef.current.ears === 'pinpoint')) {
              startRecognition(settingsRef.current.ears === 'pinpoint');
            }
          }, 220);
        } else {
          window.clearTimeout(timer);
          if (!captionsOnly) setHeardLive('');
        }
      };

      try {
        r.start();
        recogRef.current = r;
        return true;
      } catch {
        return false;
      }
    },
    [isEcho, say, stats?.voiceEnrolled],
  );

  const resumeListening = useCallback(() => {
    if (!streamRef.current) return go('idle');
    go('listening');
    liveDraftRef.current = '';
    setHeardLive('');
    handyVadRef.current.reset();
    vadFinishingRef.current = false;
    const ears = settingsRef.current.ears;
    if (ears === 'browser') {
      if (startRecognition(false)) return;
    } else if (ears === 'pinpoint') {
      startRecognition(true);
    }
  }, [go, startRecognition]);

  const respond = useCallback(
    async (text: string, opts?: { imageBase64?: string; speakOut?: boolean }) => {
      const s = settingsRef.current;
      const runId = ++runIdRef.current;
      const shouldSpeak = opts?.speakOut ?? (!!streamRef.current || s.speakReplies);

      if (NEW_CHAT_REGEX.test(text)) {
        historyRef.current = [];
        setLog([]);
        localStorage.removeItem(HUD_LOG_KEY);
        say({ role: 'edith', text: 'Starting a fresh session.' });
        if (shouldSpeak) {
          go('speaking');
          await speakSentence('Starting a fresh session.', runId);
          markSpoke();
        }
        resumeListening();
        return;
      }

      setLeftTab('transcript');
      say({ role: 'user', text });
      say({ role: 'edith', text: '' });
      go('thinking');
      orbRef.current.effort = 'easy';
      orbRef.current.tools = 0;

      const ac = new AbortController();
      abortRef.current = ac;
      historyRef.current.push({ role: 'user', content: text });

      let spoken = '';
      let pending = '';
      let rest = '';
      let full = '';
      let audioQueue = Promise.resolve();

      let firstSentence = true;
      const enqueueSpeech = (chunk: string) => {
        if (!shouldSpeak) return;
        const clean = cleanForSpeech(chunk, s.creator);
        if (!clean) return;
        spoken = spoken ? `${spoken} ${clean}` : clean;
        spokenRef.current = spoken;
        // Stream first clause immediately via /api/edith/speak-stream (~500ms first audio),
        // and prefetch subsequent clauses via /api/edith/speak in parallel so there are zero gaps.
        const prefetched = !firstSentence && shouldUseNeuralTts() ? prefetchSpeakBlob(clean, true) : undefined;
        firstSentence = false;
        audioQueue = audioQueue.then(async () => {
          if (runId !== runIdRef.current) return;
          if (phaseRef.current !== 'speaking') go('speaking');
          await speakSentence(clean, runId, prefetched);
        });
      };

      try {
        const res = await fetch('/api/edith/reply-stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ac.signal,
          body: JSON.stringify({
            message: text,
            history: historyRef.current.slice(-10),
            provider: s.provider,
            model: s.model === 'auto' ? undefined : s.model,
            channel: 'hud',
            callMe: s.callMe,
            replyStyle: s.replyStyle,
            lang: s.lang,
            voice: s.geminiVoice,
            imageBase64: opts?.imageBase64,
          }),
        });

        if (!res.ok || !res.body) {
          const errJson = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
          throw new Error(errJson.error || `HTTP ${res.status}`);
        }

        const reader = res.body.getReader();
        const dec = new TextDecoder();

        for (;;) {
          const { done, value } = await reader.read();
          if (done || runId !== runIdRef.current) break;
          const chunk = dec.decode(value, { stream: true });
          const parsed = splitStatusFrames(rest + chunk);
          rest = parsed.rest;

          for (const ev of parsed.events) {
            if (ev.type === 'effort') orbRef.current.effort = ev.level;
            else if (ev.type === 'tool') {
              orbRef.current.tools = Math.max(0, orbRef.current.tools + (ev.phase === 'start' ? 1 : -1));
              void fetchStats();
            } else if (ev.type === 'approval') {
              toast.info(`Approval required: ${ev.description}`);
              void fetchStats();
            } else if (ev.type === 'error') {
              orbBeat('errorAt');
            }
          }

          if (parsed.text) {
            full += parsed.text;
            pending += parsed.text;
            const shown = cleanForSpeech(full, s.creator);
            setLog((prev) => {
              const next = [...prev];
              next[next.length - 1] = { role: 'edith', text: shown };
              try {
                localStorage.setItem(HUD_LOG_KEY, JSON.stringify(next));
              } catch {
                // ignore
              }
              return next;
            });

            if (firstSentence && pending.length >= 34) {
              const firstChunk = extractSpeakableChunk(pending, 28);
              if (firstChunk) {
                enqueueSpeech(firstChunk.spoken);
                pending = firstChunk.rest;
              }
            }
            if (pending.length >= 110) {
              let extracted = extractSpeakableChunk(pending, 64);
              while (extracted && pending.length >= 110) {
                enqueueSpeech(extracted.spoken);
                pending = extracted.rest;
                extracted = extractSpeakableChunk(pending, 64);
              }
            }
          }
        }

        if (pending.trim()) enqueueSpeech(pending);
        await audioQueue;
        if (runId !== runIdRef.current) return;

        if (!full.trim()) {
          const fallbackText = `All systems nominal, ${s.callMe}.`;
          full = fallbackText;
          setLog((prev) => {
            const next = [...prev];
            if (next.length > 0 && next[next.length - 1].role === 'edith') {
              next[next.length - 1] = { role: 'edith', text: fallbackText };
            }
            return next;
          });
        }
        if (full) orbBeat('doneAt');
        orbRef.current.effort = 'easy';
        orbRef.current.tools = 0;
        historyRef.current.push({ role: 'assistant', content: cleanForSpeech(full) });
        awakeRef.current = Date.now() + FOLLOW_UP_MS;
        setAwakeUntil(awakeRef.current);
        markSpoke();
        void fetchStats();
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          orbBeat('errorAt');
          const msg = (err as Error).message || 'Unable to process command';
          setLog((prev) => {
            const next = [...prev];
            next[next.length - 1] = { role: 'edith', text: msg };
            return next;
          });
        }
      } finally {
        abortRef.current = null;
        if (runId === runIdRef.current) resumeListening();
      }
    },
    [fetchStats, go, orbBeat, prefetchSpeakBlob, resumeListening, say, shouldUseNeuralTts, speakSentence],
  );

  const handleHeard = useCallback(
    async (raw: string) => {
      let said = raw.trim();
      if (!said) return;

      if (phaseRef.current === 'thinking' || phaseRef.current === 'speaking') {
        if (!settingsRef.current.bargeIn) return;
        if (!isStopCommand(said) && !isBargeIn(said, spokenRef.current)) return;
        interrupt();
      }

      if (isStopCommand(said)) {
        resumeListening();
        return;
      }

      if (settingsRef.current.wakeWord) {
        const awake = Date.now() < awakeRef.current;
        const wake = extractWakeWord(said);
        if (!awake && !wake.matched) {
          say({ role: 'system', text: `Ignored “${said}” (say “E.D.I.T.H.” first, or turn off Wake word in Settings).` });
          resumeListening();
          return;
        }
        if (!awake) orbBeat('wakeAt');
        said = wake.stripped;
      }

      await respond(said, { speakOut: true });
    },
    [interrupt, orbBeat, respond, resumeListening, say],
  );

  heardRef.current = (s) => void handleHeard(s);
  bargeRef.current = () => {
    interrupt();
    resumeListening();
  };

  const finishUtterance = useCallback(
    async (startSample?: number) => {
      if (vadFinishingRef.current) return;
      vadFinishingRef.current = true;
      const captionBackup = liveDraftRef.current;
      liveDraftRef.current = '';
      setHeardLive('');
      stopRecognition();
      go('thinking');

      const ring = pcmRingRef.current;
      if (!ring) {
        resumeListening();
        return;
      }

      const endSample = ring.pos;
      const fromSample =
        typeof startSample === 'number' && startSample >= 0
          ? startSample
          : Math.max(0, endSample - Math.round(ring.rate * 5));

      const rawPcm = sliceRingBuffer(ring.buf, ring.pos, fromSample, endSample);
      const clip = prepareAudioClipForStt(rawPcm, ring.rate);

      if (!clip) {
        if (captionBackup && !isEcho(captionBackup)) {
          await handleHeard(captionBackup);
        } else {
          resumeListening();
        }
        return;
      }

      if (stats?.voiceEnrolled && rawPcm.length >= ring.rate * 0.7) {
        try {
          const vector = extractVoiceSignature(rawPcm.subarray(0, Math.min(rawPcm.length, ring.rate * 4)), ring.rate);
          const vRes = await fetch('/api/edith/voice/check', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ vector }),
          });
          if (vRes.ok) {
            const vData = (await vRes.json()) as { owner?: boolean };
            if (vData.owner === false) {
              say({ role: 'system', text: 'Ignored utterance (speaker voiceprint mismatch).' });
              resumeListening();
              return;
            }
          }
        } catch {
          // Proceed if voiceprint check unavailable
        }
      }

      try {
        const r = await fetch('/api/edith/transcribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            audioBase64: clip.wavBase64,
            mimeType: clip.mimeType,
            lang: settingsRef.current.lang,
            callMe: settingsRef.current.callMe,
            mode: 'command',
          }),
        });
        if (!r.ok) throw new Error(`Transcribe ${r.status}`);
        const d = (await r.json()) as { text?: string; latencyMs?: number };
        if (typeof d.latencyMs === 'number') setSttMs(d.latencyMs);
        const transcript = (d.text || '').trim() || captionBackup;
        if (!transcript || isEcho(transcript)) {
          resumeListening();
          return;
        }
        await handleHeard(transcript);
      } catch (e) {
        if (captionBackup && !isEcho(captionBackup)) {
          await handleHeard(captionBackup);
          return;
        }
        orbBeat('errorAt');
        say({ role: 'system', text: `Transcription notice: ${(e as Error).message}` });
        resumeListening();
      }
    },
    [go, handleHeard, isEcho, orbBeat, resumeListening, say, stats?.voiceEnrolled, stopRecognition],
  );

  const stopSttSocket = useCallback(() => {
    sttReadyRef.current = false;
    if (sttWsRef.current) {
      try {
        sttWsRef.current.close();
      } catch {
        // ignore
      }
      sttWsRef.current = null;
    }
  }, []);

  const connectSttSocket = useCallback(() => {
    stopSttSocket();
    const s = settingsRef.current;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const qs = new URLSearchParams({
      lang: s.lang,
      callMe: s.callMe,
      pauseMs: String(Math.max(260, Math.min(1200, s.pauseMs))),
    });
    const ws = new WebSocket(`${proto}//${window.location.host}/api/edith/stt-live?${qs.toString()}`);
    sttWsRef.current = ws;
    sttTurnStartRef.current = 0;

    ws.onmessage = (ev) => {
      if (sttWsRef.current !== ws) return;
      let msg: { type?: string; text?: string; message?: string };
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }

      if (msg.type === 'ready') {
        sttReadyRef.current = true;
        playHudCue(ctxRef.current, 'wake');
        if (phaseRef.current !== 'speaking' && phaseRef.current !== 'thinking') go('listening');
      } else if (msg.type === 'interim' && msg.text) {
        if (isEcho(msg.text)) return;
        if (!sttTurnStartRef.current) sttTurnStartRef.current = Date.now();
        liveDraftRef.current = msg.text;
        setHeardLive(msg.text);
        if ((phaseRef.current === 'speaking' || phaseRef.current === 'thinking') && settingsRef.current.bargeIn) {
          if (isStopCommand(msg.text) || isBargeIn(msg.text, spokenRef.current)) {
            bargeRef.current();
          }
        }
      } else if (msg.type === 'final' && msg.text) {
        const clean = msg.text.trim();
        const tStart = sttTurnStartRef.current;
        sttTurnStartRef.current = 0;
        if (tStart > 0) setSttMs(Math.max(50, Date.now() - tStart));
        liveDraftRef.current = '';
        setHeardLive('');
        if (!clean || isEcho(clean)) return;
        playHudCue(ctxRef.current, 'commit');
        void handleHeard(clean);
      } else if (msg.type === 'error') {
        stopSttSocket();
        update({ ears: 'pinpoint' });
        say({ role: 'system', text: `Wispr Flow STT fallback (${msg.message || 'retrying'}); using Vocal VAD + Gemini.` });
        resumeListening();
      }
    };

    ws.onerror = () => {
      if (sttWsRef.current === ws && !sttReadyRef.current) {
        stopSttSocket();
        update({ ears: 'pinpoint' });
        resumeListening();
      }
    };

    ws.onclose = () => {
      if (sttWsRef.current === ws) {
        sttReadyRef.current = false;
        sttWsRef.current = null;
      }
    };
  }, [go, handleHeard, isEcho, resumeListening, say, stopSttSocket]);

  const refreshComputerStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/computer/status');
      if (!res.ok) return;
      const data = (await res.json()) as {
        policy?: { mode?: 'dry_run' | 'guide' | 'background' | 'drive'; hostedCaptureConsent?: boolean };
      };
      if (data.policy?.mode) setComputerMode(data.policy.mode);
      if (typeof data.policy?.hostedCaptureConsent === 'boolean') {
        setComputerConsent(data.policy.hostedCaptureConsent);
        computerConsentRef.current = data.policy.hostedCaptureConsent;
      }
    } catch {
      // ignore offline poll
    }
  }, []);

  useEffect(() => {
    void refreshComputerStatus();
    const id = window.setInterval(() => void refreshComputerStatus(), 5000);
    return () => window.clearInterval(id);
  }, [refreshComputerStatus]);

  const stopLiveSocket = useCallback(() => {
    liveReadyRef.current = false;
    if (liveFrameTimerRef.current) {
      window.clearInterval(liveFrameTimerRef.current);
      liveFrameTimerRef.current = null;
    }
    liveQueueRef.current?.clear();
    liveQueueRef.current = null;
    if (liveWsRef.current) {
      try {
        liveWsRef.current.close();
      } catch {
        // ignore
      }
      liveWsRef.current = null;
    }
  }, []);

  const connectLiveSocket = useCallback(() => {
    stopLiveSocket();
    const s = settingsRef.current;
    const { outCtx, outAnalyser } = ensureOutAudio();
    const queue = new PcmAudioQueue(outCtx, outAnalyser, 24000, s.rate);
    liveQueueRef.current = queue;

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const qs = new URLSearchParams({
      voice: s.geminiVoice,
      callMe: s.callMe,
      replyStyle: s.replyStyle,
      lang: s.lang,
    });
    const ws = new WebSocket(`${proto}//${window.location.host}/api/computer/live?${qs.toString()}`);
    liveWsRef.current = ws;
    liveUserLineRef.current = '';
    liveEdithLineRef.current = '';
    liveTurnStartRef.current = 0;

    ws.onmessage = (ev) => {
      if (liveWsRef.current !== ws) return;
      let msg: { type?: string; data?: string; text?: string; message?: string; name?: string; phase?: string };
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }

      if (msg.type === 'ready') {
        liveReadyRef.current = true;
        playHudCue(ctxRef.current, 'wake');
        go('listening');
        void refreshComputerStatus();
        const pushFrame = async () => {
          if (liveWsRef.current !== ws || ws.readyState !== WebSocket.OPEN) return;
          if (!computerConsentRef.current) return;
          if (window.edithDesktop?.captureDesktopFrame) {
            const snap = await window.edithDesktop.captureDesktopFrame().catch(() => null);
            if (snap?.ok && snap.dataUrl && ws.readyState === WebSocket.OPEN) {
              ws.send(
                JSON.stringify({
                  type: 'video',
                  data: snap.dataUrl,
                  width: snap.width || 1280,
                  height: snap.height || 720,
                  sentAt: Date.now(),
                }),
              );
              return;
            }
          }
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'sync_observation' }));
          }
        };
        void pushFrame();
        if (liveFrameTimerRef.current) window.clearInterval(liveFrameTimerRef.current);
        liveFrameTimerRef.current = window.setInterval(() => void pushFrame(), 1100);
      } else if (msg.type === 'user_interrupt') {
        queue.clear();
        say({ role: 'system', text: 'Paused — physical control yielded to you.' });
        if (streamRef.current) go('listening');
      } else if (msg.type === 'emergency_stop') {
        queue.clear();
        say({ role: 'system', text: `Stopped — ${msg.message || 'Emergency stop'}` });
        stopLiveSocket();
      } else if (msg.type === 'input_transcript' && msg.text) {
        liveEdithLineRef.current = '';
        liveTurnStartRef.current = Date.now();
        liveUserLineRef.current = `${liveUserLineRef.current} ${msg.text}`.replace(/\s+/g, ' ').trim();
        setHeardLive(liveUserLineRef.current);
        setLog((prev) => {
          const last = prev[prev.length - 1];
          if (last && last.role === 'user' && prev.length > 0 && liveUserLineRef.current.startsWith(last.text.slice(0, 8))) {
            return [...prev.slice(0, -1), { role: 'user', text: liveUserLineRef.current }];
          }
          return [...prev.slice(-60), { role: 'user', text: liveUserLineRef.current }];
        });
      } else if (msg.type === 'output_transcript' && msg.text) {
        liveUserLineRef.current = '';
        setHeardLive('');
        liveEdithLineRef.current = `${liveEdithLineRef.current}${msg.text}`;
        const cleanShown = cleanForSpeech(liveEdithLineRef.current, settingsRef.current.creator);
        spokenRef.current = cleanShown;
        setLog((prev) => {
          const last = prev[prev.length - 1];
          const next =
            last && last.role === 'edith'
              ? [...prev.slice(0, -1), { role: 'edith' as const, text: cleanShown }]
              : [...prev.slice(-60), { role: 'edith' as const, text: cleanShown }];
          try {
            localStorage.setItem(HUD_LOG_KEY, JSON.stringify(next));
          } catch {
            // ignore
          }
          return next;
        });
      } else if (msg.type === 'audio' && msg.data) {
        if (liveTurnStartRef.current > 0) {
          setSttMs(Math.max(40, Date.now() - liveTurnStartRef.current));
          liveTurnStartRef.current = 0;
        }
        queue.setPlaybackRate(settingsRef.current.rate);
        if (phaseRef.current !== 'speaking') go('speaking');
        if (settingsRef.current.speakReplies) {
          queue.enqueueBase64(msg.data);
        }
      } else if (msg.type === 'interrupted') {
        queue.clear();
        liveEdithLineRef.current = '';
        if (streamRef.current) go('listening');
      } else if (msg.type === 'turn_complete') {
        orbBeat('doneAt');
        markSpoke();
        liveEdithLineRef.current = '';
        void queue.waitForDrain().then(() => {
          if (liveWsRef.current === ws && streamRef.current) {
            go('listening');
          }
        });
        void fetchStats();
      } else if (msg.type === 'tool') {
        orbRef.current.tools = Math.max(0, orbRef.current.tools + (msg.phase === 'start' ? 1 : -1));
        if (msg.phase === 'end') void fetchStats();
      } else if (msg.type === 'error') {
        stopLiveSocket();
        update({ ears: 'wispr' });
        say({ role: 'system', text: `Live Duplex unavailable (${msg.message || 'fallback'}); switching to Wispr Flow STT.` });
        connectSttSocket();
      }
    };

    ws.onerror = () => {
      if (liveWsRef.current === ws && !liveReadyRef.current) {
        stopLiveSocket();
        update({ ears: 'wispr' });
        connectSttSocket();
      }
    };

    ws.onclose = () => {
      if (liveWsRef.current === ws) {
        liveReadyRef.current = false;
        liveWsRef.current = null;
      }
    };
  }, [connectSttSocket, ensureOutAudio, fetchStats, go, orbBeat, refreshComputerStatus, say, stopLiveSocket]);

  const startMic = useCallback(async () => {
    try {
      if (typeof speechSynthesis !== 'undefined') speechSynthesis.getVoices();
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
      const ctx = ctxRef.current ?? new AudioContext();
      ctxRef.current = ctx;
      await ctx.resume().catch(() => {});
      const mic = ctx.createAnalyser();
      mic.fftSize = 1024;
      mic.smoothingTimeConstant = 0.7;
      const src = ctx.createMediaStreamSource(stream);
      src.connect(mic);

      const mute = ctx.createGain();
      mute.gain.value = 0;

      let workletNode: AudioWorkletNode | null = null;
      let scriptNode: ScriptProcessorNode | null = null;

      const ring = {
        buf: new Float32Array(ctx.sampleRate * 24),
        pos: 0,
        rate: ctx.sampleRate,
        stop: () => {
          try {
            src.disconnect();
            workletNode?.disconnect();
            scriptNode?.disconnect();
            mute.disconnect();
          } catch {
            // ignore
          }
        },
      };
      handyVadRef.current.reset();
      vadFinishingRef.current = false;
      liveVoiceUntilRef.current = 0;

      const handlePcmFrame = (ch: Float32Array) => {
        for (let i = 0; i < ch.length; i++) {
          ring.buf[(ring.pos + i) % ring.buf.length] = ch[i];
        }
        ring.pos += ch.length;

        const nowMs = performance.now();
        const s = settingsRef.current;
        const vocal = computeVocalFrameMetrics(ch, ctx.sampleRate, s.sensitivity);

        // Vocal-Band VAD for fallback Pinpoint / PTT WAV modes
        if (
          phaseRef.current === 'listening' &&
          (s.ears === 'pinpoint' || s.ears === 'transcribe') &&
          !vadFinishingRef.current
        ) {
          const transition = handyVadRef.current.step({
            metrics: vocal,
            nowMs,
            ringPos: ring.pos,
            sampleRate: ctx.sampleRate,
            sensitivity: s.sensitivity,
            pauseMs: s.pauseMs,
          });
          if (transition === 'speech_end') {
            playHudCue(ctxRef.current, 'commit');
            void finishUtterance(handyVadRef.current.speechStartSample);
          }
        }

        // Wispr Flow Streaming STT WebSocket (un-chopped 16kHz PCM while listening)
        const sttWs = sttWsRef.current;
        if (s.ears === 'wispr' && sttWs && sttWs.readyState === WebSocket.OPEN && sttReadyRef.current) {
          const isSpeakingOut = phaseRef.current === 'speaking';
          const forward = shouldForwardLiveAudio({
            rms: vocal.rms,
            isVocal: vocal.isVocal,
            isSpeakingOut,
            bargeIn: s.bargeIn,
          });
          if (forward) {
            const b64 = encodeFloat32ToPcm16Base64(ch, ctx.sampleRate, 16000);
            if (b64) sttWs.send(JSON.stringify({ type: 'audio', data: b64 }));
          } else {
            const silent = new Float32Array(ch.length);
            const b64 = encodeFloat32ToPcm16Base64(silent, ctx.sampleRate, 16000);
            if (b64) sttWs.send(JSON.stringify({ type: 'audio', data: b64 }));
          }
        }

        // Live Duplex Mode (un-chopped 16kHz PCM while listening; only duck/gate during AI output)
        const ws = liveWsRef.current;
        if (s.ears === 'live' && ws && ws.readyState === WebSocket.OPEN && liveReadyRef.current) {
          const isSpeakingOut = phaseRef.current === 'speaking';
          const forward = shouldForwardLiveAudio({
            rms: vocal.rms,
            isVocal: vocal.isVocal,
            isSpeakingOut,
            bargeIn: s.bargeIn,
          });
          if (forward) {
            if (vocal.isVocal && !liveTurnStartRef.current) liveTurnStartRef.current = Date.now();
            const b64 = encodeFloat32ToPcm16Base64(ch, ctx.sampleRate, 16000);
            if (b64) ws.send(JSON.stringify({ type: 'audio', data: b64 }));
          } else if (!isSpeakingOut) {
            const silent = new Float32Array(ch.length);
            const b64 = encodeFloat32ToPcm16Base64(silent, ctx.sampleRate, 16000);
            if (b64) ws.send(JSON.stringify({ type: 'audio', data: b64 }));
          }
        }
      };

      let workletActive = false;
      if (typeof AudioWorkletNode !== 'undefined' && ctx.audioWorklet) {
        try {
          if (!registeredWorkletContexts.has(ctx)) {
            const processorCode = `
              class EdithPcmProcessor extends AudioWorkletProcessor {
                constructor() {
                  super();
                  this._buf = new Float32Array(2048);
                  this._idx = 0;
                }
                process(inputs) {
                  const input = inputs[0]?.[0];
                  if (!input) return true;
                  for (let i = 0; i < input.length; i++) {
                    this._buf[this._idx++] = input[i];
                    if (this._idx >= this._buf.length) {
                      this.port.postMessage(this._buf.slice());
                      this._idx = 0;
                    }
                  }
                  return true;
                }
              }
              registerProcessor('edith-pcm-processor', EdithPcmProcessor);
            `;
            const blobUrl = URL.createObjectURL(new Blob([processorCode], { type: 'application/javascript' }));
            await ctx.audioWorklet.addModule(blobUrl);
            URL.revokeObjectURL(blobUrl);
            registeredWorkletContexts.add(ctx);
          }
          workletNode = new AudioWorkletNode(ctx, 'edith-pcm-processor');
          workletNode.port.onmessage = (e: MessageEvent<Float32Array>) => {
            if (e.data) handlePcmFrame(e.data);
          };
          src.connect(workletNode);
          workletNode.connect(mute);
          mute.connect(ctx.destination);
          workletActive = true;
        } catch {
          workletActive = false;
        }
      }

      if (!workletActive) {
        scriptNode = ctx.createScriptProcessor(2048, 1, 1);
        scriptNode.onaudioprocess = (ev) => {
          handlePcmFrame(ev.inputBuffer.getChannelData(0));
        };
        src.connect(scriptNode);
        scriptNode.connect(mute);
        mute.connect(ctx.destination);
      }

      pcmRingRef.current?.stop();
      pcmRingRef.current = ring;
      streamRef.current = stream;
      micAnalyserRef.current = mic;

      if (settingsRef.current.ears === 'live') {
        go('listening');
        connectLiveSocket();
      } else if (settingsRef.current.ears === 'wispr') {
        go('listening');
        connectSttSocket();
      } else {
        playHudCue(ctxRef.current, 'wake');
        resumeListening();
      }
    } catch (err) {
      orbBeat('errorAt');
      say({ role: 'system', text: `Microphone unavailable: ${(err as Error).message}` });
    }
  }, [connectLiveSocket, connectSttSocket, finishUtterance, go, orbBeat, resumeListening, say]);

  const stopMic = useCallback(() => {
    stopRecognition();
    stopLiveSocket();
    stopSttSocket();
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    pcmRingRef.current?.stop();
    pcmRingRef.current = null;
    micAnalyserRef.current = null;
    handyVadRef.current.reset();
    if (phaseRef.current !== 'idle') {
      playHudCue(ctxRef.current, 'stop');
      go('idle');
    }
  }, [go, stopLiveSocket, stopRecognition, stopSttSocket]);

  const onCoreClick = useCallback(() => {
    unlockAudio();
    const p = phaseRef.current;
    if (p === 'thinking' || p === 'speaking') {
      interrupt();
      if (settingsRef.current.ears === 'live' && liveWsRef.current?.readyState === WebSocket.OPEN) {
        go('listening');
      } else if (settingsRef.current.ears === 'wispr' && sttWsRef.current?.readyState === WebSocket.OPEN) {
        go('listening');
      } else {
        resumeListening();
      }
    } else if (streamRef.current) {
      stopMic();
    } else {
      void startMic();
    }
  }, [go, interrupt, resumeListening, startMic, stopMic, unlockAudio]);

  const sendTyped = (e: React.FormEvent) => {
    e.preventDefault();
    const t = draft.trim();
    if (!t) return;
    unlockAudio();
    setDraft('');
    interrupt();
    stopRecognition();

    const ws = liveWsRef.current;
    if (settingsRef.current.ears === 'live' && ws && ws.readyState === WebSocket.OPEN && liveReadyRef.current) {
      liveUserLineRef.current = '';
      liveEdithLineRef.current = '';
      liveTurnStartRef.current = Date.now();
      say({ role: 'user', text: t });
      go('thinking');
      ws.send(JSON.stringify({ type: 'text', text: t }));
      return;
    }

    void respond(t, { speakOut: settingsRef.current.speakReplies });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.closest('input, textarea, select');
      if (e.code === 'Space' && e.ctrlKey) {
        e.preventDefault();
        if (
          streamRef.current &&
          phaseRef.current === 'listening' &&
          settingsRef.current.ears === 'wispr' &&
          sttWsRef.current?.readyState === WebSocket.OPEN
        ) {
          sttWsRef.current.send(JSON.stringify({ type: 'flush' }));
        } else if (
          streamRef.current &&
          phaseRef.current === 'listening' &&
          (settingsRef.current.ears === 'pinpoint' || settingsRef.current.ears === 'transcribe') &&
          handyVadRef.current.speaking
        ) {
          void finishUtterance(handyVadRef.current.speechStartSample);
        } else {
          onCoreClick();
        }
      } else if (e.code === 'Space' && !typing) {
        e.preventDefault();
        onCoreClick();
      } else if (e.key === 'Escape' && showSettings) {
        setShowSettings(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [finishUtterance, onCoreClick, showSettings]);

  useEffect(() => {
    const id = setInterval(() => {
      setNow(new Date());
      setSentinelPulse(levelRef.current);
    }, 1000);
    if (typeof speechSynthesis !== 'undefined') {
      const load = () => setVoices(speechSynthesis.getVoices());
      load();
      speechSynthesis.addEventListener('voiceschanged', load);
      return () => {
        clearInterval(id);
        speechSynthesis.removeEventListener('voiceschanged', load);
      };
    }
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (leftTab === 'transcript') {
      logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
    }
  }, [leftTab, log]);

  useEffect(() => {
    return () => {
      interrupt();
      stopMic();
      void ctxRef.current?.close();
    };
  }, [interrupt, stopMic]);

  const wantSentinel =
    settings.visualMode === 'sentinel' || (settings.visualMode === 'auto' && phase !== 'idle');
  const sentinelFailed = Boolean(sentinelLoad.error) || sentinelTimedOut;
  const awakening = (wantSentinel || awakenPending) && !sentinelLoad.ready && !sentinelFailed;
  const showSentinel = (wantSentinel || awakenPending) && sentinelLoad.ready && !sentinelFailed;
  const showSentinelRef = useRef(showSentinel);
  showSentinelRef.current = showSentinel;
  const awakeningRef = useRef(awakening);
  awakeningRef.current = awakening;

  const handleSentinelProgress = useCallback((info: SentinelLoadInfo) => {
    setSentinelLoad(info);
    if (info.ready) {
      setSentinelTimedOut(false);
      setAwakenPending((pending) => {
        if (pending) {
          update({ visualMode: 'sentinel' });
        }
        return false;
      });
    }
  }, [update]);

  const handleRetrySentinel = useCallback(() => {
    setSentinelTimedOut(false);
    if (sentinelLoad.ready) {
      setAwakenPending(false);
      update({ visualMode: 'sentinel' });
      return;
    }
    setAwakenPending(true);
    if (sentinelLoad.error || sentinelLoad.progress <= 0.14) {
      setSentinelLoad({ stage: 'scripts', progress: 0.05, ready: false, error: null });
      setSentinelReloadKey((k) => k + 1);
    }
  }, [sentinelLoad.error, sentinelLoad.progress, sentinelLoad.ready, update]);

  const handleSentinelAnchors = useCallback((anchors: SentinelAnchors) => {
    anchorsRef.current = anchors;
  }, []);

  // Hard 35s overall cap so Awaken never hangs forever on a broken GPU.
  useEffect(() => {
    if (!awakening) return;
    const hardTimer = window.setTimeout(() => {
      setSentinelTimedOut(true);
    }, 35000);
    return () => window.clearTimeout(hardTimer);
  }, [awakening, sentinelReloadKey]);

  // 15s stall timeout reset whenever loading stage/progress advances.
  useEffect(() => {
    if (!awakening) return;
    const stallTimer = window.setTimeout(() => {
      setSentinelTimedOut(true);
    }, 15000);
    return () => window.clearTimeout(stallTimer);
  }, [awakening, sentinelReloadKey, sentinelLoad.stage, sentinelLoad.progress]);

  // Smooth reversible transition driver (orb -> awaken: 1.2s, awaken -> orb: 0.9s; reduced motion: 0.26s fade)
  useEffect(() => {
    const tr = transitionRef.current;
    const target = showSentinel ? 1 : 0;
    if (Math.abs(tr.progress - target) < 0.001 && !tr.active) {
      if (sentinelBgRef.current) {
        sentinelBgRef.current.style.opacity = target === 1 ? '1' : '0';
      }
      return;
    }
    tr.dir = target > tr.progress ? 1 : -1;
    tr.active = true;

    let raf = 0;
    let last = performance.now();
    const step = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      const dur = reducedMotion ? 0.26 : tr.dir > 0 ? 1.2 : 0.9;
      tr.progress = Math.min(1, Math.max(0, tr.progress + (tr.dir * dt) / dur));
      const p = tr.progress;

      // Sync iframe backdrop opacity cleanly (cross-fade for reduced motion, staggered reveal otherwise)
      if (sentinelBgRef.current) {
        const bgOp = reducedMotion
          ? p
          : Math.min(1, Math.max(0, (p - 0.14) / 0.34));
        sentinelBgRef.current.style.opacity = bgOp.toFixed(3);
      }

      // Sync orb button swell/collapse & opacity cleanly (orb untouched when steady at p=0)
      const orbEl = coreBtnRef.current;
      if (orbEl) {
        if (reducedMotion) {
          orbEl.style.opacity = (1 - p).toFixed(3);
          orbEl.style.transform = '';
        } else if (p <= 0.001) {
          orbEl.style.opacity = '';
          orbEl.style.transform = '';
        } else {
          const swell = 1 + 0.16 * Math.sin(Math.min(1, p / 0.45) * Math.PI * 0.5) * (1 - Math.min(1, p / 0.55));
          const orbFade = 1 - Math.min(1, Math.max(0, (p - 0.04) / 0.28));
          orbEl.style.opacity = orbFade.toFixed(3);
          orbEl.style.transform = `scale(${swell.toFixed(3)})`;
        }
      }

      if ((tr.dir > 0 && p >= 0.999) || (tr.dir < 0 && p <= 0.001)) {
        tr.progress = tr.dir > 0 ? 1 : 0;
        tr.dir = 0;
        tr.active = false;
        if (sentinelBgRef.current) {
          sentinelBgRef.current.style.opacity = tr.progress === 1 ? '1' : '0';
        }
        if (orbEl && tr.progress === 0) {
          orbEl.style.opacity = '';
          orbEl.style.transform = '';
        }
        return;
      }
      raf = requestAnimationFrame(step);
    };

    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [showSentinel, reducedMotion]);

  // WebGL2 Neural Orb / Classic Filament Sphere audio-reactive animation loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const orb = settings.orb === 'neural' ? NeuralOrb.create(canvas) : null;
    const g = orb ? null : canvas.getContext('2d');
    const buf = new Float32Array(1024);
    const freqBuf = new Uint8Array(512);
    const mesh = orb ? null : makeMesh();
    const orbParams = new OrbParams();
    let orbState: OrbState = 'idle';
    let orbSince = 0;
    let lastT = 0;
    let lastPhase = '';
    let peakEnv = 0;
    let lastCssGlow = -1;
    let lastOrbDraw = 0;
    let raf = 0;

    const rms = (a: AnalyserNode | null) => {
      if (!a) return 0;
      a.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      return Math.sqrt(sum / buf.length);
    };

    const frame = (t: number) => {
      raf = requestAnimationFrame(frame);
      const p = phaseRef.current;
      const micLevel = rms(micAnalyserRef.current);

      const speakingActive =
        p === 'speaking' &&
        outAnalyserRef.current &&
        (sourceRef.current || liveQueueRef.current?.isPlaying);
      const activeAnalyser = speakingActive
        ? outAnalyserRef.current
        : p === 'listening'
          ? micAnalyserRef.current
          : null;

      let bands = { low: 0, mid: 0, high: 0, energy: 0 };
      if (activeAnalyser) {
        activeAnalyser.getByteFrequencyData(freqBuf);
        bands = extractAudioBands(freqBuf);
      }

      const speakingLevel =
        p === 'speaking'
          ? outAnalyserRef.current && (sourceRef.current || liveQueueRef.current?.isPlaying)
            ? Math.max(rms(outAnalyserRef.current) * 4.2, bands.energy * 1.15, 0.2 + 0.14 * Math.sin(t / 110))
            : 0.34 + 0.24 * Math.sin(t / 90) * Math.sin(t / 233)
          : 0;
      const listeningLevel = p === 'listening' ? Math.max(micLevel * 7.5, bands.energy * 0.9) : 0;
      const target = p === 'speaking' ? speakingLevel : p === 'listening' ? listeningLevel : 0;
      levelRef.current += (Math.min(target, 1) - levelRef.current) * 0.28;
      const lvl = levelRef.current;

      const transientSource = Math.max(lvl, bands.energy * 1.1);
      if (transientSource > peakEnv) peakEnv += (transientSource - peakEnv) * 0.55;
      else peakEnv *= 0.88;

      if (Math.abs(peakEnv - lastCssGlow) > 0.03) {
        lastCssGlow = peakEnv;
        coreBtnRef.current?.style.setProperty('--orb-glow', peakEnv.toFixed(3));
      }

      if (!transitionRef.current.active && showSentinelRef.current) {
        return;
      }
      if (awakeningRef.current && t - lastOrbDraw < 85) {
        return;
      }
      lastOrbDraw = t;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const size = canvas.clientWidth || 320;
      if (canvas.width !== Math.round(size * dpr)) {
        canvas.width = canvas.height = Math.round(size * dpr);
      }

      if (orb && !orb.contextLost) {
        const o = orbRef.current;
        const state = resolveOrbState({
          phase: p,
          effort: o.effort,
          tools: o.tools,
          wakeAt: o.wakeAt,
          doneAt: o.doneAt,
          errorAt: o.errorAt,
          now: t,
        });
        if (state !== orbState) {
          orbState = state;
          orbSince = t;
          canvas.dataset.orbState = state;
        }
        canvas.dataset.audioLevel = lvl.toFixed(2);
        canvas.dataset.orbGlow = peakEnv.toFixed(2);
        const dt = lastT ? (t - lastT) / 1000 : 0;
        lastT = t;
        orb.render({
          t: t / 1000,
          dt,
          params: orbParams.step(state, dt),
          stateAge: (t - orbSince) / 1000,
          amp: p === 'speaking' ? lvl : 0,
          listen: p === 'listening' ? lvl : 0,
          peak: peakEnv,
          bands: [bands.low, bands.mid, bands.high],
          sinceWake: (t - o.wakeAt) / 1000,
          sinceDone: (t - o.doneAt) / 1000,
          accent: ACCENTS[settingsRef.current.accent].c,
        });
        return;
      }

      if (!g || !mesh) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, size, size);
      const c = size / 2;
      const col = ACCENTS[settingsRef.current.accent].c;
      if (p !== lastPhase) {
        fire(mesh, p === 'thinking' ? 14 : p === 'idle' ? 2 : 8, 6);
        lastPhase = p;
      }
      const rate = p === 'thinking' ? 0.45 : p === 'idle' ? 0.012 : 0.03 + lvl * 0.9;
      if (Math.random() < rate) fire(mesh, 1 + Math.floor(lvl * 3), 4);
      drawSphere(g, mesh, c, size * 0.26, t, lvl, col);
    };

    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      orb?.dispose();
    };
  }, [settings.orb]);

  const accent = ACCENTS[settings.accent].c;
  const listening = !!streamRef.current && phase !== 'idle';
  const statusText = {
    idle: showSentinel ? 'Awaken · Standby' : 'Standby',
    listening:
      settings.wakeWord && now.getTime() >= awakeUntil
        ? 'Listening for “E.D.I.T.H.”'
        : settings.wakeWord
          ? `Listening · ${Math.max(0, Math.ceil((awakeUntil - now.getTime()) / 1000))}s`
          : 'Listening',
    thinking: 'Processing',
    speaking: 'Speaking',
  }[phase];

  const wx = localCtx?.weather;

  return (
    <div
      className={`jv jv-${phase} ${showSentinel ? 'jv-awaken' : 'jv-orb-mode'}`}
      style={{ '--acc': accent } as React.CSSProperties}
    >
      <div className="jv-grid" aria-hidden="true" />

      <div
        ref={sentinelBgRef}
        className="jv-sentinel-bg"
        aria-hidden="true"
        style={{ opacity: showSentinel ? 1 : 0 }}
      >
        <SentinelHead
          state={phase}
          visible={showSentinel}
          wake={awakening || showSentinel}
          level={Math.min(1, sentinelPulse)}
          levelRef={levelRef}
          transitionRef={transitionRef}
          onAnchors={handleSentinelAnchors}
          reloadKey={sentinelReloadKey}
          onLoadProgress={handleSentinelProgress}
          opacity={1}
        />
      </div>

      <SentinelTransitionCanvas
        transitionRef={transitionRef}
        orbButtonRef={coreBtnRef}
        anchorsRef={anchorsRef}
        reducedMotion={reducedMotion}
      />

      {vision && (
        <VisionMode
          onExit={() => setVision(false)}
          busy={phase === 'thinking' || phase === 'speaking'}
          onCaptureFrame={(b64, promptText) => {
            unlockAudio();
            void respond(promptText, { imageBase64: b64, speakOut: settingsRef.current.speakReplies || !!streamRef.current });
          }}
        />
      )}

      {/* OpenUltron Top Header Bar */}
      <header className="jv-top">
        <div>
          <div className="jv-brand">E·D·I·T·H</div>
          <div className="jv-sub">
            NEURAL INTERFACE · {showSentinel ? 'SENTINEL AWAKEN' : 'ONLINE'}
          </div>
          <div className="jv-credit">
            OpenUltron Architecture · {stats?.voiceEnrolled ? 'Owner Locked' : 'Dual AI + Agents'}
          </div>
        </div>

        <div className="jv-top-right">
          {(computerMode === 'dry_run' || !computerConsent) && (
            <div
              className="flex items-center gap-1.5 px-2 py-1 rounded-lg border text-[10px] hud-mono uppercase"
              style={{
                background: 'rgba(245, 158, 11, 0.1)',
                borderColor: 'rgba(245, 158, 11, 0.45)',
                color: '#fcd34d',
              }}
            >
              <span>
                {computerMode === 'dry_run' && !computerConsent
                  ? 'Dry-Run · Blind'
                  : computerMode === 'dry_run'
                    ? 'Dry-Run'
                    : 'Vision Off'}
              </span>
              {computerMode === 'dry_run' && (
                <button
                  type="button"
                  onClick={async () => {
                    setComputerMode('drive');
                    await fetch('/api/computer/policy', {
                      method: 'PUT',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ mode: 'drive' }),
                    }).catch(() => {});
                    toast.success('Switched to Live Drive mode');
                  }}
                  className="px-1.5 py-0.5 rounded border border-sky-400/50 text-sky-300 bg-sky-500/15 cursor-pointer"
                >
                  Drive
                </button>
              )}
              {!computerConsent && (
                <button
                  type="button"
                  onClick={async () => {
                    setComputerConsent(true);
                    computerConsentRef.current = true;
                    await fetch('/api/computer/consent', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ granted: true }),
                    }).catch(() => {});
                    toast.success('Screen vision enabled for Live session');
                  }}
                  className="px-1.5 py-0.5 rounded border border-emerald-400/50 text-emerald-300 bg-emerald-500/15 cursor-pointer"
                >
                  See
                </button>
              )}
            </div>
          )}

          <div className="jv-clock" aria-label="Current time">
            <span>{now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
            <small>
              {now.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}
              {wx?.temperatureC !== undefined ? ` · ${wx.temperatureC}°C` : ''}
            </small>
          </div>

          <button
            type="button"
            className={`jv-icon ${vision ? 'jv-icon-on' : ''}`}
            onClick={() => setVision((v) => !v)}
            aria-label={vision ? 'Exit vision mode' : 'Vision mode'}
            aria-pressed={vision}
            title="Vision mode: analyze camera or image frame"
          >
            <Eye size={18} />
          </button>

          <button
            type="button"
            className="jv-icon"
            onClick={() => navigate('/logs')}
            aria-label="Activity Logs"
            title="Logs & Live EventBus"
          >
            <History size={18} />
          </button>

          <button
            type="button"
            className="jv-icon"
            onClick={() => navigate('/sentinel')}
            aria-label="Sentinel 3D"
            title="Interactive Sentinel 3D Viewport"
          >
            <Box size={18} />
          </button>

          <button
            type="button"
            className="jv-icon"
            onClick={() => navigate('/dashboard')}
            aria-label="Open Workspace Dashboard"
            title="Workspace: Dashboard, Agents, Data Sources, Apps, Slack & Settings"
          >
            <LayoutGrid size={18} />
          </button>

          <button
            type="button"
            className="jv-icon"
            onClick={() => navigate('/instance')}
            aria-label="Skydive Instance Access"
            title="Skydive Instance Access & Permissions"
          >
            <Shield size={18} />
          </button>

          <button
            type="button"
            className="jv-icon"
            onClick={() => navigate('/computer')}
            aria-label="Computer Use"
            title="Autonomous Computer Use (Dry-Run / Background / Drive / Guide)"
          >
            <Monitor size={18} />
          </button>

          <button
            type="button"
            className="jv-icon"
            onClick={() => navigate('/spotify')}
            aria-label="Spotify Control Center"
            title="Spotify Music Control & Playlists"
          >
            <Disc3 size={18} />
          </button>

          <ApprovalBell
            inline
            onResolved={(action, item, output) => {
              if (action === 'approved') {
                const outObj = output && typeof output === 'object' ? (output as Record<string, unknown>) : null;
                const snippet =
                  outObj && typeof outObj.stdout === 'string' && outObj.stdout.trim()
                    ? ` Output: ${outObj.stdout.trim().slice(0, 220)}`
                    : outObj && outObj.written
                      ? ` Saved ${String(outObj.path || '')}.`
                      : outObj && outObj.deleted
                        ? ` Removed ${String(outObj.path || '')}.`
                        : '';
                say({ role: 'system', text: `Approved & executed: ${item.description}.${snippet}` });
                void fetchStats();
              } else {
                say({ role: 'system', text: `Denied: ${item.description}.` });
              }
            }}
          />

          <button
            type="button"
            className={`jv-icon ${settings.speakReplies ? 'jv-icon-on' : ''}`}
            onClick={() => {
              const next = !settings.speakReplies;
              if (next) unlockAudio();
              else interrupt();
              update({ speakReplies: next });
            }}
            aria-label={settings.speakReplies ? 'Mute E.D.I.T.H. voice replies' : 'Unmute E.D.I.T.H. voice replies'}
            aria-pressed={settings.speakReplies}
            title={settings.speakReplies ? 'Voice output ON (click to mute)' : 'Voice output MUTED (click to unmute)'}
          >
            {settings.speakReplies ? <Volume2 size={18} /> : <VolumeX size={18} />}
          </button>

          <button
            type="button"
            className="jv-icon"
            onClick={() => setShowSettings(true)}
            aria-label="HUD Settings"
            title="HUD & Voice Settings"
          >
            <Settings2 size={18} />
          </button>
        </div>
      </header>

      {/* Main 3-Column HUD Stage */}
      <main className="jv-stage">
        <HudLeftPanel
          leftTab={leftTab}
          setLeftTab={setLeftTab}
          folded={!!folded.log}
          onToggleFold={() => fold('log')}
          onClearTranscript={() => {
            interrupt();
            historyRef.current = [];
            spokenRef.current = '';
            liveUserLineRef.current = '';
            liveEdithLineRef.current = '';
            setHeardLive('');
            setLog([]);
            try {
              localStorage.removeItem(HUD_LOG_KEY);
            } catch {
              // ignore
            }
          }}
          log={log}
          logRef={logRef}
          localCtx={localCtx}
          stats={stats}
          cityInput={cityInput}
          setCityInput={setCityInput}
          locating={locating}
          onDetectGps={detectGpsLocation}
          onSetCity={(clean) => {
            try {
              localStorage.setItem(CITY_STORAGE_KEY, clean);
            } catch {
              // ignore
            }
            void fetchLocalContext({ city: clean });
          }}
          onRunPrompt={(prompt) => {
            unlockAudio();
            void respond(prompt, { speakOut: settingsRef.current.speakReplies });
          }}
          onOpenDashboard={() => navigate('/dashboard')}
        />

        {/* Center Neural Orb (Standby) / Sentinel 3D Click Core (Awaken) */}
        <div className="jv-core-wrap">
          <button
            ref={coreBtnRef}
            type="button"
            data-testid="edith-core-button"
            className="jv-core"
            onClick={onCoreClick}
            aria-label={phase === 'idle' ? 'Start listening' : phase === 'listening' ? 'Stop listening' : 'Interrupt'}
          >
            <svg viewBox="0 0 400 400" className="jv-rings" aria-hidden="true">
              <g className="r1">
                <circle cx="200" cy="200" r="192" strokeWidth="9" strokeDasharray="1.4 5.3" opacity=".55" />
              </g>
              <g className="r1">
                <circle cx="200" cy="200" r="192" strokeWidth="16" strokeDasharray="2.5 98" />
              </g>
              <g className="r2">
                <circle cx="200" cy="200" r="172" strokeWidth="2.5" strokeDasharray="290 70" />
              </g>
              <g className="r3">
                <circle cx="200" cy="200" r="156" strokeWidth="7" strokeDasharray="38 13" opacity=".3" />
              </g>
              <g className="r4">
                <circle cx="200" cy="200" r="140" strokeWidth="1.5" strokeDasharray="210 230" />
              </g>
              <g className="r5">
                <circle cx="200" cy="200" r="124" strokeWidth="3" strokeDasharray="60 120" opacity=".8" />
              </g>
              <circle cx="200" cy="200" r="112" strokeWidth="1" opacity=".5" />
              <g className="jv-spin">
                <circle cx="200" cy="200" r="132" strokeWidth="4" strokeDasharray="90 740" />
              </g>
            </svg>
            <canvas
              key={settings.orb}
              ref={canvasRef}
              data-testid="neural-orb-canvas"
              className="jv-canvas"
            />
            {awakening && (
              <svg
                className="jv-awaken-ring"
                viewBox="0 0 400 400"
                aria-hidden="true"
                data-testid="awaken-progress-ring"
                data-stage={sentinelLoad.stage}
              >
                <circle className="jv-awaken-ring-track" cx="200" cy="200" r="196" />
                <circle
                  className="jv-awaken-ring-arc"
                  cx="200"
                  cy="200"
                  r="196"
                  strokeDasharray={2 * Math.PI * 196}
                  strokeDashoffset={2 * Math.PI * 196 * (1 - Math.max(0.04, Math.min(1, sentinelLoad.progress)))}
                />
              </svg>
            )}
          </button>

          <div className="jv-status" role="status">
            <span className="jv-dot" />
            <span>
              {awakening
                ? `Awakening E.D.I.T.H. · ${Math.round(sentinelLoad.progress * 100)}%`
                : sentinelFailed && (wantSentinel || awakenPending)
                  ? sentinelLoad.error
                    ? `Awaken failed: ${sentinelLoad.error}`
                    : `Awaken timed out (${sentinelLoad.stage} · ${Math.round(sentinelLoad.progress * 100)}%)`
                  : statusText}
            </span>
          </div>

          <div className="jv-mode-row">
            <button
              type="button"
              className={`jv-vis-pill ${vision ? 'jv-on' : ''}`}
              onClick={() => setVision((v) => !v)}
              aria-pressed={vision}
            >
              <Eye size={14} aria-hidden="true" />
              <span>{vision ? 'Exit Vision' : 'Vision Mode'}</span>
            </button>
            {sentinelFailed && (wantSentinel || awakenPending) ? (
              <button
                type="button"
                data-testid="hud-awaken-retry"
                className="jv-vis-pill jv-on"
                onClick={handleRetrySentinel}
              >
                <Sparkles size={14} aria-hidden="true" />
                <span>Retry Awaken</span>
              </button>
            ) : (
              <button
                type="button"
                data-testid="hud-awaken-toggle"
                className={`jv-vis-pill ${showSentinel || awakening ? 'jv-on' : 'jv-ghost'}`}
                onClick={() => {
                  if (showSentinel || awakening) {
                    setAwakenPending(false);
                    update({ visualMode: 'orb' });
                  } else if (sentinelLoad.ready) {
                    update({ visualMode: 'sentinel' });
                  } else {
                    setSentinelTimedOut(false);
                    setAwakenPending(true);
                  }
                }}
                aria-pressed={showSentinel || awakening}
                title="Toggle between Orb Mode (Standby) and Sentinel 3D Awaken Mode"
              >
                <Sparkles size={14} aria-hidden="true" />
                <span>{showSentinel ? 'Orb Mode' : awakening ? 'Cancel' : 'Awaken 3D'}</span>
              </button>
            )}
          </div>

          <p className="jv-live" aria-live="polite">
            {heardLive && `“${heardLive}”`}
          </p>
        </div>

        <HudSystemPanel
          stats={stats}
          cpuHist={cpuHist}
          settings={settings}
          statusText={statusText}
          sttMs={sttMs}
          localCtx={localCtx}
          foldedSys={!!folded.sys}
          foldedNow={!!folded.now}
          foldedSpotify={!!folded.spotify}
          onFoldSys={() => fold('sys')}
          onFoldNow={() => fold('now')}
          onFoldSpotify={() => fold('spotify')}
          onOpenInfo={() => {
            setLeftTab('info');
            if (folded.log) fold('log');
          }}
          onOpenLogs={() => navigate('/logs')}
        />
      </main>

      {/* Bottom Command Bar */}
      <form className="jv-bar" onSubmit={sendTyped}>
        <button
          type="button"
          className={`jv-mic ${listening ? 'on' : ''}`}
          onClick={onCoreClick}
          aria-label={listening ? 'Stop listening' : 'Start listening'}
        >
          {phase === 'speaking' || phase === 'thinking' ? (
            <Square size={18} />
          ) : listening ? (
            <Mic size={20} />
          ) : (
            <MicOff size={20} />
          )}
        </button>
        <label className="sr-only" htmlFor="jv-input">
          Command E.D.I.T.H.
        </label>
        <input
          id="jv-input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Type a command..."
          autoComplete="off"
        />
        <button type="submit" className="jv-icon" aria-label="Send command" disabled={!draft.trim()}>
          <Send size={18} />
        </button>
      </form>

      {showSettings && (
        <HudSettingsDrawer
          settings={settings}
          voices={voices}
          onUpdate={update}
          onChangeEars={(nextEars) => {
            update({ ears: nextEars });
            stopRecognition();
            if (streamRef.current) {
              if (nextEars === 'live') {
                stopSttSocket();
                connectLiveSocket();
              } else if (nextEars === 'wispr') {
                stopLiveSocket();
                connectSttSocket();
              } else {
                stopLiveSocket();
                stopSttSocket();
                if (phaseRef.current === 'listening') {
                  window.setTimeout(() => resumeListening(), 40);
                }
              }
            }
          }}
          onClose={() => setShowSettings(false)}
        />
      )}
    </div>
  );
}
