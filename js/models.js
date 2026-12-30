// What can be hit: each craft as a small grid of filled cells, used for collisions, damage and weight.
// It is never drawn. hulls.js holds the smooth hull you see, in the same coordinates. Every nose points to +z.
import { M } from './palette.js';

export class Model {
  constructor(w, h, d, scale) {
    this.w = w; this.h = h; this.d = d; this.scale = scale;
    this.a = new Uint8Array(w * h * d);
    this.cx = (w - 1) / 2;
    this.guns = []; // muzzle points in cells from the centre: [x, z]
    this.jets = [];
  }
  i(x, y, z) { return x + this.w * (y + this.h * z); }
  get(x, y, z) { return x < 0 || y < 0 || z < 0 || x >= this.w || y >= this.h || z >= this.d ? 0 : this.a[this.i(x, y, z)]; }
  set(x, y, z, m) { if (x >= 0 && y >= 0 && z >= 0 && x < this.w && y < this.h && z < this.d) this.a[this.i(x, y, z)] = m; }
  // dx is the distance from the centre line; both sides are written
  sym(dx, y, z, m) { this.set(Math.round(this.cx + dx), y, z, m); this.set(Math.round(this.cx - dx), y, z, m); }
  box(dx0, dx1, y0, y1, z0, z1, m) {
    for (let z = z0; z <= z1; z++) for (let y = y0; y <= y1; y++) for (let x = dx0; x <= dx1; x++) this.sym(x, y, z, m);
  }
  // body of revolution-ish: profile gives [half width, bottom, top] along z
  body(z0, z1, prof, skin) {
    for (let z = z0; z <= z1; z++) {
      const [hw, lo, hi] = prof((z - z0) / (z1 - z0));
      const mid = (lo + hi) / 2, hh = Math.max(0.6, (hi - lo) / 2);
      for (let y = Math.floor(lo); y <= Math.ceil(hi); y++) for (let x = 0; x <= hw + 0.5; x++) {
        const e = Math.pow(x / (hw + 0.45), 2.6) + Math.pow(Math.abs(y - mid) / (hh + 0.35), 2.6);
        if (e <= 1) this.sym(x, y, z, skin(x, y, z, e));
      }
    }
  }
  // flat wing between two chords
  wing(x0, x1, le0, le1, te0, te1, y, th, skin) {
    for (let x = x0; x <= x1; x++) {
      const t = (x - x0) / Math.max(1, x1 - x0);
      const a = Math.round(te0 + (te1 - te0) * t), b = Math.round(le0 + (le1 - le0) * t);
      for (let z = a; z <= b; z++) for (let k = 0; k < th; k++) this.sym(x, y(t) + k | 0, z, skin(x, z, z - a, b - z));
    }
  }
  gun(dx, z) { this.guns.push([dx, z - this.d / 2]); if (dx) this.guns.push([-dx, z - this.d / 2]); }
  jet(dx, z, s = 1) { this.jets.push([dx, z - this.d / 2, s]); if (dx) this.jets.push([-dx, z - this.d / 2, s]); }
}
const mix = (a, b, t) => a + (b - a) * t;
const curve = (pts) => (t) => { // smooth profile through [t, ...values] stops
  for (let i = 1; i < pts.length; i++) if (t <= pts[i][0]) {
    const k = (t - pts[i - 1][0]) / (pts[i][0] - pts[i - 1][0]), s = k * k * (3 - 2 * k);
    return pts[i].slice(1).map((v, j) => mix(pts[i - 1][j + 1], v, s));
  }
  return pts[pts.length - 1].slice(1);
};

