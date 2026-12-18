/**
 * Classic 2D Canvas Filament Sphere for E.D.I.T.H.
 * Renders a living neural web with travelling synaptic impulses and liquid distortion.
 * Used when Classic Web is chosen in Settings or when WebGL2 float targets are unavailable.
 */

export type Impulse = { a: number; b: number; u: number; gen: number; speed: number };

export type Mesh = {
  pts: Float32Array;
  seed: Float32Array;
  edges: Uint16Array;
  sparks: Float32Array;
  adj: number[][];
  imp: Impulse[];
  flash: Float32Array;
  kick: number;
};

export function fire(mesh: Mesh, count: number, gen = 5) {
  if (count >= 8) mesh.kick = Math.min(0.3, mesh.kick + 0.14);
  for (let k = 0; k < count && mesh.imp.length < 500; k++) {
    const a = Math.floor(Math.random() * mesh.adj.length);
    const nb = mesh.adj[a];
    if (nb.length) {
      mesh.imp.push({
        a,
        b: nb[Math.floor(Math.random() * nb.length)],
        u: 0,
        gen,
        speed: 0.035 + Math.random() * 0.03,
      });
    }
  }
}

export function makeMesh(shell = 480, inner = 160, links = 3, sparks = 75): Mesh {
  const n = shell + inner;
  const pts = new Float32Array(n * 3);
  const seed = new Float32Array(n);
  let s = 7;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const golden = Math.PI * (3 - Math.sqrt(5));

  for (let i = 0; i < n; i++) {
    let x: number, y: number, z: number, r: number;
    if (i < shell) {
      y = 1 - (i / (shell - 1)) * 2;
      const ring = Math.sqrt(1 - y * y);
      x = Math.cos(golden * i) * ring;
      z = Math.sin(golden * i) * ring;
      r = 0.72 + rnd() * 0.32;
    } else {
      const u = rnd() * 2 - 1;
      const a = rnd() * Math.PI * 2;
      const ring = Math.sqrt(1 - u * u);
      x = Math.cos(a) * ring;
      y = u;
      z = Math.sin(a) * ring;
      r = 0.08 + Math.pow(rnd(), 0.7) * 0.6;
    }
    pts.set([x * r, y * r, z * r], i * 3);
    seed[i] = rnd() * Math.PI * 2;
  }

  const edges: number[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < n; i++) {
    const near: Array<[number, number]> = [];
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const dx = pts[i * 3] - pts[j * 3];
      const dy = pts[i * 3 + 1] - pts[j * 3 + 1];
      const dz = pts[i * 3 + 2] - pts[j * 3 + 2];
      near.push([dx * dx + dy * dy + dz * dz, j]);
    }
    near.sort((a, b) => a[0] - b[0]);
    for (const [, j] of near.slice(0, i < shell ? links : links + 1)) {
      const key = Math.min(i, j) * n + Math.max(i, j);
      if (!seen.has(key)) {
        seen.add(key);
        edges.push(i, j);
      }
    }
  }

  const adj: number[][] = Array.from({ length: n }, () => []);
  for (let e = 0; e < edges.length; e += 2) {
    adj[edges[e]].push(edges[e + 1]);
    adj[edges[e + 1]].push(edges[e]);
  }
  const sp = new Float32Array(sparks * 2);
  for (let k = 0; k < sparks; k++) {
    sp[k * 2] = Math.floor(rnd() * (edges.length / 2));
    sp[k * 2 + 1] = rnd();
  }
  return {
    pts,
    seed,
    edges: Uint16Array.from(edges),
    sparks: sp,
    adj,
    imp: [],
    flash: new Float32Array(n),
    kick: 0,
  };
}

let proj = new Float32Array(0);

