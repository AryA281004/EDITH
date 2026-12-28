import { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, MicOff, Monitor, Radio, Send, ShieldAlert, Volume2 } from 'lucide-react';
import { toast } from 'sonner';
import type { LiveSessionState } from '../lib/computerLive';
import { resolveExecutionSpeedProfile, type ExecutionSpeed, type ScreenObservation } from '../lib/computerUse';
import { encodeFloat32ToPcm16Base64, PcmAudioQueue, playHudCue } from '../lib/liveVoiceClient';

interface ComputerLivePanelProps {
  hostedConsentGranted: boolean;
  isElectronDesktop: boolean;
  companionAttached: boolean;
  latestObservation: ScreenObservation | null;
  executionSpeed?: ExecutionSpeed;
  registerStopHandler?: (handler: ((reason?: string) => void) | null) => void;
  onGrantConsent: () => Promise<void>;
  onRefreshStatus: () => Promise<void>;
}

const registeredComputerWorklets = new WeakSet<AudioContext>();

export function ComputerLivePanel({
  hostedConsentGranted,
  isElectronDesktop,
  companionAttached,
  latestObservation,
  executionSpeed = 'normal',
  registerStopHandler,
  onGrantConsent,
  onRefreshStatus,
}: ComputerLivePanelProps) {
  const [liveState, setLiveState] = useState<LiveSessionState>('disconnected');
  const [micActive, setMicActive] = useState(false);
  const [videoSourceLabel, setVideoSourceLabel] = useState<'none' | 'desktop_gdi' | 'display_share' | 'viewport_sync'>('none');
  const [consentRequiredMsg, setConsentRequiredMsg] = useState<string | null>(null);
  const [blackoutMsg, setBlackoutMsg] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [resumableArmed, setResumableArmed] = useState(false);
  const [inputTranscript, setInputTranscript] = useState('');
  const [outputTranscript, setOutputTranscript] = useState('');
  const [lastToolSummary, setLastToolSummary] = useState<string | null>(null);
  const [framesAcked, setFramesAcked] = useState(0);
  const [textDraft, setTextDraft] = useState('');

  const wsRef = useRef<WebSocket | null>(null);
  const inAudioCtxRef = useRef<AudioContext | null>(null);
  const outAudioCtxRef = useRef<AudioContext | null>(null);
  const outQueueRef = useRef<PcmAudioQueue | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const displayStreamRef = useRef<MediaStream | null>(null);
  const videoTimerRef = useRef<number | null>(null);
  const stopAudioGraphRef = useRef<(() => void) | null>(null);
  const consentRef = useRef(hostedConsentGranted);
  const latestObsRef = useRef(latestObservation);
  const speedRef = useRef<ExecutionSpeed>(executionSpeed);

  useEffect(() => {
    consentRef.current = hostedConsentGranted;
    if (hostedConsentGranted) setConsentRequiredMsg(null);
  }, [hostedConsentGranted]);

  useEffect(() => {
    latestObsRef.current = latestObservation;
  }, [latestObservation]);

  useEffect(() => {
    speedRef.current = executionSpeed;
  }, [executionSpeed]);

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

    displayStreamRef.current?.getTracks().forEach((t) => t.stop());
    displayStreamRef.current = null;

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
    setVideoSourceLabel('none');
    setResumableArmed(false);
    setStatusBanner(null);
    setLiveState('disconnected');
  }, []);

  useEffect(() => {
    if (!registerStopHandler) return;
    const stopFromHost = (reason = 'Emergency Stop (Esc×2)') => {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        try {
          wsRef.current.send(JSON.stringify({ type: 'stop', reason }));
        } catch {
          // ignore
        }
      }
      stopSession();
    };
    registerStopHandler(stopFromHost);
    return () => registerStopHandler(null);
  }, [registerStopHandler, stopSession]);

  useEffect(() => {
    return () => {
      stopSession();
    };
  }, [stopSession]);

  const startLiveSession = useCallback(async () => {
    if (liveState !== 'disconnected' && liveState !== 'error' && liveState !== 'blocked') {
      stopSession();
      return;
    }

    setLiveState('connecting');
    setConsentRequiredMsg(null);
    setBlackoutMsg(null);
    setStatusBanner(null);
    setResumableArmed(false);
    setInputTranscript('');
    setOutputTranscript('');
    setLastToolSummary(null);
    setFramesAcked(0);

    // Output 24kHz AudioContext + gapless PCM queue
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

        let workletNode: AudioWorkletNode | null = null;
        let scriptNode: ScriptProcessorNode | null = null;

        const forwardPcm = (samples: Float32Array) => {
          const activeWs = wsRef.current;
          if (!activeWs || activeWs.readyState !== WebSocket.OPEN) return;
          const b64 = encodeFloat32ToPcm16Base64(samples, ctx.sampleRate, 16000);
          if (b64) activeWs.send(JSON.stringify({ type: 'audio', data: b64 }));
        };

        let workletReady = false;
        if (typeof AudioWorkletNode !== 'undefined' && ctx.audioWorklet) {
          try {
            if (!registeredComputerWorklets.has(ctx)) {
              const processorCode = `
                class EdithComputerPcmProcessor extends AudioWorkletProcessor {
                  constructor() { super(); this._buf = new Float32Array(2048); this._idx = 0; }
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
                registerProcessor('edith-computer-pcm', EdithComputerPcmProcessor);
              `;
              const blobUrl = URL.createObjectURL(new Blob([processorCode], { type: 'application/javascript' }));
              await ctx.audioWorklet.addModule(blobUrl);
              URL.revokeObjectURL(blobUrl);
              registeredComputerWorklets.add(ctx);
            }
            workletNode = new AudioWorkletNode(ctx, 'edith-computer-pcm');
            workletNode.port.onmessage = (e: MessageEvent<Float32Array>) => {
              if (e.data) forwardPcm(e.data);
            };
            src.connect(workletNode);
            workletNode.connect(mute);
            mute.connect(ctx.destination);
            workletReady = true;
          } catch {
            workletReady = false;
          }
        }

        if (!workletReady) {
          scriptNode = ctx.createScriptProcessor(2048, 1, 1);
          scriptNode.onaudioprocess = (ev) => forwardPcm(ev.inputBuffer.getChannelData(0));
          src.connect(scriptNode);
          scriptNode.connect(mute);
          mute.connect(ctx.destination);
        }

        stopAudioGraphRef.current = () => {
          src.disconnect();
          workletNode?.disconnect();
          scriptNode?.disconnect();
          mute.disconnect();
        };
        setMicActive(true);
      } catch {
        setMicActive(false);
        toast.info('Microphone unavailable — you can still type prompts and stream screen frames in this live session.');
      }
    };

    const startScreenCapture = async () => {
      if (isElectronDesktop && window.edithDesktop?.captureDesktopFrame) {
        setVideoSourceLabel('desktop_gdi');
        const pushDesktop = async () => {
          if (wsRef.current !== ws || ws.readyState !== WebSocket.OPEN) return;
          if (!consentRef.current) return;
          const snap = await window.edithDesktop?.captureDesktopFrame();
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
          } else if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'sync_observation' }));
          }
        };
        await pushDesktop();
        videoTimerRef.current = window.setInterval(
          () => void pushDesktop(),
          resolveExecutionSpeedProfile(speedRef.current).frameIntervalMs,
        );
        return;
      }

      if (typeof navigator !== 'undefined' && navigator.mediaDevices?.getDisplayMedia && !companionAttached) {
        try {
          const displayStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
          displayStreamRef.current = displayStream;
          setVideoSourceLabel('display_share');
          const video = document.createElement('video');
          video.srcObject = displayStream;
          video.muted = true;
          await video.play();

          const pushDisplayFrame = () => {
            if (wsRef.current !== ws || ws.readyState !== WebSocket.OPEN) return;
            if (!consentRef.current || !video.videoWidth || !video.videoHeight) return;
            const scale = Math.min(1, 1280 / video.videoWidth);
            const canvas = document.createElement('canvas');
            canvas.width = Math.round(video.videoWidth * scale);
            canvas.height = Math.round(video.videoHeight * scale);
            const ctx = canvas.getContext('2d');
            if (!ctx) return;
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const dataUrl = canvas.toDataURL('image/jpeg', 0.65);
            ws.send(
              JSON.stringify({
                type: 'video',
                data: dataUrl,
                width: canvas.width,
                height: canvas.height,
                sentAt: Date.now(),
                activeAppName: 'Display Share',
                windowTitle: 'Live Computer Session',
              }),
            );
          };

          displayStream.getVideoTracks()[0]?.addEventListener('ended', () => {
            setVideoSourceLabel('viewport_sync');
          });
          pushDisplayFrame();
          videoTimerRef.current = window.setInterval(
            pushDisplayFrame,
            resolveExecutionSpeedProfile(speedRef.current).frameIntervalMs,
          );
          return;
        } catch {
          // Fall back to viewport/companion sync below if browser denies getDisplayMedia
        }
      }

      setVideoSourceLabel(companionAttached ? 'desktop_gdi' : 'viewport_sync');
      videoTimerRef.current = window.setInterval(() => {
        if (wsRef.current !== ws || ws.readyState !== WebSocket.OPEN) return;
        const obs = latestObsRef.current;
        if (consentRef.current && obs?.screenshotDataUrl) {
          ws.send(
            JSON.stringify({
              type: 'video',
              data: obs.screenshotDataUrl,
              frameHash: obs.frameHash,
              width: obs.viewport.width,
              height: obs.viewport.height,
              sentAt: Date.now(),
              activeAppName: obs.activeApp?.appName,
              windowTitle: obs.title || obs.activeApp?.windowTitle,
            }),
          );
        } else {
          ws.send(JSON.stringify({ type: 'sync_observation' }));
        }
      }, resolveExecutionSpeedProfile(speedRef.current).frameIntervalMs);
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
        cancelledStaleActions?: boolean;
        resumable?: boolean;
        hasHandle?: boolean;
      };
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }

      if (msg.type === 'ready') {
        playHudCue(outCtx, 'wake');
        setLiveState('listening');
        if (msg.consentGranted === false) {
          setConsentRequiredMsg('Hosted vision consent is off. Click "Grant Consent" to stream live screen pixels to Gemini Live.');
        }
        void startAudioCapture();
        void startScreenCapture();
      } else if (msg.type === 'consent_required') {
        setConsentRequiredMsg(msg.message || 'Grant Hosted Vision Consent before sending screen frames to Gemini Live.');
      } else if (msg.type === 'privacy_blackout') {
        setBlackoutMsg(msg.message || 'Excluded password app active — screen stream blacked out.');
      } else if (msg.type === 'video_ack') {
        setBlackoutMsg(null);
        setFramesAcked((c) => c + 1);
      } else if (msg.type === 'input_transcript' && msg.text) {
        setStatusBanner(null);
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
        if (msg.cancelledStaleActions) {
          setLastToolSummary('Redirected — stale actions cancelled');
        }
      } else if (msg.type === 'user_interrupt') {
        queue.clear();
        setLiveState('listening');
        setStatusBanner('Paused — yielded control to your mouse/keyboard input');
      } else if (msg.type === 'session_resumption') {
        setResumableArmed(Boolean(msg.resumable || msg.hasHandle));
      } else if (msg.type === 'reconnecting') {
        setLiveState('connecting');
        setStatusBanner('Resuming long session context seamlessly…');
      } else if (msg.type === 'resumed') {
        setLiveState('listening');
        setStatusBanner(null);
        setLastToolSummary('Session resumed cleanly');
      } else if (msg.type === 'emergency_stop') {
        toast.warning(msg.reason || 'Emergency Stop ended the Live session.');
        stopSession();
      } else if (msg.type === 'interaction_status') {
        setLiveState(msg.status === 'in_progress' ? 'thinking' : 'listening');
      } else if (msg.type === 'tool') {
        if (msg.phase === 'start') {
          setLiveState('thinking');
          setLastToolSummary(`Running ${msg.name}…`);
        } else {
          setLastToolSummary(`${msg.name}: ${msg.summary || msg.status || 'done'}`);
          void onRefreshStatus();
        }
      } else if (msg.type === 'approval') {
        toast.warning(`Approval needed: ${msg.description || 'Action gated for operator approval'}`);
        void onRefreshStatus();
      } else if (msg.type === 'turn_complete') {
        void queue.waitForDrain().then(() => {
          if (wsRef.current === ws) setLiveState('listening');
        });
      } else if (msg.type === 'error') {
        toast.error(msg.message || 'Gemini Live Computer session error');
        setLiveState('error');
        stopSession();
      }
    };

    ws.onerror = () => {
      if (wsRef.current === ws) {
        setLiveState('error');
        stopSession();
      }
    };

    ws.onclose = () => {
      if (wsRef.current === ws) {
        stopSession();
      }
    };
  }, [companionAttached, isElectronDesktop, liveState, onRefreshStatus, stopSession]);

  const handleSendText = (e: React.FormEvent) => {
    e.preventDefault();
    const txt = textDraft.trim();
    if (!txt || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    const msgType = liveState === 'thinking' || liveState === 'speaking' ? 'redirect' : 'text';
    wsRef.current.send(JSON.stringify({ type: msgType, text: txt }));
    setTextDraft('');
  };

  const isRunning = liveState !== 'disconnected' && liveState !== 'error' && liveState !== 'blocked';

  return (
    <div
      className="rounded-2xl border p-3.5 space-y-2.5"
      style={{ background: 'var(--color-surface)', borderColor: isRunning ? 'var(--color-accent)' : 'var(--color-border)' }}
      data-testid="computer-live-panel"
      data-live-state={liveState}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Radio size={15} style={{ color: isRunning ? '#3ddc97' : 'var(--color-accent)' }} className="shrink-0" />
          <div className="min-w-0">
            <div className="text-xs font-semibold flex items-center gap-2 flex-wrap">
              <span>Unified Live Voice + Screen</span>
              <span
                className="text-[10px] hud-mono uppercase px-1.5 py-0.5 rounded border"
                style={{
                  borderColor: isRunning ? '#3ddc97' : 'var(--color-border)',
                  color: isRunning ? '#3ddc97' : 'var(--color-text-secondary)',
                }}
              >
                {liveState}
              </span>
              {isRunning && (
                <span className="text-[10px] hud-mono" style={{ color: 'var(--color-text-tertiary)' }}>
                  {micActive ? 'Mic 16kHz' : 'Text-Only'} · Screen: {videoSourceLabel} ({framesAcked}f)
                  {resumableArmed ? ' · Auto-Resume Armed' : ''}
                </span>
              )}
            </div>
            <div className="text-[11px]" style={{ color: 'var(--color-text-secondary)' }}>
              Single voice &amp; screen session (16 kHz mic audio + ≤1 FPS display frames).
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void startLiveSession()}
          aria-pressed={isRunning}
          className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer shrink-0"
          style={{
            background: isRunning ? 'rgba(248,113,113,0.16)' : 'var(--color-accent)',
            color: isRunning ? '#f87171' : 'var(--color-text-inverse)',
            border: isRunning ? '1px solid rgba(248,113,113,0.45)' : '1px solid transparent',
          }}
        >
          {isRunning ? <MicOff size={13} /> : <Mic size={13} />}
          <span>{isRunning ? 'Disconnect Live' : 'Start Live Voice + Screen'}</span>
        </button>
      </div>

      {statusBanner && (
        <div
          className="rounded-xl border p-2 text-xs"
          style={{ background: 'rgba(245, 165, 36, 0.08)', borderColor: 'rgba(245, 165, 36, 0.4)', color: '#f5a524' }}
        >
          {statusBanner}
        </div>
      )}

      {consentRequiredMsg && (
        <div
          className="rounded-xl border p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
          style={{ background: 'rgba(245, 165, 36, 0.08)', borderColor: 'rgba(245, 165, 36, 0.45)' }}
        >
          <span className="flex items-center gap-1.5" style={{ color: '#f5a524' }}>
            <ShieldAlert size={14} className="shrink-0" />
            <span>{consentRequiredMsg}</span>
          </span>
          <button
            type="button"
            onClick={() => void onGrantConsent()}
            className="px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer"
            style={{ background: '#f5a524', color: '#050810' }}
          >
            Grant Consent
          </button>
        </div>
      )}

      {blackoutMsg && (
        <div
          className="rounded-xl border p-2 text-xs flex items-center gap-1.5"
          style={{ background: 'rgba(248, 113, 113, 0.08)', borderColor: 'rgba(248, 113, 113, 0.4)', color: '#f87171' }}
        >
          <Monitor size={13} className="shrink-0" />
          <span>{blackoutMsg}</span>
        </div>
      )}

      {isRunning && (
        <div className="space-y-2 pt-1">
          {(inputTranscript || outputTranscript || lastToolSummary) && (
            <div
              className="rounded-xl border p-2.5 text-xs space-y-1"
              style={{ background: 'var(--color-bg)', borderColor: 'var(--color-border)' }}
            >
              {inputTranscript && (
                <div>
                  <span className="hud-mono font-semibold mr-1.5" style={{ color: 'var(--color-accent)' }}>
                    You:
                  </span>
                  <span>{inputTranscript}</span>
                </div>
              )}
              {outputTranscript && (
                <div className="flex items-start gap-1.5">
                  <Volume2 size={13} className="shrink-0 mt-0.5" style={{ color: '#3ddc97' }} />
                  <span>{outputTranscript}</span>
                </div>
              )}
              {lastToolSummary && (
                <div className="text-[11px] hud-mono" style={{ color: 'var(--color-text-secondary)' }}>
                  Action: {lastToolSummary}
                </div>
              )}
            </div>
          )}

          <form onSubmit={handleSendText} className="flex items-center gap-2">
            <input
              type="text"
              value={textDraft}
              onChange={(e) => setTextDraft(e.target.value)}
              aria-label="Send message to active live session"
              placeholder="Speak into your mic or type inside this live voice + screen session…"
              className="flex-1 px-3 py-1.5 rounded-xl border text-xs bg-transparent outline-none min-w-0"
              style={{ borderColor: 'var(--color-border)' }}
            />
            <button
              type="submit"
              disabled={!textDraft.trim()}
              className="flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-semibold border cursor-pointer disabled:opacity-40 shrink-0"
              style={{ borderColor: 'var(--color-accent)', color: 'var(--color-accent)' }}
            >
              <Send size={12} />
              <span>Send</span>
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
