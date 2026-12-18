/**
 * Pure audio signal conditioning, 16kHz mono PCM WAV encoding,
 * ring-buffer extraction, and domain transcript normalization for pinpoint STT.
 */

const SILENCE_HALLUCINATION_RE =
  /^(?:\[(?:silence|blank_audio|noise|music|inaudible|no\s*speech)\]|(?:\((?:silence|background\s*noise|music|inaudible)\))|thank(?:s|\s+you)\s+for\s+watching[.!]?|thanks\s+for\s+listening[.!]?|subscribe\s+to\s+my\s+channel[.!]?|subtitles\s+by\b.*|you\s*[.?!]?|[.,…\s]+)$/i;

/**
 * Chunk-safe Uint8Array -> base64 encoder (avoids call-stack overflow on large buffers).
 */
export function uint8ToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    parts.push(String.fromCharCode.apply(null, sub as unknown as number[]));
  }
  return btoa(parts.join(''));
}

/**
 * Extracts a linear sample window [startSample, endSample) from a circular PCM ring buffer.
 * Automatically clamps to the maximum capacity of the ring buffer.
 */
export function sliceRingBuffer(
  ringBuf: Float32Array,
  writePos: number,
  startSample: number,
  endSample: number,
): Float32Array {
  const cap = ringBuf.length;
  if (cap === 0 || endSample <= startSample) return new Float32Array(0);
  const clampedStart = Math.max(0, writePos - cap, Math.floor(startSample));
  const clampedEnd = Math.min(writePos, Math.floor(endSample));
  const len = Math.max(0, clampedEnd - clampedStart);
  if (len === 0) return new Float32Array(0);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = ringBuf[(clampedStart + i) % cap];
  }
  return out;
}

/**
 * Computes acoustic energy, peak amplitude, zero-crossing rate, and active speech ratio
 * to separate genuine speech utterances from desk thumps, fan hum, or dead silence.
 */
export function computeSpeechEnergy(samples: Float32Array): {
  rms: number;
  peak: number;
  zcr: number;
  activeRatio: number;
  isSpeechLike: boolean;
} {
  if (samples.length === 0) {
    return { rms: 0, peak: 0, zcr: 0, activeRatio: 0, isSpeechLike: false };
  }
  let sumSq = 0;
  let peak = 0;
  let crossings = 0;
  let activeSamples = 0;

  let prev = samples[0];
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const abs = Math.abs(s);
    sumSq += s * s;
    if (abs > peak) peak = abs;
    if (abs > 0.005) activeSamples++;
    if (i > 0 && ((s >= 0 && prev < 0) || (s < 0 && prev >= 0))) {
      crossings++;
    }
    prev = s;
  }

  const rms = Math.sqrt(sumSq / samples.length);
  const zcr = samples.length > 1 ? crossings / (samples.length - 1) : 0;
  const activeRatio = activeSamples / samples.length;

  // Genuine speech holds noticeable RMS + peak and contains consonant/vowel zero crossings
  const isSpeechLike =
    rms >= 0.002 &&
    peak >= 0.01 &&
    activeRatio >= 0.015 &&
    zcr >= 0.0015 &&
    zcr <= 0.65;

  return { rms, peak, zcr, activeRatio, isSpeechLike };
}

/**
 * Applies a 1-pole IIR high-pass filter (~85Hz default) to remove DC offset, breath pop,
 * and low-frequency HVAC rumble, then gently normalizes quiet speech toward 0.85 peak.
 */
export function applyHighPassAndNormalize(
  samples: Float32Array,
  sampleRate: number,
  cutoffHz = 85,
): Float32Array {
  if (samples.length === 0) return new Float32Array(0);
  const out = new Float32Array(samples.length);
  const dt = 1 / Math.max(8000, sampleRate);
  const rc = 1 / (2 * Math.PI * Math.max(20, cutoffHz));
  const alpha = rc / (rc + dt);

  let prevX = samples[0];
  let prevY = 0;
  let peak = 0;

  for (let i = 0; i < samples.length; i++) {
    const x = samples[i];
    const y = alpha * (prevY + x - prevX);
    out[i] = y;
    const absY = Math.abs(y);
    if (absY > peak) peak = absY;
    prevX = x;
    prevY = y;
  }

  if (peak > 0.015) {
    // Cap boost at 8x so near-silence doesn't turn background hiss into loud static
    const gain = Math.min(8, 0.85 / peak);
    for (let i = 0; i < out.length; i++) {
      out[i] = Math.max(-1, Math.min(1, out[i] * gain));
    }
  }

  return out;
}

