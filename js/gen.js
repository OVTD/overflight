// Terrain generator. Pure functions of position, so workers and the page can both run it.
import { M } from './palette.js';

export const H = 96, WL = 10;          // world height and water level, in voxels
export const N = 32;                   // a chunk is 32 cells across
export const FH = H / 4;               // the distant copy uses 4-voxel cells

// ---------- noise ----------
function hsh(x, z, s) {
  let n = (x * 374761393 + z * 668265263 + s * 1274126177) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  n = Math.imul(n ^ (n >>> 15), 0x85ebca6b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
const GX = [], GZ = [];
for (let i = 0; i < 16; i++) { GX.push(Math.cos(i * Math.PI / 8 + 0.2)); GZ.push(Math.sin(i * Math.PI / 8 + 0.2)); }
function gn(x, z, c, s) { // gradient noise with cell size c
  const px = x / c, pz = z / c;
  const ix = Math.floor(px), iz = Math.floor(pz);
  const fx = px - ix, fz = pz - iz;
  const a = ix, b = ix + 1;
  const g = (cx, cz, dx, dz) => { const k = (hsh(cx, cz, s) * 16) | 0; return GX[k] * dx + GZ[k] * dz; };
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), v = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const n0 = g(a, iz, fx, fz), n1 = g(b, iz, fx - 1, fz);
  const n2 = g(a, iz + 1, fx, fz - 1), n3 = g(b, iz + 1, fx - 1, fz - 1);
  const k0 = n0 + (n1 - n0) * u, k1 = n2 + (n3 - n2) * u;
  return (k0 + (k1 - k0) * v) * 1.5;
}
function fbm(x, z, c, o, s) {
  let a = 1, r = 0, t = 0;
  for (let i = 0; i < o; i++) { r += a * gn(x, z, c, s + i * 17); t += a; a *= 0.5; c /= 2; }
  return r / t;
}
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const sm = (a, b, v) => { v = clamp((v - a) / (b - a), 0, 1); return v * v * (3 - 2 * v); };
const mod = (a, n) => ((a % n) + n) % n;
const wrap = (d) => mod(d + 256, 512) - 256; // valleys and gorges repeat every 512

function memo(fn) { // neighbouring columns ask for the same heights again and again
  const X = new Int32Array(65536).fill(1 << 30), Z = new Int32Array(65536), V = new Float64Array(65536);
  return (x, z) => { const i = (x & 255) + ((z & 255) << 8); if (X[i] !== x || Z[i] !== z) { V[i] = fn(x, z); X[i] = x; Z[i] = z; } return V[i]; };
}

// ---------- column writer ----------
let buf = null, off = 0, step = 1, far = false; // far: building the coarse distant copy
const put = (y, m) => { if (y >= 0 && y < H) buf[off + step * y] = m; };
const putA = (y, m) => { if (y >= 0 && y < H) { const i = off + step * y; if (!buf[i]) buf[i] = m; } };
const fill = (y0, y1, m) => { for (let y = Math.floor(y0); y < y1; y++) put(y, m); };

// ---------- scattered plants ----------
// One candidate plant per 4x4 cell, cached by row.
class Scatter {
  constructor(cell, reach, make) { this.c = cell; this.r = reach; this.make = make; this.m = new Map(); }
  cell(cx, cz) {
    const k = cx * 4194304 + cz; let t = this.m.get(k);
    if (t === undefined) {
      if (this.m.size > 30000) this.m.clear();
      t = this.make(Math.floor(cx * this.c + hsh(cx, cz, 901) * this.c), Math.floor(cz * this.c + hsh(cx, cz, 902) * this.c), cx, cz) || null; this.m.set(k, t);
    }
    return t;
  }
  each(x, z, fn) {
    const c = this.c, r = this.r;
    for (let cz = Math.floor((z - r) / c); cz <= Math.floor((z + r) / c); cz++)
      for (let cx = Math.floor((x - r) / c); cx <= Math.floor((x + r) / c); cx++) { const t = this.cell(cx, cz); if (t) fn(t, x - t.x, z - t.z); }
  }
}
function plant(t, dx, dz) {
  const d = Math.sqrt(dx * dx + dz * dz);
  if (t.k === 0) { // conifer: a clean tiered cone
    if (d > t.r + 0.4) return;
    for (let y = 1; y <= t.h; y++) if (d <= (1 - (y - 1) / t.h) * t.r * (0.74 + 0.13 * ((t.h - y) % 3)) + 0.25) putA(t.y + y, t.m);
  } else if (t.k === 1) { // round crown
    const cy = t.h - t.r;
    if (d < 0.6) for (let y = 0; y < cy; y++) putA(t.y + y, M.wood);
    if (d <= t.r + 0.3) for (let y = Math.floor(cy - t.r); y <= t.h + 1; y++) { const e = (y - cy) / t.r; if (d * d / (t.r * t.r) + e * e <= 1.05) putA(t.y + y, t.m); }
  } else if (d <= t.r) for (let y = 0; y <= t.r * 0.8 - d * 0.5; y++) putA(t.y + y, t.m); // bush or boulder
}

// ================= CITY =================
// Dark towers, lit by the floor or by the column. One warm light, and a red line on a few roofs.
const GROUND = 12;
function tower(x, z, b) {
  if (x < b.x0 || x > b.x1 || z < b.z0 || z > b.z1) return;
  const e = Math.min(x - b.x0, b.x1 - x, z - b.z0, b.z1 - z);
  let top = b.h, ins = 0; if (b.step) { if (e < 3) top = Math.floor(b.h * b.step); else ins = 3; }
  const X0 = b.x0 + ins, X1 = b.x1 - ins, Z0 = b.z0 + ins, Z1 = b.z1 - ins, ee = e - ins, face = far ? ee < 3 : ee === 0;
  const dz = Math.min(z - Z0, Z1 - z), onZ = far ? dz < 3 : dz === 0, u = onZ ? x - X0 : z - Z0, len = onZ ? X1 - X0 : Z1 - Z0, side = onZ ? (z - Z0 < Z1 - z ? 0 : 1) : (x - X0 < X1 - x ? 2 : 3);
  const end = !far && (u < 1 || u > len - 1), full = top === b.h, on = far ? M.farWindow : M.window;
  for (let y = 0; y < top; y++) {
    let m = b.wall;
    if (face && !end && y > 3) {
      const f = y & 3, c = u >> 2, r = y >> 2;
      if (b.crown && full && y >= top - 6 && y < top - 1) m = on;
      else if (b.style === 0) { if (far || f === 1 || f === 2) m = hsh(r + side * 64, c >> 1, b.s) < b.lit ? on : far ? b.wall : M.glass; } // ribbons
      else if (b.style === 1) { // columns, each lit for one long run
        const k = hsh(c + side * 64, 5, b.s), lo = hsh(c + side * 64, 6, b.s) * top * 0.6, hi = lo + top * (0.2 + 0.5 * hsh(c + side * 64, 7, b.s));
        if (far || (((u & 3) === 1 || (u & 3) === 2) && f)) m = k < b.lit * 1.3 && y > lo && y < hi ? on : far ? b.wall : M.glass;
      } else if (Math.abs(u - len / 2) < (far ? 2 : 1.1)) m = far ? M.farSlit : M.slit; // one tall line of light
    }
    put(GROUND + y, m);
  }
  const ry = GROUND + top; if (!full) return;
  if (b.red && face) put(ry, far ? M.farRed : M.red);
  const rx = Math.abs(x - (X0 + X1) / 2), rz = Math.abs(z - (Z0 + Z1) / 2);
  if (rx < (X1 - X0) * 0.22 && rz < (Z1 - Z0) * 0.22) fill(ry, ry + 2, b.wall);
  if (b.mast && !far && rx < 1 && rz < 1) { fill(ry, ry + 8, M.wallC); put(ry + 8, M.beacon); }
}
const lotCache = new Map();
function lots(cx, cz) {
  const key = cx + ',' + cz; let L = lotCache.get(key); if (L) return L; if (lotCache.size > 6000) lotCache.clear();
  const r = (k) => hsh(cx, cz, 300 + k), dt = clamp(0.55 + fbm(cx * 32, cz * 40, 256, 2, 95) * 2.4 + (r(20) - 0.5) * 0.4, 0.14, 1.25); // downtown rises in clusters
  const mk = (x0, x1, z0, z1, h, k) => {
    const s = mod(1000 + cx * 31 + cz * 97 + k * 7, 1000003), q = (i) => hsh(s, i, 77); h = Math.floor(Math.min(80, 7 + h * dt));
    return { x0, x1, z0, z1, h, s, style: q(1) < 0.46 ? 0 : q(1) < 0.84 ? 1 : 2, step: h > 24 && x1 - x0 > 12 && q(2) < 0.6 ? 0.35 + q(3) * 0.4 : 0, wall: [M.wallA, M.wallB, M.wallC][Math.floor(q(4) * 3)], lit: 0.2 + q(5) * 0.35, crown: h > 34 && q(6) < 0.3, red: q(7) < 0.05, mast: h > 56 };
  };
  const t = r(0); L = [];
  if (t < 0.4) L.push(mk(2, 20, 3, 27, 40 + r(1) * 42, 1));
  else if (t < 0.7) { const mz = 11 + Math.floor(r(1) * 8); L.push(mk(0, 22, 0, mz, 12 + r(2) * 36, 1), mk(1, 21, mz + 4, 30, 16 + r(3) * 50, 2)); }
  else if (t < 0.88) { const mx = 9 + Math.floor(r(1) * 5), mz = 12 + Math.floor(r(2) * 7); L.push(mk(0, mx - 1, 0, mz - 1, 8 + r(3) * 34, 1), mk(mx + 2, 22, 0, mz - 1, 8 + r(4) * 44, 2), mk(0, mx - 1, mz + 2, 30, 8 + r(5) * 44, 3), mk(mx + 2, 22, mz + 2, 30, 8 + r(6) * 34, 4)); }
  else L.park = true;
  lotCache.set(key, L); return L;
}
const city = {
  col(x, z) {
    const cz = Math.floor(z / 40), lz = z - cz * 40, cx = x >> 5, lx = x & 31, cm = cx & 7, road = lx < 9, cross = lz < 9;
    fill(0, GROUND, M.wallB);
    if (cm === 1 && lx < 10) { // canal
      if (lx > 0 && lx < 9) { for (let y = 4; y < GROUND; y++) put(y, 0); put(3, M.seabed); if (cross && lz > 1 && lz < 7) { put(GROUND - 1, M.asphalt); put(GROUND - 2, M.wallC); } }
      else { put(GROUND - 1, M.pavement); put(GROUND, M.wallC); if (mod(z, 20) === 4 && !far) put(GROUND + 1, M.lamp); }
      return;
    }
    if (road || cross) {
      const high = cm === 7 && road; put(GROUND - 1, far ? M.farStreet : M.asphalt); if (far && !high) return;
      if (road && !cross) {
        if (lx === 4 && mod(z, 8) < 3) put(GROUND - 1, M.lane); if (lx === 0 || lx === 8) put(GROUND - 1, M.pavement);
        if (!high && lz % 14 === 3) { if (lx === 0 || lx === 8) fill(GROUND, GROUND + 6, M.wallC); if (lx === 1 || lx === 7) put(GROUND + 5, M.lamp); }
      } else if (cross && !road && (lz === 0 || lz === 8)) put(GROUND - 1, M.pavement);
      if (high) { // raised expressway
        const y = GROUND + 13; fill(y - 1, y, M.wallC); put(y, lx === 0 || lx === 8 ? M.wallC : lx === 4 && mod(z, 8) < 3 ? M.lane : far ? M.farStreet : M.asphalt); if (lx === 0 || lx === 8) put(y + 1, mod(z, 14) === 5 && !far ? M.lamp : M.wallC);
        if (mod(z, 20) < 3 && lx > 2 && lx < 6) fill(GROUND, y - 1, M.wallC);
      }
      return;
    }
    put(GROUND - 1, M.pavement); const L = lots(cx, cz), bx = lx - 9, bz = lz - 9; if (!L.park) { for (const b of L) tower(bx, bz, b); return; }
    put(GROUND - 1, M.garden); const d = Math.hypot(bx - 11, bz - 15); // square with a round pool and a column of light
    if (d < 7.5) { put(GROUND - 1, M.wallC); if (d < 6.5) for (let y = GROUND - 3; y < GROUND; y++) put(y, 0); } if (d < 1.2) fill(GROUND - 3, GROUND + 22, far ? M.farSlit : M.slit);
    const td = Math.hypot(bx % 8 - 6, bz % 10 - 8); if (d > 9 && td < 2.4) for (let y = 1; y < 6; y++) if (td < 2.5 - Math.abs(y - 3) * 0.6) put(GROUND + y - 1, M.garden);
  },
};

// ================= VALLEY =================
const riverX = (z) => 26 * Math.sin(z * 0.021) + 13 * Math.sin(z * 0.0477 + 1.3);
const valleyH = memo((x, z) => {
  const d = Math.abs(wrap(x - riverX(z))), n = fbm(x, z, 64, 3, 41), n2 = fbm(x, z, 32, 2, 43), w = 7 + 2 * gn(x, z, 64, 47);
  if (d < w) return 6.5; // flat bed, so the water reads as one clean colour
  let h = 11 + (d - w) * 0.07 + n2 * 1.2;
  const m = fbm(x, z, 256, 3, 49), r = 1 - Math.abs(fbm(x, z, 128, 3, 53)) * 2.4; // ridges climb away from the river
  h += sm(26, 190, d + n * 60 + m * 40) * (27 + m * 44 + r * 17) + sm(10, 46, d) * n * 8;
  if (h > 46) h += sm(46, 62, h) * n2 * 6;
  return clamp(h, 10.2, 82);
});
const forest = new Scatter(4, 3, (x, z, cx, cz) => {
  const d = Math.abs(wrap(x - riverX(z))), H0 = valleyH(x, z), g = fbm(x, z, 64, 2, 61); // whole woods and whole clearings
  if (d < 12 || H0 <= WL + 1 || H0 > 58 || hsh(cx, cz, 63) > clamp((g + 0.04) * 4, 0.012, 0.7) * (1 - sm(46, 60, H0)) || inFarm(x, z)) return null;
  const s = (hsh(cx, cz, 64) * 1000) | 0, y = Math.floor(H0) - 1;
  if (hsh(cx, cz, 65) < 0.07 - (H0 - 14) * 0.002) return { k: 1, x, z, y, h: 6 + (s % 3), r: 2.2 + (s % 10) / 12, m: M.leaf, s };
  return { k: 0, x, z, y, h: 8 + (s % 6), r: 2.1 + (s % 10) / 13, m: M.pine, s };
});
function farm(x, z) { // at most one farm per 128 x 96 patch
  const rx = wrap(x - riverX(z)), cx = Math.floor((x - riverX(z)) / 256 + 0.5) * 2 + (rx > 0 ? 1 : 0), cz = Math.floor(z / 96);
  if (Math.abs(rx) > 70 || hsh(cx, cz, 71) < 0.4) return null;
  const fz = cz * 96 + 30 + Math.floor(hsh(cx, cz, 72) * 36), fx = Math.round(riverX(fz) + (cx & 1 ? 27 : -27));
  return { x: fx, z: fz, dx: wrap(x - fx), dz: z - fz };
}
function inFarm(x, z) { const f = farm(x, z); return f && Math.abs(f.dx) < 14 && Math.abs(f.dz) < 21; }
const valley = {
  col(x, z) {
    const f = farm(x, z), H0 = valleyH(x, z); let h = Math.floor(H0);
    if (f && Math.abs(f.dx) < 14 && Math.abs(f.dz) < 21 && h > WL) { // one white house beside one pale field
      h = Math.max(12, Math.floor(valleyH(f.x, f.z))); const { dx, dz } = f; fill(0, h - 1, M.soil); put(h - 1, dz > -2 && dz < 19 && Math.abs(dx) < 12 ? M.wheat : M.grass);
      const ax = Math.abs(dx + 1), az = Math.abs(dz + 11); if (ax <= 5 && az <= 6) { const edge = ax === 5 || az === 6; for (let y = 0; y < 4; y++) put(h + y, edge && y === 2 && mod(dx + dz, 4) === 1 ? M.window : M.plaster); }
      if (ax <= 6 && az <= 7) { const ry = h + 4 + (6 - ax); for (let y = h + 4; y < ry; y++) put(y, y === ry - 1 ? M.slate : M.plaster); if (ax === 6) put(h + 4, M.slate); } return;
    }
    fill(0, h - 1, h > WL ? M.soil : M.bed); const q = far ? 2 : 1, s = (Math.abs(valleyH(x + q, z) - valleyH(x - q, z)) + Math.abs(valleyH(x, z + q) - valleyH(x, z - q))) / q;
    put(h - 1, h <= WL ? M.bed : h <= WL + 1 && s < 3 ? M.gravel : h > 74 + 8 * gn(x, z, 32, 59) && s < 4.4 ? M.snow : s > 3.6 || h > 66 ? M.stone : gn(x, z, 64, 51) > 0.05 ? M.meadow : M.grass); if (s > 3.6) fill(Math.max(1, h - 5), h - 1, M.stone);
    const bz = mod(z, 220), d = wrap(x - riverX(z - bz + 110)); // stone bridge
    if (bz > 106 && bz < 113 && Math.abs(d) < 20) { const y = 15 + Math.round(1.6 * Math.cos(d * 0.08)), arch = 9 + Math.sqrt(Math.max(0, 1 - ((Math.abs(d) % 9 - 4.5) / 3.9) ** 2)) * 4; fill(Math.max(h, Math.floor(arch)), y + 1, M.gravel); return; }
    forest.each(x, z, plant);
  },
};

// ================= LAKE =================
const lakeH = memo((x, z) => {
  const n = fbm(x + 40, z, 64, 3, 141), r = 1 - Math.abs(fbm(x, z + 90, 128, 3, 143)) * 2.2, big = fbm(x, z + 40, 256, 2, 145);
  let h = 4.4 + n * 11 + sm(0.62, 1, r) * 4 + sm(0.12, 0.5, big) * 9;
  if (h > 10) h = 10 + (h - 10) * 0.8 + sm(12, 24, h) * (22 + 40 * sm(0.1, 0.5, big));
  return clamp(h, 1.2, 66);
});
const isles = new Scatter(4, 3, (x, z, cx, cz) => {
  const h = Math.floor(lakeH(x, z)), s = (hsh(cx, cz, 164) * 1000) | 0, q = hsh(cx, cz, 163);
  if (h < WL + 3) return h >= WL - 1 && q < 0.02 ? { k: 3, x, z, y: h, r: 1.4 + (s % 10) / 6, m: M.stone, s } : null;
  return q > clamp((fbm(x, z, 64, 2, 161) + 0.12) * 3, 0.02, 0.62) ? null : { k: 0, x, z, y: h - 1, h: 9 + (s % 6), r: 2.1 + (s % 10) / 13, m: M.pine, s };
});
const lake = {
  col(x, z) {
    const h = Math.floor(lakeH(x, z)); let top = M.bedDeep;
    if (h > WL + 1) { const s = Math.abs(lakeH(x + 1, z) - lakeH(x - 1, z)) + Math.abs(lakeH(x, z + 1) - lakeH(x, z - 1)); top = s > 4.4 ? M.stone : h > WL + 2 ? M.grass : M.sand; } else if (h > WL) top = M.sand; else if (h > WL - 3) top = M.sandWet; else if (h > WL - 6) top = M.bed;
    fill(0, h - 1, h > WL + 2 ? M.stone : top); put(Math.max(0, h - 1), top); isles.each(x, z, plant);
    const cx = x >> 7, cz = Math.floor(z / 128); if (hsh(cx, cz, 171) < 0.6 && h < WL - 1) { // a white boat here and there
      const dx = Math.abs(x - (cx << 7) - 32 - Math.floor(hsh(cx, cz, 172) * 64)), dz = z - cz * 128 - 32 - Math.floor(hsh(cx, cz, 173) * 64), hw = dz < 7 ? 2 : 2 - Math.floor((dz - 6) / 2);
      if (dz >= 0 && dz < 12 && dx <= hw) { put(WL - 1, M.white); put(WL, M.white); if (dx < 2 && dz > 3 && dz < 8) fill(WL + 1, WL + 3, dz > 6 ? M.glass : M.white); }
    }
  },
};

// ================= CANYON =================
const gorgeX = (z) => 22 * Math.sin(z * 0.017 + 2) + 16 * Math.sin(z * 0.041);
const canyonH = (x, z) => {
  const d = Math.abs(wrap(x - gorgeX(z))), n = fbm(x, z, 64, 3, 241), n2 = gn(x, z, 32, 243), r = Math.min(d + n * 36, 15 + Math.abs(fbm(x + 9, z, 128, 2, 261)) * 420) + n2 * 5; // side canyons branch off the gorge
  let h = d < 7 + n2 * 2 ? 6.5 : 11.6 + n2 * 0.6;
  for (const [a, up] of [[25, 20], [46, 22], [96, 18]]) h += sm(a, a + 4, r) * up + sm(a + 3, a + 22, r) * 1.6; // three tall cliffs, wide ledges
  const b = fbm(x + 77, z, 64, 2, 247); if (b > 0.36 && r < 30 && d > 11) h = Math.max(h, 12 + sm(0.36, 0.40, b) * 30 + n2);
  const t = fbm(x + 300, z, 64, 2, 249); if (t > 0.34 && r > 60) h += sm(0.34, 0.39, t) * 14; // towers on the plateau
  return clamp(h, 6, 86);
};
const desert = new Scatter(8, 3, (x, z, cx, cz) => { const h = Math.floor(canyonH(x, z)), q = hsh(cx, cz, 263), s = (q * 9999) | 0; return h > WL + 1 && q < 0.05 ? { k: 3, x, z, y: h, r: 1 + (s % 10) / 7, m: q < 0.035 ? M.scrub : M.strataB, s } : null; });
const STRATA = [0, 0, 0, 0, 1, 1, 1, 1, 1, 3, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 3, 3, 2, 2, 2, 2].map((i) => [M.strataA, M.strataB, M.strataC, M.strataD][i]);
const canyon = {
  col(x, z) {
    const h = Math.floor(canyonH(x, z)), w = Math.round(gn(x, z, 128, 251) * 4 + 56), band = (y) => STRATA[(y + w) % STRATA.length]; for (let y = 0; y < h - 1; y++) put(y, band(y)); put(h - 1, h <= WL ? M.sandWet : h < 15 ? M.dune : M.strataC);
    const az = mod(z, 260); if (az > 124 && az < 136) { // natural arch over the river
      const t = Math.abs(wrap(x - gorgeX(z - az + 130))) / 30; if (t < 1) { const cy = 13 + Math.sqrt(1 - t * t) * 33, th = 4.5 + t * 10 - Math.abs(az - 130) * 0.5; for (let y = Math.floor(cy - th); y < cy + 1; y++) if (y >= h) put(y, band(y)); }
    }
    desert.each(x, z, plant);
  },
};

// ================= SEA ICE =================
function floe(x, z) { // cellular pattern: which plate, and how far to its edge
  const c = 40, cx = Math.floor(x / c), cz = Math.floor(z / c), wx = x + gn(x, z, 32, 341) * 7, wz = z + gn(x, z, 32, 343) * 7; let f1 = 1e9, f2 = 1e9, id = 0;
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const gx = cx + i, gz = cz + j, d = Math.hypot(wx - (gx + 0.15 + 0.7 * hsh(gx, gz, 345)) * c, wz - (gz + 0.15 + 0.7 * hsh(gx, gz, 346)) * c);
    if (d < f1) { f2 = f1; f1 = d; id = mod(gx * 7919 + gz * 104729, 2000003); } else if (d < f2) f2 = d;
  }
  return [id, f2 - f1];
}
const iceH = memo((x, z) => {
  const [id, e] = floe(x, z), kind = hsh(id, 1, 350), lead = 2 + 3 * hsh(id, 2, 350); if (e < lead || kind < 0.15) return 4;
  let h = WL + 1.6 + hsh(id, 3, 350) * 1.8 + Math.max(0, gn(x, z, 32, 355)) * 3;
  if (kind > 0.72) { const k = sm(lead, lead + 9, e + gn(x, z, 16, 349) * 4); h += k * (12 + 48 * hsh(id, 4, 350) ** 1.6) * (0.78 + 0.6 * fbm(x, z, 32, 2, 351)); } // berg
  return clamp(h, 3, 70);
});
const seaIce = {
  col(x, z) {
    const h = Math.floor(iceH(x, z)); if (h <= WL) { fill(0, h, M.seabed); return; }
    const low = Math.min(iceH(x + 1, z), iceH(x - 1, z), iceH(x, z + 1), iceH(x, z - 1)); fill(0, 5, M.seabed);
    for (let y = 5; y < h - 1; y++) put(y, y < WL ? M.iceDeep : y < WL + 1 ? M.iceBlue : M.ice); put(h - 1, h - low > 4 ? M.ice : M.snow);
    const cx = x >> 7, cz = Math.floor(z / 128), fx = cx * 128 + 40 + Math.floor(hsh(cx, cz, 361) * 48), fz = cz * 128 + 40 + Math.floor(hsh(cx, cz, 362) * 48), dx = x - fx, dz = z - fz; // research huts: one per 128 x 128
    if (Math.abs(dx) < 14 && Math.abs(dz) < 12) { const g = Math.floor(iceH(fx, fz)); if (g > WL && h < WL + 7) for (const [px, pz, w, d] of [[-7, -2, 3, 7], [6, 3, 4, 3]]) {
      const ax = Math.abs(dx - px), az = Math.abs(dz - pz); if (ax <= w && az <= d) { fill(h, g + 1, M.graphite); for (let y = 1; y < 5; y++) put(g + y, (ax === w || az === d) && y === 3 && mod(dx + dz, 4) === 0 ? M.window : M.module); } } }
  },
};

