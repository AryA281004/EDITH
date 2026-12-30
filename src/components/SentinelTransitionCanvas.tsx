import React, { useEffect, useRef } from 'react';

export interface SentinelAnchors {
  headCx: number;
  headCy: number;
  headRx: number;
  headRy: number;
  neckCx: number;
  neckCy: number;
  chestCx: number;
  chestCy: number;
  leftEyeX: number;
  leftEyeY: number;
  rightEyeX: number;
  rightEyeY: number;
}

export interface TransitionStateRef {
  /** Normalized progress in [0, 1] (0 = pure orb, 1 = pure awaken). */
  progress: number;
  /** Direction (+1 = orb -> awaken, -1 = awaken -> orb, 0 = idle). */
  dir: number;
  active: boolean;
}

export interface SentinelTransitionCanvasProps {
  transitionRef: React.MutableRefObject<TransitionStateRef>;
  orbButtonRef: React.RefObject<HTMLButtonElement | null>;
  anchorsRef: React.MutableRefObject<SentinelAnchors>;
  reducedMotion: boolean;
}

const PARTICLE_COUNT = 2600;

const VS = /* glsl */`
precision highp float;
attribute vec4 aSeed;     // x: angle/phase, y: radial, z: target role (0=head, 1=neck/chest, 2=eyes), w: size/spark
attribute vec2 aTarget;   // normalized screen-space [0..1] offset inside head/body shape
uniform float uProgress;
uniform float uTime;
uniform float uAspect;
uniform vec2 uOrbCenter;  // normalized [0..1] (0,0 top-left)
uniform vec2 uOrbRadius;  // normalized (rx, ry)
uniform float uAlpha;
varying float vHeat;
varying float vSpark;
varying float vAlpha;

void main() {
  float p = clamp(uProgress, 0.0, 1.0);

  // Stagger particles so orb swells/bursts into a swirling vortex stream before converging on the head
  float delay = aSeed.w * 0.22;
  float tp = clamp((p - delay * 0.5) / (1.0 - delay * 0.5), 0.0, 1.0);
  float ease = tp * tp * (3.0 - 2.0 * tp);

  // Start position: orb circle swelling slightly as it fractures
  float orbAngle = aSeed.x * 6.2831853 + uTime * (0.4 + 0.8 * aSeed.y);
  float swell = 1.0 + 0.42 * smoothstep(0.0, 0.28, p) + 0.55 * sin(p * 3.1415926) * (0.4 + 0.8 * aSeed.y);
  vec2 start = uOrbCenter + vec2(cos(orbAngle), sin(orbAngle)) * uOrbRadius * (0.18 + 0.92 * aSeed.y) * swell;

  // Mid-flight spiral swirl between orb and target head silhouette
  float arc = sin(ease * 3.1415926);
  float spiralAng = (1.0 - ease) * (1.8 + aSeed.x * 2.2) * (aSeed.z > 1.5 ? -1.0 : 1.0);
  vec2 toTarget = aTarget - start;
  vec2 perp = vec2(-toTarget.y, toTarget.x) * (0.35 + 0.55 * (aSeed.x - 0.5));
  vec2 swirl = vec2(cos(spiralAng), sin(spiralAng)) * vec2(0.05 / uAspect, 0.05) * arc * (0.5 + aSeed.y);

  vec2 pos = mix(start, aTarget, ease) + perp * arc * 0.42 + swirl;

  // Convert top-left [0..1] to WebGL NDC [-1..1]
  vec2 ndc = vec2(pos.x * 2.0 - 1.0, 1.0 - pos.y * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);

  // Visibility bell peaks across the middle of the handoff, cleanly fading to 0 at p=0 and p=1
  float env = smoothstep(0.0, 0.14, p) * (1.0 - smoothstep(0.74, 1.0, p));
  float eyeSpark = step(1.5, aSeed.z) * smoothstep(0.55, 0.85, p) * (1.0 - smoothstep(0.88, 1.0, p));
  vAlpha = (env * (0.42 + 0.58 * aSeed.w) + eyeSpark * 0.95) * uAlpha;
  vHeat = mix(0.25 + 0.45 * aSeed.y, 0.95, step(1.5, aSeed.z)) + arc * 0.35;
  vSpark = aSeed.w;
  gl_PointSize = (2.2 + aSeed.w * 4.2 + eyeSpark * 4.0) * (0.65 + 0.65 * arc);
}
`;

