/**
 * Real-time PCM audio utilities for Gemini 4 Live duplex voice and
 * streaming 24kHz PCM Text-to-Speech playback.
 */

/**
 * Downsamples Float32 audio from inputRate to targetRate (16kHz for Gemini Live)
 * and encodes it as 16-bit little-endian PCM base64.
 */
export function encodeFloat32ToPcm16Base64(input: Float32Array, inputRate: number, targetRate = 16000): string {
  if (!input.length || inputRate <= 0) return '';
  const ratio = inputRate / targetRate;
  const outLen = Math.max(1, Math.floor(input.length / ratio));
  const bytes = new Uint8Array(outLen * 2);
  const view = new DataView(bytes.buffer);

  for (let i = 0; i < outLen; i++) {
    const srcIdx = Math.min(input.length - 1, Math.floor(i * ratio));
    const s = Math.max(-1, Math.min(1, input[srcIdx]));
    const int16 = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
    view.setInt16(i * 2, int16, true);
  }

  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Decodes base64 or raw 16-bit little-endian PCM bytes into normalized Float32 [-1, 1].
 */
export function decodePcm16BytesToFloat32(bytes: Uint8Array): Float32Array {
  const usableBytes = bytes.length - (bytes.length % 2);
  const samples = usableBytes / 2;
  const out = new Float32Array(samples);
  const view = new DataView(bytes.buffer, bytes.byteOffset, usableBytes);
  for (let i = 0; i < samples; i++) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

/**
 * Gapless 24kHz PCM playback scheduler using AudioContext.
 */
export class PcmAudioQueue {
  private ctx: AudioContext;
  private analyser: AnalyserNode;
  private nextStart = 0;
  private activeSources = new Set<AudioBufferSourceNode>();
  private sampleRate: number;
  private playbackRate: number;

  constructor(ctx: AudioContext, analyser: AnalyserNode, sampleRate = 24000, playbackRate = 1.0) {
    this.ctx = ctx;
    this.analyser = analyser;
    this.sampleRate = sampleRate;
    this.playbackRate = Math.max(0.7, Math.min(1.6, playbackRate || 1.0));
  }

  setPlaybackRate(rate: number): void {
    this.playbackRate = Math.max(0.7, Math.min(1.6, rate || 1.0));
  }

  enqueueBytes(bytes: Uint8Array): void {
    const float32 = decodePcm16BytesToFloat32(bytes);
    if (!float32.length) return;
    const buffer = this.ctx.createBuffer(1, float32.length, this.sampleRate);
    buffer.getChannelData(0).set(float32);

    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = this.playbackRate;
    src.connect(this.analyser);

    const now = this.ctx.currentTime;
    const startAt = Math.max(now + 0.012, this.nextStart);
    this.nextStart = startAt + buffer.duration / this.playbackRate;

    this.activeSources.add(src);
    src.onended = () => {
      this.activeSources.delete(src);
    };
    src.start(startAt);
  }

  enqueueBase64(b64: string): void {
    this.enqueueBytes(base64ToBytes(b64));
  }

  async waitForDrain(): Promise<void> {
    const remainingMs = Math.max(0, (this.nextStart - this.ctx.currentTime) * 1000);
    if (remainingMs > 10) {
      await new Promise((r) => window.setTimeout(r, remainingMs + 30));
    }
  }

  clear(): void {
    for (const src of this.activeSources) {
      try {
        src.stop();
      } catch {
        // ignore
      }
    }
    this.activeSources.clear();
    this.nextStart = 0;
  }

  get isPlaying(): boolean {
    return this.activeSources.size > 0 || this.nextStart > this.ctx.currentTime + 0.02;
  }
}

/**
 * Plays a subtle Stark HUD tactical chime cue on mic engage, capture commit, or ready.
 */
export function playHudCue(ctx: AudioContext | null, kind: 'wake' | 'commit' | 'stop'): void {
  if (!ctx || ctx.state !== 'running') return;
  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';

    if (kind === 'wake') {
      osc.frequency.setValueAtTime(660, now);
      osc.frequency.exponentialRampToValueAtTime(990, now + 0.075);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.032, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.11);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.12);
    } else if (kind === 'commit') {
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.exponentialRampToValueAtTime(1180, now + 0.055);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.024, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.075);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.085);
    } else {
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(340, now + 0.08);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.022, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.09);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.1);
    }
  } catch {
    // Non-critical UI chime
  }
}

/**
 * Streams 24kHz raw PCM from /api/edith/speak-stream and schedules gapless playback
 * as soon as the first audio chunk arrives (~500ms).
 */
export async function streamSpeakPcm(opts: {
  text: string;
  voice: string;
  rate?: number;
  ctx: AudioContext;
  analyser: AnalyserNode;
  signal: AbortSignal;
  isCancelled: () => boolean;
  onFirstAudio?: () => void;
}): Promise<boolean> {
  const { text, voice, rate = 1.0, ctx, analyser, signal, isCancelled, onFirstAudio } = opts;
  if (ctx.state === 'suspended') {
    await ctx.resume().catch(() => {});
  }

  const res = await fetch('/api/edith/speak-stream', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, voice }),
  });
  if (!res.ok || !res.body) return false;

  const reader = res.body.getReader();
  const queue = new PcmAudioQueue(ctx, analyser, 24000, rate);
  let leftover: number | null = null;
  let gotAudio = false;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || isCancelled()) break;
      if (!value || value.length === 0) continue;

      let chunk: Uint8Array;
      if (leftover !== null) {
        chunk = new Uint8Array(value.length + 1);
        chunk[0] = leftover;
        chunk.set(value, 1);
        leftover = null;
      } else {
        chunk = value;
      }

      if (chunk.length % 2 === 1) {
        leftover = chunk[chunk.length - 1];
        chunk = chunk.subarray(0, chunk.length - 1);
      }

      if (chunk.length >= 2) {
        if (!gotAudio) {
          gotAudio = true;
          onFirstAudio?.();
        }
        queue.enqueueBytes(chunk);
      }
    }

    if (isCancelled()) {
      queue.clear();
      return gotAudio;
    }

    await queue.waitForDrain();
    return gotAudio;
  } catch {
    queue.clear();
    return false;
  }
}
