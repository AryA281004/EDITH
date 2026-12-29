/**
 * E.D.I.T.H. Neural Orb — WebGL2 particle & synapse renderer.
 * Ported from OpenUltron's v3 neural orb shader pipeline.
 * Falls back cleanly (returns null from create()) if WebGL2 or float render
 * targets are unavailable so the HUD uses the classic 2D filament sphere.
 */

import { PARAM_INDEX } from './orbStates';

const TAU = Math.PI * 2;
const LOOP_S = 24.2;
const REF_GRAIN_DENSITY = 288000 / (1080 * 1080);
const REF_DUST_DENSITY = 12000 / (1080 * 1080);

export type OrbFrame = {
  t: number;
  dt: number;
  params: Float32Array;
  stateAge: number;
  amp: number;
  listen: number;
  peak?: number;
  bands?: [number, number, number];
  sinceWake: number;
  sinceDone: number;
  accent: string;
};

const GRAIN_VS = `#version 300 es
precision highp float;
layout(location=0) in vec4 a0;
layout(location=1) in vec4 a1;
layout(location=2) in vec4 a2;
uniform int uKind;
uniform float uTh, uPhi, uYaw, uPitch, uRingAng, uSwirl, uTime, uVl, uAmp, uPeak, uWk, uBreathe;
uniform float uMorph, uRing, uHeat, uBright, uRipple, uScatter, uEnergy, uFlush, uEmber, uEmberPhase;
uniform float uR, uGain, uPS;
uniform vec2 uC, uRes;
uniform vec3 uBands;
out vec4 vW;
const float TAU = 6.28318530718;
const float PI = 3.14159265359;

float sstep(float x) { x = clamp(x, 0.0, 1.0); return x * x * x * (x * (6.0 * x - 15.0) + 10.0); }

vec3 rot(vec3 p, float yaw, float pitch) {
  float x1 = p.x * cos(yaw) + p.z * sin(yaw);
  float z1 = -p.x * sin(yaw) + p.z * cos(yaw);
  float y2 = p.y * cos(pitch) - z1 * sin(pitch);
  float z2 = p.y * sin(pitch) + z1 * cos(pitch);
  return vec3(x1, y2, z2);
}

vec3 warp(vec3 p, float phi, float T, float th) {
  float ax = cos(th * 2.0 + 0.6), az = sin(th * 2.0 + 0.6);
  float d = p.x * ax + p.z * az;
  float k = 1.0 - 0.5 * T;
  float x = p.x - d * ax * (1.0 - k), y = p.y, z = p.z - d * az * (1.0 - k);
  float a = T * (2.6 * y + 1.1 * sin(phi + 1.8 * x));
  float ca = cos(a), sa = sin(a);
  float x2 = x * ca + z * sa; z = -x * sa + z * ca; x = x2;
  float b = T * (1.5 * sin(phi + 1.4 * y) + 0.9 * x);
  float cb = cos(b), sb = sin(b);
  x2 = x * cb - y * sb; y = x * sb + y * cb; x = x2;
  x = x + T * 0.42 * sin(1.3 * y + phi + 0.7 * z);
  y = y + T * 0.22 * sin(1.1 * z - phi + x);
  z = z + T * 0.42 * sin(1.2 * x + phi * 2.0 + 0.5);
  return vec3(x, y, z);
}

vec3 scatterf(vec3 p, float phi, float s) {
  float dx = sin(3.1 * p.y + 1.7 * p.z + phi) + 0.5 * sin(7.3 * p.z - 5.1 * p.x + 2.0 * phi);
  float dy = sin(2.7 * p.z + 2.3 * p.x - phi) + 0.5 * sin(6.7 * p.x + 4.3 * p.y - phi);
  float dz = sin(3.3 * p.x + 1.9 * p.y + 0.5 * phi) + 0.5 * sin(5.9 * p.y - 6.1 * p.z + phi);
  return p + s * 0.22 * vec3(dx, dy, dz);
}

void place(vec3 P, float w) {
  float pp = 3.4 / (3.4 - P.z);
  vec2 s = uC + P.xy * uR * pp;
  gl_Position = vec4(s.x / uRes.x * 2.0 - 1.0, 1.0 - s.y / uRes.y * 2.0, 0.0, 1.0);
  gl_PointSize = uPS;
  if (w <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}

void main() {
  float th = uTh;
  if (uKind == 1) {
    float dr = a0.x, dth = a0.y, dph = a0.z, dsp = a0.w;
    float ph = dph + dsp * th * 2.0;
    float voice = max(uAmp, uVl * 0.92);
    float dScale = 1.0 + 0.08 * voice + 0.10 * uPeak * sin(dth * 3.0 + uTime * 6.0);
    vec3 P = rot(vec3(dr * dScale * sin(dth) * cos(ph), dr * dScale * cos(dth), dr * dScale * sin(dth) * sin(ph)), uYaw, uPitch);
    float w = (0.12 + 0.16 * voice + 0.18 * uBands.z + 0.14 * uPeak) * uBright * uGain;
    vW = vec4(w, 0.0, 0.0, 0.0);
    place(P, w);
    return;
  }
  if (uKind == 2) {
    float dth = a0.y, dph = a0.z;
    float life = fract(a1.x + uEmberPhase * a1.y);
    float er = 0.15 + 1.45 * life;
    vec3 P = rot(vec3(er * sin(dth) * cos(dph), er * cos(dth), er * sin(dth) * sin(dph)), uYaw, uPitch);
    float w = uEmber * (1.0 - life) * 0.4 * uGain;
    vW = vec4(0.0, 0.0, 0.0, w);
    place(P, w);
    return;
  }
  vec3 bd = a0.xyz;
  float bdep = a0.w;
  float s0 = a1.x, uu = a1.y, vv = a1.z, even = a1.w;
  float lag = a2.x, pbright = a2.y, rdelay = a2.z;
  float T = uMorph;
  float lagw = 0.15 + 0.85 * T;
  float voice = max(uAmp, uVl * 0.95);
  float ripple = max(max(uRipple * uVl, uAmp), uBands.y * 0.85 + uPeak * 0.72);
  float nzb = 0.10 * sin(2.1 * bd.x + 1.3 * bd.y + th * 3.0) * cos(1.7 * bd.z - 2.0 * th * 3.0)
    + 0.065 * sin(3.3 * bd.y - 2.2 * bd.z + 2.0 * th * 4.0 + 1.0)
    + 0.045 * sin(4.1 * bd.z + 2.7 * bd.x - 3.0 * th * 3.0)
    + 0.10 * (1.0 - 0.6 * T) * cos(5.0 * atan(bd.z, bd.x) + 2.0 * th + 1.3 * bd.y) * (1.0 - bd.y * bd.y)
    + 0.04 * (1.0 - 0.6 * T) * cos(3.0 * acos(clamp(bd.y, -1.0, 1.0)) - th)
    + ripple * 0.055 * sin(6.0 * bd.y + 4.0 * bd.x + uTime * 9.0)
    + ripple * 0.035 * sin(8.0 * bd.z - 5.0 * bd.y - uTime * 12.0)
    + (uPeak * 0.052 + uBands.y * 0.038) * sin(9.0 * bd.y - uTime * 13.0) * cos(5.0 * bd.x + uTime * 7.0);
  if (uWk >= 0.0) nzb += 0.12 * sin(PI * uWk) * sin(10.0 * bd.y - uWk * 20.0);
  float br = 0.86 * (1.0 + nzb + 0.02 * uBreathe + 0.07 * voice + 0.045 * uBands.x + 0.035 * uPeak) * (1.0 - bdep);
  vec3 p = bd * br;
  float phi = uPhi - lag * (0.12 + 0.55 * T);
  p = warp(p, phi, T * (0.85 + 0.3 * lagw), th);
  if (uScatter > 0.001) p = scatterf(p, uPhi, uScatter * (0.45 + 0.9 * lagw));
  float ri = sstep(uRing * 1.5 - rdelay * 0.5);
  if (uRing > 0.001) {
    float ang = TAU * s0 + uRingAng * (even > 0.5 ? 1.0 : -1.0) - lag * 0.6;
    float rr = 1.08 + 0.035 * vv;
    vec3 g = even > 0.5 ? vec3(rr * cos(ang), 0.025 * uu, rr * sin(ang)) : vec3(rr * cos(ang), rr * sin(ang), 0.025 * uu);
    p = mix(p, g, ri);
  }
  vec3 P = rot(p, uYaw, uPitch);
  float depth = clamp((P.z + 1.2) / 2.4, 0.0, 1.0);
  vec3 n = rot(bd, uYaw, uPitch);
  float lit = clamp(-0.55 * n.x - 0.5 * n.y + 0.67 * n.z, 0.0, 1.0);
  float shadow = clamp(0.6 * n.x + 0.45 * n.y - 0.2 * n.z, 0.0, 1.0) * pow(1.0 - abs(n.z), 1.5);
  float solid = 1.0 - 0.65 * T;
  float w = (0.05 + 0.75 * pow(lit, 1.4) * solid + 0.35 * depth * depth * (1.0 - solid)) * (0.55 + 0.45 * pbright);
  w *= (1.0 - 0.55 * lag * T) * uBright * (1.0 + 0.58 * voice + 0.48 * uPeak + 0.35 * uHeat) * 0.64;
  float en = uEnergy * (1.0 + 0.85 * voice + 0.55 * uBands.y);
  float r_ = length(P.xy), a_ = atan(P.y, P.x);
  float arms = 0.5 + 0.5 * cos(2.0 * a_ + 5.5 * r_ - TAU * uSwirl + 0.8 * sin(3.0 * r_ - th));
  float ew = en * exp(-pow(r_ / (0.62 + 0.18 * T + 0.12 * uPeak), 2.0)) * arms * arms * arms * (0.35 + 0.65 * depth);
  ew += uFlush * (0.25 + 0.75 * lit) * (0.5 + 0.5 * sin(4.0 * bd.y - 3.0 * bd.x + 6.0 * th));
  ew *= (0.55 + 0.45 * pbright) * 1.65 * (1.0 + 0.5 * voice + 0.45 * uPeak) * (1.0 - 0.4 * lag * T);
  float rim = (shadow * 0.55 + 0.28 * pow(1.0 - abs(n.z), 4.2)) * (1.0 - ri) * (1.0 + 1.65 * ripple + 1.35 * uBands.z + 1.1 * uPeak) * 0.54;
  vW = vec4(w, 0.0, rim, ew) * uGain;
  place(P, 1.0);
}`;