export function drawSphere(
  g: CanvasRenderingContext2D,
  mesh: Mesh,
  c: number,
  R: number,
  t: number,
  level: number,
  col: string,
) {
  const { pts, seed, edges, sparks } = mesh;
  const n = seed.length;
  if (proj.length !== n * 3) proj = new Float32Array(n * 3);

  mesh.kick *= 0.965;
  R *= 1 + 0.13 * Math.sin(t * 0.00033) + 0.05 * Math.sin(t * 0.00011 + 1) + mesh.kick;
  const cxp = c + R * 0.05 * Math.sin(t * 0.00021);
  const cyp = c + R * 0.04 * Math.sin(t * 0.00017 + 2);
  const ay = t * 0.00016 + level * 0.4;
  const ax = 0.35 + Math.sin(t * 0.00007) * 0.25;
  const cx = Math.cos(ax);
  const sx = Math.sin(ax);
  const f = 3.2;

  for (let i = 0; i < n; i++) {
    const px = pts[i * 3], py = pts[i * 3 + 1], pz = pts[i * 3 + 2];
    const k =
      1 +
      0.2 * Math.sin(px * 5.2 + t * 0.0007) * Math.cos(py * 4.1 - t * 0.00055) +
      0.13 * Math.sin(pz * 6.3 + py * 2 + t * 0.0009) +
      0.04 * Math.sin(t * 0.0013 + seed[i]) +
      level * (0.1 + 0.16 * Math.sin(t * 0.011 + seed[i] * 3));
    const sw = ay + 0.7 * Math.sin(t * 0.00031 + py * 2.4);
    const cy = Math.cos(sw), sy = Math.sin(sw);
    const x0 = px * k, y0 = py * k, z0 = pz * k;
    const x1 = x0 * cy + z0 * sy, z1 = -x0 * sy + z0 * cy;
    const y2 = y0 * cx - z1 * sx, z2 = y0 * sx + z1 * cx;
    const p = f / (f - z2);
    proj[i * 3] = cxp + x1 * R * p;
    proj[i * 3 + 1] = cyp + y2 * R * p;
    proj[i * 3 + 2] = z2;
  }

  g.save();
  g.globalCompositeOperation = 'lighter';

  const halo = g.createRadialGradient(c, c, 0, c, c, R * 1.25);
  halo.addColorStop(0, `${col}55`);
  halo.addColorStop(0.5, `${col}18`);
  halo.addColorStop(1, `${col}00`);
  g.fillStyle = halo;
  g.fillRect(c - R * 1.3, c - R * 1.3, R * 2.6, R * 2.6);

  for (let i = 0; i < 6; i++) {
    const a = t * 0.00022 * (i % 2 ? 1 : -1) + i * 0.9;
    const d = R * 0.42 * (0.55 + 0.45 * Math.sin(t * 0.0004 + i * 1.7));
    const bx = cxp + Math.cos(a) * d;
    const by = cyp + Math.sin(a) * d * 0.8;
    const br = R * (0.42 + 0.18 * Math.sin(t * 0.0005 + i * 2) + level * 0.15);
    const gr = g.createRadialGradient(bx, by, 0, bx, by, br);
    gr.addColorStop(0, `${col}24`);
    gr.addColorStop(1, `${col}00`);
    g.fillStyle = gr;
    g.beginPath();
    g.arc(bx, by, br, 0, Math.PI * 2);
    g.fill();
  }

  g.strokeStyle = col;
  g.lineWidth = 0.75;
  for (let band = 0; band < 3; band++) {
    g.globalAlpha = 0.14 + band * 0.14;
    g.beginPath();
    for (let e = 0; e < edges.length; e += 2) {
      const a = edges[e], b = edges[e + 1];
      const z = (proj[a * 3 + 2] + proj[b * 3 + 2]) * 0.5;
      const bIdx = z < -0.2 ? 0 : z < 0.3 ? 1 : 2;
      if (bIdx === band) {
        g.moveTo(proj[a * 3], proj[a * 3 + 1]);
        g.lineTo(proj[b * 3], proj[b * 3 + 1]);
      }
    }
    g.stroke();
  }

  // Drifting sparks along edges
  g.fillStyle = '#ffffff';
  for (let k = 0; k < sparks.length; k += 2) {
    const eIdx = Math.floor(sparks[k]) * 2;
    sparks[k + 1] = (sparks[k + 1] + 0.012 + level * 0.03) % 1;
    const u = sparks[k + 1];
    const a = edges[eIdx], b = edges[eIdx + 1];
    if (a === undefined || b === undefined) continue;
    const x = proj[a * 3] + (proj[b * 3] - proj[a * 3]) * u;
    const y = proj[a * 3 + 1] + (proj[b * 3 + 1] - proj[a * 3 + 1]) * u;
    const z = proj[a * 3 + 2] + (proj[b * 3 + 2] - proj[a * 3 + 2]) * u;
    g.globalAlpha = Math.max(0.15, (z + 1.2) * 0.45);
    g.beginPath();
    g.arc(x, y, 1.15, 0, Math.PI * 2);
    g.fill();
  }

  // Branching neural impulses
  for (let i = mesh.imp.length - 1; i >= 0; i--) {
    const imp = mesh.imp[i];
    imp.u += imp.speed * (1 + level * 1.8);
    if (imp.u >= 1) {
      mesh.flash[imp.b] = 1;
      if (imp.gen > 0 && mesh.imp.length < 400) {
        const nb = mesh.adj[imp.b];
        if (nb.length) {
          mesh.imp.push({
            a: imp.b,
            b: nb[Math.floor(Math.random() * nb.length)],
            u: 0,
            gen: imp.gen - 1,
            speed: imp.speed,
          });
        }
      }
      mesh.imp.splice(i, 1);
      continue;
    }
    const x = proj[imp.a * 3] + (proj[imp.b * 3] - proj[imp.a * 3]) * imp.u;
    const y = proj[imp.a * 3 + 1] + (proj[imp.b * 3 + 1] - proj[imp.a * 3 + 1]) * imp.u;
    g.globalAlpha = 0.85;
    g.fillStyle = '#ffffff';
    g.beginPath();
    g.arc(x, y, 1.9, 0, Math.PI * 2);
    g.fill();
  }

  // Glowing nodes
  for (let i = 0; i < n; i++) {
    mesh.flash[i] *= 0.9;
    const z = proj[i * 3 + 2];
    if (z < -0.4 && mesh.flash[i] < 0.2) continue;
    const rad = 0.8 + Math.max(0, z + 0.5) * 0.9 + mesh.flash[i] * 2.2;
    g.globalAlpha = Math.min(1, 0.25 + Math.max(0, z + 0.5) * 0.4 + mesh.flash[i]);
    g.fillStyle = mesh.flash[i] > 0.35 ? '#ffffff' : col;
    g.beginPath();
    g.arc(proj[i * 3], proj[i * 3 + 1], rad, 0, Math.PI * 2);
    g.fill();
  }

  g.restore();
}
