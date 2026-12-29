import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Camera,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Eye,
  KeyRound,
  Laptop,
  Monitor,
  MonitorUp,
  OctagonX,
  Pause,
  Play,
  Plus,
  Send,
  Shield,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';
import { ComputerLivePanel } from '../components/ComputerLivePanel';
import { detectMachineOsLabel, MachineSetupCard } from '../components/MachineSetupCard';
import {
  DoubleEscDetector,
  EXECUTION_MODE_META,
  EXECUTION_SPEED_META,
  type AppNoteItem,
  type ComputerPolicy,
  type ComputerSessionSnapshot,
  type ComputerTaskItem,
  type DetectedElement,
  type ExecutionMode,
  type ExecutionSpeed,
  type LatencyBreakdown,
  type ProviderId,
  type ScreenObservation,
} from '../lib/computerUse';

interface ProviderStatusItem {
  id: ProviderId;
  label: string;
  kind: 'hosted' | 'local';
  configured: boolean;
  envVar: string;
  capabilities: {
    vision: boolean;
    streaming: boolean;
    jsonDecision: boolean;
    stt: boolean;
    tts: boolean;
    realtimeVoice: boolean;
  };
  defaultPlannerModel: string;
  defaultDecisionModel: string;
  note: string;
}

declare global {
  interface Window {
    edithDesktop?: {
      isDesktopApp: boolean;
      platform: string;
      getStatus: () => Promise<Record<string, unknown>>;
      captureDesktopFrame: () => Promise<{ ok: boolean; dataUrl?: string; width?: number; height?: number }>;
      triggerEmergencyStop: (reason?: string) => Promise<{ ok: boolean }>;
      setOverlayVisible: (visible: boolean) => Promise<{ ok: boolean }>;
      hideLauncher?: () => Promise<{ ok: boolean }>;
      toggleLauncher?: (action?: 'toggle_visibility' | 'toggle_live' | 'focus_input') => Promise<{ ok: boolean }>;
      openWorkspace?: () => Promise<{ ok: boolean }>;
      setOrbVisible?: (visible: boolean) => Promise<{ ok: boolean; visible?: boolean }>;
      getOrbVisible?: () => Promise<{ ok: boolean; visible?: boolean }>;
      onLauncherTrigger?: (cb: (data: { action?: string }) => void) => () => void;
    };
  }
}

interface CompanionStatus {
  status: 'attached' | 'not_attached';
  transport: string;
  clientType?: 'electron_desktop' | 'python_companion' | 'unknown' | 'none';
  osEngine?: 'python_win32_uia' | 'powershell_uia' | 'unknown' | 'none';
  secretConfigured: boolean;
  runtimePairingActive?: boolean;
  pairingCreatedAt?: number | null;
  hostName: string | null;
  osVersion: string | null;
  monitors: Array<{ id: string; name: string; width: number; height: number; primary: boolean }>;
  activeApp: { appName: string; windowTitle: string } | null;
  capabilities: string[];
}

interface ComputerStatusResponse {
  policy: ComputerPolicy;
  session: ComputerSessionSnapshot | null;
  lastObservation: ScreenObservation | null;
  tasks: ComputerTaskItem[];
  notes: AppNoteItem[];
  latencies: LatencyBreakdown[];
  providers: ProviderStatusItem[];
  observer: { headlessLinuxEnvironment: boolean; chromiumAvailable: boolean };
  windowsCompanion: CompanionStatus;
  mcp: { endpoint: string; tokenConfigured: boolean; loopbackOnly: boolean };
}

type RightTab = 'steps' | 'elements' | 'tasks' | 'safety' | 'models' | 'system';

const MODES: ExecutionMode[] = ['dry_run', 'background', 'drive', 'guide'];
const SPEEDS: ExecutionSpeed[] = ['slow', 'normal', 'fast'];

