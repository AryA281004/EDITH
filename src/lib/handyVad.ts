/**
 * Vocal-Band Voice Activity Detection (VAD), Live Mic Gate & 3-Band Audio Analyzer.
 * Pure TypeScript — zero external WASM downloads or native bindings required.
 *
 * Calibrated for real laptop/headset microphones across full human vocal range
 * (110Hz–3800Hz, preserving warm male fundamentals as well as crisp formants)
 * while rejecting 45Hz HVAC/desk rumble via a 2-pole high-pass spectral ratio.
 */

export interface VocalFrameMetrics {
  /** High-pass filtered RMS amplitude */
  rms: number;
  /** Peak absolute amplitude */
  peak: number;
  /** Zero-crossing rate (0..1) */
  zcr: number;
  /** Ratio of speech-band energy (85Hz–3800Hz) to filtered energy */
  vocalRatio: number;
  /** Normalized speech confidence score (0..1) */
  confidence: number;
  /** True when frame carries vocal-band speech characteristics */
  isVocal: boolean;
}

// Calibrated for real Web Audio mic inputs (typical conversational speech RMS = 0.002–0.04)
const SENSITIVITY_MIN_RMS = [0.005, 0.0034, 0.0022, 0.0014, 0.0009];

/**
 * Analyzes a Float32 PCM frame for vocal-band speech characteristics.
 */
export function computeVocalFrameMetrics(
  samples: Float32Array,
  sampleRate = 48000,
  sensitivity = 4,
): VocalFrameMetrics {
  const n = samples.length;
  if (n < 16) {
    return { rms: 0, peak: 0, zcr: 0, vocalRatio: 0, confidence: 0, isVocal: false };
  }

  // 2-pole 85Hz high-pass removes DC offset & <80Hz HVAC/desk rumble cleanly (-12dB/oct)
  const dt = 1 / Math.max(8000, sampleRate);
  const rcHp = 1 / (2 * Math.PI * 85);
  const alphaHp = rcHp / (rcHp + dt);

  // Low-pass (~3800Hz) focuses on speech fundamentals + formants (F0..F3)
  const rcLp = 1 / (2 * Math.PI * 3800);
  const alphaLp = dt / (rcLp + dt);

  let prevX = samples[0];
  let hp1 = 0;
  let prevHp1 = 0;
  let hp2 = 0;
  let prevHp2 = 0;
  let lp = 0;

  let rawSq = 0;
  let hpSq = 0;
  let bandSq = 0;
  let peak = 0;
  let crossings = 0;

  for (let i = 0; i < n; i++) {
    const x = samples[i];
    rawSq += x * x;

    hp1 = alphaHp * (hp1 + x - prevX);
    prevX = x;

    hp2 = alphaHp * (hp2 + hp1 - prevHp1);
    prevHp1 = hp1;

    lp = lp + alphaLp * (hp2 - lp);

    const absHp = Math.abs(hp2);
    if (absHp > peak) peak = absHp;

    hpSq += hp2 * hp2;
    bandSq += lp * lp;

    if (i > 0 && ((hp2 >= 0 && prevHp2 < 0) || (hp2 < 0 && prevHp2 >= 0))) {
      crossings++;
    }
    prevHp2 = hp2;
  }

  const rawRms = Math.sqrt(rawSq / n);
  const rms = Math.sqrt(hpSq / n);
  const bandRms = Math.sqrt(bandSq / n);
  const zcr = crossings / (n - 1);
  // Ratio of 85Hz-3800Hz energy vs filtered RMS; sub-bass ratio rejects 45Hz hum even if loud
  const vocalRatio = hpSq > 1e-11 ? Math.min(1, bandRms / (rms + 1e-7)) : 0;
  const subRejection = rawSq > 1e-11 ? rms / (rawRms + 1e-7) : 0;

  const minRms = SENSITIVITY_MIN_RMS[Math.max(0, Math.min(4, Math.round(sensitivity) - 1))] ?? 0.0014;
  const energyScore = Math.min(1, rms / (minRms * 2.5));
  const zcrScore = zcr >= 0.003 && zcr <= 0.55 ? 1 : 0.2;
  const bandScore = Math.min(1, vocalRatio / 0.45);

  const confidence = Math.max(
    0,
    Math.min(1, energyScore * (0.45 + 0.35 * bandScore + 0.2 * zcrScore) * (subRejection >= 0.35 ? 1 : 0.25)),
  );
  const isVocal =
    rms >= minRms &&
    peak >= minRms * 1.5 &&
    subRejection >= 0.35 &&
    zcr >= 0.003 &&
    zcr <= 0.6 &&
    vocalRatio >= 0.14;

  return { rms, peak, zcr, vocalRatio, confidence, isVocal };
}

