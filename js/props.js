// Things that stand on the ground: trees, rocks, houses, bridges, boats, lamps and cars.
// Trees are drawn to unit size (radius 1, height 1) and stretched where they stand. The first mesh of each
// kind is for close up, the later ones for further away.
import { Shape } from './shape.js';
import { KIND } from './gen.js';
import { M } from './palette.js';

const rand = (s) => () => { s = Math.imul(s ^ (s >>> 15), 2246822519) + 0x9e3779b9 | 0; const t = Math.imul(s ^ (s >>> 13), 3266489917); return ((t ^ (t >>> 16)) >>> 0) / 4294967296; };
const wob = (x, y, z) => Math.sin(x * 3.1 + 1.7 * Math.sin(y * 2.3 + z)) * Math.sin(z * 2.7 + 1.3 * Math.sin(x * 1.9)) * 0.5 + Math.sin(y * 4.3 + x * 5.1) * Math.sin(z * 5.7) * 0.25;
const foliage = (cy, k) => (x, y, z, n, m) => { if (m === M.wood) return n; const v = [x * 1.0 + n[0] * k, (y - cy) * 0.9 + 0.35 + n[1] * k * 0.6, z * 1.0 + n[2] * k], l = Math.hypot(...v) || 1; return v.map((q) => q / l); };

function conifer(tiers, seg, trunk) { // whorls of drooping boughs, each a ragged star
  const s = new Shape(), r = rand(tiers * 77 + seg); if (trunk) s.turn(0, 0, 0, [[0.085, -0.05], [0.05, 0.3], [0, 0.3], [0, -0.05]], M.wood, { n: 6, axis: 'y' });
  for (let i = 0; i < tiers; i++) {
    const k = i / tiers, y0 = 0.09 + k * 0.83, R = (1 - k) ** 0.88 * 0.98 + 0.05, top = Math.min(1.02, y0 + 0.9 / tiers + 0.13), off = r() * 6.28, n = Math.max(3, Math.round(seg * (0.65 + 0.35 * (1 - k)))), rim = [], mid = [];
    for (let j = 0; j < n * 2; j++) { const a = off + j / (n * 2) * 6.2832, tip = !(j & 1), q = tip ? 0.86 + r() * 0.24 : 0.56 + r() * 0.12; rim.push([Math.cos(a) * R * q, y0 - (tip ? 0.028 + r() * 0.02 : -0.012), Math.sin(a) * R * q]); mid.push([Math.cos(a) * R * q * 0.5, y0 + (top - y0) * 0.42 + (tip ? 0.012 : -0.008), Math.sin(a) * R * q * 0.5]); }
    for (let j = 0; j < n * 2; j++) { const g = (j + 1) % (n * 2); s.quad(rim[g], rim[j], mid[j], mid[g], M.pine); s.tri(mid[g], mid[j], [0, top, 0], M.pine); }
    if (tiers > 5) for (let j = 0; j < n * 2; j++) s.tri(rim[j], rim[(j + 1) % (n * 2)], [0, y0 + 0.05, 0], M.pine);
  }
  return s.build({ crease: 80, normal: foliage(0.3, 0.7), shade: (x, y, z, n, m) => (m === M.wood ? 0.6 : Math.min(1, 0.22 + Math.hypot(x, z) / ((1 - y) * 0.95 + 0.12) * 0.85)) });
}
function crown(m, detail, seed) { // a round tree: a few overlapping clumps on a trunk
  const s = new Shape(), r = rand(seed), n = [9, 7, 6][detail], rows = [6, 4, 4][detail]; s.turn(0, 0, 0, [[0.09, -0.04], [0.06, 0.45], [0, 0.45], [0, -0.04]], M.wood, { n: 6, axis: 'y' });
  const L = [13, 6, 0][detail], lumps = detail > 1 ? [[0, 0.64, 0, 0.9, 0.34]] : [[0, 0.62, 0, 0.66, 0.27], ...Array.from({ length: L }, (_, i) => { const v = 0.95 - 1.45 * (i + 0.5) / L, a = i * 2.4 + r() * 0.5, q = Math.sqrt(1 - v * v) * (0.55 + r() * 0.16), k = 0.34 + r() * 0.16; return [Math.cos(a) * q, 0.62 + v * 0.24 + r() * 0.04, Math.sin(a) * q, k, k * 0.40]; })];
  for (const [x, y, z, a, b] of lumps) { const o = r() * 9; s.ball(x, y, z, a, b, a, m, { n, rows, bump: (u, v, w) => 1 + 0.26 * wob(u * 2.4 + o, v * 2.4, w * 2.4) }); }
  return s.build({ crease: 180, normal: foliage(0.6, 1.1), shade: (x, y, z, _n, q) => (q === M.wood ? 0.5 : Math.min(1, 0.25 + Math.hypot(x, (y - 0.62) * 2.4, z) * 0.75)) });
}
function bush(detail) { const s = new Shape(), r = rand(5); for (let i = 0; i < (detail ? 2 : 5); i++) { const a = i * 2.4, q = i ? 0.42 : 0; s.ball(Math.cos(a) * q, 0.38 - i * 0.03, Math.sin(a) * q, 0.62 - i * 0.05, 0.5 - i * 0.03, 0.62 - i * 0.05, M.scrub, { n: detail ? 7 : 10, rows: detail ? 4 : 7, bump: (u, v, w) => 1 + 0.2 * wob(u * 3 + i, v * 3, w * 3 + r()) }); } return s.build({ crease: 180, normal: foliage(0.2, 0.8), shade: (x, y) => 0.35 + 0.65 * Math.min(1, y * 1.3) }); }
function boulder(detail) { const s = new Shape(); s.ball(0, 0.3, 0, 1, 0.8, 0.86, M.stone, { n: detail ? 8 : 18, rows: detail ? 5 : 11, bump: (x, y, z) => { let k = 1 + 0.30 * wob(x * 1.7 + 2, y * 1.5, z * 1.6) + 0.10 * wob(x * 5, y * 4, z * 5); for (const [a, b, c, d] of [[0.8, 0.5, 0.2, 0.78], [-0.5, 0.7, 0.5, 0.74], [0.1, 0.3, -0.95, 0.76]]) { const q = x * a + y * b + z * c; if (q * k > d) k = d / q; } return k; } }); return s.build({ crease: 30, shade: (x, y) => 0.55 + 0.45 * Math.min(1, Math.max(0, y)) }); }