const FS = /* glsl */`
precision highp float;
varying float vHeat;
varying float vSpark;
varying float vAlpha;

void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  if (d > 1.0) discard;
  float glow = pow(1.0 - d, 2.2);
  vec3 deep = vec3(0.62, 0.0, 0.11);
  vec3 bright = vec3(1.0, 0.12, 0.22);
  vec3 amber = vec3(1.0, 0.65, 0.0);
  vec3 hot = vec3(1.0, 0.96, 0.8);
  vec3 col = mix(deep, bright, smoothstep(0.0, 0.4, vHeat));
  col = mix(col, amber, smoothstep(0.4, 0.78, vHeat));
  col = mix(col, hot, smoothstep(0.78, 1.15, vHeat) * glow);
  gl_FragColor = vec4(col * glow * vAlpha * 1.35, glow * vAlpha);
}
`;

function buildTargetPoints(a: SentinelAnchors): { seeds: Float32Array; targets: Float32Array } {
  const seeds = new Float32Array(PARTICLE_COUNT * 4);
  const targets = new Float32Array(PARTICLE_COUNT * 2);

  let s = 1337;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };

  for (let i = 0; i < PARTICLE_COUNT; i++) {
    const r = rand();
    let tx = a.headCx;
    let ty = a.headCy;
    let role = 0;

    if (r < 0.56) {
      // Feminine oval head silhouette & contour scatter
      const ang = rand() * Math.PI * 2;
      const rad = Math.pow(rand(), 0.48);
      const yOff = Math.sin(ang) * rad;
      const taper = yOff > 0 ? 1.0 - 0.24 * Math.min(1, yOff) : 1.0;
      tx = a.headCx + Math.cos(ang) * rad * a.headRx * taper;
      ty = a.headCy + yOff * a.headRy;
      role = 0;
    } else if (r < 0.80) {
      // Neck + soft sloping shoulders
      const u = rand() * 2 - 1;
      const v = rand();
      const spread = 0.22 + v * 1.15;
      tx = a.neckCx + u * a.headRx * spread * 1.8;
      ty = a.neckCy + v * (a.chestCy - a.neckCy) * 1.25;
      role = 1;
    } else if (r < 0.90) {
      // Left eye ignition burst
      const ang = rand() * Math.PI * 2;
      const rad = rand() * 0.028;
      tx = a.leftEyeX + Math.cos(ang) * rad;
      ty = a.leftEyeY + Math.sin(ang) * rad * 0.42;
      role = 2;
    } else {
      // Right eye ignition burst
      const ang = rand() * Math.PI * 2;
      const rad = rand() * 0.028;
      tx = a.rightEyeX + Math.cos(ang) * rad;
      ty = a.rightEyeY + Math.sin(ang) * rad * 0.42;
      role = 2;
    }

    seeds[i * 4] = rand();
    seeds[i * 4 + 1] = rand();
    seeds[i * 4 + 2] = role;
    seeds[i * 4 + 3] = rand();
    targets[i * 2] = tx;
    targets[i * 2 + 1] = ty;
  }

  return { seeds, targets };
}

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

/**
 * Single full-viewport WebGL2 particle handoff overlay connecting the orb's
 * live screen circle to the projected feminine Sentinel head silhouette.
 * Only draws while a transition is active (0 < progress < 1).
 */
