import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Check, ExternalLink, Eye, EyeOff, Mic, MicOff, OctagonX, Send, ShieldAlert, X } from 'lucide-react';
import type { LiveSessionState } from '../lib/computerLive';
import {
  DoubleEscDetector,
  EXECUTION_MODE_META,
  EXECUTION_SPEED_META,
  resolveExecutionSpeedProfile,
  type ExecutionMode,
  type ExecutionSpeed,
} from '../lib/computerUse';
import { encodeFloat32ToPcm16Base64, PcmAudioQueue, playHudCue } from '../lib/liveVoiceClient';

const MODES: ExecutionMode[] = ['dry_run', 'guide', 'background', 'drive'];
const SPEEDS: ExecutionSpeed[] = ['slow', 'normal', 'fast'];

interface PendingComputerApproval {
  id: string;
  tier?: string;
  description: string;
}

export function DesktopLauncherPage() {
  const navigate = useNavigate();
  const [liveState, setLiveState] = useState<LiveSessionState>('disconnected');
  const [mode, setMode] = useState<ExecutionMode>('dry_run');
  const [speed, setSpeed] = useState<ExecutionSpeed>('normal');
  const [consentGranted, setConsentGranted] = useState(false);
  const [pendingApproval, setPendingApproval] = useState<PendingComputerApproval | null>(null);
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [micActive, setMicActive] = useState(false);
  const [inputTranscript, setInputTranscript] = useState('');
  const [outputTranscript, setOutputTranscript] = useState('');
  const [statusLine, setStatusLine] = useState('Ready · Ctrl+Shift+Space to toggle');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const inAudioCtxRef = useRef<AudioContext | null>(null);
  const outAudioCtxRef = useRef<AudioContext | null>(null);
  const outQueueRef = useRef<PcmAudioQueue | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const videoTimerRef = useRef<number | null>(null);
  const stopAudioGraphRef = useRef<(() => void) | null>(null);
  const speedRef = useRef<ExecutionSpeed>(speed);
  const consentRef = useRef<boolean>(consentGranted);
  const liveStateRef = useRef<LiveSessionState>(liveState);
  const escDetectorRef = useRef(new DoubleEscDetector(1000));

  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);

  useEffect(() => {
    consentRef.current = consentGranted;
  }, [consentGranted]);

  useEffect(() => {
    liveStateRef.current = liveState;
  }, [liveState]);

  const refreshPolicyAndApprovals = useCallback(async () => {
    try {
      const [statusRes, aprRes] = await Promise.all([
        fetch('/api/computer/status'),
        fetch('/api/edith/approvals'),
      ]);
      if (statusRes.ok) {
        const data = (await statusRes.json()) as {
          policy?: { mode?: ExecutionMode; executionSpeed?: ExecutionSpeed; hostedCaptureConsent?: boolean };
        };
        if (data.policy?.mode) setMode(data.policy.mode);
        if (data.policy?.executionSpeed) setSpeed(data.policy.executionSpeed);
        if (typeof data.policy?.hostedCaptureConsent === 'boolean') {
          setConsentGranted(data.policy.hostedCaptureConsent);
        }
      }
      if (aprRes.ok) {
        const aprData = (await aprRes.json()) as {
          approvals?: Array<{ id: string; action_type?: string; tier?: string; description: string }>;
        };
        const compApr = (aprData.approvals || []).find((a) => a.action_type === 'computer_action') || aprData.approvals?.[0] || null;
        setPendingApproval(compApr ? { id: compApr.id, tier: compApr.tier, description: compApr.description } : null);
      }
    } catch {
      // ignore transient offline poll
    }
  }, []);

  useEffect(() => {
    void refreshPolicyAndApprovals();
    const id = window.setInterval(() => void refreshPolicyAndApprovals(), 2000);
    return () => window.clearInterval(id);
  }, [refreshPolicyAndApprovals]);

  const stopSession = useCallback(() => {
    if (videoTimerRef.current) {
      window.clearInterval(videoTimerRef.current);
      videoTimerRef.current = null;
    }
    try {
      stopAudioGraphRef.current?.();
    } catch {
      // ignore
    }
    stopAudioGraphRef.current = null;

    micStreamRef.current?.getTracks().forEach((t) => t.stop());
    micStreamRef.current = null;
    outQueueRef.current?.clear();

    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }

    setMicActive(false);
    setLiveState('disconnected');
  }, []);

  useEffect(() => () => stopSession(), [stopSession]);

  const startOrToggleLive = useCallback(async () => {
    if (
      liveStateRef.current !== 'disconnected' &&
      liveStateRef.current !== 'error' &&
      liveStateRef.current !== 'blocked'
    ) {
      stopSession();
      setStatusLine('Live session closed');
      return;
    }

    setLiveState('connecting');
    setInputTranscript('');
    setOutputTranscript('');
    setStatusLine('Connecting voice + screen…');

    const outCtx = outAudioCtxRef.current ?? new AudioContext({ sampleRate: 24000 });
    outAudioCtxRef.current = outCtx;
    await outCtx.resume().catch(() => {});
    const analyser = outCtx.createAnalyser();
    analyser.connect(outCtx.destination);
    const queue = new PcmAudioQueue(outCtx, analyser, 24000, 1.0);
    outQueueRef.current = queue;

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/api/computer/live`);
    wsRef.current = ws;

    const startAudioCapture = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
        });
        micStreamRef.current = stream;
        const ctx = inAudioCtxRef.current ?? new AudioContext();
        inAudioCtxRef.current = ctx;
        await ctx.resume().catch(() => {});
        const src = ctx.createMediaStreamSource(stream);
        const mute = ctx.createGain();
        mute.gain.value = 0;

        const scriptNode = ctx.createScriptProcessor(2048, 1, 1);
        scriptNode.onaudioprocess = (ev) => {
          const activeWs = wsRef.current;
          if (!activeWs || activeWs.readyState !== WebSocket.OPEN) return;
          const b64 = encodeFloat32ToPcm16Base64(ev.inputBuffer.getChannelData(0), ctx.sampleRate, 16000);
          if (b64) activeWs.send(JSON.stringify({ type: 'audio', data: b64 }));
        };
        src.connect(scriptNode);
        scriptNode.connect(mute);
        mute.connect(ctx.destination);

        stopAudioGraphRef.current = () => {
          src.disconnect();
          scriptNode.disconnect();
          mute.disconnect();
        };
        setMicActive(true);
      } catch {
        setMicActive(false);
        setStatusLine('Mic unavailable — type your command');
      }
    };

    const startFrameLoop = () => {
      const pushFrame = async () => {
        if (wsRef.current !== ws || ws.readyState !== WebSocket.OPEN) return;
        if (!consentRef.current) return;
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
      const intervalMs = resolveExecutionSpeedProfile(speedRef.current).frameIntervalMs;
      videoTimerRef.current = window.setInterval(() => void pushFrame(), intervalMs);
    };

    ws.onmessage = (ev) => {
      if (wsRef.current !== ws) return;
      let msg: {
        type?: string;
        data?: string;
        text?: string;
        message?: string;
        name?: string;
        phase?: string;
        status?: string;
        summary?: string;
        description?: string;
        reason?: string;
        consentGranted?: boolean;
      };
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }

      if (msg.type === 'ready') {
        playHudCue(outCtx, 'wake');
        setLiveState('listening');
        setStatusLine(msg.consentGranted ? 'Listening + streaming screen' : 'Listening (vision consent off)');
        void startAudioCapture();
        startFrameLoop();
      } else if (msg.type === 'input_transcript' && msg.text) {
        setOutputTranscript('');
        setInputTranscript(msg.text);
      } else if (msg.type === 'output_transcript' && msg.text) {
        setOutputTranscript((prev) => `${prev}${msg.text}`.trimStart());
      } else if (msg.type === 'audio' && msg.data) {
        setLiveState('speaking');
        queue.enqueueBase64(msg.data);
      } else if (msg.type === 'interrupted') {
        queue.clear();
        setLiveState('listening');
        setStatusLine('Redirected — listening');
      } else if (msg.type === 'user_interrupt') {
        queue.clear();
        setLiveState('listening');
        setStatusLine('Paused — control yielded to you');
      } else if (msg.type === 'reconnecting') {
        setLiveState('connecting');
        setStatusLine('Resuming long session…');
      } else if (msg.type === 'resumed') {
        setLiveState('listening');
        setStatusLine('Session resumed cleanly');
      } else if (msg.type === 'tool') {
        if (msg.phase === 'start') {
          setLiveState('thinking');
          setStatusLine(`Running ${msg.name}…`);
        } else {
          setStatusLine(msg.summary || `${msg.name} ${msg.status || 'done'}`);
        }
      } else if (msg.type === 'approval') {
        setStatusLine(`Approval needed: ${msg.description || 'Confirm below'}`);
        void refreshPolicyAndApprovals();
      } else if (msg.type === 'approval_resolved') {
        setPendingApproval(null);
        void refreshPolicyAndApprovals();
      } else if (msg.type === 'emergency_stop') {
        setStatusLine(msg.reason || 'Stopped');
        stopSession();
      } else if (msg.type === 'turn_complete') {
        void queue.waitForDrain().then(() => {
          if (wsRef.current === ws) setLiveState('listening');
        });
      } else if (msg.type === 'error') {
        setStatusLine(msg.message || 'Live connection error');
        setLiveState('error');
        stopSession();
      }
    };

    ws.onerror = () => {
      if (wsRef.current === ws) {
        setStatusLine('Live WebSocket error');
        setLiveState('error');
        stopSession();
      }
    };

    ws.onclose = () => {
      if (wsRef.current === ws) stopSession();
    };
  }, [refreshPolicyAndApprovals, stopSession]);

  const handleEmergencyStop = useCallback(
    async (reason = 'Quick Bar Stop') => {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        try {
          wsRef.current.send(JSON.stringify({ type: 'stop', reason }));
        } catch {
          // ignore
        }
      }
      stopSession();
      setStatusLine('Stopped — released all control');
      try {
        await fetch('/api/computer/session/stop', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason }),
        });
        await window.edithDesktop?.triggerEmergencyStop(reason);
      } catch {
        // ignore
      }
    },
    [stopSession],
  );

  // Listen for global Electron launcher triggers (Ctrl+Shift+Space / Ctrl+Shift+V / F8 hold-to-talk)
  const pttHeldRef = useRef(false);
  useEffect(() => {
    const unsub = window.edithDesktop?.onLauncherTrigger?.((ev) => {
      if (ev.action === 'ptt_start') {
        pttHeldRef.current = true;
        setStatusLine('Hold-to-talk active (F8) — speaking…');
        if (
          liveStateRef.current === 'disconnected' ||
          liveStateRef.current === 'error' ||
          liveStateRef.current === 'blocked'
        ) {
          void startOrToggleLive();
        }
        return;
      }
      if (ev.action === 'ptt_end') {
        if (!pttHeldRef.current) return;
        pttHeldRef.current = false;
        setStatusLine('Released F8 — processing…');
        // Stop mic tracks after release so the utterance commits immediately
        if (micStreamRef.current) {
          micStreamRef.current.getTracks().forEach((t) => {
            t.enabled = false;
          });
          setMicActive(false);
          window.setTimeout(() => {
            if (!pttHeldRef.current && wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
              // Keep session open briefly for reply, then let user tap/hold again
              setStatusLine('Hold F8 to speak · Ctrl+Shift+Space for bar');
            }
          }, 250);
        }
        return;
      }
      inputRef.current?.focus();
      if (ev.action === 'toggle_live') {
        void startOrToggleLive();
      }
    });
    return () => {
      unsub?.();
    };
  }, [startOrToggleLive]);

  // Double-Esc ends session; single Esc when disconnected hides Electron quick bar
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (escDetectorRef.current.registerEsc()) {
        void handleEmergencyStop('Double-Esc in Quick Bar');
      } else if (liveStateRef.current === 'disconnected') {
        void window.edithDesktop?.hideLauncher?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleEmergencyStop]);

  const handleCycleMode = async () => {
    const next = MODES[(MODES.indexOf(mode) + 1) % MODES.length];
    setMode(next);
    setStatusLine(`Mode switched to ${EXECUTION_MODE_META[next].label}`);
    try {
      await fetch('/api/computer/policy', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: next }),
      });
    } catch {
      // ignore
    }
  };

  const handleToggleConsent = async () => {
    const next = !consentGranted;
    setConsentGranted(next);
    setStatusLine(next ? 'Hosted screen vision enabled' : 'Hosted screen vision paused');
    try {
      await fetch('/api/computer/consent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ granted: next }),
      });
    } catch {
      // ignore
    }
  };

  const handleResolveApproval = async (decision: 'approve' | 'deny') => {
    if (!pendingApproval || approvalBusy) return;
    setApprovalBusy(true);
    try {
      const res = await fetch(`/api/edith/approvals/${pendingApproval.id}/${decision}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (res.ok) {
        setStatusLine(decision === 'approve' ? 'Action approved & executed' : 'Action denied — paused');
        setPendingApproval(null);
        void refreshPolicyAndApprovals();
      }
    } catch {
      setStatusLine('Approval request failed');
    } finally {
      setApprovalBusy(false);
    }
  };

  const handleCycleSpeed = async () => {
    const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
    setSpeed(next);
    try {
      await fetch('/api/computer/policy', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ executionSpeed: next }),
      });
    } catch {
      // ignore
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const txt = draft.trim();
    if (!txt) return;

    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      const msgType = liveState === 'thinking' || liveState === 'speaking' ? 'redirect' : 'text';
      wsRef.current.send(JSON.stringify({ type: msgType, text: txt }));
      setDraft('');
      return;
    }

    setBusy(true);
    try {
      const res = await fetch('/api/computer/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: txt }),
      });
      const data = (await res.json()) as { handled?: boolean; step?: { summary?: string } };
      if (!data.handled) {
        await fetch('/api/computer/session/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ task: txt }),
        });
        setStatusLine(`Started task (${mode})`);
      } else {
        setStatusLine(data.step?.summary || 'Dispatched');
      }
      setDraft('');
    } catch {
      setStatusLine('Command failed');
    } finally {
      setBusy(false);
    }
  };

  const handleOpenWorkspace = () => {
    if (window.edithDesktop?.openWorkspace) {
      void window.edithDesktop.openWorkspace();
    } else {
      navigate('/computer');
    }
  };

  const isRunning = liveState !== 'disconnected' && liveState !== 'error' && liveState !== 'blocked';

  const modeMeta = EXECUTION_MODE_META[mode];

  return (
    <div className="min-h-screen w-full p-2 flex items-center justify-center bg-transparent">
      <div
        className="w-full max-w-[584px] rounded-2xl border px-3.5 py-2.5 shadow-2xl space-y-2"
        style={{
          background: 'rgba(10, 14, 23, 0.96)',
          borderColor: pendingApproval ? 'rgba(245, 158, 11, 0.7)' : isRunning ? '#38bdf8' : 'rgba(56, 189, 248, 0.35)',
          color: '#e2e8f0',
        }}
        data-testid="desktop-launcher-bar"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={() => void startOrToggleLive()}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-semibold cursor-pointer shrink-0"
              style={{
                background: isRunning ? 'rgba(248,113,113,0.18)' : '#38bdf8',
                color: isRunning ? '#f87171' : '#050810',
                border: isRunning ? '1px solid rgba(248,113,113,0.45)' : '1px solid transparent',
              }}
            >
              {isRunning ? <MicOff size={13} /> : <Mic size={13} />}
              <span>{isRunning ? (micActive ? 'Live On' : 'Live Text') : 'Start Voice'}</span>
            </button>

            <span className="text-[10px] hud-mono uppercase px-1.5 py-0.5 rounded border border-slate-700 text-sky-300 shrink-0">
              {liveState}
            </span>

            <button
              type="button"
              onClick={() => void handleCycleMode()}
              className="text-[10px] hud-mono uppercase px-1.5 py-0.5 rounded border cursor-pointer shrink-0"
              style={{
                borderColor: `${modeMeta.color}66`,
                color: modeMeta.color,
                background: `${modeMeta.color}14`,
              }}
              aria-label={`Switch mode (current: ${modeMeta.label})`}
              title={`Click to switch mode (Dry-Run / Guide / Background / Drive)`}
            >
              {modeMeta.badge}
            </button>

            <button
              type="button"
              onClick={() => void handleToggleConsent()}
              className="flex items-center gap-1 text-[10px] hud-mono uppercase px-1.5 py-0.5 rounded border cursor-pointer shrink-0"
              style={{
                borderColor: consentGranted ? 'rgba(52,211,153,0.45)' : 'rgba(148,163,184,0.3)',
                color: consentGranted ? '#34d399' : '#94a3b8',
              }}
              aria-label={consentGranted ? 'Disable screen vision' : 'Enable screen vision'}
              title="Toggle hosted Live vision frames"
            >
              {consentGranted ? <Eye size={10} /> : <EyeOff size={10} />}
              <span>{consentGranted ? 'Vision' : 'Blind'}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleCycleSpeed()}
              className="text-[10px] hud-mono uppercase px-1.5 py-0.5 rounded border border-slate-700 text-amber-300 hover:border-amber-400 cursor-pointer shrink-0"
              aria-label={`Switch execution speed (current: ${EXECUTION_SPEED_META[speed].label})`}
              title="Click to cycle execution speed"
            >
              {EXECUTION_SPEED_META[speed].label}
            </button>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void handleEmergencyStop('Quick Bar Stop button')}
              className="flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer text-red-400"
              style={{ borderColor: 'rgba(248,113,113,0.45)', background: 'rgba(248,113,113,0.12)' }}
              title="Stop & release control (Esc×2)"
            >
              <OctagonX size={12} />
              <span>Stop</span>
            </button>
            <button
              type="button"
              onClick={handleOpenWorkspace}
              className="p-1.5 rounded-lg border border-slate-700 text-slate-300 hover:text-white cursor-pointer"
              aria-label="Open full workspace"
              title="Open full E.D.I.T.H. Workspace (Ctrl+Shift+O)"
            >
              <ExternalLink size={12} />
            </button>
            {window.edithDesktop?.hideLauncher && (
              <button
                type="button"
                onClick={() => void window.edithDesktop?.hideLauncher?.()}
                className="p-1.5 rounded-lg border border-slate-700 text-slate-400 hover:text-white cursor-pointer"
                aria-label="Hide quick bar"
                title="Hide Quick Bar"
              >
                <X size={12} />
              </button>
            )}
          </div>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex items-center gap-2">
          <input
            ref={inputRef}
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            aria-label="Quick voice or typed desktop command"
            placeholder={
              isRunning
                ? 'Speak or type here to act or redirect mid-task…'
                : 'Type desktop command (e.g. open Chrome, click #2)…'
            }
            className="flex-1 px-3 py-1.5 rounded-xl border border-slate-700 bg-slate-950/70 text-xs text-slate-100 outline-none focus:border-sky-400 min-w-0"
          />
          <button
            type="submit"
            disabled={busy || !draft.trim()}
            className="flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-40 shrink-0"
            style={{ background: 'rgba(56, 189, 248, 0.16)', color: '#38bdf8', border: '1px solid rgba(56, 189, 248, 0.45)' }}
          >
            <Send size={12} />
            <span>Send</span>
          </button>
        </form>

        {(mode === 'dry_run' || !consentGranted) && !pendingApproval && (
          <div
            className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl border text-[11px]"
            style={{ background: 'rgba(245, 158, 11, 0.08)', borderColor: 'rgba(245, 158, 11, 0.35)' }}
          >
            <div className="flex items-center gap-1.5 min-w-0 text-amber-200/95">
              <ShieldAlert size={12} className="shrink-0 text-amber-400" />
              <span className="truncate">
                {mode === 'dry_run' && !consentGranted
                  ? 'Dry-Run (no real clicks) · Screen vision off'
                  : mode === 'dry_run'
                    ? 'Dry-Run mode — actions are simulated only'
                    : 'Screen vision off — agent cannot see live frames'}
              </span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {mode === 'dry_run' && (
                <button
                  type="button"
                  onClick={async () => {
                    setMode('drive');
                    setStatusLine('Mode switched to Live Drive');
                    await fetch('/api/computer/policy', {
                      method: 'PUT',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ mode: 'drive' }),
                    }).catch(() => {});
                  }}
                  className="px-2 py-0.5 rounded-lg font-semibold border cursor-pointer"
                  style={{ borderColor: 'rgba(56,189,248,0.5)', background: 'rgba(56,189,248,0.16)', color: '#7dd3fc' }}
                >
                  Enable Drive
                </button>
              )}
              {!consentGranted && (
                <button
                  type="button"
                  onClick={() => void handleToggleConsent()}
                  className="px-2 py-0.5 rounded-lg font-semibold border cursor-pointer"
                  style={{ borderColor: 'rgba(52,211,153,0.5)', background: 'rgba(52,211,153,0.14)', color: '#6ee7b7' }}
                >
                  Enable Vision
                </button>
              )}
            </div>
          </div>
        )}

        {pendingApproval ? (
          <div
            className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl border text-[11px]"
            style={{ background: 'rgba(245, 158, 11, 0.12)', borderColor: 'rgba(245, 158, 11, 0.45)' }}
          >
            <div className="flex items-center gap-1.5 min-w-0 text-amber-200">
              <ShieldAlert size={13} className="shrink-0 text-amber-400" />
              <span className="truncate">{pendingApproval.description}</span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                disabled={approvalBusy}
                onClick={() => void handleResolveApproval('approve')}
                className="flex items-center gap-1 px-2 py-0.5 rounded-lg font-semibold cursor-pointer disabled:opacity-40"
                style={{ background: '#34d399', color: '#050810' }}
              >
                <Check size={11} />
                <span>Approve</span>
              </button>
              <button
                type="button"
                disabled={approvalBusy}
                onClick={() => void handleResolveApproval('deny')}
                className="px-2 py-0.5 rounded-lg font-semibold border cursor-pointer disabled:opacity-40 text-red-300"
                style={{ borderColor: 'rgba(248,113,113,0.45)', background: 'rgba(248,113,113,0.12)' }}
              >
                Deny
              </button>
            </div>
          </div>
        ) : (
          <div className="text-[11px] hud-mono truncate text-slate-300">
            {outputTranscript
              ? `E.D.I.T.H.: ${outputTranscript}`
              : inputTranscript
                ? `You: ${inputTranscript}`
                : statusLine}
          </div>
        )}
      </div>
    </div>
  );
}
