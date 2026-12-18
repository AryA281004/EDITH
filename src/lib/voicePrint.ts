/**
 * E.D.I.T.H. Speaker Voiceprint Signature & Owner Lock Matcher
 * Computes a normalized 24-dimension acoustic profile (spectral energy bands,
 * zero-crossing rate, frame energy contour) from raw PCM samples.
 */

export const VOICE_ENROLL_PHRASES = [
  'E.D.I.T.H., run a full diagnostic on all systems.',
  'E.D.I.T.H., what is on my schedule for today?',
  'E.D.I.T.H., override protocol and lock workstation.',
];

export function extractVoiceSignature(samples: ArrayLike<number>, sampleRate = 16000): number[] {
  const n = samples.length;
  if (n < 256) return new Array(24).fill(0);

  // Trim quiet edges using RMS energy threshold
  let start = 0;
  let end = n - 1;
  const step = Math.max(1, Math.floor(sampleRate * 0.02));
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  const gate = Math.max(0.015, peak * 0.08);
  while (start < n - step && Math.abs(samples[start]) < gate) start++;
  while (end > start + step && Math.abs(samples[end]) < gate) end--;

  const len = Math.max(256, end - start + 1);
  const bands = 20;
  const vec = new Array<number>(24).fill(0);

  // 20 Goertzel-style log-spaced spectral energy bands (120Hz .. 3800Hz)
  for (let b = 0; b < bands; b++) {
    const freq = 120 * Math.pow(3800 / 120, b / (bands - 1));
    const omega = (2 * Math.PI * freq) / sampleRate;
    const coeff = 2 * Math.cos(omega);
    let s0 = 0;
    let s1 = 0;
    let s2 = 0;
    // Downsample window to at most 4096 samples for O(1) speed
    const stride = Math.max(1, Math.floor(len / 4096));
    let count = 0;
    for (let i = start; i <= end; i += stride) {
      s0 = samples[i] + coeff * s1 - s2;
      s2 = s1;
      s1 = s0;
      count++;
    }
    const power = Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2);
    vec[b] = Math.log1p((power / Math.max(1, count * count)) * 400);
  }

  // Feature 20: Zero-crossing rate + energy contour
  let zcr = 0;
  let rmsSum = 0;
  let halfRms = 0;
  const mid = start + Math.floor(len / 2);
  for (let i = start + 1; i <= end; i++) {
    const v = samples[i];
    if ((v >= 0 && samples[i - 1] < 0) || (v < 0 && samples[i - 1] >= 0)) zcr++;
    rmsSum += v * v;
    if (i < mid) halfRms += v * v;
  }
  vec[20] = (zcr / len) * 6;
  vec[21] = Math.sqrt(rmsSum / len);
  vec[22] = Math.sqrt(halfRms / Math.max(1, mid - start));
  vec[23] = Math.sqrt(Math.max(0, rmsSum - halfRms) / Math.max(1, end - mid + 1));

  // L2 normalize
  const norm = Math.hypot(...vec) || 1;
  return vec.map((x) => Number((x / norm).toFixed(6)));
}

export function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

export function compareVoiceSignatures(
  enrolledVectors: number[][],
  probe: number[],
  threshold = 0.78,
): { isOwner: boolean; score: number } {
  if (!enrolledVectors.length) return { isOwner: true, score: 1 };
  let best = 0;
  for (const v of enrolledVectors) {
    const sim = cosineSimilarity(v, probe);
    if (sim > best) best = sim;
  }
  return { isOwner: best >= threshold, score: Number(best.toFixed(3)) };
}
