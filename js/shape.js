// A small modelling kit: lofts, wings, turned parts and rounded boxes, all built from triangles.
// Vertex layout, shared by everything drawn as a mesh (24 bytes):
//   position 3 x float32 | normal 3 x int16, shade int16 | material, second material, how far to the line between them, 0 as uint8
// A material is a number, or { a, b, d }: a where d(x, y, z) is above zero and b below, with a clean line drawn per pixel.
const TAU = Math.PI * 2;
const pchip = (K, z) => { // smooth curve through rows of keys [t, ...values] that never overshoots
  let i = 0; while (i < K.length - 2 && z > K[i + 1][0]) i++; const a = K[i], b = K[i + 1], h = b[0] - a[0], t = (z - a[0]) / h, out = [z];
  for (let k = 1; k < a.length; k++) {
    const d = (b[k] - a[k]) / h, dp = i ? (a[k] - K[i - 1][k]) / (a[0] - K[i - 1][0]) : d, dn = i < K.length - 2 ? (K[i + 2][k] - b[k]) / (K[i + 2][0] - b[0]) : d;
    const m0 = dp * d <= 0 ? 0 : 2 * dp * d / (dp + d), m1 = dn * d <= 0 ? 0 : 2 * dn * d / (dn + d), u = 1 - t;
    out.push(a[k] * u * u * (1 + 2 * t) + b[k] * t * t * (3 - 2 * t) + h * (m0 * u * u * t - m1 * t * t * u));
  }
  return out;
};
const pow = (v, p) => Math.sign(v) * Math.abs(v) ** p;

