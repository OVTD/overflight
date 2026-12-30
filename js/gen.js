// Terrain generator. Pure functions of position, so workers and the page can both run it.
// Each place is described once and built twice from the same functions: as smooth ground with things
// standing on it, which is what you see, and as a coarse grid of filled cells, which is what you can hit.
import { M } from './palette.js';

export const H = 96, WL = 10;          // world height and water level
export const N = 32;                   // a chunk is 32 cells across: 1 unit each nearby, 4 units far away
export const DROP = 0.45;              // the drawn ground sits this far below the height function, midway through a cell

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
const lerp = (a, b, t) => a + (b - a) * t;
const mod = (a, n) => ((a % n) + n) % n;
const wrap = (d) => mod(d + 256, 512) - 256; // valleys and gorges repeat every 512

function memo(fn) { // neighbouring columns ask for the same heights again and again
  const X = new Int32Array(65536).fill(1 << 30), Z = new Int32Array(65536), V = new Float64Array(65536);
  return (x, z) => { const i = (x & 255) + ((z & 255) << 8); if (X[i] !== x || Z[i] !== z) { V[i] = fn(x, z); X[i] = x; Z[i] = z; } return V[i]; };
}

// ---------- column writer ----------
let buf = null, off = 0, step = 1;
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
  const X0 = b.x0 + ins, X1 = b.x1 - ins, Z0 = b.z0 + ins, Z1 = b.z1 - ins, ry = GROUND + top; fill(GROUND, ry, b.wall); if (top !== b.h) return;
  const rx = Math.abs(x - (X0 + X1) / 2), rz = Math.abs(z - (Z0 + Z1) / 2); if (rx < (X1 - X0) * 0.22 && rz < (Z1 - Z0) * 0.22) fill(ry, ry + 2, b.wall); if (b.mast && rx < 1 && rz < 1) fill(ry, ry + 9, M.wallC);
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
      else { put(GROUND - 1, M.pavement); put(GROUND, M.wallC); if (mod(z, 20) === 4) put(GROUND + 1, M.lamp); }
      return;
    }
    if (road || cross) {
      const high = cm === 7 && road; put(GROUND - 1, M.asphalt);
      if (road && !cross) {
        if (lx === 4 && mod(z, 8) < 3) put(GROUND - 1, M.lane); if (lx === 0 || lx === 8) put(GROUND - 1, M.pavement);
        if (!high && lz % 14 === 3) { if (lx === 0 || lx === 8) fill(GROUND, GROUND + 6, M.wallC); if (lx === 1 || lx === 7) put(GROUND + 5, M.lamp); }
      } else if (cross && !road && (lz === 0 || lz === 8)) put(GROUND - 1, M.pavement);
      if (high) { // raised expressway
        const y = GROUND + 13; fill(y - 1, y, M.wallC); put(y, lx === 0 || lx === 8 ? M.wallC : lx === 4 && mod(z, 8) < 3 ? M.lane : M.asphalt); if (lx === 0 || lx === 8) put(y + 1, mod(z, 14) === 5 ? M.lamp : M.wallC);
        if (mod(z, 20) < 3 && lx > 2 && lx < 6) fill(GROUND, y - 1, M.wallC);
      }
      return;
    }
    put(GROUND - 1, M.pavement); const L = lots(cx, cz), bx = lx - 9, bz = lz - 9; if (!L.park) { for (const b of L) tower(bx, bz, b); return; }
    put(GROUND - 1, M.garden); const d = Math.hypot(bx - 11, bz - 15); // square with a round pool and a column of light
    if (d < 7.5) { put(GROUND - 1, M.wallC); if (d < 6.5) for (let y = GROUND - 3; y < GROUND; y++) put(y, 0); } if (d < 1.2) fill(GROUND - 3, GROUND + 22, M.slit);
    const td = Math.hypot(bx % 8 - 6, bz % 10 - 8); if (d > 9 && td < 2.4) for (let y = 1; y < 6; y++) if (td < 2.5 - Math.abs(y - 3) * 0.6) put(GROUND + y - 1, M.garden);
  },
};