export const SentinelTransitionCanvas: React.FC<SentinelTransitionCanvasProps> = ({
  transitionRef,
  orbButtonRef,
  anchorsRef,
  reducedMotion,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (reducedMotion) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false });
    if (!gl) return;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VS);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FS);
    if (!vs || !fs) return;
    const prog = gl.createProgram();
    if (!prog) return;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;

    const locSeed = gl.getAttribLocation(prog, 'aSeed');
    const locTarget = gl.getAttribLocation(prog, 'aTarget');
    const uProgress = gl.getUniformLocation(prog, 'uProgress');
    const uTime = gl.getUniformLocation(prog, 'uTime');
    const uAspect = gl.getUniformLocation(prog, 'uAspect');
    const uOrbCenter = gl.getUniformLocation(prog, 'uOrbCenter');
    const uOrbRadius = gl.getUniformLocation(prog, 'uOrbRadius');
    const uAlpha = gl.getUniformLocation(prog, 'uAlpha');

    const { seeds, targets } = buildTargetPoints(anchorsRef.current);
    const seedBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, seedBuf);
    gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);

    const targetBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, targetBuf);
    gl.bufferData(gl.ARRAY_BUFFER, targets, gl.DYNAMIC_DRAW);

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, seedBuf);
    gl.enableVertexAttribArray(locSeed);
    gl.vertexAttribPointer(locSeed, 4, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, targetBuf);
    gl.enableVertexAttribArray(locTarget);
    gl.vertexAttribPointer(locTarget, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    let lastAnchorsSig = '';
    let raf = 0;

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const tr = transitionRef.current;
      const w = window.innerWidth;
      const h = window.innerHeight;
      if (!w || !h) return;

      if (!tr.active && (tr.progress <= 0.001 || tr.progress >= 0.999)) {
        if (canvas.width !== 1) {
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
          canvas.width = 1;
          canvas.height = 1;
        }
        return;
      }

      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }

      const a = anchorsRef.current;
      const sig = `${a.headCx.toFixed(3)},${a.headCy.toFixed(3)},${a.leftEyeX.toFixed(3)}`;
      if (sig !== lastAnchorsSig) {
        lastAnchorsSig = sig;
        const rebuilt = buildTargetPoints(a);
        gl.bindBuffer(gl.ARRAY_BUFFER, targetBuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, rebuilt.targets);
      }

      const rect = orbButtonRef.current?.getBoundingClientRect();
      const ocx = rect ? (rect.left + rect.width * 0.5) / w : 0.5;
      const ocy = rect ? (rect.top + rect.height * 0.5) / h : 0.5;
      const orx = rect ? (rect.width * 0.34) / w : 0.1;
      const ory = rect ? (rect.height * 0.34) / h : 0.16;

      gl.viewport(0, 0, w, h);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      gl.useProgram(prog);
      gl.bindVertexArray(vao);
      gl.uniform1f(uProgress, tr.progress);
      gl.uniform1f(uTime, now / 1000);
      gl.uniform1f(uAspect, w / h);
      gl.uniform2f(uOrbCenter, ocx, ocy);
      gl.uniform2f(uOrbRadius, orx, ory);
      gl.uniform1f(uAlpha, 1.0);
      gl.drawArrays(gl.POINTS, 0, PARTICLE_COUNT);
      gl.bindVertexArray(null);
    };

    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      gl.deleteVertexArray(vao);
      gl.deleteBuffer(seedBuf);
      gl.deleteBuffer(targetBuf);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    };
  }, [transitionRef, orbButtonRef, anchorsRef, reducedMotion]);

  if (reducedMotion) return null;

  return (
    <canvas
      ref={canvasRef}
      data-testid="sentinel-transition-canvas"
      aria-hidden="true"
      style={{
        position: 'fixed',
        inset: 0,
        width: '100%',
        height: '100%',
        zIndex: 2,
        pointerEvents: 'none',
      }}
    />
  );
};

export default SentinelTransitionCanvas;
