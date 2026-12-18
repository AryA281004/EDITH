import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  buildCranialSynapseSegments,
  buildSentinelBustPositions,
  ridgeHeightAt,
} from '../lib/sentinelGeometry';
import type { HudPhase } from '../lib/orbStates';

export type SentinelCameraPreset = 'hero' | 'wide' | 'core' | 'orbit';

export interface SentinelCanvasProps {
  accent?: string;
  phase?: HudPhase;
  audioLevel?: number;
  wireframeDensity?: number;
  cameraPreset?: SentinelCameraPreset;
  interactive?: boolean;
  className?: string;
}

const _accentColor = new THREE.Color();
const _goldColor = new THREE.Color('#ffb84d');
const _camTarget = new THREE.Vector3();

function detectSoftwareGl(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export function SentinelCanvas({
  accent = '#ff2a1f',
  phase = 'listening',
  audioLevel = 0,
  wireframeDensity = 1,
  cameraPreset = 'hero',
  interactive = false,
  className = '',
}: SentinelCanvasProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef({ accent, phase, audioLevel, wireframeDensity, cameraPreset });
  stateRef.current = { accent, phase, audioLevel, wireframeDensity, cameraPreset };

  const pointerRef = useRef({ x: 0, y: 0, dragX: 0, dragging: false, lastX: 0 });

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();
    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      alpha: true,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0x040204, 0.036);

    // Mandatory studio environment map for metallic rim geometry highlights
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(46, width / height, 0.1, 120);
    camera.position.set(0, 0.6, 8.6);
    camera.lookAt(0, 0.35, 0);

    // Balanced studio lighting rig (warm key + cool hemisphere fill + accent rim)
    const hemiLight = new THREE.HemisphereLight(0x88b2ff, 0x1a0808, 0.7);
    scene.add(hemiLight);
    const keyLight = new THREE.DirectionalLight(0xffddb0, 1.4);
    keyLight.position.set(4, 6, 6);
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight(0xff3b30, 1.6);
    rimLight.position.set(-5, 3, -5);
    scene.add(rimLight);

    // ------------------------------------------------------------------ 1. Wireframe Canyon Terrain
    const terrainGroup = new THREE.Group();
    const segX = 68;
    const segZ = 38;
    const terrainGeo = new THREE.PlaneGeometry(44, 24, segX, segZ);
    terrainGeo.rotateX(-Math.PI / 2);
    const posAttr = terrainGeo.attributes.position;
    const baseTerrainY = new Float32Array(posAttr.count);
    for (let i = 0; i < posAttr.count; i++) {
      const x = posAttr.getX(i);
      const z = posAttr.getZ(i) - 3.5;
      posAttr.setZ(i, z);
      const h = ridgeHeightAt(x, z);
      posAttr.setY(i, h);
      baseTerrainY[i] = h;
    }
    terrainGeo.computeVertexNormals();

    const wireGeo = new THREE.WireframeGeometry(terrainGeo);
    const wireMat = new THREE.LineBasicMaterial({
      color: new THREE.Color(stateRef.current.accent),
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const terrainWire = new THREE.LineSegments(wireGeo, wireMat);
    terrainGroup.add(terrainWire);

    const terrainPtsMat = new THREE.PointsMaterial({
      color: new THREE.Color(stateRef.current.accent),
      size: 0.085,
      transparent: true,
      opacity: 0.75,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const terrainPoints = new THREE.Points(terrainGeo, terrainPtsMat);
    terrainGroup.add(terrainPoints);
    scene.add(terrainGroup);

    // ------------------------------------------------------------------ 2. Sculpted Sentinel Bust (3-part Composite Group)
    const bustGroup = new THREE.Group();
    const { positions: bustPos, intensity: bustInt } = buildSentinelBustPositions({ rings: 74, segs: 90 });
    const bustGeo = new THREE.BufferGeometry();
    bustGeo.setAttribute('position', new THREE.BufferAttribute(bustPos, 3));
    bustGeo.setAttribute('aIntensity', new THREE.BufferAttribute(bustInt, 1));

    const bustUniforms = {
      uTime: { value: 0 },
      uPulse: { value: 0.25 },
      uAccent: { value: new THREE.Color(stateRef.current.accent) },
      uGold: { value: _goldColor.clone() },
      uPixelRatio: { value: renderer.getPixelRatio() },
    };

    const bustMat = new THREE.ShaderMaterial({
      uniforms: bustUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: `
        attribute float aIntensity;
        uniform float uTime;
        uniform float uPulse;
        uniform float uPixelRatio;
        varying float vAlpha;
        varying float vCoreMix;

        void main() {
          vec3 p = position;
          float breath = sin(uTime * 1.8 + p.y * 1.4) * 0.018;
          float speechRipple = sin(p.y * 5.2 - uTime * 7.0) * uPulse * 0.045;
          p.xz *= 1.0 + breath + speechRipple;

          vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mvPosition;

          float distToBrain = length(p - vec3(0.0, 1.82, 0.1));
          vCoreMix = smoothstep(1.35, 0.22, distToBrain) * 0.65;
          vAlpha = clamp(aIntensity * (0.65 + uPulse * 0.35), 0.18, 1.0);
          gl_PointSize = clamp((20.0 + uPulse * 8.0) * uPixelRatio / max(1.5, -mvPosition.z), 1.6, 5.4);
        }
      `,
      fragmentShader: `
        uniform vec3 uAccent;
        uniform vec3 uGold;
        varying float vAlpha;
        varying float vCoreMix;

        void main() {
          float d = length(gl_PointCoord - vec2(0.5));
          if (d > 0.5) discard;
          float soft = smoothstep(0.5, 0.06, d);
          vec3 col = mix(uAccent, uGold, vCoreMix * 0.65);
          gl_FragColor = vec4(col * (1.05 + soft * 0.45), soft * vAlpha);
        }
      `,
    });

    const bustPoints = new THREE.Points(bustGeo, bustMat);
    bustGroup.add(bustPoints);

    // Soft circular glow shader helper (eliminates square PointsMaterial pixel artifacts)
    const makeSoftPointShader = (hex: number, baseSize: number, baseOpacity: number) =>
      new THREE.ShaderMaterial({
        uniforms: {
          uColor: { value: new THREE.Color(hex) },
          uOpacity: { value: baseOpacity },
          uSize: { value: baseSize * renderer.getPixelRatio() },
        },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: `
          uniform float uSize;
          void main() {
            vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
            gl_Position = projectionMatrix * mvPosition;
            gl_PointSize = clamp(uSize / max(1.5, -mvPosition.z), 1.4, 7.0);
          }
        `,
        fragmentShader: `
          uniform vec3 uColor;
          uniform float uOpacity;
          void main() {
            float d = length(gl_PointCoord - vec2(0.5));
            if (d > 0.5) discard;
            float alpha = smoothstep(0.5, 0.04, d) * uOpacity;
            gl_FragColor = vec4(uColor * (1.05 + smoothstep(0.35, 0.0, d) * 0.45), alpha);
          }
        `,
      });

    // Subtle metallic cybernetic inner skull core housing (PBR mesh using RoomEnvironment)
    const innerCoreGeo = new THREE.IcosahedronGeometry(0.34, 2);
    const innerCoreMat = new THREE.MeshStandardMaterial({
      color: 0xffaa33,
      emissive: 0xff7700,
      emissiveIntensity: 1.0,
      roughness: 0.25,
      metalness: 0.85,
      wireframe: true,
      transparent: true,
      opacity: 0.34,
    });
    const innerCoreMesh = new THREE.Mesh(innerCoreGeo, innerCoreMat);
    innerCoreMesh.position.set(0, 1.82, 0.08);
    bustGroup.add(innerCoreMesh);

    // Delicate glowing amber cranial synapse core points
    const coreGlowCount = 340;
    const coreGlowPos = new Float32Array(coreGlowCount * 3);
    for (let i = 0; i < coreGlowCount; i++) {
      const k = i + 0.5;
      const phi = Math.acos(1 - (2 * k) / coreGlowCount);
      const theta = Math.PI * (1 + Math.sqrt(5)) * k;
      const r = Math.pow((i % 17) / 17, 0.6) * 0.56;
      coreGlowPos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      coreGlowPos[i * 3 + 1] = 1.82 + r * Math.cos(phi) * 1.1;
      coreGlowPos[i * 3 + 2] = 0.08 + r * Math.sin(phi) * Math.sin(theta);
    }
    const coreGlowGeo = new THREE.BufferGeometry();
    coreGlowGeo.setAttribute('position', new THREE.BufferAttribute(coreGlowPos, 3));
    const coreGlowMat = makeSoftPointShader(0xffcb66, 22, 0.72);
    const coreGlowPoints = new THREE.Points(coreGlowGeo, coreGlowMat);
    bustGroup.add(coreGlowPoints);

    // Cranial synaptic web filaments
    const synGeo = new THREE.BufferGeometry();
    synGeo.setAttribute('position', new THREE.BufferAttribute(buildCranialSynapseSegments(160), 3));
    const synMat = new THREE.LineBasicMaterial({
      color: 0xffb84d,
      transparent: true,
      opacity: 0.46,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const synLines = new THREE.LineSegments(synGeo, synMat);
    bustGroup.add(synLines);

    scene.add(bustGroup);

    // ------------------------------------------------------------------ 3. Concentric Telemetry Halo Rings
    const ringsGroup = new THREE.Group();
    const haloRadii = [1.85, 2.45, 3.15];
    const haloMeshes: THREE.LineLoop[] = [];
    for (let i = 0; i < haloRadii.length; i++) {
      const r = haloRadii[i];
      const pts: THREE.Vector3[] = [];
      const steps = 96;
      for (let s = 0; s < steps; s++) {
        const a = (s / steps) * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, 0));
      }
      const g = new THREE.BufferGeometry().setFromPoints(pts);
      const m = new THREE.LineBasicMaterial({
        color: new THREE.Color(stateRef.current.accent),
        transparent: true,
        opacity: 0.22 - i * 0.04,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const loop = new THREE.LineLoop(g, m);
      loop.position.set(0, 1.55, -0.8 - i * 0.35);
      ringsGroup.add(loop);
      haloMeshes.push(loop);
    }
    scene.add(ringsGroup);

    // ------------------------------------------------------------------ 4. Sweeping Golden Neural Energy Streams
    const streamGroup = new THREE.Group();
    const streamCount = 14;
    const streamParticlesCount = streamCount * 28;
    const streamPos = new Float32Array(streamParticlesCount * 3);
    const streamCurves: THREE.CatmullRomCurve3[] = [];

    for (let c = 0; c < streamCount; c++) {
      const side = c % 2 === 0 ? -1 : 1;
      const spread = (Math.floor(c / 2) / (streamCount / 2)) * 5.2;
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * (3.2 + spread), -4.2, 1.4 - (c % 3) * 1.2),
        new THREE.Vector3(side * (2.6 + spread * 0.65), -1.6 + (c % 4) * 0.5, 0.5),
        new THREE.Vector3(side * (1.8 + spread * 0.45), 1.4 + (c % 3) * 0.7, -0.6),
        new THREE.Vector3(side * (3.1 + spread * 0.8), 4.8, -2.5),
      ]);
      streamCurves.push(curve);
      const lineGeo = new THREE.BufferGeometry().setFromPoints(curve.getPoints(36));
      const lineMat = new THREE.LineBasicMaterial({
        color: 0xffc663,
        transparent: true,
        opacity: 0.2,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      streamGroup.add(new THREE.Line(lineGeo, lineMat));
    }

    const streamPtsGeo = new THREE.BufferGeometry();
    streamPtsGeo.setAttribute('position', new THREE.BufferAttribute(streamPos, 3));
    const streamPtsMat = makeSoftPointShader(0xffd27a, 24, 0.88);
    const streamPoints = new THREE.Points(streamPtsGeo, streamPtsMat);
    streamGroup.add(streamPoints);
    scene.add(streamGroup);

    // ------------------------------------------------------------------ Resize & Interaction
    const onResize = () => {
      if (!container) return;
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', onResize);

    const onPointerMove = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointerRef.current.x = ((e.clientX - rect.left) / Math.max(1, rect.width) - 0.5) * 2;
      pointerRef.current.y = ((e.clientY - rect.top) / Math.max(1, rect.height) - 0.5) * 2;
      if (interactive && pointerRef.current.dragging) {
        pointerRef.current.dragX += (e.clientX - pointerRef.current.lastX) * 0.008;
        pointerRef.current.lastX = e.clientX;
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      if (!interactive) return;
      pointerRef.current.dragging = true;
      pointerRef.current.lastX = e.clientX;
    };
    const onPointerUp = () => {
      pointerRef.current.dragging = false;
    };

    window.addEventListener('pointermove', onPointerMove);
    if (interactive) {
      renderer.domElement.addEventListener('pointerdown', onPointerDown);
      window.addEventListener('pointerup', onPointerUp);
    }

    // ------------------------------------------------------------------ Animation Loop (Software-WebGL Safe)
    let frameId = 0;
    let disposed = false;
    const startMs = performance.now();
    let prevMs = startMs;
    let smoothPulse = 0.25;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const st = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (st === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function tick() {
      if (disposed) return;
      const nowMs = performance.now();
      const dt = Math.min(0.1, (nowMs - prevMs) / 1000);
      const elapsed = (nowMs - startMs) / 1000;
      prevMs = nowMs;
      const { accent: curAccent, phase: curPhase, audioLevel: curLvl, wireframeDensity: wfOpacity, cameraPreset: preset } =
        stateRef.current;

      _accentColor.set(curAccent);
      bustUniforms.uTime.value = elapsed;
      bustUniforms.uAccent.value.lerp(_accentColor, 0.14);

      const targetPulse =
        curPhase === 'thinking'
          ? 0.95
          : curPhase === 'speaking'
            ? Math.max(0.45, Math.min(1.2, curLvl * 1.4 + 0.35))
            : curPhase === 'listening'
              ? Math.max(0.28, curLvl * 0.9 + 0.22)
              : 0.16;
      smoothPulse = THREE.MathUtils.damp(smoothPulse, targetPulse, 6, dt);
      bustUniforms.uPulse.value = smoothPulse;

      wireMat.color.lerp(_accentColor, 0.12);
      wireMat.opacity = 0.36 * wfOpacity;
      terrainPtsMat.color.lerp(_accentColor, 0.12);
      rimLight.color.lerp(_accentColor, 0.12);
      for (const h of haloMeshes) {
        (h.material as THREE.LineBasicMaterial).color.lerp(_accentColor, 0.12);
      }

      // Gently animate cranial core & synaptic web
      innerCoreMesh.rotation.y += dt * (0.45 + smoothPulse * 1.1);
      innerCoreMesh.rotation.x = Math.sin(elapsed * 0.7) * 0.25;
      coreGlowPoints.rotation.y -= dt * (0.3 + smoothPulse * 0.8);
      synLines.rotation.y += dt * (0.18 + smoothPulse * 0.5);
      innerCoreMat.emissiveIntensity = 1.1 + smoothPulse * 1.5;
      synMat.opacity = 0.38 + smoothPulse * 0.38;

      // Animate sweeping golden neural stream sparks
      let spIdx = 0;
      for (let c = 0; c < streamCurves.length; c++) {
        const curve = streamCurves[c];
        for (let k = 0; k < 28; k++) {
          const u = ((elapsed * (0.14 + (c % 3) * 0.04 + smoothPulse * 0.12) + k / 28 + c * 0.17) % 1);
          const pt = curve.getPoint(u);
          streamPos[spIdx * 3] = pt.x;
          streamPos[spIdx * 3 + 1] = pt.y;
          streamPos[spIdx * 3 + 2] = pt.z;
          spIdx++;
        }
      }
      (streamPtsGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;

      // Subtle terrain pulse
      for (let i = 0; i < posAttr.count; i++) {
        const x = posAttr.getX(i);
        const z = posAttr.getZ(i);
        const wave = Math.sin(x * 0.55 + elapsed * 1.4) * Math.cos(z * 0.45 - elapsed) * (0.06 + smoothPulse * 0.16);
        posAttr.setY(i, baseTerrainY[i] + wave);
      }
      posAttr.needsUpdate = true;

      // Camera damping & pointer parallax
      let goalX = pointerRef.current.x * 0.45;
      let goalY = 0.55 - pointerRef.current.y * 0.25;
      let goalZ = 8.4;
      let lookY = 0.35;

      if (preset === 'wide') {
        goalZ = 10.8;
        goalY = 1.25;
        lookY = -0.15;
      } else if (preset === 'core') {
        goalZ = 5.4;
        goalY = 1.65;
        lookY = 1.55;
      } else if (preset === 'orbit') {
        const ang = elapsed * 0.28 + pointerRef.current.dragX;
        goalX = Math.sin(ang) * 7.8;
        goalZ = Math.cos(ang) * 7.8;
        goalY = 1.1;
        lookY = 0.5;
      } else if (interactive) {
        bustGroup.rotation.y = THREE.MathUtils.damp(
          bustGroup.rotation.y,
          pointerRef.current.dragX + pointerRef.current.x * 0.2,
          5,
          dt,
        );
      } else {
        bustGroup.rotation.y = THREE.MathUtils.damp(
          bustGroup.rotation.y,
          Math.sin(elapsed * 0.35) * 0.08 + pointerRef.current.x * 0.14,
          4,
          dt,
        );
      }

      camera.position.x = THREE.MathUtils.damp(camera.position.x, goalX, 4, dt);
      camera.position.y = THREE.MathUtils.damp(camera.position.y, goalY, 4, dt);
      camera.position.z = THREE.MathUtils.damp(camera.position.z, goalZ, 4, dt);
      _camTarget.set(0, lookY, 0);
      camera.lookAt(_camTarget);

      haloMeshes[0].rotation.z = elapsed * 0.12;
      haloMeshes[1].rotation.z = -elapsed * 0.08;
      haloMeshes[2].rotation.z = elapsed * 0.05;

      renderer.render(scene, camera);

      if (isSoftwareGl) afterDraw(tick);
      else frameId = requestAnimationFrame(tick);
    }

    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pointermove', onPointerMove);
      if (interactive) {
        renderer.domElement.removeEventListener('pointerdown', onPointerDown);
        window.removeEventListener('pointerup', onPointerUp);
      }
      scene.traverse((obj) => {
        if ((obj as THREE.Mesh).geometry) (obj as THREE.Mesh).geometry.dispose();
        const mat = (obj as THREE.Mesh).material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      });
      envTex.dispose();
      renderer.dispose();
    };
  }, [interactive]);

  return (
    <div
      ref={mountRef}
      data-testid="sentinel-3d-canvas"
      className={className}
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        overflow: 'hidden',
      }}
    />
  );
}