export const BIOMES = [city, valley, lake, canyon, seaIce];
export const TOPS = [H, 92, 76, H, 80]; // nothing in each place rises above this

// Build one chunk. lod 0: 32 x 96 x 32 voxels. lod 1: 32 x 24 x 32 cells of 4 voxels.
const col = new Uint8Array(H);
export function genChunk(biome, lod, cx, cz) {
  const B = BIOMES[biome], h = lod ? FH : H, levels = lod ? 4 : 6, out = [new Uint8Array(N * h * N)];
  if (!lod) {
    buf = out[0]; step = N; far = false;
    for (let z = 0; z < N; z++) for (let x = 0; x < N; x++) { off = x + N * h * z; B.col(cx * N + x, cz * N + z); }
  } else {
    buf = col; off = 0; step = 1; far = true; const o = out[0];
    for (let z = 0; z < N; z++) for (let x = 0; x < N; x++) {
      col.fill(0); B.col((cx * N + x) * 4 + 2, (cz * N + z) * 4 + 2);
      for (let y = 0; y < FH; y++) {
        let n = 0, m = 0; for (let k = 0; k < 4; k++) { const v = col[y * 4 + k]; if (v) { n++; m = v; } }
        if (n > 1 || (n && y < 3)) o[x + N * (y + FH * z)] = m;
      }
    }
  }
  // coarser copies say only "something is in here", which lets rays skip empty space
  for (let l = 1; l < levels; l++) {
    const s = out[l - 1], w = N >> l, hh = h >> l, sw = w * 2, sh = hh * 2, d = new Uint8Array(w * hh * w);
    for (let z = 0; z < w; z++) for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) {
      const a = 2 * x + sw * (2 * y + sh * 2 * z), b = a + sw, c = a + sw * sh, e = c + sw;
      if (s[a] | s[a + 1] | s[b] | s[b + 1] | s[c] | s[c + 1] | s[e] | s[e + 1]) d[x + w * (y + hh * z)] = 255;
    }
    out.push(d);
  }
  return out;
}