const ADD_FS = `#version 300 es
precision highp float;
in vec4 vW;
out vec4 o;
void main() { o = vW; }`;

const POINT_VS = `#version 300 es
precision highp float;
layout(location=0) in vec4 a;
uniform vec2 uRes;
uniform float uPS;
out vec4 vW;
void main() {
  gl_Position = vec4(a.x / uRes.x * 2.0 - 1.0, 1.0 - a.y / uRes.y * 2.0, 0.0, 1.0);
  gl_PointSize = uPS;
  vW = vec4(a.z, a.w, 0.0, 0.0);
}`;

const QUAD_VS = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const COPY_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uT;
out vec4 o;
void main() { o = texture(uT, vUv); }`;

const BLUR_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uT;
uniform vec2 uDir;
uniform float uSigma;
out vec4 o;
void main() {
  float step = max(1.0, uSigma / 3.0);
  vec4 acc = vec4(0.0);
  float tot = 0.0;
  for (int i = -7; i <= 7; i++) {
    float x = float(i) * step;
    float w = exp(-0.5 * x * x / (uSigma * uSigma));
    acc += texture(uT, vUv + uDir * x) * w;
    tot += w;
  }
  o = acc / tot;
}`;

const COMPOSITE_FS = `#version 300 es
precision highp float;
uniform sampler2D uA, uM, uW;
uniform vec2 uRes, uC;
uniform float uR, uSC, uHeat, uCore, uBreathe, uAmp, uVoice, uPeak, uGlitch, uTime, uWakeU, uDoneU;
uniform vec2 uHue;
uniform vec3 uBands;
out vec4 o;

vec3 ramp(float v) {
  const vec3 c0 = vec3(0.0), c1 = vec3(70.0, 3.0, 6.0), c2 = vec3(190.0, 16.0, 18.0),
             c3 = vec3(255.0, 60.0, 40.0), c4 = vec3(255.0, 150.0, 110.0), c5 = vec3(255.0, 238.0, 228.0);
  if (v < 0.18) return mix(c0, c1, v / 0.18);
  if (v < 0.42) return mix(c1, c2, (v - 0.18) / 0.24);
  if (v < 0.68) return mix(c2, c3, (v - 0.42) / 0.26);
  if (v < 0.86) return mix(c3, c4, (v - 0.68) / 0.18);
  return mix(c4, c5, clamp((v - 0.86) / 0.14, 0.0, 1.0));
}

float sstep(float x) { x = clamp(x, 0.0, 1.0); return x * x * x * (x * (6.0 * x - 15.0) + 10.0); }

float shockAt(float d, float imp, float strength) {
  if (imp < 0.0 || imp > 1.0) return 0.0;
  float rad = (1.0 + 1.4 * sstep(imp)) * uR;
  float dd = d - rad;
  float wdt = 6.0 * uSC + 20.0 * uSC * imp;
  return strength * pow(1.0 - imp, 1.5) * exp(-(dd / wdt) * (dd / wdt));
}

vec3 colorAt(vec2 p) {
  vec2 uv = vec2(p.x, uRes.y - p.y) / uRes;
  vec4 A = texture(uA, uv), M = texture(uM, uv), W = texture(uW, uv);
  float I = 1.3 * A.r + 0.45 * M.r + 3.0 * A.g + 4.0 * M.g + 0.08 * (W.r + W.g);
  vec2 d = p - uC;
  float rr2 = dot(d, d) / (uR * uR);
  float pulseBoost = uVoice * 0.65 + uPeak * 0.85 + uBands.x * 0.45;
  I += (0.12 + 0.62 * uCore + 0.07 * uBreathe + 0.42 * pulseBoost) * exp(-rr2 / (0.011 + 0.008 * uHeat + 0.008 * uPeak)) * 2.7;
  I += (0.20 + 0.42 * uCore + 0.35 * pulseBoost) * exp(-rr2 / (0.36 + 0.12 * uVoice)) * 0.95;
  float v = 1.0 - exp(-I * 0.55 * (1.0 + 1.3 * uHeat + 0.35 * uVoice));
  vec3 rgb = ramp(v);
  float rimI = A.b * 1.4 + M.b * 3.0;
  rgb += (1.0 - exp(-rimI * 0.38)) * vec3(215.0, 22.0, 46.0);
  float eI = A.a * 2.2 + M.a * 1.8;
  rgb += (1.0 - exp(-eI * 0.45)) * vec3(255.0, 165.0, 55.0);
  rgb += (1.0 - exp(-eI * 0.10)) * vec3(120.0, 110.0, 80.0);
  float dist = sqrt(dot(d, d));
  rgb += (shockAt(dist, uWakeU, 1.0) + shockAt(dist, uDoneU, 1.3)) * vec3(255.0, 110.0, 90.0);
  float audioActivity = clamp(uVoice + uPeak * 0.9, 0.0, 1.4);
  if (audioActivity > 0.015) {
    float rNorm = dist / max(1.0, uR);
    float w1 = fract(uTime * 1.35);
    float rad1 = (0.88 + 0.92 * w1) * uR;
    float ring1 = exp(-pow((dist - rad1) / (8.0 * uSC + 18.0 * uSC * w1), 2.0)) * (1.0 - w1) * (uVoice * 0.55 + uPeak * 0.95);
    float w2 = fract(uTime * 1.35 + 0.5);
    float rad2 = (0.88 + 0.92 * w2) * uR;
    float ring2 = exp(-pow((dist - rad2) / (7.0 * uSC + 15.0 * uSC * w2), 2.0)) * (1.0 - w2) * (uVoice * 0.38 + uBands.y * 0.58);
    float coronaRim = exp(-pow((rNorm - (1.0 + 0.05 * uPeak)) / (0.14 + 0.10 * uVoice), 2.0)) * (uVoice * 0.42 + uPeak * 0.58 + uBands.z * 0.35);
    rgb += (ring1 + ring2 + coronaRim) * vec3(255.0, 92.0, 70.0);
  }
  float haze = exp(-rr2 / (2.35 + 0.75 * uVoice));
  float hazeBoost = 1.0 + 0.85 * uVoice + 0.95 * uPeak + 0.45 * uBands.x + 0.8 * uHeat;
  rgb += vec3(30.0 * haze * hazeBoost, (2.2 + 6.0 * uHeat + 4.0 * uPeak) * haze, (4.2 + 3.5 * uBands.z) * haze);
  return rgb;
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec3 rgb;
  float gl = uGlitch;
  if (gl > 0.01) {
    float shift = (sin(p.y / (37.0 * uSC) + uTime * 5.0) * 0.6 + sin(p.y / (11.0 * uSC) - uTime * 3.0) * 0.4) * 10.0 * uSC * gl;
    vec2 q = vec2(p.x + shift, p.y);
    rgb = colorAt(q);
    rgb.r = colorAt(q - vec2(floor(gl * 4.0 * uSC + 0.5), 0.0)).r;
    rgb *= 1.0 - gl * (0.22 + 0.06 * sin(uTime * 6.0));
    float grey = (rgb.r + rgb.g + rgb.b) / 3.0;
    rgb = rgb * (1.0 - 0.3 * gl) + grey * vec3(1.1, 0.35, 0.45) * 0.3 * gl;
  } else {
    rgb = colorAt(p);
  }
  vec3 c = clamp(rgb / 255.0, 0.0, 1.0);
  if (uHue.y != 0.0) {
    mat3 toYiq = mat3(0.299, 0.596, 0.211, 0.587, -0.274, -0.523, 0.114, -0.322, 0.312);
    mat3 toRgb = mat3(1.0, 1.0, 1.0, 0.956, -0.272, -1.106, 0.621, -0.647, 1.703);
    vec3 yiq = toYiq * c;
    yiq.yz = vec2(yiq.y * uHue.x - yiq.z * uHue.y, yiq.y * uHue.y + yiq.z * uHue.x);
    c = clamp(toRgb * yiq, 0.0, 1.0);
  }
  float a = max(c.r, max(c.g, c.b));
  o = vec4(c, a);
}`;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(rnd: () => number) {
  const u = Math.max(1e-9, rnd());
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * rnd());
}