/**
 * Decides whether a live streaming mic PCM frame should be forwarded as real mic audio
 * instead of muted during AI speech playback. Never drops speech while listening.
 */
export function shouldForwardLiveAudio(opts: {
  rms: number;
  isVocal: boolean;
  isSpeakingOut: boolean;
  bargeIn: boolean;
  bargeThresholdRms?: number;
}): boolean {
  if (!opts.isSpeakingOut) return true;
  if (!opts.bargeIn) return false;
  const thr = opts.bargeThresholdRms ?? 0.022;
  return opts.isVocal && opts.rms >= thr;
}

export type VadTransition = 'none' | 'speech_start' | 'speech_end';

export class HandyVadStateMachine {
  noiseFloor = 0.0008;
  speaking = false;
  aboveSince = 0;
  belowSince = 0;
  speechStart = 0;
  speechStartSample = -1;

  reset(): void {
    this.speaking = false;
    this.aboveSince = 0;
    this.belowSince = 0;
    this.speechStart = 0;
    this.speechStartSample = -1;
  }

  step(opts: {
    metrics: VocalFrameMetrics;
    nowMs: number;
    ringPos: number;
    sampleRate: number;
    sensitivity: number;
    pauseMs: number;
    onsetMs?: number;
    maxUtteranceMs?: number;
  }): VadTransition {
    const {
      metrics,
      nowMs,
      ringPos,
      sampleRate,
      sensitivity,
      pauseMs,
      onsetMs = 50,
      maxUtteranceMs = 20_000,
    } = opts;

    const sensBase = SENSITIVITY_MIN_RMS[Math.max(0, Math.min(4, Math.round(sensitivity) - 1))] ?? 0.0014;
    const adaptiveThr = Math.max(sensBase, Math.min(sensBase * 3.5, this.noiseFloor * 1.8));

    if (!this.speaking) {
      const clampedRms = Math.min(metrics.rms, sensBase * 1.2);
      this.noiseFloor = this.noiseFloor * 0.96 + clampedRms * 0.04;
    }

    const activeSpeech = metrics.isVocal && metrics.rms >= adaptiveThr;

    if (activeSpeech) {
      this.belowSince = 0;
      if (!this.aboveSince) this.aboveSince = nowMs;
      if (!this.speaking && nowMs - this.aboveSince >= onsetMs) {
        this.speaking = true;
        this.speechStart = nowMs;
        // 420ms pre-roll preserves opening consonants & breath onset
        this.speechStartSample = Math.max(0, ringPos - Math.round(sampleRate * 0.42));
        return 'speech_start';
      }
      return 'none';
    }

    this.aboveSince = 0;
    if (!this.belowSince) this.belowSince = nowMs;

    if (
      this.speaking &&
      ((this.belowSince && nowMs - this.belowSince >= pauseMs) || nowMs - this.speechStart >= maxUtteranceMs)
    ) {
      this.speaking = false;
      return 'speech_end';
    }

    return 'none';
  }
}

/**
 * Extracts normalized Low / Mid / High spectral bands from an AnalyserNode frequency byte array
 * for responsive WebGL2 Neural Orb audio-reactive glow & pulse modulation.
 */
export function extractAudioBands(freqBytes: Uint8Array): {
  low: number;
  mid: number;
  high: number;
  energy: number;
} {
  const len = freqBytes.length;
  if (len === 0) return { low: 0, mid: 0, high: 0, energy: 0 };

  const lowEnd = Math.max(2, Math.floor(len * 0.1));
  const midEnd = Math.max(lowEnd + 2, Math.floor(len * 0.42));
  const highEnd = Math.max(midEnd + 2, Math.floor(len * 0.85));

  const avgRange = (start: number, end: number) => {
    let sum = 0;
    const count = Math.max(1, end - start);
    for (let i = start; i < end; i++) sum += freqBytes[i] / 255;
    return Math.min(1, sum / count);
  };

  const low = avgRange(0, lowEnd);
  const mid = avgRange(lowEnd, midEnd);
  const high = avgRange(midEnd, highEnd);
  const energy = Math.min(1, low * 0.38 + mid * 0.44 + high * 0.18);

  return { low, mid, high, energy };
}