/**
 * Trims leading and trailing dead silence while preserving an acoustic onset/offset pad
 * so initial and final consonants (plosives & sibilants) are never clipped.
 */
export function trimLeadingTrailingSilence(
  samples: Float32Array,
  sampleRate: number,
  threshold = 0.015,
  padMs = 160,
): Float32Array {
  if (samples.length === 0) return new Float32Array(0);
  let first = -1;
  let last = -1;
  for (let i = 0; i < samples.length; i++) {
    if (Math.abs(samples[i]) >= threshold) {
      if (first === -1) first = i;
      last = i;
    }
  }
  if (first === -1 || last === -1) return samples;
  const padSamples = Math.round((padMs / 1000) * sampleRate);
  const start = Math.max(0, first - padSamples);
  const end = Math.min(samples.length, last + padSamples);
  return samples.subarray(start, end);
}

/**
 * Downsamples/resamples mono Float32 PCM to 16,000 Hz using anti-aliased box averaging
 * when downsampling, then encodes a standard 44-byte RIFF PCM 16-bit WAV container.
 */
export function encodeWav16kMono(
  samples: Float32Array,
  sourceSampleRate: number,
): Uint8Array {
  const targetRate = 16000;
  const safeRate = Math.max(8000, sourceSampleRate || targetRate);

  let resampled: Float32Array;
  if (safeRate === targetRate || samples.length === 0) {
    resampled = samples;
  } else if (safeRate > targetRate) {
    const ratio = safeRate / targetRate;
    const targetLen = Math.max(1, Math.floor(samples.length / ratio));
    resampled = new Float32Array(targetLen);
    for (let i = 0; i < targetLen; i++) {
      const start = Math.floor(i * ratio);
      const end = Math.min(samples.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
      let acc = 0;
      for (let j = start; j < end; j++) acc += samples[j];
      resampled[i] = acc / (end - start);
    }
  } else {
    const ratio = safeRate / targetRate;
    const targetLen = Math.max(1, Math.floor(samples.length / ratio));
    resampled = new Float32Array(targetLen);
    for (let i = 0; i < targetLen; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const a = samples[idx] ?? 0;
      const b = samples[Math.min(samples.length - 1, idx + 1)] ?? a;
      resampled[i] = a + (b - a) * frac;
    }
  }

  const dataByteLen = resampled.length * 2;
  const wav = new Uint8Array(44 + dataByteLen);
  const view = new DataView(wav.buffer);

  // RIFF header
  wav.set([0x52, 0x49, 0x46, 0x46], 0); // "RIFF"
  view.setUint32(4, 36 + dataByteLen, true);
  wav.set([0x57, 0x41, 0x56, 0x45], 8); // "WAVE"
  wav.set([0x66, 0x6d, 0x74, 0x20], 12); // "fmt "
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
  view.setUint16(22, 1, true); // NumChannels = 1 (Mono)
  view.setUint32(24, targetRate, true); // SampleRate = 16000
  view.setUint32(28, targetRate * 2, true); // ByteRate = 32000
  view.setUint16(32, 2, true); // BlockAlign = 2
  view.setUint16(34, 16, true); // BitsPerSample = 16
  wav.set([0x64, 0x61, 0x74, 0x61], 36); // "data"
  view.setUint32(40, dataByteLen, true);

  for (let i = 0; i < resampled.length; i++) {
    const clamped = Math.max(-1, Math.min(1, resampled[i]));
    const int16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(44 + i * 2, int16, true);
  }

  return wav;
}

/**
 * Wraps headerless 16-bit little-endian mono PCM bytes into a standard 44-byte RIFF WAV container.
 */
export function wrapPcm16MonoToWav(pcmBytes: Uint8Array, sampleRate = 24000): Uint8Array {
  const safeLen = pcmBytes.length - (pcmBytes.length % 2);
  const wav = new Uint8Array(44 + safeLen);
  const view = new DataView(wav.buffer);
  wav.set([0x52, 0x49, 0x46, 0x46], 0); // "RIFF"
  view.setUint32(4, 36 + safeLen, true);
  wav.set([0x57, 0x41, 0x56, 0x45], 8); // "WAVE"
  wav.set([0x66, 0x6d, 0x74, 0x20], 12); // "fmt "
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  wav.set([0x64, 0x61, 0x74, 0x61], 36); // "data"
  view.setUint32(40, safeLen, true);
  if (safeLen > 0) {
    wav.set(pcmBytes.subarray(0, safeLen), 44);
  }
  return wav;
}

/**
 * Full client-side audio conditioning pipeline:
 * 85Hz high-pass filter -> speech normalization -> onset-padded silence trim ->
 * speech energy gate -> 16kHz Mono PCM WAV + safe base64 encoding.
 */
export function prepareAudioClipForStt(
  rawSamples: Float32Array,
  sampleRate: number,
): { wavBase64: string; mimeType: 'audio/wav'; durationMs: number; rms: number } | null {
  if (rawSamples.length < Math.round(sampleRate * 0.18)) return null;
  const conditioned = applyHighPassAndNormalize(rawSamples, sampleRate, 85);
  const trimmed = trimLeadingTrailingSilence(conditioned, sampleRate, 0.014, 180);
  if (trimmed.length < Math.round(sampleRate * 0.18)) return null;
  const energy = computeSpeechEnergy(trimmed);
  if (!energy.isSpeechLike) return null;
  const wav = encodeWav16kMono(trimmed, sampleRate);
  return {
    wavBase64: uint8ToBase64(wav),
    mimeType: 'audio/wav',
    durationMs: Math.round((trimmed.length / sampleRate) * 1000),
    rms: energy.rms,
  };
}

/**
 * Post-processes raw STT text:
 * - Filters silence hallucinations ("[silence]", "Thanks for watching", etc.)
 * - Repairs phonetic misrecognitions of E.D.I.T.H. ("hey edit", "edis", "e d i t h")
 * - Restores canonical casing for installed apps & technical acronyms
 */
export function normalizeTranscript(
  raw: string,
  hints?: { appNames?: string[]; callMe?: string },
): string {
  let text = String(raw || '')
    .replace(/\u200B/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) return '';
  if (SILENCE_HALLUCINATION_RE.test(text)) return '';

  // Remove bracketed non-speech annotations mid-utterance
  text = text
    .replace(/\[(?:silence|noise|music|cough|laughter|applause|blank_audio|inaudible)\]/gi, '')
    .replace(/\((?:silence|background\s*noise|music|inaudible)\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text || SILENCE_HALLUCINATION_RE.test(text)) return '';

  // Fix common phonetic mishears of E.D.I.T.H. (while preserving verb commands like "edit my draft")
  text = text
    .replace(/\b(?:e\.?\s*d\.?\s*i\.?\s*t\.?\s*h\.?)\b/gi, 'E.D.I.T.H.')
    .replace(/^(?:hey|ok|okay|yo|hi)\s+(?:edit|edis|edith|eddie|edeth|add it)\b([,.!?]*)/i, (_, punc: string) => `Hey E.D.I.T.H.${punc || ','}`)
    .replace(/^(?:edis|edeth|edith)\b([,.!?]*\s*)/i, (_, punc: string) => `E.D.I.T.H.${punc}`)
    .replace(/^edit,\s+/i, 'E.D.I.T.H., ')
    .replace(/\b(edith)\b/gi, 'E.D.I.T.H.');

  // Normalize canonical names of enabled apps (case-insensitive whole-phrase restoration)
  for (const name of hints?.appNames ?? []) {
    const clean = name.trim();
    if (clean.length < 3) continue;
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(`\\b${escaped}\\b`, 'gi');
    text = text.replace(rx, clean);
  }

  return text.replace(/\s+/g, ' ').trim();
}