export function ComputerUsePage() {
  const [status, setStatus] = useState<ComputerStatusResponse | null>(null);
  const [observation, setObservation] = useState<ScreenObservation | null>(null);
  const [taskInput, setTaskInput] = useState('Open example.com and inspect the page');
  const [startUrl, setStartUrl] = useState('https://example.com');
  const [cmdInput, setCmdInput] = useState('');
  const [rightTab, setRightTab] = useState<RightTab>('steps');
  const [busy, setBusy] = useState(false);
  const [showOverlayBoxes, setShowOverlayBoxes] = useState(true);
  const [sharingScreen, setSharingScreen] = useState(false);
  const [newTaskText, setNewTaskText] = useState('');
  const [notePattern, setNotePattern] = useState('');
  const [noteText, setNoteText] = useState('');
  const [allowedDomainsDraft, setAllowedDomainsDraft] = useState('');
  const [excludedAppsDraft, setExcludedAppsDraft] = useState('');
  const [analysisText, setAnalysisText] = useState<string | null>(null);
  const [pairingResult, setPairingResult] = useState<{ token: string; serverUrl: string; launchCommand: string } | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [copiedPair, setCopiedPair] = useState(false);
  const [orbVisible, setOrbVisible] = useState(false);
  const isElectronDesktop = typeof window !== 'undefined' && Boolean(window.edithDesktop?.isDesktopApp);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const escDetectorRef = useRef(new DoubleEscDetector(1000));
  const liveStopRef = useRef<((reason?: string) => void) | null>(null);
  const shareStreamRef = useRef<MediaStream | null>(null);
  const shareTimerRef = useRef<number | null>(null);
  const shareVideoRef = useRef<HTMLVideoElement | null>(null);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/computer/status');
      if (!res.ok) return;
      const data = (await res.json()) as ComputerStatusResponse;
      setStatus(data);
      setAllowedDomainsDraft((prev) => (prev ? prev : data.policy.allowedDomains.join(', ')));
      setExcludedAppsDraft((prev) => (prev ? prev : data.policy.excludedApps.join(', ')));
      if (data.lastObservation) {
        setObservation(data.lastObservation);
      } else if (data.session?.observation) {
        setObservation(data.session.observation);
      }
    } catch {
      // non-fatal during polling
    }
  }, []);

  useEffect(() => {
    void fetchStatus();
    if (window.edithDesktop?.getOrbVisible) {
      void window.edithDesktop.getOrbVisible().then((res) => {
        if (typeof res?.visible === 'boolean') setOrbVisible(res.visible);
      });
    }
    const id = window.setInterval(fetchStatus, 1800);
    return () => window.clearInterval(id);
  }, [fetchStatus]);

  const emergencyStop = useCallback(async (reason = 'Emergency Stop (Esc×2)') => {
    liveStopRef.current?.(reason);
    try {
      const res = await fetch('/api/computer/session/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
      });
      if (res.ok) toast.warning('Emergency Stop triggered — session ended & all held keys/buttons released.');
      await fetchStatus();
    } catch {
      toast.error('Failed to trigger Emergency Stop.');
    }
  }, [fetchStatus]);

  // Global double-Esc Emergency Stop listener
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && escDetectorRef.current.registerEsc()) {
        void emergencyStop('Double-Esc pressed');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [emergencyStop]);

  // Clean up screen-share stream on unmount
  useEffect(() => {
    return () => {
      if (shareTimerRef.current) window.clearInterval(shareTimerRef.current);
      shareStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const updatePolicy = async (patch: Partial<ComputerPolicy>) => {
    try {
      const res = await fetch('/api/computer/policy', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Policy update failed');
      toast.success('Computer Use policy updated');
      await fetchStatus();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleSetMode = async (mode: ExecutionMode) => {
    await updatePolicy({ mode });
  };

  const handleConsent = async (granted: boolean) => {
    try {
      const res = await fetch('/api/computer/consent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ granted }),
      });
      if (!res.ok) throw new Error('Consent update failed');
      toast.success(granted ? 'Hosted vision frame consent granted.' : 'Hosted vision frame consent revoked.');
      await fetchStatus();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleCapture = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/computer/observe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ includeScreenshot: true }),
      });
      const data = (await res.json()) as { ok?: boolean; observation?: ScreenObservation; error?: string };
      if (!res.ok || !data.observation) throw new Error(data.error || 'Capture failed');
      setObservation(data.observation);
      toast.success(`Captured ${data.observation.elements.length} interactive elements`);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleUploadFrame = (file: File) => {
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl) return;
      setBusy(true);
      try {
        const res = await fetch('/api/computer/observe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            adapter: 'screen_observer',
            imageDataUrl: dataUrl,
            activeAppName: file.name,
            windowTitle: 'Uploaded Screenshot',
          }),
        });
        const data = (await res.json()) as { observation?: ScreenObservation; error?: string };
        if (!res.ok || !data.observation) throw new Error(data.error || 'Upload failed');
        setObservation(data.observation);
        toast.success('Uploaded frame ready for observation');
      } catch (err) {
        toast.error((err as Error).message);
      } finally {
        setBusy(false);
      }
    };
    reader.readAsDataURL(file);
  };

  const toggleScreenShare = async () => {
    if (sharingScreen) {
      if (shareTimerRef.current) window.clearInterval(shareTimerRef.current);
      shareTimerRef.current = null;
      shareStreamRef.current?.getTracks().forEach((t) => t.stop());
      shareStreamRef.current = null;
      setSharingScreen(false);
      return;
    }

    // Inside the Electron desktop app, capture natively via Python GDI / desktopCapturer
    // instead of relying on browser getDisplayMedia.
    if (window.edithDesktop?.captureDesktopFrame) {
      try {
        const captureAndPush = async () => {
          const snap = await window.edithDesktop?.captureDesktopFrame();
          if (!snap?.ok || !snap.dataUrl) {
            throw new Error('Desktop screen capture returned an empty frame.');
          }
          const res = await fetch('/api/computer/observe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              adapter: 'screen_observer',
              imageDataUrl: snap.dataUrl,
              activeAppName: 'Desktop App',
              windowTitle: 'Live Desktop Capture (Electron)',
              width: snap.width || 1280,
              height: snap.height || 720,
            }),
          });
          const data = (await res.json().catch(() => ({}))) as {
            observation?: ScreenObservation;
            error?: string;
          };
          if (!res.ok) {
            throw new Error(data.error || `Observe failed (HTTP ${res.status})`);
          }
          if (data.observation) setObservation(data.observation);
        };
        await captureAndPush();
        setSharingScreen(true);
        shareTimerRef.current = window.setInterval(() => {
          void captureAndPush().catch(() => {});
        }, 1400);
        toast.success('Native desktop screen capture active');
        return;
      } catch (err) {
        toast.error(`Desktop capture failed: ${(err as Error).message}`);
        return;
      }
    }

    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      shareStreamRef.current = stream;
      setSharingScreen(true);
      const video = document.createElement('video');
      video.srcObject = stream;
      video.muted = true;
      await video.play();
      shareVideoRef.current = video;

      const pushFrame = async () => {
        if (!video.videoWidth || !video.videoHeight) return;
        const scale = Math.min(1, 1280 / video.videoWidth);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(video.videoWidth * scale);
        canvas.height = Math.round(video.videoHeight * scale);
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.65);
        await fetch('/api/computer/observe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            adapter: 'screen_observer',
            imageDataUrl: dataUrl,
            activeAppName: 'Display Share',
            windowTitle: 'Live Browser Screen Share',
            width: canvas.width,
            height: canvas.height,
          }),
        });
      };
      stream.getVideoTracks()[0]?.addEventListener('ended', () => {
        if (shareTimerRef.current) window.clearInterval(shareTimerRef.current);
        setSharingScreen(false);
      });
      await pushFrame();
      shareTimerRef.current = window.setInterval(pushFrame, 1600);
      toast.success('Live screen share active (view-only observer)');
    } catch (err) {
      const msg = (err as Error)?.message || '';
      toast.error(
        isElectronDesktop
          ? `Desktop screen share failed${msg ? `: ${msg}` : '.'}`
          : 'Screen share cancelled or unavailable in this browser.',
      );
    }
  };

  const handleAnalyzeFrame = async () => {
    if (!observation?.screenshotDataUrl) {
      toast.error('Capture or upload a frame first.');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/computer/analyze-frame', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: observation.screenshotDataUrl }),
      });
      const data = (await res.json()) as { analysis?: { summary: string; model: string; provider: string }; error?: string };
      if (!res.ok || !data.analysis) throw new Error(data.error || 'Frame analysis failed');
      setAnalysisText(`${data.analysis.summary} (${data.analysis.provider}:${data.analysis.model})`);
      toast.success('Frame analyzed');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleStartSession = async () => {
    if (!taskInput.trim()) return;
    setBusy(true);
    try {
      const res = await fetch('/api/computer/session/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task: taskInput.trim(),
          startUrl: startUrl.trim() || undefined,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Failed to start session');
      toast.success(`Started in ${EXECUTION_MODE_META[currentMode].label} mode`);
      await fetchStatus();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleRunCommand = async (rawCmd?: string) => {
    const cmd = (rawCmd ?? cmdInput).trim();
    if (!cmd) return;
    setBusy(true);
    try {
      const res = await fetch('/api/computer/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: cmd }),
      });
      const data = (await res.json()) as {
        handled?: boolean;
        reason?: string;
        step?: { status: string; summary: string };
        lastObservation?: ScreenObservation | null;
      };
      if (data.lastObservation) setObservation(data.lastObservation);
      if (!data.handled) {
        toast.info(data.reason || 'Starting planner session for complex command…');
        setTaskInput(cmd);
        return;
      }
      if (rawCmd === undefined) setCmdInput('');
      toast.success(data.step?.summary || 'Command dispatched');
      await fetchStatus();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleAddTask = async () => {
    if (!newTaskText.trim()) return;
    await fetch('/api/computer/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ description: newTaskText.trim() }),
    });
    setNewTaskText('');
    await fetchStatus();
  };

  const handleSaveNote = async () => {
    if (!notePattern.trim() || !noteText.trim()) return;
    await fetch('/api/computer/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appPattern: notePattern.trim(), note: noteText.trim() }),
    });
    setNotePattern('');
    setNoteText('');
    toast.success('App-specific note saved');
    await fetchStatus();
  };

  const handleGeneratePairing = async () => {
    setPairingBusy(true);
    try {
      const res = await fetch('/api/computer/companion/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const data = (await res.json()) as {
        ok?: boolean;
        token?: string;
        serverUrl?: string;
        launchCommand?: string;
        error?: string;
      };
      if (!res.ok || !data.launchCommand || !data.token) {
        throw new Error(data.error || 'Failed to generate pairing token');
      }
      setPairingResult({
        token: data.token,
        serverUrl: data.serverUrl || window.location.origin,
        launchCommand: data.launchCommand,
      });
      toast.success('Desktop pairing token generated');
      await fetchStatus();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setPairingBusy(false);
    }
  };

  const handleRevokePairing = async () => {
    setPairingBusy(true);
    try {
      const res = await fetch('/api/computer/companion/pair', { method: 'DELETE' });
      if (!res.ok) throw new Error('Failed to revoke pairing token');
      setPairingResult(null);
      toast.info('Desktop pairing token revoked');
      await fetchStatus();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setPairingBusy(false);
    }
  };

  const handleCopyPairing = async () => {
    if (!pairingResult?.launchCommand) return;
    try {
      await navigator.clipboard.writeText(pairingResult.launchCommand);
      setCopiedPair(true);
      toast.success('Desktop launch command copied');
      window.setTimeout(() => setCopiedPair(false), 1800);
    } catch {
      toast.error('Clipboard copy unavailable');
    }
  };

  const policy = status?.policy;
  const session = status?.session;
  const currentMode: ExecutionMode = policy?.mode || 'dry_run';
  const currentSpeed: ExecutionSpeed = policy?.executionSpeed || 'normal';
  const modeMeta = EXECUTION_MODE_META[currentMode];
  const elements: DetectedElement[] = observation?.elements || [];
  const annotations = session?.annotations || [];

  const handleToggleOrb = async () => {
    if (!window.edithDesktop?.setOrbVisible) return;
    const next = !orbVisible;
    const res = await window.edithDesktop.setOrbVisible(next);
    if (res?.ok) {
      setOrbVisible(typeof res.visible === 'boolean' ? res.visible : next);
      toast.success(next ? 'Floating Orb shown on desktop' : 'Floating Orb hidden');
    }
  };

  const machineOsLabel = detectMachineOsLabel(
    typeof window !== 'undefined' ? window.edithDesktop?.platform : null,
    status?.windowsCompanion.osVersion,
  );
  const accessibilityReady =
    status?.windowsCompanion.status === 'attached' &&
    (status.windowsCompanion.osEngine === 'python_win32_uia' ||
      status.windowsCompanion.capabilities.includes('win32_sendinput') ||
      status.windowsCompanion.capabilities.includes('uia_handles'));
  const screenRecordingReady =
    status?.windowsCompanion.status === 'attached' ||
    Boolean(observation?.screenshotDataUrl) ||
    sharingScreen;

  return (
    <div className="p-4 sm:p-5 space-y-4 max-w-[1600px] mx-auto">
      {/* Machine Setup Readiness Card */}
      <MachineSetupCard
        osLabel={machineOsLabel}
        accessibilityReady={accessibilityReady}
        accessibilityHint={isElectronDesktop ? 'Connecting Python OS bridge…' : 'Attach desktop app'}
        screenRecordingReady={screenRecordingReady}
        screenRecordingHint="Click Share Screen or attach desktop app"
        onRefresh={fetchStatus}
        isElectronDesktop={isElectronDesktop}
        orbVisible={orbVisible}
        onToggleOrb={handleToggleOrb}
      />

      {/* Top Toolbar */}
      <div
        className="rounded-2xl border p-3.5 flex flex-wrap items-center justify-between gap-3"
        style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}
      >
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <Monitor size={18} style={{ color: 'var(--color-accent)' }} className="shrink-0" />
          <div className="min-w-0">
            <div className="font-display font-semibold text-sm sm:text-base flex items-center gap-2 flex-wrap">
              <span>Computer Use</span>
              <span
                className="text-[10px] hud-mono px-2 py-0.5 rounded font-semibold"
                style={{ color: modeMeta.color, border: `1px solid ${modeMeta.color}` }}
              >
                {modeMeta.badge}
              </span>
              <span
                className="text-[10px] hud-mono px-2 py-0.5 rounded border"
                style={{ borderColor: 'var(--color-border)', color: status?.windowsCompanion.status === 'attached' ? 'var(--color-success)' : 'var(--color-text-secondary)' }}
              >
                {status?.windowsCompanion.status === 'attached'
                  ? status.windowsCompanion.osEngine === 'python_win32_uia'
                    ? 'Desktop OS: Python Win32/UIA'
                    : status.windowsCompanion.clientType === 'electron_desktop'
                      ? 'Desktop OS: Attached (Electron)'
                      : 'Win Companion: Attached'
                  : isElectronDesktop
                    ? 'Desktop App: Connecting OS…'
                    : 'OS Bridge: Not Attached'}
              </span>
            </div>
            <div className="text-xs truncate" style={{ color: 'var(--color-text-secondary)' }}>
              {modeMeta.desc}
            </div>
          </div>
        </div>

        {/* 4-Mode Selector + Emergency Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <div
            className="flex flex-wrap items-center rounded-xl border p-0.5 gap-0.5"
            style={{ background: 'var(--color-bg)', borderColor: 'var(--color-border)' }}
          >
            {MODES.map((m) => {
              const active = currentMode === m;
              const info = EXECUTION_MODE_META[m];
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => handleSetMode(m)}
                  className="px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer"
                  style={{
                    background: active ? `${info.color}22` : 'transparent',
                    color: active ? info.color : 'var(--color-text-secondary)',
                    border: active ? `1px solid ${info.color}66` : '1px solid transparent',
                  }}
                >
                  {info.label}
                </button>
              );
            })}
          </div>

          <div
            className="flex flex-wrap items-center rounded-xl border p-0.5 gap-0.5"
            style={{ background: 'var(--color-bg)', borderColor: 'var(--color-border)' }}
            aria-label="Execution speed"
          >
            {SPEEDS.map((s) => {
              const active = currentSpeed === s;
              const sInfo = EXECUTION_SPEED_META[s];
              return (
                <button
                  key={s}
                  type="button"
                  aria-pressed={active}
                  onClick={() => void updatePolicy({ executionSpeed: s })}
                  title={sInfo.desc}
                  className="px-2 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer"
                  style={{
                    background: active ? 'var(--color-accent-subtle)' : 'transparent',
                    color: active ? 'var(--color-accent)' : 'var(--color-text-secondary)',
                    border: active ? '1px solid var(--color-accent)' : '1px solid transparent',
                  }}
                >
                  {sInfo.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() =>
              session?.phase === 'paused'
                ? fetch('/api/computer/session/resume', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then(fetchStatus)
                : fetch('/api/computer/session/pause', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then(fetchStatus)
            }
            disabled={!session}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs border cursor-pointer disabled:opacity-40"
            style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg-secondary)' }}
          >
            {session?.phase === 'paused' ? <Play size={13} /> : <Pause size={13} />}
            <span>{session?.phase === 'paused' ? 'Resume' : 'Pause'}</span>
          </button>

          <button
            type="button"
            onClick={() => emergencyStop('Emergency Stop button')}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border cursor-pointer text-red-400"
            style={{ borderColor: 'rgba(248,113,113,0.45)', background: 'rgba(248,113,113,0.1)' }}
            title="Double-tap Escape anywhere to Emergency Stop"
          >
            <OctagonX size={14} />
            <span>Stop (Esc×2)</span>
          </button>
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* Left: Live Screen Preview + Command Controls */}
        <div className="xl:col-span-7 space-y-3 min-w-0">
          {/* Preview Action Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleCapture}
                disabled={busy}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border cursor-pointer disabled:opacity-50"
                style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}
              >
                <Camera size={13} />
                <span>Capture</span>
              </button>
              <button
                type="button"
                onClick={toggleScreenShare}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border cursor-pointer"
                style={{
                  background: sharingScreen ? 'var(--color-accent-subtle)' : 'var(--color-surface)',
                  borderColor: sharingScreen ? 'var(--color-accent)' : 'var(--color-border)',
                  color: sharingScreen ? 'var(--color-accent)' : 'var(--color-text)',
                }}
              >
                <MonitorUp size={13} />
                <span>{sharingScreen ? 'Stop Share' : 'Share Screen'}</span>
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border cursor-pointer"
                style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}
              >
                <Upload size={13} />
                <span>Upload</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleUploadFrame(f);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={handleAnalyzeFrame}
                disabled={busy || !observation?.screenshotDataUrl}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border cursor-pointer disabled:opacity-40"
                style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}
              >
                <Sparkles size={13} />
                <span>Analyze</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowOverlayBoxes((v) => !v)}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs border cursor-pointer"
              style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}
            >
              <Eye size={13} />
              <span>{showOverlayBoxes ? 'Hide #N Boxes' : 'Show #N Boxes'}</span>
            </button>
          </div>

          {/* Live Viewport Canvas */}
          <div
            className="relative rounded-2xl border overflow-hidden aspect-video flex items-center justify-center"
            style={{ background: 'var(--color-bg)', borderColor: 'var(--color-border)' }}
          >
            {observation?.screenshotDataUrl ? (
              <>
                <img
                  src={observation.screenshotDataUrl}
                  alt={observation.title || 'Live computer viewport'}
                  className="w-full h-full object-contain select-none"
                />
                {showOverlayBoxes && (
                  <svg
                    viewBox="0 0 1000 1000"
                    preserveAspectRatio="none"
                    className="absolute inset-0 w-full h-full pointer-events-none"
                  >
                    {elements.slice(0, 40).map((el) => {
                      const boxH = Math.max(24, el.normalizedBox.h);
                      const boxY = Math.min(970, el.normalizedBox.y);
                      const tagY = boxY > 28 ? boxY - 24 : boxY + 2;
                      return (
                        <g key={el.id}>
                          <rect
                            x={el.normalizedBox.x}
                            y={boxY}
                            width={Math.max(24, el.normalizedBox.w)}
                            height={boxH}
                            fill="rgba(56, 189, 248, 0.14)"
                            stroke={el.isPassword ? '#f87171' : '#38bdf8'}
                            strokeWidth="2.5"
                            rx="5"
                          />
                          <rect
                            x={el.normalizedBox.x}
                            y={tagY}
                            width={40}
                            height={22}
                            fill={el.isPassword ? '#f87171' : '#38bdf8'}
                            rx="4"
                          />
                          <text
                            x={el.normalizedBox.x + 6}
                            y={tagY + 15}
                            fill="#050810"
                            fontSize="14"
                            fontWeight="700"
                            fontFamily="monospace"
                          >
                            {el.handle}
                          </text>
                        </g>
                      );
                    })}
                    {annotations.slice(0, 6).map((ann) => (
                      <g key={ann.id}>
                        <rect
                          x={ann.normalizedBox.x - 4}
                          y={ann.normalizedBox.y - 4}
                          width={Math.max(20, ann.normalizedBox.w + 8)}
                          height={Math.max(20, ann.normalizedBox.h + 8)}
                          fill="rgba(61, 220, 151, 0.14)"
                          stroke="#3ddc97"
                          strokeWidth="3"
                          strokeDasharray="8 4"
                          rx="8"
                        />
                      </g>
                    ))}
                  </svg>
                )}
              </>
            ) : (
              <div className="text-center p-8 space-y-2">
                <Monitor size={34} className="mx-auto opacity-40" />
                <div className="text-sm font-medium">No frame captured yet</div>
                <div className="text-xs max-w-sm mx-auto" style={{ color: 'var(--color-text-secondary)' }}>
                  Click <strong>Capture</strong> to snapshot Chromium with #N handles, <strong>Share Screen</strong> for live display observation, or run a task below.
                </div>
              </div>
            )}
          </div>

          {analysisText && (
            <div
              className="rounded-xl border p-3 text-xs"
              style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}
            >
              <div className="hud-label mb-1">Vision Analysis</div>
              <p className="leading-relaxed">{analysisText}</p>
            </div>
          )}

          {/* Unified Live Voice + Screen Session */}
          <ComputerLivePanel
            hostedConsentGranted={Boolean(policy?.hostedCaptureConsent)}
            isElectronDesktop={isElectronDesktop}
            companionAttached={status?.windowsCompanion.status === 'attached'}
            latestObservation={observation}
            executionSpeed={currentSpeed}
            registerStopHandler={(fn) => {
              liveStopRef.current = fn;
            }}
            onGrantConsent={() => handleConsent(true)}
            onRefreshStatus={fetchStatus}
          />

          {/* Autonomous Task Launcher */}
          <div
            className="rounded-2xl border p-3.5 space-y-2.5"
            style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}
          >
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                value={taskInput}
                onChange={(e) => setTaskInput(e.target.value)}
                placeholder="Describe a task for E.D.I.T.H. to run or simulate…"
                className="sm:col-span-2 px-3 py-2 rounded-xl border text-sm bg-transparent outline-none"
                style={{ borderColor: 'var(--color-border)' }}
              />
              <input
                type="text"
                value={startUrl}
                onChange={(e) => setStartUrl(e.target.value)}
                placeholder="Start URL (optional)"
                className="px-3 py-2 rounded-xl border text-xs hud-mono bg-transparent outline-none"
                style={{ borderColor: 'var(--color-border)' }}
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs hud-mono" style={{ color: 'var(--color-text-secondary)' }}>
                {session ? `${session.phase.toUpperCase()} · ${session.actionCount}/${session.maxActions} steps · ${session.statusMessage}` : 'Idle — ready for task'}
              </span>
              <button
                type="button"
                onClick={handleStartSession}
                disabled={busy}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-50"
                style={{ background: 'var(--color-accent)', color: 'var(--color-text-inverse)' }}
              >
                <Play size={13} />
                <span>Run ({modeMeta.label})</span>
              </button>
            </div>
          </div>

          {/* Instant / Freefall Command Bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleRunCommand();
            }}
            className="rounded-2xl border p-2.5 flex items-center gap-2"
            style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}
          >
            <Terminal size={15} style={{ color: 'var(--color-accent)' }} className="shrink-0 ml-1" />
            <input
              type="text"
              value={cmdInput}
              onChange={(e) => setCmdInput(e.target.value)}
              placeholder='Command: click #1 · scroll down · open example.com'
              className="flex-1 bg-transparent outline-none text-xs hud-mono min-w-0"
            />
            <button
              type="submit"
              disabled={busy || !cmdInput.trim()}
              className="flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-semibold border cursor-pointer disabled:opacity-40 shrink-0"
              style={{ borderColor: 'var(--color-accent)', color: 'var(--color-accent)', background: 'var(--color-accent-subtle)' }}
            >
              <Send size={12} />
              <span>Run</span>
            </button>
          </form>
        </div>

        {/* Right: 6-Tab Inspector */}
        <div
          className="xl:col-span-5 rounded-2xl border overflow-hidden min-w-0"
          style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}
        >
          <div
            className="flex flex-wrap gap-1 p-2"
            style={{ borderBottom: '1px solid var(--color-border)', background: 'var(--color-bg-secondary)' }}
          >
            {(
              [
                ['steps', 'Steps'],
                ['elements', `Elements (${elements.length})`],
                ['tasks', 'Tasks'],
                ['safety', 'Safety'],
                ['models', 'Models'],
                ['system', 'System'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setRightTab(id)}
                className="px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors"
                style={{
                  background: rightTab === id ? 'var(--color-accent-subtle)' : 'transparent',
                  color: rightTab === id ? 'var(--color-accent)' : 'var(--color-text-secondary)',
                }}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="p-3.5 max-h-[600px] overflow-y-auto space-y-2.5">
            {rightTab === 'steps' && (
              <>
                {session?.streamBuffer && (
                  <pre
                    className="p-2.5 rounded-xl border text-[11px] hud-mono overflow-x-auto whitespace-pre-wrap"
                    style={{ background: 'var(--color-bg)', borderColor: 'var(--color-border)', color: 'var(--color-accent)' }}
                  >
                    {session.streamBuffer}
                  </pre>
                )}
                {!session?.steps.length ? (
                  <div className="text-xs py-8 text-center" style={{ color: 'var(--color-text-secondary)' }}>
                    No steps executed yet. Run a task or enter a Freefall command.
                  </div>
                ) : (
                  session.steps.map((st) => (
                    <div
                      key={st.id}
                      className="rounded-xl border p-2.5 space-y-1 text-xs"
                      style={{ background: 'var(--color-bg)', borderColor: 'var(--color-border)' }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold hud-mono truncate">
                          #{st.index} · {st.rawCommand || st.phase}
                        </span>
                        <span
                          className="text-[10px] hud-mono uppercase px-1.5 py-0.5 rounded border shrink-0"
                          style={{
                            borderColor: st.status === 'blocked' || st.status === 'error' ? '#f87171' : st.status === 'awaiting_approval' ? '#f5a524' : 'var(--color-border)',
                            color: st.status === 'blocked' || st.status === 'error' ? '#f87171' : st.status === 'awaiting_approval' ? '#f5a524' : 'var(--color-accent)',
                          }}
                        >
                          {st.status}
                        </span>
                      </div>
                      <div style={{ color: 'var(--color-text-secondary)' }}>{st.summary}</div>
                      {st.verification && (
                        <div className="text-[11px] hud-mono" style={{ color: st.verification.verified ? 'var(--color-success)' : 'var(--color-warning)' }}>
                          {st.verification.verified ? 'Verified' : 'Unverified'}: {st.verification.note} ({st.durationMs}ms)
                        </div>
                      )}
                    </div>
                  ))
                )}
              </>
            )}

            {rightTab === 'elements' && (
              <div className="space-y-1.5">
                {!elements.length ? (
                  <div className="text-xs py-8 text-center" style={{ color: 'var(--color-text-secondary)' }}>
                    No interactive elements detected. Click Capture to inspect the active page.
                  </div>
                ) : (
                  elements.map((el) => (
                    <div
                      key={el.id}
                      className="rounded-xl border p-2 flex items-center justify-between gap-2 text-xs"
                      style={{ background: 'var(--color-bg)', borderColor: 'var(--color-border)' }}
                    >
                      <div className="min-w-0">
                        <div className="font-medium truncate">
                          <span className="hud-mono font-bold mr-1.5" style={{ color: el.isPassword ? '#f87171' : 'var(--color-accent)' }}>
                            {el.handle}
                          </span>
                          <span>{el.label}</span>
                        </div>
                        <div className="text-[11px] hud-mono" style={{ color: 'var(--color-text-tertiary)' }}>
                          {el.role} · ({el.box.x},{el.box.y}) {el.box.w}×{el.box.h}
                        </div>
                      </div>
                      {!el.isPassword && (
                        <button
                          type="button"
                          onClick={() => void handleRunCommand(`click ${el.handle}`)}
                          className="px-2 py-1 rounded-lg text-[11px] hud-mono border cursor-pointer shrink-0"
                          style={{ borderColor: 'var(--color-border)' }}
                        >
                          click
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}

            {rightTab === 'tasks' && (
              <div className="space-y-3">
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newTaskText}
                    onChange={(e) => setNewTaskText(e.target.value)}
                    placeholder="Add subtask to memory…"
                    className="flex-1 px-3 py-1.5 rounded-xl border text-xs bg-transparent outline-none"
                    style={{ borderColor: 'var(--color-border)' }}
                  />
                  <button
                    type="button"
                    onClick={handleAddTask}
                    className="px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer flex items-center gap-1"
                    style={{ background: 'var(--color-accent)', color: 'var(--color-text-inverse)' }}
                  >
                    <Plus size={13} /> Add
                  </button>
                </div>
                {(status?.tasks || []).map((t) => (
                  <div
                    key={t.id}
                    className="rounded-xl border p-2.5 flex items-center justify-between gap-2 text-xs"
                    style={{ background: 'var(--color-bg)', borderColor: 'var(--color-border)' }}
                  >
                    <div className="min-w-0">
                      <div className={`font-medium ${t.status === 'done' ? 'line-through opacity-60' : ''}`}>{t.description}</div>
                      <div className="text-[10px] hud-mono" style={{ color: 'var(--color-text-tertiary)' }}>
                        {t.status.toUpperCase()} · {t.id}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {t.status !== 'done' && (
                        <button
                          type="button"
                          onClick={() => fetch(`/api/computer/tasks/${t.id}/done`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then(fetchStatus)}
                          className="p-1.5 rounded-lg border cursor-pointer"
                          style={{ borderColor: 'var(--color-border)' }}
                          title="Mark done"
                        >
                          <CheckCircle2 size={13} />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => fetch(`/api/computer/tasks/${t.id}`, { method: 'DELETE' }).then(fetchStatus)}
                        className="p-1.5 rounded-lg border cursor-pointer text-red-400"
                        style={{ borderColor: 'var(--color-border)' }}
                        title="Delete task"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {rightTab === 'safety' && policy && (
              <div className="space-y-3 text-xs">
                <div
                  className="rounded-xl border p-3 space-y-2"
                  style={{ background: 'var(--color-bg)', borderColor: 'var(--color-border)' }}
                >
                  <div className="flex items-center gap-2 font-semibold">
                    <Shield size={14} style={{ color: 'var(--color-accent)' }} />
                    <span>Hosted Vision Privacy Consent</span>
                  </div>
                  <p style={{ color: 'var(--color-text-secondary)' }}>
                    Raw screenshots are NEVER sent to hosted AI providers (NVIDIA, Gemini, OpenAI, Anthropic) until you grant consent.
                  </p>
                  <button
                    type="button"
                    onClick={() => handleConsent(!policy.hostedCaptureConsent)}
                    className="px-3 py-1.5 rounded-xl font-semibold border cursor-pointer"
                    style={{
                      borderColor: policy.hostedCaptureConsent ? '#3ddc97' : 'var(--color-accent)',
                      color: policy.hostedCaptureConsent ? '#3ddc97' : 'var(--color-accent)',
                    }}
                  >
                    {policy.hostedCaptureConsent ? 'Consent Granted (Click to Revoke)' : 'Grant Consent for Hosted Vision'}
                  </button>
                </div>

                <div className="space-y-1.5">
                  <label className="hud-label block">Allowed Domains (Background/Dry-Run)</label>
                  <input
                    type="text"
                    value={allowedDomainsDraft}
                    onChange={(e) => setAllowedDomainsDraft(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-xl border text-xs hud-mono bg-transparent outline-none"
                    style={{ borderColor: 'var(--color-border)' }}
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="hud-label block">Excluded Apps (Privacy Blocklist)</label>
                  <input
                    type="text"
                    value={excludedAppsDraft}
                    onChange={(e) => setExcludedAppsDraft(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-xl border text-xs hud-mono bg-transparent outline-none"
                    style={{ borderColor: 'var(--color-border)' }}
                  />
                </div>

                <button
                  type="button"
                  onClick={() =>
                    updatePolicy({
                      allowedDomains: allowedDomainsDraft.split(',').map((s) => s.trim()).filter(Boolean),
                      excludedApps: excludedAppsDraft.split(',').map((s) => s.trim()).filter(Boolean),
                    })
                  }
                  className="px-3 py-1.5 rounded-xl font-semibold cursor-pointer"
                  style={{ background: 'var(--color-accent)', color: 'var(--color-text-inverse)' }}
                >
                  Save Safety Rules
                </button>

                <div className="pt-2 space-y-2" style={{ borderTop: '1px solid var(--color-border)' }}>
                  <div className="hud-label">App-Specific Notes (Untrusted Hints)</div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
                    <input
                      type="text"
                      value={notePattern}
                      onChange={(e) => setNotePattern(e.target.value)}
                      placeholder="App pattern (e.g. aws)"
                      className="px-2.5 py-1.5 rounded-lg border text-xs bg-transparent outline-none"
                      style={{ borderColor: 'var(--color-border)' }}
                    />
                    <input
                      type="text"
                      value={noteText}
                      onChange={(e) => setNoteText(e.target.value)}
                      placeholder="Note injected only for this app"
                      className="sm:col-span-2 px-2.5 py-1.5 rounded-lg border text-xs bg-transparent outline-none"
                      style={{ borderColor: 'var(--color-border)' }}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleSaveNote}
                    className="px-2.5 py-1 rounded-lg border cursor-pointer text-xs"
                    style={{ borderColor: 'var(--color-border)' }}
                  >
                    Add Note
                  </button>
                  {(status?.notes || []).map((n) => (
                    <div
                      key={n.id}
                      className="rounded-lg border p-2 flex items-center justify-between gap-2"
                      style={{ background: 'var(--color-bg)', borderColor: 'var(--color-border)' }}
                    >
                      <div className="min-w-0">
                        <span className="hud-mono font-semibold mr-1.5">{n.appPattern}:</span>
                        <span style={{ color: 'var(--color-text-secondary)' }}>{n.note}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => fetch(`/api/computer/notes/${n.id}`, { method: 'DELETE' }).then(fetchStatus)}
                        className="text-red-400 cursor-pointer shrink-0"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {rightTab === 'models' && (
              <div className="space-y-2 text-xs">
                {(status?.providers || []).map((p) => (
                  <div
                    key={p.id}
                    className="rounded-xl border p-2.5 space-y-1"
                    style={{ background: 'var(--color-bg)', borderColor: 'var(--color-border)' }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold flex items-center gap-1.5">
                        <Cpu size={13} style={{ color: p.configured ? 'var(--color-success)' : 'var(--color-text-tertiary)' }} />
                        {p.label}
                      </span>
                      <span className="text-[10px] hud-mono" style={{ color: p.configured ? 'var(--color-success)' : 'var(--color-text-tertiary)' }}>
                        {p.configured ? 'CONFIGURED' : p.envVar}
                      </span>
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--color-text-secondary)' }}>{p.note}</div>
                    <div className="text-[10px] hud-mono" style={{ color: 'var(--color-text-tertiary)' }}>
                      {p.kind.toUpperCase()} · Vision:{p.capabilities.vision ? 'Y' : 'N'} · Stream:{p.capabilities.streaming ? 'Y' : 'N'} · Decision:{p.capabilities.jsonDecision ? 'Y' : 'N'} · Voice:{p.capabilities.realtimeVoice ? 'Y' : 'N'}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {rightTab === 'system' && (
              <div className="space-y-3 text-xs">
                <div
                  className="rounded-xl border p-3 space-y-2.5"
                  style={{ background: 'var(--color-bg)', borderColor: 'var(--color-border)' }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold flex items-center gap-1.5">
                      <Laptop size={14} style={{ color: 'var(--color-accent)' }} />
                      <span>Desktop Application &amp; Direct OS Access</span>
                    </div>
                    <span
                      className="text-[10px] hud-mono"
                      style={{ color: status?.windowsCompanion.status === 'attached' ? 'var(--color-success)' : 'var(--color-warning)' }}
                    >
                      {status?.windowsCompanion.status === 'attached'
                        ? `ATTACHED (${status.windowsCompanion.clientType || 'os'})`
                        : isElectronDesktop
                          ? 'DESKTOP SHELL'
                          : 'BROWSER SANDBOX'}
                    </span>
                  </div>

                  <p style={{ color: 'var(--color-text-secondary)' }}>
                    Runs a native Python Win32/UIA daemon (<code>desktop/python-os-agent</code>, with PowerShell fallback) strictly over a local OS pipe inside the Electron desktop app for multi-monitor GDI capture, <code>WH_KEYBOARD_LL</code>/<code>WH_MOUSE_LL</code> safety hooks, window control, native clipboard, Start Menu launch, and hardware volume/media — opening <strong>zero inbound firewall ports</strong>.
                  </p>

                  <div
                    className="rounded-lg border p-2 hud-mono text-[11px] space-y-1"
                    style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}
                  >
                    <div>Local OS App: <span style={{ color: 'var(--color-accent)' }}>npm run desktop</span></div>
                    <div>Python OS Deps: <span style={{ color: 'var(--color-accent)' }}>npm --prefix desktop run setup:python</span></div>
                    <div>Build Windows .exe: <span style={{ color: 'var(--color-accent)' }}>npm run desktop:build</span></div>
                    <div style={{ color: 'var(--color-text-tertiary)' }}>
                      Engine:{' '}
                      {status?.windowsCompanion.osEngine === 'python_win32_uia'
                        ? 'Python Win32/UIA'
                        : status?.windowsCompanion.osEngine || 'none'}{' '}
                      · Host: {status?.windowsCompanion.hostName || 'none'} · Secret:{' '}
                      {status?.windowsCompanion.secretConfigured ? 'set' : 'not set'}
                    </div>
                    <div style={{ color: 'var(--color-success)' }}>
                      Firewall: 0 Inbound Ports (Local Stdio Pipe + Outbound WS Only)
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleGeneratePairing}
                      disabled={pairingBusy}
                      className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      style={{ background: 'var(--color-accent)', color: 'var(--color-text-inverse)' }}
                    >
                      <KeyRound size={12} />
                      <span>{pairingResult || status?.windowsCompanion.runtimePairingActive ? 'Rotate Pairing Token' : 'Generate Pairing Command'}</span>
                    </button>

                    {(pairingResult || status?.windowsCompanion.runtimePairingActive) && (
                      <button
                        type="button"
                        onClick={handleRevokePairing}
                        disabled={pairingBusy}
                        className="px-2.5 py-1.5 rounded-lg text-xs border cursor-pointer text-red-400 disabled:opacity-50"
                        style={{ borderColor: 'rgba(248,113,113,0.4)' }}
                      >
                        Revoke Pairing
                      </button>
                    )}
                  </div>

                  {pairingResult && (
                    <div
                      className="rounded-lg border p-2 space-y-1.5"
                      style={{ background: 'var(--color-surface)', borderColor: 'var(--color-accent)' }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] hud-mono font-semibold" style={{ color: 'var(--color-accent)' }}>
                          RUN ON WINDOWS PC TO ATTACH OS ACCESS
                        </span>
                        <button
                          type="button"
                          onClick={handleCopyPairing}
                          className="flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] hud-mono cursor-pointer"
                          style={{ borderColor: 'var(--color-border)' }}
                        >
                          {copiedPair ? <Check size={11} /> : <Copy size={11} />}
                          <span>{copiedPair ? 'Copied' : 'Copy'}</span>
                        </button>
                      </div>
                      <pre className="text-[10px] hud-mono whitespace-pre-wrap break-all select-all" style={{ color: 'var(--color-text)' }}>
                        {pairingResult.launchCommand}
                      </pre>
                    </div>
                  )}
                </div>

                <div
                  className="rounded-xl border p-3 space-y-1"
                  style={{ background: 'var(--color-bg)', borderColor: 'var(--color-border)' }}
                >
                  <div className="font-semibold">Loopback MCP Server</div>
                  <div className="hud-mono text-[11px]" style={{ color: 'var(--color-text-secondary)' }}>
                    Endpoint: {status?.mcp.endpoint || '/api/computer/mcp'} · Loopback-only: {String(status?.mcp.loopbackOnly ?? true)} · Token: {status?.mcp.tokenConfigured ? 'configured' : 'optional/unset'}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="hud-label flex items-center gap-1.5">
                    <Activity size={12} /> 7-Stage Latency Telemetry
                  </div>
                  {(status?.latencies || []).slice(0, 8).map((lat) => (
                    <div
                      key={lat.id}
                      className="rounded-lg border p-2 hud-mono text-[10px] space-y-0.5"
                      style={{ background: 'var(--color-bg)', borderColor: 'var(--color-border)' }}
                    >
                      <div className="flex justify-between font-semibold">
                        <span className="truncate">{lat.command}</span>
                        <span>{lat.totalMs}ms {lat.instant ? '(INSTANT)' : ''}</span>
                      </div>
                      <div style={{ color: 'var(--color-text-tertiary)' }}>
                        obs:{lat.observationMs} · llm:{lat.inferenceMs} · safe:{lat.safetyMs} · exec:{lat.dispatchMs} · resp:{lat.appResponseMs} · fb:{lat.feedbackMs}
                      </div>
                    </div>
                  ))}
                  {!(status?.latencies || []).length && (
                    <div className="text-[11px]" style={{ color: 'var(--color-text-secondary)' }}>
                      No latency entries recorded yet.
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