export class Shape {
  constructor() { this.p = []; this.m = []; }
  tri(a, b, c, m) { this.p.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]); this.m.push(m); }
  quad(a, b, c, d, m) { this.tri(a, b, c, m); this.tri(a, c, d, m); }
  // whatever fn builds is a closed surface: turn it the right way out
  solid(fn) {
    const s = this.p.length; fn(); const p = this.p; let v = 0;
    for (let i = s; i < p.length; i += 9) v += p[i] * (p[i + 4] * p[i + 8] - p[i + 5] * p[i + 7]) - p[i + 1] * (p[i + 3] * p[i + 8] - p[i + 5] * p[i + 6]) + p[i + 2] * (p[i + 3] * p[i + 7] - p[i + 4] * p[i + 6]);
    if (v < 0) for (let i = s; i < p.length; i += 9) for (let k = 0; k < 3; k++) { const t = p[i + 3 + k]; p[i + 3 + k] = p[i + 6 + k]; p[i + 6 + k] = t; }
    return this;
  }
  // rings of points, joined; each ring closes on itself, the ends are capped
  skin(rings, m, caps = true) {
    return this.solid(() => {
      const n = rings[0].length, mat = Array.isArray(m) ? (i) => m[i % m.length] : () => m;
      for (let i = 0; i + 1 < rings.length; i++) for (let j = 0; j < n; j++) { const k = (j + 1) % n; this.quad(rings[i][j], rings[i][k], rings[i + 1][k], rings[i + 1][j], mat(i)); }
      if (caps) for (const [r, f] of [[rings[0], 1], [rings[rings.length - 1], 0]]) { const c = [0, 1, 2].map((k) => r.reduce((a, q) => a + q[k], 0) / n); for (let j = 0; j < n; j++) { const k = (j + 1) % n; f ? this.tri(c, r[k], r[j], mat(0)) : this.tri(c, r[j], r[k], mat(rings.length - 2)); } }
    });
  }
  // a body along z. Keys: [z, x, y, half width, height above, depth below, squareness]
  loft(K, m, { steps = 26, n = 26 } = {}) {
    const rows = steps ? Array.from({ length: steps + 1 }, (_, i) => pchip(K, K[0][0] + (K[K.length - 1][0] - K[0][0]) * i / steps)) : K;
    return this.skin(rows.map(([z, x, y, rx, up, dn, sq = 2]) => Array.from({ length: n }, (_, j) => { const a = j / n * TAU, c = Math.cos(a), s = Math.sin(a); return [x + rx * pow(c, 2 / sq), y + (s > 0 ? up : dn) * pow(s, 2 / sq), z]; })), m);
  }
  // an aerofoil between stations [x, y, leading z, trailing z, thickness, (thickness direction x, y)]
  wing(K, m, { steps = 10, n = 9 } = {}) {
    const S = K.map((k, i) => [i, ...k, ...(k.length < 6 ? [0, 1] : [])]), rows = Array.from({ length: steps + 1 }, (_, i) => pchip(S, (K.length - 1) * i / steps).slice(1)), foil = (u) => 5 * (0.2969 * Math.sqrt(u) - 0.126 * u - 0.3516 * u * u + 0.2843 * u ** 3 - 0.1036 * u ** 4);
    return this.skin(rows.map(([x, y, a, b, th, nx, ny]) => { const l = Math.hypot(nx, ny), ring = []; for (let k = 0; k < n * 2; k++) { const up = k <= n, q = up ? k / n : 2 - k / n, u = 0.5 - 0.5 * Math.cos(q * Math.PI), t = foil(u) * th * (up ? 0.5 : -0.5); ring.push([x + nx / l * t, y + ny / l * t, a + (b - a) * u]); } return ring; }), m);
  }
  // a turned part: a closed outline of [radius, along] spun about an axis through (x, y, z)
  turn(x, y, z, line, m, { n = 22, axis = 'z' } = {}) {
    const mat = Array.isArray(m) ? m : [m];
    return this.solid(() => { const P = (r, l, j) => { const a = j / n * TAU, c = Math.cos(a) * r, s = Math.sin(a) * r; return axis === 'z' ? [x + c, y + s, z + l] : axis === 'x' ? [x + l, y + c, z + s] : [x + c, y + l, z + s]; };
      line.forEach(([r, l], i) => { const [r2, l2] = line[(i + 1) % line.length]; for (let j = 0; j < n; j++) { const a = P(r, l, j), b = P(r, l, j + 1), c = P(r2, l2, j + 1), d = P(r2, l2, j); if (r > 1e-4) this.tri(a, b, c, mat[i % mat.length]); if (r2 > 1e-4) this.tri(a, c, d, mat[i % mat.length]); } }); });
  }
  ball(x, y, z, rx, ry, rz, m, { n = 20, rows = 12, bump = null } = {}) {
    return this.solid(() => { const P = (i, j) => { const v = i / rows * Math.PI, u = (j % n) / n * TAU, d = [Math.sin(v) * Math.cos(u), Math.cos(v), Math.sin(v) * Math.sin(u)], k = bump ? bump(...d) : 1; return [x + d[0] * rx * k, y + d[1] * ry * k, z + d[2] * rz * k]; };
      for (let i = 0; i < rows; i++) for (let j = 0; j < n; j++) { const a = P(i, j), b = P(i, j + 1), c = P(i + 1, j + 1), d = P(i + 1, j); if (i) this.tri(a, b, c, m); if (i < rows - 1) this.tri(a, c, d, m); } });
  }
  hoop(x, y, z, R, rx, ry, m, { n = 64, k = 14, sq = 2.4 } = {}) { // a lying ring
    return this.turn(x, y, z, Array.from({ length: k }, (_, i) => { const a = i / k * TAU; return [R + rx * pow(Math.cos(a), 2 / sq), ry * pow(Math.sin(a), 2 / sq)]; }), m, { n, axis: 'y' });
  }
  slab(x0, x1, y0, y1, z0, z1, m, b = 0.3) { // a box with its edges taken off
    b = Math.min(b, (x1 - x0) / 2.01, (y1 - y0) / 2.01, (z1 - z0) / 2.01); const ring = (z, i) => { const X0 = x0 + i, X1 = x1 - i, Y0 = y0 + i, Y1 = y1 - i; return [[X0 + b, Y0, z], [X1 - b, Y0, z], [X1, Y0 + b, z], [X1, Y1 - b, z], [X1 - b, Y1, z], [X0 + b, Y1, z], [X0, Y1 - b, z], [X0, Y0 + b, z]]; };
    return this.skin([ring(z0, b * 0.8), ring(z0 + b, 0), ring(z1 - b, 0), ring(z1, b * 0.8)], m);
  }
  pair(fn) { // build on the right, mirror to the left
    const s = this.p.length, t = this.m.length; fn(this); const e = this.p.length; for (let i = s; i < e; i += 9) { const p = this.p; p.push(-p[i], p[i + 1], p[i + 2], -p[i + 6], p[i + 7], p[i + 8], -p[i + 3], p[i + 4], p[i + 5]); } const q = this.m.length; for (let i = t; i < q; i++) this.m.push(this.m[i]); return this;
  }
  // Join it all up. Edges sharper than `crease` stay crisp; the rest are smoothed.
  build({ crease = 42, dx = 0, shade = null, normal = null } = {}) {
    const p = this.p, T = p.length / 9, fn = new Float32Array(T * 3), at = new Map(), cos = Math.cos(crease * Math.PI / 180), id = new Int32Array(T * 3);
    for (let t = 0; t < T; t++) { const o = t * 9, ax = p[o + 3] - p[o], ay = p[o + 4] - p[o + 1], az = p[o + 5] - p[o + 2], bx = p[o + 6] - p[o], by = p[o + 7] - p[o + 1], bz = p[o + 8] - p[o + 2]; fn[t * 3] = ay * bz - az * by; fn[t * 3 + 1] = az * bx - ax * bz; fn[t * 3 + 2] = ax * by - ay * bx;
      for (let c = 0; c < 3; c++) { const k = `${Math.round(p[o + c * 3] * 500)},${Math.round(p[o + c * 3 + 1] * 500)},${Math.round(p[o + c * 3 + 2] * 500)}`; let l = at.get(k); if (!l) at.set(k, l = []); l.push(t); id[t * 3 + c] = 0; at.set(k, l); } }
    const seen = new Map(), idx = [], P = [], N = [], E = [], ids = new Map(), idOf = (m) => { if (!ids.has(m)) ids.set(m, ids.size); return ids.get(m); };
    for (let t = 0; t < T; t++) { const o = t * 9, nx = fn[t * 3], ny = fn[t * 3 + 1], nz = fn[t * 3 + 2], l = Math.hypot(nx, ny, nz); if (l < 1e-9) continue;
      for (let c = 0; c < 3; c++) { const x = p[o + c * 3], y = p[o + c * 3 + 1], z = p[o + c * 3 + 2], key = `${Math.round(x * 500)},${Math.round(y * 500)},${Math.round(z * 500)}`; let sx = 0, sy = 0, sz = 0;
        for (const q of at.get(key)) { const a = fn[q * 3], b = fn[q * 3 + 1], d = fn[q * 3 + 2], m = Math.hypot(a, b, d); if (m > 1e-9 && (a * nx + b * ny + d * nz) / (m * l) > cos) { sx += a; sy += b; sz += d; } }
        let L = Math.hypot(sx, sy, sz) || 1, n = [sx / L, sy / L, sz / L]; if (normal) n = normal(x, y, z, n, this.m[t]); const k = `${key}|${Math.round(n[0] * 60)},${Math.round(n[1] * 60)},${Math.round(n[2] * 60)}|${idOf(this.m[t])}`; let v = seen.get(k); if (v === undefined) { v = P.length / 3; seen.set(k, v); P.push(x + dx, y, z); N.push(n[0], n[1], n[2], shade ? shade(x, y, z, n, this.m[t]) : 1); const q = this.m[t]; if (q.d) E.push(q.a, q.b, Math.max(0, Math.min(255, Math.round(128 + q.d(Math.abs(x), y, z) * 24)))); else E.push(q, 0, 255); } idx.push(v); } }
    const V = P.length / 3, data = new ArrayBuffer(V * 24), f = new Float32Array(data), s = new Int16Array(data), u = new Uint8Array(data); let r = 0;
    for (let i = 0; i < V; i++) { for (let k = 0; k < 3; k++) f[i * 6 + k] = P[i * 3 + k]; for (let k = 0; k < 4; k++) s[i * 12 + 6 + k] = Math.max(-1, Math.min(1, N[i * 4 + k])) * 32767; for (let k = 0; k < 3; k++) u[i * 24 + 20 + k] = E[i * 3 + k]; r = Math.max(r, Math.hypot(P[i * 3], P[i * 3 + 1], P[i * 3 + 2])); }
    return { data, index: V < 65536 ? new Uint16Array(idx) : new Uint32Array(idx), count: idx.length, verts: V, reach: r };
  }
}
