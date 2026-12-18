import { normalizeTranscript, prepareAudioClipForStt } from './audioStt';
import { encodeFloat32ToPcm16Base64 } from './liveVoiceClient';

export interface PinpointDictationSession {
  stopAndTranscribe: () => Promise<{ text: string; engine: 'pinpoint' | 'browser'; latencyMs?: number }>;
  cancel: () => void;
}

/**
 * Starts a Wispr-Flow style real-time streaming dictation session:
 * - Connects WebSocket `/api/edith/stt-live` (`gemini-3.5-transcribe-live`) for live word-by-word captions
 * - Streams 16kHz PCM audio cleanly while recording
 * - Flushes final utterance immediately on stop (with WAV/Browser fallback if WS unavailable)
 */
export async function startPinpointDictation(opts?: {
  lang?: string;
  onInterim?: (text: string) => void;
  onLevel?: (rms: number) => void;
}): Promise<PinpointDictationSession> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    },
  });

  const ctx = new AudioContext();
  await ctx.resume().catch(() => {});
  const src = ctx.createMediaStreamSource(stream);
  const tap = ctx.createScriptProcessor(2048, 1, 1);
  const mute = ctx.createGain();
  mute.gain.value = 0;

  const chunks: Float32Array[] = [];
  let totalLen = 0;
  let wsReady = false;
  let committedParts: string[] = [];
  let currentInterim = '';
  let finalResolve: ((text: string) => void) | null = null;
  const startedAt = Date.now();

  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const qs = new URLSearchParams({ lang: opts?.lang || 'en-US', pauseMs: '360' });
  let ws: WebSocket | null = null;

  try {
    ws = new WebSocket(`${proto}//${window.location.host}/api/edith/stt-live?${qs.toString()}`);
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as { type?: string; text?: string };
        if (msg.type === 'ready') {
          wsReady = true;
        } else if (msg.type === 'interim' && msg.text) {
          currentInterim = msg.text;
          const preview = [...committedParts, currentInterim].filter(Boolean).join(' ').trim();
          if (preview) opts?.onInterim?.(preview);
        } else if (msg.type === 'final' && msg.text) {
          committedParts.push(msg.text);
          currentInterim = '';
          const preview = committedParts.join(' ').trim();
          if (preview) opts?.onInterim?.(preview);
          if (finalResolve) {
            const res = finalResolve;
            finalResolve = null;
            res(preview);
          }
        }
      } catch {
        // ignore malformed frame
      }
    };
    ws.onerror = () => {
      wsReady = false;
    };
  } catch {
    ws = null;
  }

  tap.onaudioprocess = (ev) => {
    const ch = ev.inputBuffer.getChannelData(0);
    const copy = new Float32Array(ch.length);
    copy.set(ch);
    chunks.push(copy);
    totalLen += copy.length;

    if (ws && ws.readyState === WebSocket.OPEN) {
      const b64 = encodeFloat32ToPcm16Base64(ch, ctx.sampleRate || 48000, 16000);
      if (b64) ws.send(JSON.stringify({ type: 'audio', data: b64 }));
    }

    if (opts?.onLevel) {
      let sum = 0;
      for (let i = 0; i < ch.length; i++) sum += ch[i] * ch[i];
      opts.onLevel(Math.sqrt(sum / ch.length));
    }
  };

  src.connect(tap);
  tap.connect(mute);
  mute.connect(ctx.destination);

  // Optional parallel Web Speech purely for zero-latency preview if offline
  let browserFinal = '';
  let browserInterim = '';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let recog: any = null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (SR) {
      recog = new SR();
      recog.lang = opts?.lang || 'en-US';
      recog.interimResults = true;
      recog.continuous = true;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      recog.onresult = (e: any) => {
        browserInterim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const t = e.results[i][0].transcript;
          if (e.results[i].isFinal) browserFinal += ` ${t}`;
          else browserInterim += t;
        }
        if (!wsReady && committedParts.length === 0 && !currentInterim) {
          const live = `${browserFinal} ${browserInterim}`.replace(/\s+/g, ' ').trim();
          if (live) opts?.onInterim?.(normalizeTranscript(live));
        }
      };
      recog.onerror = () => {};
      recog.start();
    }
  } catch {
    recog = null;
  }

  const cleanupAudio = () => {
    try {
      recog?.abort();
    } catch {
      // ignore
    }
    recog = null;
    try {
      src.disconnect();
      tap.disconnect();
      mute.disconnect();
    } catch {
      // ignore
    }
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close().catch(() => {});
  };

  const closeSocket = () => {
    try {
      ws?.close();
    } catch {
      // ignore
    }
    ws = null;
    wsReady = false;
  };

  return {
    cancel: () => {
      cleanupAudio();
      closeSocket();
    },
    stopAndTranscribe: async () => {
      const sampleRate = ctx.sampleRate || 48000;
      const browserDraft = normalizeTranscript(`${browserFinal} ${browserInterim}`);
      cleanupAudio();

      if (ws && ws.readyState === WebSocket.OPEN && wsReady) {
        if (currentInterim) {
          const flushed = await new Promise<string>((resolve) => {
            finalResolve = resolve;
            try {
              ws?.send(JSON.stringify({ type: 'flush' }));
            } catch {
              // ignore
            }
            window.setTimeout(() => {
              if (finalResolve) {
                finalResolve = null;
                resolve([...committedParts, currentInterim].filter(Boolean).join(' ').trim());
              }
            }, 950);
          });
          closeSocket();
          const clean = normalizeTranscript(flushed);
          if (clean) {
            return { text: clean, engine: 'pinpoint', latencyMs: Date.now() - startedAt };
          }
        } else {
          closeSocket();
          const liveText = normalizeTranscript(committedParts.join(' ').trim());
          if (liveText) {
            return { text: liveText, engine: 'pinpoint', latencyMs: Date.now() - startedAt };
          }
        }
      } else {
        closeSocket();
      }

      const merged = new Float32Array(totalLen);
      let offset = 0;
      for (const c of chunks) {
        merged.set(c, offset);
        offset += c.length;
      }

      const clip = prepareAudioClipForStt(merged, sampleRate);
      if (!clip) {
        return { text: browserDraft, engine: 'browser' };
      }

      try {
        const res = await fetch('/api/edith/transcribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            audioBase64: clip.wavBase64,
            mimeType: clip.mimeType,
            lang: opts?.lang || 'en-US',
            mode: 'dictation',
          }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as { text?: string; latencyMs?: number };
        const clean = normalizeTranscript(data.text || '');
        if (clean) {
          return { text: clean, engine: 'pinpoint', latencyMs: data.latencyMs };
        }
        return { text: browserDraft, engine: 'browser' };
      } catch {
        return { text: browserDraft, engine: 'browser' };
      }
    },
  };
}