// ================= VALLEY =================
const riverX = (z) => 26 * Math.sin(z * 0.021) + 13 * Math.sin(z * 0.0477 + 1.3);
const valleyH = memo((x, z) => {
  const d = Math.abs(wrap(x - riverX(z))), n = fbm(x, z, 64, 3, 41), n2 = fbm(x, z, 32, 2, 43), w = 7 + 2 * gn(x, z, 64, 47);
  if (d < w - 2.5) return 6.2 + n2; // flat bed, so the water reads as one clean colour
  let h = 11 + Math.max(0, d - w) * 0.07 + n2 * 1.2;
  const m = fbm(x, z, 256, 3, 49), r = 1 - Math.abs(fbm(x, z, 128, 3, 53)) * 2.4; // ridges climb away from the river
  h += sm(26, 190, d + n * 60 + m * 40) * (27 + m * 44 + r * 17) + sm(10, 46, d) * n * 8;
  if (h > 46) h += sm(46, 62, h) * n2 * 6;
  if (h > 30) h += sm(30, 60, h) * (1 - Math.abs(fbm(x, z, 24, 2, 57)) * 3) * 2.6; // crags up high
  h = clamp(h, 10.2, 82); return d < w + 2 ? lerp(6.2 + n2, h, sm(w - 2.5, w + 2, d)) : h;
});
const forest = new Scatter(4, 3, (x, z, cx, cz) => {
  const d = Math.abs(wrap(x - riverX(z))), H0 = valleyH(x, z), g = fbm(x, z, 64, 2, 61); // whole woods and whole clearings
  if (d < 12 || H0 <= WL + 1 || H0 > 58 || hsh(cx, cz, 63) > clamp((g + 0.04) * 4, 0.012, 0.7) * (1 - sm(46, 60, H0)) || inFarm(x, z)) return null;
  const s = (hsh(cx, cz, 64) * 1000) | 0, y = Math.floor(H0) - 1;
  if (hsh(cx, cz, 65) < 0.07 - (H0 - 14) * 0.002) return { k: 1, x, z, y, h: 6 + (s % 3), r: 2.2 + (s % 10) / 12, m: M.leaf, s };
  return { k: 0, x, z, y, h: 8 + (s % 6), r: 2.1 + (s % 10) / 13, m: M.pine, s };
});
function farm(x, z) { // at most one farm per 128 x 96 patch
  const rx = wrap(x - riverX(z)), base = Math.round((x - riverX(z) - rx) / 512) * 512, cx = base / 128 + (rx > 0 ? 1 : 0), cz = Math.floor(z / 96);
  if (Math.abs(rx) > 70 || hsh(cx, cz, 71) < 0.4) return null;
  const fz = cz * 96 + 30 + Math.floor(hsh(cx, cz, 72) * 36), fx = base + Math.round(riverX(fz) + (cx & 1 ? 27 : -27));
  return { x: fx, z: fz, dx: x - fx, dz: z - fz };
}
const valleyG = (x, z) => { const f = farm(x, z), h = valleyH(x, z); if (!f || Math.abs(f.dx) > 19 || Math.abs(f.dz) > 26) return h; return lerp(h, Math.max(12, Math.floor(valleyH(f.x, f.z))) + DROP, sm(5.5, 0.5, Math.max(Math.abs(f.dx) - 13, Math.abs(f.dz) - 20))); };
function inFarm(x, z) { const f = farm(x, z); return f && Math.abs(f.dx) < 14 && Math.abs(f.dz) < 21; }
const valley = {
  col(x, z) {
    const f = farm(x, z), H0 = valleyG(x, z); let h = Math.floor(H0);
    if (f && Math.abs(f.dx) < 14 && Math.abs(f.dz) < 21 && h > WL) { // one white house beside one pale field
      h = Math.max(12, Math.floor(valleyH(f.x, f.z))); const { dx, dz } = f; fill(0, h - 1, M.soil); put(h - 1, dz > -2 && dz < 19 && Math.abs(dx) < 12 ? M.wheat : M.grass);
      const ax = Math.abs(dx + 1), az = Math.abs(dz + 11); if (ax <= 5 && az <= 6) { const edge = ax === 5 || az === 6; for (let y = 0; y < 4; y++) put(h + y, edge && y === 2 && mod(dx + dz, 4) === 1 ? M.window : M.plaster); }
      if (ax <= 6 && az <= 7) { const ry = h + 4 + (6 - ax); for (let y = h + 4; y < ry; y++) put(y, y === ry - 1 ? M.slate : M.plaster); if (ax === 6) put(h + 4, M.slate); } return;
    }
    fill(0, h - 1, h > WL ? M.soil : M.bed); const s = Math.abs(valleyH(x + 1, z) - valleyH(x - 1, z)) + Math.abs(valleyH(x, z + 1) - valleyH(x, z - 1));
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
const canyonH = memo((x, z) => {
  const d = Math.abs(wrap(x - gorgeX(z))), n = fbm(x, z, 64, 3, 241), n2 = gn(x, z, 32, 243), flute = gn(x, z, 13, 271) * 3.2 + (1 - Math.abs(gn(x, z, 7, 273)) * 2) * 1.5;
  const r = Math.min(d + n * 36, 15 + Math.abs(fbm(x + 9, z, 128, 2, 261)) * 420) + n2 * 5 + flute * sm(14, 24, d); // side canyons branch off the gorge
  let h = 6.5 + (5.1 + n2 * 0.6) * sm(-1.5, 2.5, d - 7 - n2 * 2);
  for (const [a, up] of [[25, 20], [46, 22], [96, 18]]) h += sm(a, a + 5, r) * up + sm(a - 7, a + 1, r) * 1.8 + sm(a + 4, a + 22, r) * 1.6; // three tall cliffs over scree, wide ledges
  const b = fbm(x + 77, z, 64, 2, 247); if (b > 0.36 && r < 30 && d > 11) h = Math.max(h, 12 + sm(0.36, 0.42, b) * 30 + n2);
  const t = fbm(x + 300, z, 64, 2, 249) + flute * 0.006; if (t > 0.34 && r > 60) h += sm(0.34, 0.40, t) * 14; // towers on the plateau
  return clamp(h + gn(x, z, 17, 275) * 0.7 * sm(12, 16, h), 6, 86);
});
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
  const [id, e] = floe(x, z), kind = hsh(id, 1, 350), lead = 2 + 3 * hsh(id, 2, 350); if (e < lead - 1.8 || kind < 0.15) return 4 + gn(x, z, 32, 357);
  let h = WL + 1.6 + hsh(id, 3, 350) * 1.8 + Math.max(0, gn(x, z, 32, 355)) * 3;
  if (kind > 0.72) { const k = sm(lead, lead + 9, e + gn(x, z, 16, 349) * 4); h += k * (12 + 48 * hsh(id, 4, 350) ** 1.6) * (0.78 + 0.6 * fbm(x, z, 32, 2, 351)); } // berg
  return lerp(5, clamp(h, 3, 70), sm(lead - 1.8, lead + 3.4, e));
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

// ================= WHAT YOU SEE =================
export const KIND = { conifer: 0, leafy: 1, bush: 2, boulder: 3, house: 4, bridge: 5, arch: 6, station: 7, boat: 8, lamp: 9, park: 10, car: 11, slab: 12 };
let inst = [], box = [], trim = [], x0 = 0, z0 = 0; // trim: small blocks, left out far away
const here = (x, z, s) => x >= x0 && x < x0 + s && z >= z0 && z < z0 + s;
const thing = (k, x, y, z, wide = 1, tall = 1, rot = 0, seed = 0) => { inst.push(x - x0, y, z - z0, wide, rot, seed, tall, k); };
const block = (kind, x, y, z, sx, sy, sz, seed = 0, a = 0, b = 0, c = 0, d = 0, to = box) => { to.push(x - x0, y, z - z0, kind, sx, sy, sz, seed, a, b, c, d); };
const small = (kind, x, y, z, sx, sy, sz, seed, a) => block(kind, x, y, z, sx, sy, sz, seed, a, 0, 0, 0, trim);
const scatter = (S, size, fn) => { for (let j = Math.floor(z0 / S.c); j * S.c < z0 + size; j++) for (let i = Math.floor(x0 / S.c); i * S.c < x0 + size; i++) { const t = S.cell(i, j); if (t && here(t.x, t.z, size)) fn(t, hsh(t.x, t.z, 907), hsh(t.x, t.z, 908)); } };
const each = (from, size, step, fn) => { for (let k = Math.floor(from / step) - 1; k * step < from + size + step; k++) fn(k); };

const roof = (x, y, z, w, d, b, top) => { for (const [ox, oz, sx, sz] of [[0, 0, w, 0.3], [0, d - 0.3, w, 0.3], [0, 0, 0.3, d], [w - 0.3, 0, 0.3, d]]) small(2, x + ox, y, z + oz, sx, top ? 0.55 : 0.4, sz, 0, b.wall); }; // a low wall around each roof

const SEEN = [
  { // city: everything is a block with a street or a facade drawn on it
    things(lod, S) {
      if (!lod) {
        each(x0, S, 32, (cx) => { const cm = cx & 7, X = cx * 32; if (cm === 1) { each(z0, S, 20, (k) => { for (const s of [0.5, 9.5]) if (here(X + s, k * 20 + 4.5, S)) thing(KIND.lamp, X + s, GROUND + 1, k * 20 + 4.5, 0.32, 0.32, s < 5 ? 0 : Math.PI, 0.1); }); return; }
          if (cm === 7) { each(z0, S, 14, (k) => { for (const s of [0.5, 8.5]) if (here(X + s, k * 14 + 5.5, S)) thing(KIND.lamp, X + s, GROUND + 14, k * 14 + 5.5, 0.62, 0.62, s < 5 ? 0 : Math.PI, 0.1); }); return; }
          each(z0, S, 40, (cz) => { for (const l of [17.5, 31.5]) for (const s of [0.4, 8.6]) if (here(X + s, cz * 40 + l, S)) thing(KIND.lamp, X + s, GROUND, cz * 40 + l, 1, 1, s < 5 ? 0 : Math.PI, 0.9); });
          each(z0, S, 40, (cz) => { if (!lots(cx, cz).park) return; for (let i = 0; i < 3; i++) for (let j = 0; j < 4; j++) { const bx = i * 8 + 6, bz = j * 10 + 8 - (j > 2 ? 9 : 0), px = X + 9 + bx, pz = cz * 40 + 9 + bz; if (bx > 21 || Math.hypot(bx - 11, bz - 15) < 9 || !here(px, pz, S)) continue; const q = hsh(px, pz, 909); thing(KIND.park, px, GROUND, pz, 2.2 + q * 0.6, 6 + q * 2, q * 6.28, q); } }); });
        return;
      }
      for (let cx = x0 / 32; cx < (x0 + S) / 32; cx++) {
        const cm = cx & 7, X = cx * 32;
        if (cm === 1) { block(2, X, 0, z0, 32, 4, S, 0, M.seabed); block(1, X, 4, z0, 1, 9, S); block(1, X + 9, 4, z0, 1, 9, S); block(1, X + 10, 4, z0, 22, 8, S); each(z0, S, 40, (cz) => { if (here(X, cz * 40 + 2, S)) { block(1, X + 1, 10, cz * 40 + 2, 8, 2, 5); for (const s of [2, 6.6]) small(2, X + 1, 12, cz * 40 + s, 8, 0.7, 0.4, 0, M.wallC); } }); }
        else block(1, X, 0, z0, 32, 12, S);
        if (cm === 7) { // raised expressway
          block(4, X, 24, z0, 9, 2, S); for (const s of [0, 8.6]) block(2, X + s, 26, z0, 0.4, 0.9, S, 0, M.wallC);
          each(z0, S, 20, (k) => { if (here(X, k * 20, S)) { block(2, X + 3.4, 12, k * 20 + 0.3, 2.2, 10.6, 2.2, 0, M.wallC); block(2, X + 1, 22.6, k * 20, 7, 1.4, 2.8, 0, M.wallC); } });
        }
        each(z0, S, 40, (cz) => {
          if (!here(X, cz * 40, S)) return; const L = lots(cx, cz), ax = X + 9, az = cz * 40 + 9; if (L.park) { block(3, ax + 10.6, 9, az + 14.6, 0.8, 24, 0.8, 0, M.slit); return; }
          for (const b of L) {
            const x = ax + b.x0, z = az + b.z0, w = b.x1 - b.x0 + 1, d = b.z1 - b.z0 + 1, q = hsh(b.s, 9, 78), wall = b.wall, up = (X1, Y, Z1, W, HH, D, top) => block(0, X1, Y, Z1, W, HH, D, q, b.style, b.lit, wall, top && b.crown ? 1 : 0);
            let X1 = x, Z1 = z, W = w, D = d; const y = GROUND + b.h;
            if (b.step) { const h = Math.floor(b.h * b.step); up(x, GROUND, z, w, h, d, false); roof(x, GROUND + h, z, w, d, b, false); X1 += 3; Z1 += 3; W -= 6; D -= 6; up(X1, GROUND + h, Z1, W, b.h - h, D, true); } else up(x, GROUND, z, w, b.h, d, true);
            roof(X1, y, Z1, W, D, b, true);
            if (b.red) for (const [ox, oz, sx, sz] of [[0, 0, W, 0.22], [0, D - 0.22, W, 0.22], [0, 0, 0.22, D], [W - 0.22, 0, 0.22, D]]) block(3, X1 + ox, y + 0.5, Z1 + oz, sx, 0.22, sz, 0, M.red);
            const mx = X1 + W / 2, mz = Z1 + D / 2, mw = W * 0.44, md = D * 0.44; block(2, mx - mw / 2, y, mz - md / 2, mw, 2, md, q, wall); for (let i = 0; i < 4; i++) { const u = hsh(b.s, i, 79), v = hsh(b.s, i, 80), s = 0.7 + hsh(b.s, i, 81) * 1.4; small(2, X1 + 1 + u * (W - 3 - s), y, Z1 + 1 + v * (D - 3 - s), s * 1.4, 0.6 + s * 0.5, s, u, M.wallC); }
            if (b.mast) { block(2, mx - 0.35, y + 2, mz - 0.35, 0.7, 4, 0.7, 0, M.wallC); block(2, mx - 0.14, y + 6, mz - 0.14, 0.28, 4.2, 0.28, 0, M.wallC); block(3, mx - 0.25, y + 10.2, mz - 0.25, 0.5, 0.5, 0.5, 0, M.beacon); }
          }
        });
      }
    },
  },
  { ground: valleyG, tint: (x, z, o) => {
      const f = farm(x, z); o[0] = f && f.dz > -2.5 && f.dz < 19.5 && Math.abs(f.dx) < 12.5 ? 255 : 0;
      const d = Math.abs(wrap(x - riverX(z))), h = valleyH(x, z); o[1] = d < 12 || h < 11.5 || inFarm(x, z) ? 0 : clamp((fbm(x, z, 64, 2, 61) + 0.04) * 4, 0, 0.7) * (1 - sm(46, 60, h)) * 364; o[2] = sm(-0.12, 0.22, gn(x, z, 64, 51)) * 255;
    }, things(lod, S) {
      scatter(forest, S, (t, q, r) => thing(t.k ? KIND.leafy : KIND.conifer, t.x + 0.5, valleyG(t.x, t.z) - DROP - 0.2, t.z + 0.5, t.r + 0.45, t.h + 1.2 + q, r * 6.28, q));
      each(z0, S, 96, (cz) => each(x0, S, 512, (m) => { for (const s of [-1, 1]) { const z = cz * 96 + 48, f = farm(m * 512 + riverX(z) + s * 30, z); if (f && here(f.x - 0.5, f.z - 10.5, S)) thing(KIND.house, f.x - 0.5, Math.max(12, Math.floor(valleyH(f.x, f.z))), f.z - 10.5); } }));
      each(z0, S, 220, (k) => each(x0, S, 512, (m) => { const z = k * 220 + 110, x = m * 512 + riverX(z) + 0.5; if (here(x, z, S)) thing(KIND.bridge, x, 0, z); }));
    } },
  { ground: lakeH, tint: (x, z, o) => { const h = lakeH(x, z); o[0] = 0; o[1] = h < WL + 3 ? 0 : clamp((fbm(x, z, 64, 2, 161) + 0.12) * 3, 0, 0.62) * 411; o[2] = sm(-0.2, 0.3, gn(x, z, 40, 167)) * 255; }, things(lod, S) {
      scatter(isles, S, (t, q, r) => { const y = lakeH(t.x, t.z) - DROP; if (t.k === 3) thing(KIND.boulder, t.x + 0.5, y, t.z + 0.5, t.r + 0.3, t.r * 0.8 + 0.4, r * 6.28, q); else thing(KIND.conifer, t.x + 0.5, y - 0.2, t.z + 0.5, t.r + 0.45, t.h + 1.2 + q, r * 6.28, q); });
      each(z0, S, 128, (cz) => each(x0, S, 128, (cx) => { if (hsh(cx, cz, 171) >= 0.6) return; const x = cx * 128 + 32 + Math.floor(hsh(cx, cz, 172) * 64), z = cz * 128 + 32 + Math.floor(hsh(cx, cz, 173) * 64); if (here(x + 0.5, z + 6, S) && [0, 6, 11].every((k) => lakeH(x, z + k) < WL - 1)) thing(KIND.boat, x + 0.5, 9.72, z + 6, 1, 1, 0, hsh(cx, cz, 174)); }));
    } },
  { ground: canyonH, tint: (x, z, o) => { o[0] = clamp(gn(x, z, 128, 251) * 0.5 + 0.5, 0, 1) * 255; o[1] = 0; o[2] = sm(-0.1, 0.4, gn(x, z, 50, 253)) * 255; }, things(lod, S) {
      scatter(desert, S, (t, q, r) => thing(t.m === M.scrub ? KIND.bush : KIND.boulder, t.x + 0.5, canyonH(t.x, t.z) - DROP - 0.1, t.z + 0.5, t.r + 0.35, t.r * 0.8 + 0.5, r * 6.28, q));
      each(z0, S, 260, (k) => each(x0, S, 512, (m) => { const z = k * 260 + 130, x = m * 512 + gorgeX(z) + 0.5; if (here(x, z, S)) thing(KIND.arch, x, 0, z + 0.5); }));
    } },
  { ground: iceH, tint: (x, z, o) => { const [id, e] = floe(x, z); o[0] = hsh(id, 5, 350) * 255; o[1] = 0; o[2] = sm(9, 2, e) * 255; }, things(lod, S) {
      each(z0, S, 128, (cz) => each(x0, S, 128, (cx) => { const x = cx * 128 + 40 + Math.floor(hsh(cx, cz, 361) * 48), z = cz * 128 + 40 + Math.floor(hsh(cx, cz, 362) * 48), g = Math.floor(iceH(x, z)); if (here(x + 0.5, z + 0.5, S) && g > WL && g < WL + 7) thing(KIND.station, x + 0.5, g, z + 0.5); }));
    } },
];

export const VERTS = 33 * 33 + 4 * 33, STRIDE = 24; // ground vertices: a grid, then a skirt that hangs from its four edges
const PAD = 8, GW = 33 + PAD * 2, grid = new Float32Array(GW * GW), RAY = Array.from({ length: 8 }, (_, i) => [Math.cos(i * Math.PI / 4), Math.sin(i * Math.PI / 4)]);
function surface(B, st) { // position, slope, how much sky each point sees, and what grows there
  for (let j = 0; j < GW; j++) for (let i = 0; i < GW; i++) grid[i + GW * j] = B.ground(x0 + (i - PAD) * st, z0 + (j - PAD) * st) - DROP;
  const cw = 16, C = Math.floor(32 * st / cw) + 1 + 2 * 4, coarse = st > 1 ? null : new Float32Array(C * C); if (coarse) for (let j = 0; j < C; j++) for (let i = 0; i < C; i++) coarse[i + C * j] = B.ground(x0 + (i - 4) * cw, z0 + (j - 4) * cw) - DROP;
  const out = new ArrayBuffer(VERTS * STRIDE), f = new Float32Array(out), n = new Int16Array(out), u = new Uint8Array(out), w = [0, 0, 0, 0]; let lo = 1e9, hi = -1e9;
  const vert = (k, i, j, drop) => {
    const c = (i + PAD) + GW * (j + PAD), h = grid[c], nx = grid[c - 1] - grid[c + 1], nz = grid[c - GW] - grid[c + GW], ny = 2 * st, l = 32767 / Math.hypot(nx, ny, nz), o = k * STRIDE; let sky = 0;
    for (const [rx, rz] of RAY) {
      let t = 0; for (const d of [1, 2, 4, 7.4]) { const g = grid[c + Math.round(rx * d) + GW * Math.round(rz * d)]; t = Math.max(t, (g - h) / (d * st)); }
      if (coarse) for (const d of [20, 42]) { const px = (i + rx * d) / cw + 4, pz = (j + rz * d) / cw + 4, a = Math.min(C - 2, Math.max(0, Math.floor(px))), b = Math.min(C - 2, Math.max(0, Math.floor(pz))), s = clamp(px - a, 0, 1), v = clamp(pz - b, 0, 1), q = a + C * b, g = lerp(lerp(coarse[q], coarse[q + 1], s), lerp(coarse[q + C], coarse[q + C + 1], s), v); t = Math.max(t, (g - h) / d); }
      sky += 1 / (1 + t * t);
    }
    f[o >> 2] = i * st + 0.5; f[(o >> 2) + 1] = h - drop; f[(o >> 2) + 2] = j * st + 0.5; n[(o >> 1) + 6] = nx * l; n[(o >> 1) + 7] = ny * l; n[(o >> 1) + 8] = nz * l; n[(o >> 1) + 9] = sky / 8 * 32767;
    B.tint(x0 + i * st, z0 + j * st, w); for (let q = 0; q < 3; q++) u[o + 20 + q] = clamp(w[q], 0, 255); u[o + 23] = 0; lo = Math.min(lo, h); hi = Math.max(hi, h);
  };
  let k = 0; for (let j = 0; j < 33; j++) for (let i = 0; i < 33; i++) vert(k++, i, j, 0);
  for (let e = 0; e < 4; e++) for (let i = 0; i < 33; i++) vert(k++, e === 0 ? i : e === 1 ? i : e === 2 ? 0 : 32, e === 0 ? 0 : e === 1 ? 32 : i, 2 + st);
  return { mesh: out, lo, hi };
}

// Build one chunk. lod 0: 32 units across, with the filled cells you can hit. lod 1: 128 units across, only to look at.
export function genChunk(biome, lod, cx, cz) {
  const st = lod ? 4 : 1, S = N * st, B = SEEN[biome], out = { mesh: null, vox: null, lo: 0, hi: H }; x0 = cx * S; z0 = cz * S; inst = []; box = []; trim = [];
  if (!lod) { buf = out.vox = new Uint8Array(N * H * N); step = N; for (let z = 0; z < N; z++) for (let x = 0; x < N; x++) { off = x + N * H * z; BIOMES[biome].col(x0 + x, z0 + z); } }
  if (B.ground) Object.assign(out, surface(B, st)); B.things(lod, S); out.inst = new Float32Array(inst); out.big = box.length / 12; out.box = new Float32Array(box.concat(trim)); return out;
}
export const cargo = (c) => [c.mesh, c.vox?.buffer, c.inst.buffer, c.box.buffer].filter(Boolean); // what a worker hands over without copying