function player() { // the finest grid, because you look at the damage the whole time
  const m = new Model(53, 16, 57, 0.085);
  for (let dx = 4; dx <= 25; dx++) { // one swept wing, thinning to the tip
    const t = (dx - 4) / 21, le = Math.round(37 - 22 * t ** 0.85), te = Math.round(8 + 5 * t), th = Math.max(1, Math.round(3.4 - 2.8 * t)), y0 = Math.round(6 - t * 1.6);
    for (let z = te; z <= le; z++) for (let k = 0; k < Math.min(th, 1 + le - z, 1 + z - te); k++) m.sym(dx, y0 + k, z, z - te < 3 && dx > 7 && dx < 22 ? M.graphite : M.hull);
  }
  m.body(3, 56, curve([[0, 4.4, 4, 10], [0.2, 5.4, 3, 11], [0.5, 4.6, 3, 11], [0.76, 2.8, 4, 9], [0.93, 1.1, 5, 8], [1, 0.2, 6, 7]]), (x, y) => (y < 5 ? M.graphite : M.hull));
  for (let y = 8; y <= 15; y++) { const k = y - 8; for (let z = 5 + k; z <= 17 - (k * 0.55 | 0); z++) m.sym(8 + Math.round(k * 0.45), y, z, M.hull); } // canted fins
  for (let z = 1; z < 18; z++) for (let y = 3; y < 12; y++) for (let dx = 1; dx < 10; dx++) { const d = Math.hypot(dx - 5.4, y - 7); if (d < 3.7) m.sym(dx, y, z, d > 2.5 || z > 3 ? (z > 6 && y > 6 ? M.hull : M.graphite) : z === 3 ? M.thrust : 0); }
  for (let z = 27; z < 44; z++) for (let y = 9; y < 15; y++) for (let dx = 0; dx < 4; dx++) if (Math.hypot(dx / 2.9, (y - 9.6) / 3.6, (z - 35) / 8.2) < 1) m.sym(dx, y, z, M.canopy);
  m.jet(5.4, 2, 1.5);
  return m;
}
function dart() {
  const m = new Model(17, 6, 19, 0.52);
  m.wing(1, 8, 13, 3, 3, 0, () => 2, 1, () => M.lacquer);
  m.body(1, 18, curve([[0, 1.5, 1, 4], [0.5, 1.6, 1, 4], [1, 0.3, 2, 2]]), (x, y, z) => (y < 2 ? M.carbon : M.lacquer));
  m.box(0, 0, 4, 4, 8, 11, M.eye);
  m.box(1, 1, 2, 2, 0, 1, M.carbon); m.box(0, 0, 2, 3, 0, 0, M.burner);
  m.box(4, 4, 3, 4, 1, 4, M.lacquer);
  m.gun(0, 19); m.jet(0, 0, 0.7);
  return m;
}
function lancer() {
  const m = new Model(27, 8, 25, 0.52);
  m.wing(3, 13, 10, 20, 4, 14, () => 3, 1, () => M.lacquer);
  m.wing(2, 7, 6, 2, 1, 0, () => 4, 1, () => M.lacquer);
  m.body(2, 24, curve([[0, 2.2, 1, 5], [0.4, 2.8, 1, 6], [0.75, 1.6, 1, 5], [1, 0.5, 2, 3]]), (x, y, z) => (y < 2 ? M.carbon : M.lacquer));
  m.box(0, 0, 5, 6, 14, 18, M.eye); m.box(1, 1, 5, 5, 12, 18, M.carbon);
  m.box(3, 4, 2, 4, 0, 7, M.carbon); m.box(3, 4, 3, 3, 0, 0, M.burner);
  m.box(12, 12, 2, 2, 12, 23, M.alloy);
  m.gun(12, 24); m.jet(3.5, 0, 0.9);
  return m;
}
function gunship() {
  const m = new Model(31, 11, 29, 0.72);
  m.body(1, 27, curve([[0, 3, 2, 7], [0.35, 4.6, 1, 8], [0.7, 4, 1, 7], [1, 1.6, 2, 5]]), (x, y, z) => (y < 3 ? M.carbon : M.lacquer));
  m.box(5, 10, 4, 5, 10, 17, M.lacquer); m.box(5, 10, 6, 6, 12, 15, M.lacquer);
  for (let z = 5; z <= 23; z++) for (let x = 8; x <= 15; x++) { // lift fans
    const d = Math.hypot(x - 11.5, z - 14);
    if (d < 4.3) for (let y = 3; y < 7; y++) m.sym(x, y, z, d > 3.2 ? M.lacquer : y === 4 ? M.carbon : 0);
    if (d <= 3.2) for (let y = 5; y < 7; y++) m.sym(x, y, z, 0);
  }
  m.box(0, 2, 8, 8, 8, 16, M.lacquer); m.box(0, 1, 9, 9, 10, 13, M.carbon);
  m.box(0, 2, 5, 6, 23, 25, M.eye);
  m.box(3, 3, 2, 3, 18, 28, M.alloy); m.box(5, 5, 7, 8, 1, 6, M.lacquer);
  m.box(1, 2, 4, 5, 0, 1, M.burner);
  m.gun(3, 29); m.gun(11.5, 19); m.jet(1.5, 0, 1);
  return m;
}
function bomber() {
  const m = new Model(32, 10, 27, 1.05);
  m.wing(3, 15, 21, 10, 5, 2, () => 3, 2, () => M.lacquer);
  m.body(1, 26, curve([[0, 2, 2, 5], [0.3, 4, 1, 7], [0.65, 4, 1, 7], [1, 1.2, 2, 4]]), (x, y, z) => (y < 2 ? M.carbon : M.lacquer));
  m.box(0, 1, 7, 7, 17, 21, M.eye); m.box(0, 2, 7, 7, 6, 14, M.carbon); m.box(0, 0, 8, 8, 7, 13, M.eye);
  for (const x of [7, 11]) { m.box(x, x + 1, 2, 5, 2, 9, M.carbon); m.box(x, x + 1, 3, 4, 1, 1, M.burner); }
  m.box(15, 15, 4, 7, 2, 7, M.lacquer);
  m.gun(0, 27); m.gun(9, 18); m.jet(7.5, 1, 1); m.jet(11.5, 1, 1);
  return m;
}
function spinner() {
  const m = new Model(21, 7, 21, 0.8);
  for (let z = 0; z < 21; z++) for (let x = 0; x < 21; x++) {
    const dx = x - 10, dz = z - 10, d = Math.hypot(dx, dz);
    if (d > 6.4 && d < 9.8) for (let y = 1; y < 5; y++) if (!(y === 4 && d > 9) && !(y === 1 && d > 9)) m.set(x, y, z, y === 1 ? M.carbon : M.lacquer);
    if (d <= 6.4 && (Math.abs(dx) < 1 || Math.abs(dz) < 1)) { m.set(x, 2, z, M.carbon); m.set(x, 3, z, M.carbon); }
    if (d < 3.4) for (let y = 1; y < 6; y++) if (Math.hypot(d, (y - 3) * 1.2) < 3.3) m.set(x, y, z, d < 1.6 && y > 3 ? M.eye : M.carbon);
  }
  m.guns = [[0, 10], [0, -10], [10, 0], [-10, 0]];
  return m;
}