const smooth = (x: number) => {
  x = Math.min(1, Math.max(0, x));
  return x * x * x * (x * (6 * x - 15) + 10);
};

export function hueAngle(hex: string): number {
  const n = parseInt(hex.replace('#', '').slice(0, 6), 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const i = 0.596 * r - 0.274 * g - 0.322 * b;
  const q = 0.211 * r - 0.523 * g + 0.312 * b;
  return Math.atan2(q, i);
}

const BASE_RED_HUE = hueAngle('#ff2a1f');

function warp3(x: number, y: number, z: number, phi: number, T: number, th: number): [number, number, number] {
  const ax = Math.cos(th * 2 + 0.6);
  const az = Math.sin(th * 2 + 0.6);
  const d = x * ax + z * az;
  const k = 1 - 0.5 * T;
  x -= d * ax * (1 - k);
  z -= d * az * (1 - k);
  const a = T * (2.6 * y + 1.1 * Math.sin(phi + 1.8 * x));
  const ca = Math.cos(a), sa = Math.sin(a);
  [x, z] = [x * ca + z * sa, -x * sa + z * ca];
  const b = T * (1.5 * Math.sin(phi + 1.4 * y) + 0.9 * x);
  const cb = Math.cos(b), sb = Math.sin(b);
  [x, y] = [x * cb - y * sb, x * sb + y * cb];
  x += T * 0.42 * Math.sin(1.3 * y + phi + 0.7 * z);
  y += T * 0.22 * Math.sin(1.1 * z - phi + x);
  z += T * 0.42 * Math.sin(1.2 * x + phi * 2 + 0.5);
  return [x, y, z];
}

function scatter3(x: number, y: number, z: number, phi: number, s: number): [number, number, number] {
  const dx = Math.sin(3.1 * y + 1.7 * z + phi) + 0.5 * Math.sin(7.3 * z - 5.1 * x + 2 * phi);
  const dy = Math.sin(2.7 * z + 2.3 * x - phi) + 0.5 * Math.sin(6.7 * x + 4.3 * y - phi);
  const dz = Math.sin(3.3 * x + 1.9 * y + 0.5 * phi) + 0.5 * Math.sin(5.9 * y - 6.1 * z + phi);
  return [x + s * 0.22 * dx, y + s * 0.22 * dy, z + s * 0.22 * dz];
}

function rot3(x: number, y: number, z: number, yaw: number, pitch: number): [number, number, number] {
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const x1 = x * cy + z * sy, z1 = -x * sy + z * cy;
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  return [x1, y * cp - z1 * sp, y * sp + z1 * cp];
}

type Target = { fb: WebGLFramebuffer; tex: WebGLTexture; w: number; h: number };

type WebData = {
  NN: number;
  NE: number;
  pos: Float32Array;
  seed: Float32Array;
  jit: Float32Array;
  edges: Uint16Array;
  dir: Uint8Array;
  bend: Float32Array;
  off: Float32Array;
  spd: Float32Array;
  rank: Float32Array;
};

function makeWeb(): WebData {
  const NN = 210;
  const rnd = mulberry32(42);
  const pos = new Float32Array(NN * 3);
  const seed = new Float32Array(NN);
  const jit = new Float32Array(NN * 3);
  for (let i = 0; i < NN; i++) {
    let x = gauss(rnd), y = gauss(rnd), z = gauss(rnd);
    const l = Math.hypot(x, y, z) || 1;
    x /= l; y /= l; z /= l;
    const r = i < Math.floor(NN * 0.65) ? 0.68 + 0.24 * rnd() : 0.14 + 0.52 * Math.pow(rnd(), 0.7);
    pos.set([x * r, y * r, z * r], i * 3);
    seed[i] = rnd() * TAU;
    jit.set([gauss(rnd), gauss(rnd), gauss(rnd)], i * 3);
  }
  const edgePairs: number[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < NN; i++) {
    const dists: Array<[number, number]> = [];
    for (let j = 0; j < NN; j++) {
      if (i === j) continue;
      const dx = pos[i * 3] - pos[j * 3];
      const dy = pos[i * 3 + 1] - pos[j * 3 + 1];
      const dz = pos[i * 3 + 2] - pos[j * 3 + 2];
      dists.push([dx * dx + dy * dy + dz * dz, j]);
    }
    dists.sort((a, b) => a[0] - b[0]);
    for (const [, j] of dists.slice(0, 4)) {
      const a = Math.min(i, j), b = Math.max(i, j);
      const key = a * NN + b;
      if (!seen.has(key)) {
        seen.add(key);
        edgePairs.push(a, b);
      }
    }
  }
  const NE = edgePairs.length / 2;
  const dir = new Uint8Array(NE);
  const bend = new Float32Array(NE);
  const off = new Float32Array(NE);
  const spd = new Float32Array(NE);
  const rank = new Float32Array(NE);
  for (let e = 0; e < NE; e++) {
    dir[e] = rnd() > 0.5 ? 1 : 0;
    bend[e] = (rnd() - 0.5) * 0.45;
    off[e] = rnd();
    spd[e] = 0.45 + rnd() * 0.65;
    rank[e] = e / Math.max(1, NE - 1);
  }
  return { NN, NE, pos, seed, jit, edges: Uint16Array.from(edgePairs), dir, bend, off, spd, rank };
}

export class NeuralOrb {
  contextLost = false;
  private yaw = 0;
  private swirl = 0;
  private ringspin = 0;
  private field = 0;
  private pulse = 0;
  private targets: Record<string, Target> = {};
  private web = makeWeb();
  private pointData = new Float32Array(90_000 * 4);

  private constructor(
    private gl: WebGL2RenderingContext,
    private grainProg: WebGLProgram,
    private pointProg: WebGLProgram,
    private copyProg: WebGLProgram,
    private blurProg: WebGLProgram,
    private compProg: WebGLProgram,
    private grainVao: WebGLVertexArrayObject,
    private dustVao: WebGLVertexArrayObject,
    private pointVao: WebGLVertexArrayObject,
    private quadVao: WebGLVertexArrayObject,
    private pointBuf: WebGLBuffer,
    private nGrains: number,
    private nDust: number,
  ) {}

  static create(
    canvas: HTMLCanvasElement,
    opts?: { maxGrains?: number; maxDust?: number },
  ): NeuralOrb | null {
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, premultipliedAlpha: true });
    if (!gl) return null;
    if (!gl.getExtension('EXT_color_buffer_float')) return null;

    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type);
      if (!sh) return null;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };
    const link = (vsSrc: string, fsSrc: string) => {
      const vs = compile(gl.VERTEX_SHADER, vsSrc);
      const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
      if (!vs || !fs) return null;
      const p = gl.createProgram();
      if (!p) return null;
      gl.attachShader(p, vs);
      gl.attachShader(p, fs);
      gl.linkProgram(p);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
        gl.deleteProgram(p);
        return null;
      }
      return p;
    };

    const grainProg = link(GRAIN_VS, ADD_FS);
    const pointProg = link(POINT_VS, ADD_FS);
    const copyProg = link(QUAD_VS, COPY_FS);
    const blurProg = link(QUAD_VS, BLUR_FS);
    const compProg = link(QUAD_VS, COMPOSITE_FS);
    if (!grainProg || !pointProg || !copyProg || !blurProg || !compProg) return null;

    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const rendererStr = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '');
    const isSoftwareGl = /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(rendererStr);

    const baseGrains = isSoftwareGl ? 18_000 : 68_000;
    const baseDust = isSoftwareGl ? 1_800 : 5_000;
    const nGrains = opts?.maxGrains ? Math.min(baseGrains, Math.max(2_000, opts.maxGrains)) : baseGrains;
    const nDust = opts?.maxDust ? Math.min(baseDust, Math.max(300, opts.maxDust)) : baseDust;
    const rnd = mulberry32(1337);

    const gData = new Float32Array(nGrains * 12);
    for (let i = 0; i < nGrains; i++) {
      let x = gauss(rnd), y = gauss(rnd), z = gauss(rnd);
      const l = Math.hypot(x, y, z) || 1;
      x /= l; y /= l; z /= l;
      const bdep = Math.pow(rnd(), 2.2) * 0.25;
      const s0 = rnd(), uu = gauss(rnd), vv = gauss(rnd), even = i % 2;
      const lag = Math.pow(rnd(), 1.6), pbright = 0.5 + 0.5 * rnd(), rdelay = rnd();
      gData.set([x, y, z, bdep, s0, uu, vv, even, lag, pbright, rdelay, 0], i * 12);
    }

    const grainVao = gl.createVertexArray()!;
    const grainBuf = gl.createBuffer()!;
    gl.bindVertexArray(grainVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, grainBuf);
    gl.bufferData(gl.ARRAY_BUFFER, gData, gl.STATIC_DRAW);
    for (let k = 0; k < 3; k++) {
      gl.enableVertexAttribArray(k);
      gl.vertexAttribPointer(k, 4, gl.FLOAT, false, 48, k * 16);
    }

    const dData = new Float32Array(nDust * 12);
    for (let i = 0; i < nDust; i++) {
      const dr = 0.15 + Math.pow(rnd(), 0.7) * 0.92;
      const dth = Math.acos(1 - 2 * rnd());
      const dph = rnd() * TAU;
      const dsp = (rnd() - 0.5) * 1.4;
      dData.set([dr, dth, dph, dsp, rnd(), 0.6 + 0.8 * rnd(), 0, 0, 0, 0, 0, 0], i * 12);
    }
    const dustVao = gl.createVertexArray()!;
    const dustBuf = gl.createBuffer()!;
    gl.bindVertexArray(dustVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, dustBuf);
    gl.bufferData(gl.ARRAY_BUFFER, dData, gl.STATIC_DRAW);
    for (let k = 0; k < 3; k++) {
      gl.enableVertexAttribArray(k);
      gl.vertexAttribPointer(k, 4, gl.FLOAT, false, 48, k * 16);
    }

    const pointVao = gl.createVertexArray()!;
    const pointBuf = gl.createBuffer()!;
    gl.bindVertexArray(pointVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, pointBuf);
    gl.bufferData(gl.ARRAY_BUFFER, 90_000 * 16, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 16, 0);

    const quadVao = gl.createVertexArray()!;
    gl.bindVertexArray(null);

    const orb = new NeuralOrb(
      gl, grainProg, pointProg, copyProg, blurProg, compProg,
      grainVao, dustVao, pointVao, quadVao, pointBuf, nGrains, nDust,
    );
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      orb.contextLost = true;
    });
    return orb;
  }

  private u(prog: WebGLProgram, name: string) {
    return this.gl.getUniformLocation(prog, name);
  }

  private set(prog: WebGLProgram, vals: Record<string, number | number[]>) {
    const gl = this.gl;
    for (const [k, v] of Object.entries(vals)) {
      const loc = this.u(prog, k);
      if (!loc) continue;
      if (typeof v === 'number') gl.uniform1f(loc, v);
      else if (v.length === 2) gl.uniform2f(loc, v[0], v[1]);
      else if (v.length === 3) gl.uniform3f(loc, v[0], v[1], v[2]);
    }
  }

  private target(key: string, w: number, h: number): Target {
    const cur = this.targets[key];
    if (cur && cur.w === w && cur.h === h) return cur;
    const gl = this.gl;
    if (cur) {
      gl.deleteFramebuffer(cur.fb);
      gl.deleteTexture(cur.tex);
    }
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const tgt = { fb, tex, w, h };
    this.targets[key] = tgt;
    return tgt;
  }

  private pass(prog: WebGLProgram, src: Target, dst: Target, w: number, h: number) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
    gl.viewport(0, 0, w, h);
    gl.useProgram(prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, src.tex);
    gl.uniform1i(this.u(prog, 'uT'), 0);
    gl.bindVertexArray(this.quadVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private blur(src: Target, tmp: Target, dst: Target, sigma: number) {
    const gl = this.gl;
    const { w, h } = src;
    gl.useProgram(this.blurProg);
    this.set(this.blurProg, { uDir: [1 / w, 0], uSigma: sigma });
    this.pass(this.blurProg, src, tmp, w, h);
    this.set(this.blurProg, { uDir: [0, 1 / h], uSigma: sigma });
    this.pass(this.blurProg, tmp, dst, w, h);
  }

  render(f: OrbFrame) {
    const gl = this.gl;
    const S = gl.canvas.width;
    if (S < 16) return;
    const p = (name: keyof typeof PARAM_INDEX) => f.params[PARAM_INDEX[name]];
    const dt = Math.min(0.1, Math.max(0, f.dt));
    const t = f.t;
    const th = (TAU * t) / LOOP_S;
    this.yaw += dt * 0.25 * p('spin');
    this.swirl += dt * 0.35 * p('flow');
    this.ringspin += dt * 0.45;
    this.field += dt * 0.08 * p('flow');
    this.pulse += dt * 0.65 * p('pulse');

    const SC = S / 1080;
    const amp = f.amp;
    const vl = f.listen;
    const peak = Math.min(1.2, Math.max(0, f.peak ?? 0));
    const bands = f.bands ?? [0, 0, 0];
    const voice = Math.min(1.3, Math.max(amp, vl * 0.95));
    const breathe = Math.sin(th * 2);
    const morph = p('morph');
    const ring = p('ring');
    const heat = p('heat');
    const wk = f.sinceWake >= 0 && f.sinceWake <= 0.7 ? f.sinceWake / 0.7 : -1;
    const pop = wk >= 0 ? Math.sin(Math.PI * wk) * 0.12 : 0;
    const sd = f.sinceDone;
    const flash = sd >= 0 && sd < 1.7 ? smooth(sd / 0.18) * Math.exp(-Math.max(0, sd - 0.18) / 0.35) : 0;
    const R = S * 0.24 * (1 + 0.02 * breathe + 0.1 * voice + 0.045 * peak + 0.03 * bands[0] + pop + 0.04 * heat - 0.05 * flash);
    const C = S / 2;
    const pitch = 0.42 + 0.12 * Math.sin(th);
    const phi = TAU * this.field;

    const acc = this.target('acc', S, S);
    const h = Math.max(2, S >> 1);
    const q = Math.max(1, S >> 2);
    const half = this.target('half', h, h);
    const halfTmp = this.target('halfTmp', h, h);
    const halfBlur = this.target('halfBlur', h, h);
    const quarter = this.target('quarter', q, q);
    const quarterTmp = this.target('quarterTmp', q, q);
    const quarterBlur = this.target('quarterBlur', q, q);

    gl.bindFramebuffer(gl.FRAMEBUFFER, acc.fb);
    gl.viewport(0, 0, S, S);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);

    const gp = this.grainProg;
    gl.useProgram(gp);
    this.set(gp, {
      uTh: th, uPhi: phi, uYaw: this.yaw, uPitch: pitch, uRingAng: this.ringspin * TAU, uSwirl: this.swirl,
      uTime: t, uVl: vl, uAmp: amp, uPeak: peak, uBands: bands, uWk: wk, uBreathe: breathe,
      uMorph: morph, uRing: ring, uHeat: heat, uBright: p('bright'), uRipple: p('ripple'), uScatter: p('scatter'),
      uEnergy: p('energy'), uFlush: p('flush'), uEmber: p('ember'), uEmberPhase: (16 * t) / LOOP_S,
      uR: R, uPS: 1, uC: [C, C], uRes: [S, S],
      uGain: REF_GRAIN_DENSITY / (this.nGrains / (S * S)),
    });
    gl.uniform1i(this.u(gp, 'uKind'), 0);
    gl.bindVertexArray(this.grainVao);
    gl.drawArrays(gl.POINTS, 0, this.nGrains);

    gl.bindVertexArray(this.dustVao);
    gl.uniform1i(this.u(gp, 'uKind'), 1);
    this.set(gp, { uGain: REF_DUST_DENSITY / (this.nDust / (S * S)) });
    gl.drawArrays(gl.POINTS, 0, this.nDust);

    if (p('ember') > 0.01) {
      gl.uniform1i(this.u(gp, 'uKind'), 2);
      this.set(gp, { uGain: Math.sqrt(12000 / this.nDust) });
      gl.drawArrays(gl.POINTS, 0, this.nDust);
    }

    const n = this.buildWeb(f, { th, phi, pitch, R, C, S, amp: Math.max(amp, vl * 0.92), peak, flash, morph, ring, heat });
    if (n > 0) {
      gl.useProgram(this.pointProg);
      this.set(this.pointProg, { uRes: [S, S], uPS: 1 });
      gl.bindVertexArray(this.pointVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.pointBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.pointData, 0, n * 4);
      gl.drawArrays(gl.POINTS, 0, n);
    }
    gl.disable(gl.BLEND);

    this.pass(this.copyProg, acc, half, h, h);
    this.blur(half, halfTmp, halfBlur, (5.5 * SC) / 2);
    this.pass(this.copyProg, half, quarter, q, q);
    this.blur(quarter, quarterTmp, quarterBlur, 10 * SC);

    const cp = this.compProg;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, S, S);
    gl.useProgram(cp);
    const bind = (unit: number, tgt: Target, name: string) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tgt.tex);
      gl.uniform1i(this.u(cp, name), unit);
    };
    bind(0, acc, 'uA');
    bind(1, halfBlur, 'uM');
    bind(2, quarterBlur, 'uW');

    const turn = hueAngle(f.accent) - BASE_RED_HUE;
    const isRed = Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) < 0.05;
    this.set(cp, {
      uRes: [S, S], uC: [C, C], uR: R, uSC: SC, uHeat: heat, uBreathe: breathe, uAmp: amp,
      uVoice: voice, uPeak: peak, uBands: bands,
      uCore: p('core') + 1.45 * voice + 0.9 * peak + 2.5 * flash, uGlitch: p('glitch'), uTime: t,
      uWakeU: f.sinceWake >= 0 && f.sinceWake <= 0.9 ? f.sinceWake / 0.9 : -1,
      uDoneU: sd >= 0 && sd <= 0.9 ? sd / 0.9 : -1,
      uHue: isRed ? [1, 0] : [Math.cos(turn), Math.sin(turn)],
    });
    gl.bindVertexArray(this.quadVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  private buildWeb(
    f: OrbFrame,
    v: { th: number; phi: number; pitch: number; R: number; C: number; S: number; amp: number; peak: number; flash: number; morph: number; ring: number; heat: number },
  ): number {
    const W = this.web;
    const P = f.params;
    const fire = P[PARAM_INDEX.fire];
    const scatter = P[PARAM_INDEX.scatter];
    const { th, phi, pitch, R, C, S, amp, peak, flash, morph, ring, heat } = v;
    const tau = f.stateAge;
    const settle = 0.07 * Math.exp(-tau / 0.55) * Math.sin(tau * 7.5);
    const sx = new Float32Array(W.NN);
    const sy = new Float32Array(W.NN);
    const dep = new Float32Array(W.NN);

    for (let i = 0; i < W.NN; i++) {
      const s = W.seed[i];
      const k = 0.72 + 0.1 * Math.max(morph, ring) + 0.04 * Math.sin(12 * th + s) + (0.05 * amp + 0.03 * peak) * Math.sin(66 * th + s * 2);
      let x = W.pos[i * 3] * k + 0.035 * Math.sin(th * 2 + s) + 0.02 * Math.sin(th * 5 + s * 3) + settle * W.jit[i * 3];
      let y = W.pos[i * 3 + 1] * k + 0.035 * Math.sin(th * 3 + s * 2) + 0.02 * Math.cos(th * 4 + s) + settle * W.jit[i * 3 + 1];
      let z = W.pos[i * 3 + 2] * k + 0.035 * Math.cos(th * 2 + s * 1.7) + settle * W.jit[i * 3 + 2];
      [x, y, z] = warp3(x, y, z, phi, morph, th);
      if (scatter > 0.001) [x, y, z] = scatter3(x, y, z, phi, scatter * 0.8);
      const [X, Y, Z] = rot3(x, y, z, this.yaw, pitch);
      const pp = 3.4 / (3.4 - Z);
      sx[i] = C + X * R * pp;
      sy[i] = C + Y * R * pp;
      dep[i] = Math.min(1, Math.max(0, (Z + 1.2) / 2.4));
    }

    const vis = 0.35 + 0.65 * Math.max(morph, ring);
    const fireLevel = fire + 0.35 * amp + 0.42 * peak + 0.8 * flash;
    const flashN = new Float32Array(W.NN);
    const out = this.pointData;
    const cap = out.length / 4;
    let n = 0;
    const put = (x: number, y: number, d: number, hot: number) => {
      if (n >= cap || x < 0 || y < 0 || x >= S || y >= S) return;
      out[n * 4] = x;
      out[n * 4 + 1] = y;
      out[n * 4 + 2] = d;
      out[n * 4 + 3] = hot;
      n++;
    };

    for (let e = 0; e < W.NE; e++) {
      let a = W.edges[e * 2], b = W.edges[e * 2 + 1];
      if (W.dir[e]) [a, b] = [b, a];
      const bend = W.bend[e] * (1 + 0.35 * Math.sin(th * 3 + e)) + settle * 0.6 * Math.sin(e * 1.7);
      const mx = (sx[a] + sx[b]) / 2 - (sy[b] - sy[a]) * bend;
      const my = (sy[a] + sy[b]) / 2 + (sx[b] - sx[a]) * bend;
      const L = Math.hypot(sx[b] - sx[a], sy[b] - sy[a]);
      const m = Math.max(8, Math.floor(L * 2));
      const d = (dep[a] + dep[b]) / 2;
      const ws = (0.05 + 0.16 * d * d) * (vis + 0.4 * amp + 0.3 * heat) * 2;
      for (let j = 0; j < m; j++) {
        const u = j / (m - 1);
        put(
          (1 - u) ** 2 * sx[a] + 2 * (1 - u) * u * mx + u * u * sx[b],
          (1 - u) ** 2 * sy[a] + 2 * (1 - u) * u * my + u * u * sy[b],
          ws,
          0,
        );
      }
      const gate = smooth((fireLevel - W.rank[e]) * 3);
      if (gate > 0) {
        const head = (W.off[e] + W.spd[e] * this.pulse) % 1;
        const fadeHead = Math.pow(Math.sin(Math.PI * head), 0.6);
        const hw = gate * (0.6 + 1.4 * d) * 0.55 * (0.45 + 0.55 * vis) * (120 / m) * 0.5;
        for (let j = 0; j < m; j++) {
          const u = j / (m - 1);
          const tl = Math.min(1, Math.max(0, head - u * (0.18 + 0.1 * heat)));
          const fade = (1 - u) ** 2 * fadeHead;
          put(
            (1 - tl) ** 2 * sx[a] + 2 * (1 - tl) * tl * mx + tl * tl * sx[b],
            (1 - tl) ** 2 * sy[a] + 2 * (1 - tl) * tl * my + tl * tl * sy[b],
            0,
            fade * hw,
          );
        }
        flashN[b] += gate * Math.exp(-(((1 - head) / 0.12) ** 2));
        flashN[a] += gate * 0.5 * Math.exp(-((head / 0.12) ** 2));
      }
    }
    for (let i = 0; i < W.NN; i++) {
      put(sx[i], sy[i], 0, 0.3 * (0.6 + 1.6 * dep[i] ** 2) * (1 + 2.5 * Math.min(1.5, flashN[i])) * vis);
    }
    return n;
  }

  dispose() {
    const gl = this.gl;
    for (const t of Object.values(this.targets)) {
      gl.deleteFramebuffer(t.fb);
      gl.deleteTexture(t.tex);
    }
    this.targets = {};
  }
}
