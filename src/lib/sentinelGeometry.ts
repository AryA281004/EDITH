/**
 * Pure procedural geometry builders for the E.D.I.T.H. Sentinel 3D scene:
 * - Sculpted humanoid cranium, jawline, neck & shoulder particle cloud
 * - Ridged canyon wireframe terrain heightfield
 * - Cranial synaptic web & golden neural stream curve points
 */

export function ridgeHeightAt(x: number, z: number): number {
  // Symmetric dramatic mountain peaks on left & right flanks, dipping cleanly toward center corridor
  const valleyMask = Math.min(1, Math.pow(Math.max(0, (Math.abs(x) - 2.3) / 5.4), 1.25));
  const f1 = 1 - Math.abs(Math.sin(x * 0.42 + z * 0.19));
  const f2 = 1 - Math.abs(Math.cos(x * 0.88 - z * 0.47));
  const f3 = 0.5 + 0.5 * Math.sin(x * 1.7 + z * 1.1);
  const ridged = Math.pow(f1, 1.55) * 4.6 + Math.pow(f2, 1.75) * 2.3 + f3 * 0.75;
  const distSlope = Math.max(0.28, Math.min(1.55, (-z + 8) / 13.5));
  return -4.4 + ridged * valleyMask * distSlope;
}

/**
 * Generates an ordered anatomical lattice of 3D coordinates forming a futuristic
 * humanoid bust (cranium dome, cheekbones, jawline, tapered neck, collarbone, chest, shoulders).
 */
export function buildSentinelBustPositions(opts?: { rings?: number; segs?: number }): {
  positions: Float32Array;
  intensity: Float32Array;
} {
  const rings = opts?.rings ?? 76;
  const segs = opts?.segs ?? 92;
  const count = rings * segs;
  const positions = new Float32Array(count * 3);
  const intensity = new Float32Array(count);

  let idx = 0;
  for (let r = 0; r < rings; r++) {
    const v = r / (rings - 1); // 0 = top of crown, 1 = bottom of torso
    let y = 0;
    let rx = 0;
    let rz = 0;
    let zShift = 0;
    let ringHighlight = 0.7;

    if (v < 0.46) {
      // Head: cranium dome down to chin (v in 0..0.46 -> y in 3.05..0.55)
      const t = v / 0.46; // 0 = crown, 1 = chin
      const phi = t * Math.PI;
      y = 1.8 + Math.cos(phi) * 1.25;
      const dome = Math.sin(phi);
      // Narrow slightly at temples/jawline for a crisp humanoid silhouette
      const jawTaper = t > 0.58 ? 1 - (t - 0.58) * 0.68 : 1.0;
      rx = Math.max(0.06, dome * 0.92 * jawTaper);
      rz = Math.max(0.06, dome * 1.06 * (t > 0.62 ? 1 - (t - 0.62) * 0.35 : 1));
      zShift = t > 0.4 && t < 0.85 ? 0.1 * Math.sin(((t - 0.4) / 0.45) * Math.PI) : 0;
      ringHighlight = t > 0.25 && t < 0.65 ? 1.0 : 0.8;
    } else if (v < 0.58) {
      // Neck column (y in 0.55..-0.18)
      const t = (v - 0.46) / 0.12;
      y = 0.55 - t * 0.73;
      const flare = 1 + t * t * 0.55;
      rx = 0.42 * flare;
      rz = 0.44 * (1 + t * 0.35);
      zShift = -0.08;
      ringHighlight = 0.72;
    } else {
      // Trapezius slope into broad shoulders & chest lattice (y in -0.18..-3.8)
      const t = (v - 0.58) / 0.42;
      y = -0.18 - t * 3.65;
      const shoulderEase = Math.sin(Math.min(1, t * 2.3) * (Math.PI / 2));
      rx = 0.65 + shoulderEase * 2.25 + t * 0.55;
      rz = 0.6 + shoulderEase * 0.52 - t * 0.08;
      zShift = -0.1 + Math.sin(t * Math.PI) * 0.12;
      ringHighlight = Math.max(0.28, 1.0 - t * 0.68);
    }

    for (let s = 0; s < segs; s++) {
      const theta = (s / segs) * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      // Subtle brow & cheekbone sculpting on the front face (sinT > 0 -> +Z facing viewer)
      let sculptZ = 0;
      if (v >= 0.12 && v <= 0.42 && sinT > 0.2) {
        const brow = Math.exp(-Math.pow((v - 0.22) * 14, 2)) * 0.1;
        const nose = Math.exp(-Math.pow(cosT * 6, 2)) * Math.exp(-Math.pow((v - 0.3) * 11, 2)) * 0.16;
        const cheek = Math.exp(-Math.pow((Math.abs(cosT) - 0.52) * 5, 2)) * Math.exp(-Math.pow((v - 0.31) * 11, 2)) * 0.08;
        sculptZ = (brow + nose + cheek) * sinT;
      }

      // Subtle shoulder ridge crease on chest
      const chestCurve =
        v >= 0.58 ? 1 - 0.24 * Math.pow(Math.abs(sinT), 2.2) : 1;

      positions[idx * 3] = cosT * rx;
      positions[idx * 3 + 1] = y;
      positions[idx * 3 + 2] = sinT * rz * chestCurve + zShift + sculptZ;
      intensity[idx] = ringHighlight * (sinT > 0 ? 1.0 : 0.52);
      idx++;
    }
  }

  return { positions, intensity };
}

/**
 * Generates golden cranial synaptic web segment endpoints (paired vertices)
 * anchored inside the Sentinel's cranium sphere centered near y=1.82.
 */
export function buildCranialSynapseSegments(branchCount = 130): Float32Array {
  const verts = new Float32Array(branchCount * 6);
  const centerY = 1.82;
  const centerZ = 0.08;

  for (let i = 0; i < branchCount; i++) {
    // Deterministic Fibonacci spherical distribution
    const k = i + 0.5;
    const phi = Math.acos(1 - (2 * k) / branchCount);
    const theta = Math.PI * (1 + Math.sqrt(5)) * k;

    const rInner = 0.08 + ((i * 37) % 19) * 0.012;
    const rOuter = 0.55 + ((i * 53) % 23) * 0.022;

    const dx = Math.sin(phi) * Math.cos(theta);
    const dy = Math.cos(phi) * 1.15;
    const dz = Math.sin(phi) * Math.sin(theta);

    const bend = ((i % 2 === 0 ? 1 : -1) * 0.14);
    const o = i * 6;
    verts[o] = dx * rInner;
    verts[o + 1] = centerY + dy * rInner;
    verts[o + 2] = centerZ + dz * rInner;

    verts[o + 3] = dx * rOuter + bend;
    verts[o + 4] = centerY + dy * rOuter;
    verts[o + 5] = centerZ + dz * rOuter;
  }

  return verts;
}