// ---- bosses: the core sits at the centre, under armour ----
function manta() {
  const m = new Model(63, 15, 45, 1.15);
  m.wing(5, 31, 40, 14, 12, 0, (t) => 5 - t * 2, 3, () => M.lacquer);
  m.wing(5, 20, 34, 16, 14, 7, () => 8, 1, () => M.lacquer);
  m.body(2, 43, curve([[0, 4, 3, 9], [0.35, 8, 1, 13], [0.7, 6.5, 2, 11], [1, 2, 4, 7]]), (x, y, z) => (y < 4 ? M.carbon : M.lacquer));
  for (let z = 17; z < 28; z++) for (let y = 2; y < 13; y++) for (let x = 0; x < 6; x++) if (Math.hypot(x, y - 7, z - 22) < 4.4) m.sym(x, y, z, M.core);
  m.box(0, 3, 12, 12, 30, 36, M.eye); m.box(0, 2, 13, 13, 12, 16, M.carbon);
  for (const x of [13, 21]) { m.box(x - 1, x + 1, 2, 4, 14, x === 13 ? 38 : 32, M.carbon); m.box(x, x, 3, 3, x === 13 ? 39 : 33, x === 13 ? 42 : 36, M.alloy); }
  for (const x of [8, 12, 16]) { m.box(x, x + 2, 4, 7, 7, 16, M.carbon); m.box(x, x + 2, 5, 6, 6, 6, M.burner); }
  m.box(31, 31, 2, 7, 0, 9, M.lacquer);
  m.gun(13, 43); m.gun(21, 37); m.gun(30, 14); m.gun(0, 44); m.jet(9, 6, 1.6); m.jet(13, 6, 1.6); m.jet(17, 6, 1.6);
  return m;
}
function carrier() {
  const m = new Model(47, 16, 63, 1.15);
  m.body(2, 60, curve([[0, 9, 3, 10], [0.15, 11, 1, 11], [0.6, 10, 1, 11], [0.85, 7, 2, 9], [1, 2, 4, 7]]), (x, y, z) => (y < 3 ? M.carbon : M.lacquer));
  for (let z = 6; z < 48; z++) for (let x = 0; x < 4; x++) { m.sym(x, 11, z, M.carbon); m.sym(x, 12, z, 0); }
  for (let z = 26; z < 37; z++) for (let y = 1; y < 12; y++) for (let x = 0; x < 6; x++) if (Math.hypot(x, y - 6, z - 31) < 4.4) m.sym(x, y, z, M.core);
  m.wing(11, 23, 44, 32, 12, 16, () => 4, 3, () => M.lacquer);
  for (const z of [18, 30, 42]) { m.box(13, 17, 7, 9, z - 3, z + 2, M.lacquer); m.box(14, 15, 8, 8, z + 3, z + 7, M.alloy); m.box(15, 15, 10, 10, z - 1, z, M.eye); }
  m.box(6, 9, 11, 14, 38, 44, M.carbon); m.box(6, 9, 13, 13, 44, 44, M.eye);
  for (const x of [1, 6, 10]) { m.box(x, x + 2, 4, 8, 0, 4, M.carbon); m.box(x, x + 2, 5, 7, 0, 0, M.burner); }
  m.gun(15, 26); m.gun(15, 38); m.gun(15, 50); m.gun(0, 61); m.jet(2, 0, 1.8); m.jet(7, 0, 1.8); m.jet(11, 0, 1.8);
  return m;
}
function ring() {
  const m = new Model(61, 13, 61, 1.15);
  for (let z = 0; z < 61; z++) for (let x = 0; x < 61; x++) {
    const dx = x - 30, dz = z - 30, d = Math.hypot(dx, dz);
    const k = Math.hypot((d - 25) / 4.8, 0);
    if (k < 1) { const hh = Math.sqrt(1 - k * k) * 4.4; for (let y = 0; y < 13; y++) if (Math.abs(y - 6) <= hh) m.set(x, y, z, y < 4 ? M.carbon : M.lacquer); }
    const sp = Math.min(Math.abs(dx), Math.abs(dz)), sd = Math.min(Math.abs(dx - dz), Math.abs(dx + dz)) / 1.414;
    if (d < 22 && d > 7) { if (sp < 2) for (let y = 4; y < 9; y++) m.set(x, y, z, M.carbon); else if (sd < 1) for (let y = 5; y < 8; y++) m.set(x, y, z, M.carbon); }
    if (d < 9.5) for (let y = 0; y < 13; y++) { const q = Math.hypot(d, (y - 6) * 1.35); if (q < 9) m.set(x, y, z, q < 5.4 ? M.core : y < 4 ? M.carbon : M.lacquer); if (y > 9 && d < 2.6) m.set(x, y, z, M.eye); }
  }
  for (let i = 0; i < 12; i++) { const a = i * Math.PI / 6; const x = Math.round(30 + Math.cos(a) * 25), z = Math.round(30 + Math.sin(a) * 25); for (let k = -1; k < 2; k++) for (let j = -1; j < 2; j++) { m.set(x + k, 10, z + j, M.carbon); m.set(x + k, 11, z + j, k || j ? M.carbon : M.eye); } m.guns.push([Math.cos(a) * 28, Math.sin(a) * 28]); }
  return m;
}
function pickup(col) {
  const m = new Model(5, 5, 5, 0.62); m.a.fill(col); return m;
}
export const MODELS = {
  player: player(), dart: dart(), lancer: lancer(), gunship: gunship(), bomber: bomber(), spinner: spinner(),
  manta: manta(), carrier: carrier(), ring: ring(),
  pkFan: pickup(M.pkFan), pkLance: pickup(M.pkLance), pkSeek: pickup(M.pkSeek), pkHull: pickup(M.pkHull),
};