function house() {
  const s = new Shape(), wall = M.plaster, roof = M.slate, E = 3.9, T = 9.6, W = 5.4, D = 6.4;
  s.solid(() => { const f = [[-W, -1, 0], [W, -1, 0], [W, E, 0], [0, T, 0], [-W, E, 0]], a = f.map((p) => [p[0], p[1], -D]), b = f.map((p) => [p[0], p[1], D]); for (let i = 0; i < 5; i++) { const j = (i + 1) % 5; s.quad(a[i], a[j], b[j], b[i], wall); } for (let i = 1; i < 4; i++) { s.tri(a[0], a[i + 1], a[i], wall); s.tri(b[0], b[i], b[i + 1], wall); } });
  for (const k of [-1, 1]) s.solid(() => { const n = [k * 0.72, 0.69], P = (u, v, z) => [k * (W + 0.75) * u + n[0] * v, E - 0.75 + (T - E + 0.95) * (1 - u) + n[1] * v, z], c = [P(0, 0, 0), P(1, 0, 0), P(1, 0.34, 0), P(0, 0.34, 0)], a = c.map((p) => [p[0], p[1], -D - 0.7]), b = c.map((p) => [p[0], p[1], D + 0.7]); for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; s.quad(a[i], a[j], b[j], b[i], roof); } s.quad(a[3], a[2], a[1], a[0], roof); s.quad(b[0], b[1], b[2], b[3], roof); });
  s.slab(-0.35, 0.35, T - 0.1, T + 0.5, -D - 0.7, D + 0.7, roof, 0.15); s.slab(1.6, 2.9, 5, 10.6, 2.2, 3.6, M.gravel, 0.1); s.slab(1.4, 3.1, 10.4, 10.9, 2.0, 3.8, M.slate, 0.1);
  const pane = (x, y, z, w, h, side) => { const t = 0.08; if (side) { s.slab(x - t, x + t, y - 0.12, y + h + 0.12, z - w / 2 - 0.14, z + w / 2 + 0.14, M.white, 0.03); s.slab(x - t * 1.6, x + t * 1.6, y, y + h, z - w / 2, z + w / 2, M.window, 0.02); } else { s.slab(x - w / 2 - 0.14, x + w / 2 + 0.14, y - 0.12, y + h + 0.12, z - t, z + t, M.white, 0.03); s.slab(x - w / 2, x + w / 2, y, y + h, z - t * 1.6, z + t * 1.6, M.window, 0.02); } };
  for (const k of [-1, 1]) { for (const z of [-4.2, -1.4, 1.4, 4.2]) pane(k * W, 1.4, z, 1.1, 1.4, true); for (const x of [-3, 3]) pane(x, 1.4, k * D, 1.2, 1.4); pane(-1.1, 4.8, k * D, 0.9, 1.3); pane(1.1, 4.8, k * D, 0.9, 1.3); s.slab(-0.7, 0.7, -0.4, 2.5, k * D - 0.1, k * D + 0.12, M.wood, 0.05); }
  return s.build({ crease: 30, shade: (x, y) => 0.6 + 0.4 * Math.min(1, Math.max(0, y / 2)) });
}
function bridge() {
  const s = new Shape(), rings = [], top = (x) => 16 + 1.6 * Math.cos(x * 0.08), row = (x, u) => [[x, top(x), -3.5], [x, top(x), 3.5], [x, u, 3.5], [x, u, -3.5]];
  for (let k = -3; k <= 2; k++) { const c = k * 9 + 4.5, R = 3.9; rings.push(row(c - 4.5, 3), row(c - R, 3)); for (let i = 0; i <= 18; i++) { const a = Math.PI * (1 - i / 18), x = c + Math.cos(a) * R; rings.push(row(x, 9.2 + Math.sin(a) * 4)); } rings.push(row(c + R, 3)); }
  s.skin(rings.filter((r) => Math.abs(r[0][0]) < 23), M.gravel); for (const z of [-3.3, 3.3]) { const P = []; for (let x = -22; x <= 22; x += 2) P.push([[x, top(x) - 0.1, z - 0.32], [x, top(x) + 1.0, z - 0.32], [x, top(x) + 1.0, z + 0.32], [x, top(x) - 0.1, z + 0.32]]); s.skin(P, M.gravel); }
  for (let k = -2; k <= 2; k++) for (const z of [-3.8, 3.8]) s.slab(k * 9 - 0.75, k * 9 + 0.75, 3, 11.4, z - 0.5, z + 0.5, M.gravel, 0.35);
  return s.build({ crease: 28, shade: (x, y, z) => (Math.abs(z) < 3.4 && y < 14 ? 0.45 : 0.55 + 0.45 * Math.min(1, (y - 5) / 8)) });
}
function arch() {
  const s = new Shape(), rings = []; for (let i = 0; i <= 54; i++) { const f = -0.42 + (Math.PI + 0.84) * i / 54, c = Math.cos(f), d = Math.sin(f), o = [30.5 * c, 13 + 33 * d], q = [25.6 * c, 13 + 28 * d], mx = (o[0] + q[0]) / 2, my = (o[1] + q[1]) / 2, hx = (o[0] - q[0]) / 2, hy = (o[1] - q[1]) / 2, w = 5.2 + (1 - Math.max(0, d)) * 2.6, ring = []; for (let j = 0; j < 20; j++) { const a = j / 20 * 6.2832, u = Math.sign(Math.cos(a)) * Math.abs(Math.cos(a)) ** 0.75, v = Math.sign(Math.sin(a)) * Math.abs(Math.sin(a)) ** 0.75, k = 1 + 0.24 * wob(mx * 0.16 + u, my * 0.16 + v, v * 2 + i * 0.12); ring.push([mx + hx * u * k * 1.12, my + hy * u * k * 1.12, v * w * k]); } rings.push(ring); }
  s.skin(rings, M.strataA); return s.build({ crease: 60, shade: (x, y, z, n) => 0.62 + 0.38 * Math.max(0, n[1] * 0.5 + 0.5) });
}
function station() {
  const s = new Shape(), pod = (x, z, w, d) => { s.slab(x - w, x + w, 1.4, 4.9, z - d, z + d, M.module, 0.95); s.slab(x - w * 0.7, x + w * 0.7, 4.7, 5.25, z - d * 0.8, z + d * 0.8, M.white, 0.25); for (const i of [-1, 1]) { for (let k = -d + 1.6; k < d - 1; k += 1.9) { s.slab(x + i * w - 0.09, x + i * w + 0.09, 2.7, 3.7, z + k - 0.1, z + k + 1.0, M.window, 0.08); } for (const k of [-0.75, 0.75]) s.turn(x + i * w * 0.62, -1.5, z + k * d, [[0.26, 0], [0.26, 3.2], [0, 3.2], [0, 0]], M.graphite, { n: 8, axis: 'y' }); } };
  pod(-7, -2, 3.5, 7.4); pod(6, 3, 4.4, 3.4); s.turn(-3.7, 2.9, 3, [[0.85, 0], [0.85, 5.6], [0, 5.6], [0, 0]], M.white, { n: 14, axis: 'x' }); s.pair(() => {}); s.slab(-3.8, 1.8, 2.2, 3.7, 2.3, 3.8, M.white, 0.5);
  s.turn(-7, 5, 2, [[0.09, 0], [0.05, 6], [0, 6], [0, 0]], M.graphite, { n: 6, axis: 'y' }); s.ball(-7, 11, 2, 0.16, 0.16, 0.16, M.beacon, { n: 8, rows: 6 }); s.ball(6, 6.1, 3, 1.5, 1.4, 1.5, M.white, { n: 16, rows: 10 });
  return s.build({ crease: 40, shade: (x, y) => (y < 1.5 ? 0.45 : 0.8 + 0.2 * Math.min(1, (y - 1.4) / 2)) });
}
function boat() {
  const s = new Shape(); s.loft([[-5.8, 0, 0.5, 1.9, 0.75, 0.9, 3], [-2, 0, 0.5, 2.3, 0.75, 1.1, 2.8], [2, 0, 0.55, 2.0, 0.85, 1.1, 2.6], [5, 0, 0.7, 0.9, 1.0, 1.0, 2.2], [6.4, 0, 0.95, 0.06, 0.8, 0.5, 2]], { a: M.white, b: M.module, d: (_x, y) => (Math.abs(y - 0.26) - 0.16) * 4 }, { steps: 22, n: 26 });
  s.slab(-1.5, 1.5, 1.1, 1.5, -5, -1.6, M.wood, 0.12); s.loft([[-2, 0, 1.2, 1.45, 1.5, 0.2, 4], [0, 0, 1.2, 1.45, 1.55, 0.2, 3.6], [1.8, 0, 1.2, 1.2, 0.7, 0.2, 3], [2.8, 0, 1.2, 0.8, 0.15, 0.1, 2.6]], { a: M.white, b: M.canopy, d: (_x, y) => (Math.abs(y - 2.1) - 0.35) * 4 }, { steps: 14, n: 22 }); s.slab(-1.3, 1.3, 2.75, 2.95, -3.2, 0.5, M.white, 0.08); s.turn(0, 2.9, -1.4, [[0.05, 0], [0.03, 1.8], [0, 1.8], [0, 0]], M.alloy, { n: 6, axis: 'y' });
  return s.build({ crease: 40 });
}
function lamp() { const s = new Shape(); s.turn(0, 0, 0, [[0.16, 0], [0.12, 0.4], [0.075, 0.5], [0.055, 5.7], [0, 5.7], [0, 0]], M.wallC, { n: 8, axis: 'y' }); s.slab(-0.06, 1.25, 5.62, 5.74, -0.05, 0.05, M.wallC, 0.03); s.slab(0.75, 1.55, 5.5, 5.7, -0.16, 0.16, M.wallC, 0.05); s.slab(0.8, 1.5, 5.44, 5.52, -0.13, 0.13, M.lamp, 0.02); return s.build({ crease: 40 }); }
function car() {
  const s = new Shape(); s.loft([[-1.85, 0, 0.5, 0.74, 0.22, 0.2, 4], [-1.6, 0, 0.52, 0.84, 0.3, 0.26, 4], [0, 0, 0.52, 0.88, 0.32, 0.28, 4], [1.5, 0, 0.5, 0.82, 0.22, 0.26, 4], [1.9, 0, 0.47, 0.68, 0.12, 0.2, 4]], M.graphite, { steps: 12, n: 18 }); s.loft([[-1.5, 0, 0.75, 0.66, 0.1, 0.1, 3], [-0.9, 0, 0.78, 0.7, 0.5, 0.1, 3], [0.1, 0, 0.78, 0.7, 0.52, 0.1, 3], [1.0, 0, 0.72, 0.64, 0.06, 0.1, 3]], M.canopy, { steps: 10, n: 14 });
  s.pair(() => { s.slab(0.38, 0.7, 0.44, 0.58, 1.76, 1.9, M.lamp, 0.03); s.slab(0.4, 0.74, 0.5, 0.62, -1.92, -1.78, M.red, 0.03); for (const z of [-1.15, 1.2]) s.turn(0.7, 0.28, z, [[0.28, 0], [0.28, 0.2], [0, 0.2], [0, 0]], M.scorch, { n: 10, axis: 'x' }); }); return s.build({ crease: 40, shade: (x, y) => 0.5 + 0.5 * Math.min(1, y / 0.5) });
}
export const PROPS = () => ({
  [KIND.conifer]: [conifer(8, 9, true), conifer(5, 5, false), conifer(2, 3, false)], [KIND.leafy]: [crown(M.leaf, 0, 3), crown(M.leaf, 1, 3), crown(M.leaf, 2, 3)], [KIND.park]: [crown(M.garden, 0, 9), crown(M.garden, 1, 9), crown(M.garden, 2, 9)],
  [KIND.bush]: [bush(0), bush(1)], [KIND.boulder]: [boulder(0), boulder(1)], [KIND.house]: [house()], [KIND.bridge]: [bridge()], [KIND.arch]: [arch()], [KIND.station]: [station()], [KIND.boat]: [boat()], [KIND.lamp]: [lamp()], [KIND.car]: [car()],
});
