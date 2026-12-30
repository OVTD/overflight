// Rigid bodies, and thousands of loose bits: splinters, fire, smoke, spray and sparks.
// Each body keeps a grid of filled cells. That is what shots hit, what breaks off and what gives it weight;
// the hull you see is a smooth mesh cut away wherever cells have gone.
import { MODELS } from './models.js';
import { M, paletteRGB, paletteE } from './palette.js';
import { WL } from './gen.js';
import { MAX_CUBE } from './render.js';
import { clamp, rnd, cross, qrot, qconj, qspin, qnorm } from './math.js';

export const G = 17;          // units per second squared
const AIR = 0.0035;           // quadratic drag
let W = null; const solid = (x, y, z) => W.solid(x, y, z);
const massCache = new Map();

export function measure(a, w, h, d) {
  let n = 0, sx = 0, sy = 0, sz = 0;
  for (let z = 0, i = 0; z < d; z++) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++, i++) if (a[i]) { n++; sx += x; sy += y; sz += z; }
  const c = n ? [sx / n + 0.5, sy / n + 0.5, sz / n + 0.5] : [w / 2, h / 2, d / 2];
  let ix = 0, iy = 0, iz = 0, r = 0;
  for (let z = 0, i = 0; z < d; z++) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++, i++) if (a[i]) {
    const X = x + 0.5 - c[0], Y = y + 0.5 - c[1], Z = z + 0.5 - c[2], xx = X * X, yy = Y * Y, zz = Z * Z;
    ix += yy + zz; iy += xx + zz; iz += xx + yy; r = Math.max(r, xx + yy + zz);
  }
  return { n, c, I: [ix / n + 0.4, iy / n + 0.4, iz / n + 0.4], r: Math.sqrt(r) + 0.9 };
}

// Every cell of a model's box, filled or not, belongs to its nearest filled cell, so the skin goes when the cell under it does.
const owners = new Map();
function owner(m) {
  let o = owners.get(m); if (o) return o; const n = m.a.length, w = m.w, wh = m.w * m.h, q = new Int32Array(n); o = new Int32Array(n).fill(-1); let e = 0;
  for (let i = 0; i < n; i++) if (m.a[i]) { o[i] = i; q[e++] = i; }
  for (let k = 0; k < e; k++) { const i = q[k], x = i % w, y = ((i / w) | 0) % m.h, z = (i / wh) | 0; for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < m.h - 1 ? i + w : -1, z > 0 ? i - wh : -1, z < m.d - 1 ? i + wh : -1]) if (j >= 0 && o[j] < 0) { o[j] = o[i]; q[e++] = j; } }
  owners.set(m, o); return o;
}
const PANEL = { player: 7.5, dart: 3.2, lancer: 3.6, gunship: 3.6, bomber: 3.4, spinner: 3.2, manta: 4.6, carrier: 5, ring: 5 }; // size of the hull plates, in cells

export class Physics {
  constructor(R, world, fx) {
    this.R = R; this.fx = fx; this.world = W = world;
    this.pieces = [];
    this.S = 24; this.c = new Float64Array(MAX_CUBE * this.S); this.next = 0; this.live = 0;
    this.out = new Float32Array(MAX_CUBE * 16); this.puffs = new Float32Array(MAX_CUBE * 16); this.sorted = new Float32Array(MAX_CUBE * 16); this.nPuffs = 0; this.order = [];
    this.drops = [];
  }
  // ---- bodies ----
  body(name) {
    const m = MODELS[name], slot = this.R.alloc();
    if (!slot) return null;
    if (!massCache.has(name)) massCache.set(name, measure(m.a, m.w, m.h, m.d));
    const k = massCache.get(name);
    const b = { name, model: m, a: m.a.slice(), w: m.w, h: m.h, d: m.d, scale: m.scale, slot, com: k.c.slice(), n: k.n, n0: k.n, rad: k.r * m.scale, I: k.I.map((v) => v * m.scale * m.scale),
      mass: k.n * m.scale ** 3, pos: [0, 0, 0], vel: [0, 0, 0], q: [0, 0, 0, 1], om: [0, 0, 0], ppos: [0, 0, 0], pq: [0, 0, 0, 1], flash: 0, glow: 1, dirty: false, hull: name, off: null, torn: false, half: m.w / 2, panel: PANEL[name] || 9 };
    return b;
  }
  restore(b) { b.a.set(b.model.a); b.n = b.n0; b.torn = b.dirty = false; }
  free(b) { this.R.release(b.slot); b.slot = null; }
  impulse(b, j, r) { // push at an offset from the centre of mass
    for (let k = 0; k < 3; k++) b.vel[k] += j[k] / b.mass;
    const iq = qconj(b.q), t = qrot(iq, cross(r, j));
    const w = qrot(b.q, [t[0] / (b.I[0] * b.mass), t[1] / (b.I[1] * b.mass), t[2] / (b.I[2] * b.mass)]);
    for (let k = 0; k < 3; k++) b.om[k] = clamp(b.om[k] + w[k], -14, 14);
  }
  toLocal(b, x, y, z) { const l = qrot(qconj(b.q), [x - b.pos[0], y - b.pos[1], z - b.pos[2]]); return [l[0] / b.scale + b.com[0], l[1] / b.scale + b.com[1], l[2] / b.scale + b.com[2]]; }
  toWorld(b, x, y, z) { const r = qrot(b.q, [(x - b.com[0]) * b.scale, (y - b.com[1]) * b.scale, (z - b.com[2]) * b.scale]); return [b.pos[0] + r[0], b.pos[1] + r[1], b.pos[2] + r[2]]; }
  filled(b, p) { const l = this.toLocal(b, p[0], p[1], p[2]), x = Math.floor(l[0]), y = Math.floor(l[1]), z = Math.floor(l[2]); return x >= 0 && y >= 0 && z >= 0 && x < b.w && y < b.h && z < b.d && b.a[x + b.w * (y + b.h * z)] !== 0; }
  // First filled cell of a hull hit by the segment a..b, or null. Near misses on small craft count.
  trace(b, a, e, forgive = 0) {
    const dx = e[0] - a[0], dy = e[1] - a[1], dz = e[2] - a[2], L2 = dx * dx + dy * dy + dz * dz + 1e-9, ox = b.pos[0] - a[0], oy = b.pos[1] - a[1], oz = b.pos[2] - a[2];
    const t = clamp((ox * dx + oy * dy + oz * dz) / L2, 0, 1), cx = ox - dx * t, cy = oy - dy * t, cz = oz - dz * t, d = Math.sqrt(cx * cx + cy * cy + cz * cz);
    if (d > b.rad + forgive) return null;
    const p = this.toLocal(b, a[0], a[1], a[2]), q = this.toLocal(b, e[0], e[1], e[2]), n = Math.min(400, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) / 0.6) + 1);
    for (let i = 0; i <= n; i++) { const k = i / n, x = Math.floor(p[0] + (q[0] - p[0]) * k), y = Math.floor(p[1] + (q[1] - p[1]) * k), z = Math.floor(p[2] + (q[2] - p[2]) * k); if (x < 0 || y < 0 || z < 0 || x >= b.w || y >= b.h || z >= b.d) continue; const m = b.a[x + b.w * (y + b.h * z)]; if (m) return [x, y, z, m]; }
    if (forgive && d < b.rad * 0.5 + forgive) return this.anyCell(b, p);
    return null;
  }
  anyCell(b, from) { // a filled cell on the side facing a local point
    let best = null, bd = 1e9; for (let t = 0; t < 90; t++) { const i = (Math.random() * b.a.length) | 0, m = b.a[i]; if (!m) continue; const x = i % b.w, y = ((i / b.w) | 0) % b.h, z = (i / (b.w * b.h)) | 0, d = (x - from[0]) ** 2 + (y - from[1]) ** 2 + (z - from[2]) ** 2; if (d < bd) { bd = d; best = [x, y, z, m]; } } return best;
  }
  // knock cells out of a hull around a point
  erode(b, cell, r, kick, share = 0.12) {
    let k = 0; const [cx, cy, cz] = cell, R = Math.ceil(r);
    for (let z = Math.max(0, cz - R); z <= Math.min(b.d - 1, cz + R); z++) for (let y = Math.max(0, cy - R); y <= Math.min(b.h - 1, cy + R); y++) for (let x = Math.max(0, cx - R); x <= Math.min(b.w - 1, cx + R); x++) {
      const i = x + b.w * (y + b.h * z), m = b.a[i]; if (!m) continue;
      if (Math.hypot(x - cx, (y - cy) * 1.3, z - cz) + rnd(0.5) > r) continue;
      b.a[i] = 0; b.n--; k++;
      if (Math.random() < share) { const p = this.toWorld(b, x + 0.5, y + 0.5, z + 0.5); this.chip(p, b.scale, m, b.vel.map((v, j) => v + kick[j] + rnd(-14, 14))); }
    }
    if (k) b.dirty = b.torn = true;
    return k;
  }
  // pieces that are no longer attached fall away
  shed(b) {
    const N = b.a.length, seen = new Uint8Array(N), stack = [], groups = [], w = b.w, wh = b.w * b.h;
    for (let s = 0; s < N; s++) {
      if (!b.a[s] || seen[s]) continue;
      const g = []; seen[s] = 1; stack.push(s);
      while (stack.length) {
        const i = stack.pop(); g.push(i); const x = i % w, y = ((i / w) | 0) % b.h, z = (i / wh) | 0;
        for (let q = 0; q < 6; q++) {
          const j = q === 0 ? (x > 0 ? i - 1 : -1) : q === 1 ? (x < w - 1 ? i + 1 : -1) : q === 2 ? (y > 0 ? i - w : -1) : q === 3 ? (y < b.h - 1 ? i + w : -1) : q === 4 ? (z > 0 ? i - wh : -1) : z < b.d - 1 ? i + wh : -1;
          if (j >= 0 && b.a[j] && !seen[j]) { seen[j] = 1; stack.push(j); }
        }
      }
      groups.push(g);
    }
    if (groups.length < 2) return 0;
    groups.sort((p, q) => q.length - p.length);
    let lost = 0;
    for (const g of groups.slice(1)) { this.split(b, g, 9, 3); for (const i of g) b.a[i] = 0; lost += g.length; }
    b.n -= lost; b.dirty = b.torn = true; return lost;
  }
  // turn a set of cells into a free rigid body
  split(b, cells, push, burn) {
    let x0 = 99, y0 = 99, z0 = 99, x1 = 0, y1 = 0, z1 = 0; const w = b.w, wh = b.w * b.h;
    for (const i of cells) { const x = i % w, y = ((i / w) | 0) % b.h, z = (i / wh) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z; }
    x0 = Math.max(0, x0 - 2); y0 = Math.max(0, y0 - 2); z0 = Math.max(0, z0 - 2); x1 = Math.min(b.w - 1, x1 + 2); y1 = Math.min(b.h - 1, y1 + 2); z1 = Math.min(b.d - 1, z1 + 2); // room for the skin around them
    const W = x1 - x0 + 1, HH = y1 - y0 + 1, D = z1 - z0 + 1, a = new Uint8Array(W * HH * D), mine = new Uint8Array(b.a.length);
    for (const i of cells) { const x = i % w, y = ((i / w) | 0) % b.h, z = (i / wh) | 0; mine[i] = 1; a[x - x0 + W * (y - y0 + HH * (z - z0))] = b.a[i]; }
    const loose = (l, p) => { for (const i of l) if (Math.random() < p) { const x = i % w, y = ((i / w) | 0) % b.h, z = (i / wh) | 0; this.chip(this.toWorld(b, x + 0.5, y + 0.5, z + 0.5), b.scale, b.a[i], [b.vel[0] + rnd(-push, push), b.vel[1] + rnd(0, push), b.vel[2] + rnd(-push, push)]); } };
    if (this.pieces.length > 24) this.drop(0);
    const slot = cells.length >= 14 ? this.R.alloc() : null;
    if (!slot) { loose(cells, Math.min(1, 10 / cells.length)); return null; }
    const k = measure(a, W, HH, D), c = [k.c[0] + x0, k.c[1] + y0, k.c[2] + z0], pos = this.toWorld(b, ...c), r = [pos[0] - b.pos[0], pos[1] - b.pos[1], pos[2] - b.pos[2]];
    const v = cross(b.om, r), l = Math.hypot(...r) + 0.5;
    const p = { a, w: W, h: HH, d: D, scale: b.scale, slot, com: k.c, n: k.n, rad: k.r * b.scale, I: k.I.map((q) => q * b.scale ** 2), mass: k.n * b.scale ** 3, pos, q: b.q.slice(), ppos: pos.slice(), pq: b.q.slice(),
      vel: b.vel.map((q, j) => q + v[j] + r[j] / l * push + rnd(-0.35, 0.35) * push), om: b.om.map((q) => q + rnd(-4, 4)), flash: 0, glow: 1, burn, age: 0, hits: 0, wet: 0, hull: b.hull, off: [x0, y0, z0], torn: true, half: b.half, panel: b.panel };
    // contact points: the outermost cell in each diagonal direction
    p.pts = [];
    for (let s = 0; s < 14; s++) {
      const dx = s < 8 ? (s & 1 ? 1 : -1) : s === 8 ? 1.4 : s === 9 ? -1.4 : 0, dy = s < 8 ? (s & 2 ? 1 : -1) : s === 10 ? 1.4 : s === 11 ? -1.4 : 0, dz = s < 8 ? (s & 4 ? 1 : -1) : s === 12 ? 1.4 : s === 13 ? -1.4 : 0;
      let best = -1e9, bp = null;
      for (let z = 0, i = 0; z < D; z++) for (let y = 0; y < HH; y++) for (let x = 0; x < W; x++, i++) if (a[i]) { const q = x * dx + y * dy + z * dz; if (q > best) { best = q; bp = [(x + 0.5 - k.c[0]) * b.scale, (y + 0.5 - k.c[1]) * b.scale, (z + 0.5 - k.c[2]) * b.scale]; } }
      p.pts.push(bp);
    }
    const own = owner(b.model), skin = new Uint8Array(W * HH * D); for (let z = 0, i = 0; z < D; z++) for (let y = 0; y < HH; y++) for (let x = 0; x < W; x++, i++) if (mine[own[x + x0 + w * (y + y0 + b.h * (z + z0))]]) skin[i] = 255;
    this.R.uploadModel(slot, skin, W, HH, D); this.pieces.push(p);
    return p;
  }
  // break a hull into k chunks plus splinters
  shatter(b, k, push, burn = 4) {
    const all = []; for (let i = 0; i < b.a.length; i++) if (b.a[i]) all.push(i);
    if (!all.length) return;
    const w = b.w, wh = b.w * b.h, P = (i) => [i % w, ((i / w) | 0) % b.h, (i / wh) | 0];
    const seeds = Array.from({ length: k }, () => P(all[(Math.random() * all.length) | 0])), g = seeds.map(() => []), dust = [];
    for (const i of all) {
      const p = P(i); let bi = 0, bd = 1e9, b2 = 1e9;
      seeds.forEach((s, j) => { const d = Math.hypot(p[0] - s[0], (p[1] - s[1]) * 1.4, p[2] - s[2]) + Math.random() * 1.6; if (d < bd) { b2 = bd; bd = d; bi = j; } else if (d < b2) b2 = d; });
      if (b2 - bd < 1.3) dust.push(i); else g[bi].push(i); // seams crumble
    }
    for (const c of g) if (c.length) this.split(b, c, push, burn);
    const keep = Math.min(1, 22 / dust.length);
    for (const i of dust) if (Math.random() < keep) { const p = P(i), q = this.toWorld(b, p[0] + 0.5, p[1] + 0.5, p[2] + 0.5), l = [q[0] - b.pos[0], q[1] - b.pos[1], q[2] - b.pos[2]], m = Math.hypot(...l) + 0.6; this.chip(q, b.scale, b.a[i], b.vel.map((v, j) => v + l[j] / m * rnd(push * 0.6, push * 2.6) + rnd(-5, 5))); }
  }
  drop(i) { this.free(this.pieces[i]); this.pieces.splice(i, 1); }
  stepPieces(dt, eye) {
    for (let i = this.pieces.length - 1; i >= 0; i--) {
      const p = this.pieces[i]; p.age += dt;
      if (Math.hypot(p.pos[0] - eye[0], p.pos[2] - eye[2]) > 420 || p.age > 18 || p.pos[1] < 1.5) { this.drop(i); continue; }
      p.ppos = p.pos.slice(); p.pq = p.q;
      if (p.sleep) continue;
      const n = 2, h = dt / n; let gone = false;
      for (let s = 0; s < n && !gone; s++) gone = this.stepPiece(p, h);
      if (gone) { this.drop(i); continue; }
      if (p.burn > 0) {
        p.burn -= dt; p.trail = (p.trail || 0) + dt;
        const gap = 0.085;
        while (p.trail > gap) { p.trail -= gap; const o = pick3(p); this.fire(o, p.vel.map((v) => v * 0.45 + rnd(-3, 3)), rnd(0.5, 1.0) * Math.min(1.6, 0.6 + p.rad * 0.12), rnd(1700, 2500), rnd(0.22, 0.5)); this.smoke(p.pos, p.vel.map((v) => v * 0.12), rnd(0.8, 1.1), 1.5); }
      }
    }
  }
  stepPiece(p, h) {
    const sp = Math.hypot(...p.vel), k = AIR * sp * h * 14 / Math.max(4, p.rad * 3);
    p.vel[0] -= p.vel[0] * k; p.vel[2] -= p.vel[2] * k; p.vel[1] -= p.vel[1] * k + G * h;
    for (let a = 0; a < 3; a++) p.pos[a] += p.vel[a] * h;
    p.q = qspin(p.q, p.om, h);
    if (p.pos[1] - p.rad > 96) return false;
    let touch = 0;
    for (const l of p.pts) {
      const r = qrot(p.q, l), x = p.pos[0] + r[0], y = p.pos[1] + r[1], z = p.pos[2] + r[2];
      if (y < WL - 0.3 && !solid(x, y, z)) { // in the water: lift, drag, slosh
        if (!p.wet) { p.wet = 1e-3; this.splash(p.pos[0], p.pos[2], Math.min(2.2, 0.35 + sp * p.rad * 0.02)); this.fx.onSplash?.(p); p.burn = 0; }
        const up = G * p.mass * 2.1 / p.pts.length * Math.max(0, 1 - p.wet * 0.3) * h, v = cross(p.om, r);
        this.impulse(p, [-(p.vel[0] + v[0]) * p.mass * 0.16 * h, up - (p.vel[1] + v[1]) * p.mass * 0.22 * h, -(p.vel[2] + v[2]) * p.mass * 0.16 * h], r);
        continue;
      }
      if (!solid(x, y, z)) continue;
      touch++;
      // surface direction from which neighbours are open
      let nx = 0, ny = 0.02, nz = 0;
      if (!solid(x + 1, y, z)) nx++; if (!solid(x - 1, y, z)) nx--; if (!solid(x, y + 1, z)) ny++; if (!solid(x, y - 1, z)) ny--; if (!solid(x, y, z + 1)) nz++; if (!solid(x, y, z - 1)) nz--;
      const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
      const v = cross(p.om, r), vx = p.vel[0] + v[0], vy = p.vel[1] + v[1], vz = p.vel[2] + v[2], vn = vx * nx + vy * ny + vz * nz;
      if (vn < 0) {
        if (-vn > 15 && p.hits < 1) { p.hits++; if (this.crash(p, x, y, z, -vn)) return true; }
        const rn = cross(r, [nx, ny, nz]), im = 1 / p.mass, Iavg = (p.I[0] + p.I[1] + p.I[2]) / 3 * p.mass;
        const j = -(1 + 0.22) * vn / (im + (rn[0] ** 2 + rn[1] ** 2 + rn[2] ** 2) / Iavg);
        const tx = vx - vn * nx, ty = vy - vn * ny, tz = vz - vn * nz, tl = Math.hypot(tx, ty, tz) + 1e-6, f = Math.min(0.55 * j, tl * p.mass * 0.5) / tl;
        this.impulse(p, [nx * j - tx * f, ny * j - ty * f, nz * j - tz * f], r);
      }
      p.pos[0] += nx * 0.12; p.pos[1] += ny * 0.12; p.pos[2] += nz * 0.12;
    }
    if (p.wet) { p.wet += h; if (p.wet > 0.2 && Math.random() < h * 3) this.ripple(p.pos[0], p.pos[2], p.rad * 0.7, 0.12); }
    if (touch) { const d = 1 - h * 2.5; p.om = p.om.map((v) => v * d); if (sp < 1.6 && p.age > 1.5) { p.rest = (p.rest || 0) + h; if (p.rest > 0.6) p.sleep = true; } }
    return false;
  }
  crash(p, x, y, z, v) { // hit the ground hard: crater, dust, maybe break up
    const r = clamp(1.5 + Math.cbrt(p.n) * 0.24 + v * 0.018, 2, 5.6), loose = W.carve(x, y, z, r);
    const n = loose.length / 4, keep = Math.min(1, 34 / Math.max(1, n));
    for (let i = 0; i < n; i++) if (Math.random() < keep) { const dx = loose[i * 4] - x, dz = loose[i * 4 + 2] - z, l = Math.hypot(dx, dz) + 0.5; this.chip([loose[i * 4], loose[i * 4 + 1], loose[i * 4 + 2]], rnd(0.55, 1), loose[i * 4 + 3], [dx / l * rnd(3, 14) + p.vel[0] * 0.2, rnd(7, 24), dz / l * rnd(3, 14) + p.vel[2] * 0.2]); }
    this.fx.onCrash?.([x, y, z], r, p);
    if (p.n < 420) { this.crumble(p, 18); return true; }
    return false;
  }
  crumble(p, max) {
    const keep = Math.min(1, max / p.n);
    for (let z = 0, i = 0; z < p.d; z++) for (let y = 0; y < p.h; y++) for (let X = 0; X < p.w; X++, i++) if (p.a[i] && Math.random() < keep) this.chip(this.toWorld(p, X + 0.5, y + 0.5, z + 0.5), p.scale, p.a[i], [p.vel[0] * 0.35 + rnd(-10, 10), Math.abs(p.vel[1]) * 0.3 + rnd(2, 16), p.vel[2] * 0.35 + rnd(-10, 10)]);
  }
  // ---- water ----
  ripple(x, z, r, s) { if (this.drops.length < 14) this.drops.push([((x % 256) + 256) % 256, ((z % 256) + 256) % 256, Math.max(1.2, r), s]); }
  splash(x, z, k) {
    this.ripple(x, z, 2 + k * 2.2, -0.9 * Math.min(1.4, k));
    const n = Math.min(46, 8 + k * 24); for (let i = 0; i < n; i++) { const a = rnd(6.283), v = rnd(2, 9) * Math.sqrt(k + 0.3); this.cube(3, [x + Math.cos(a) * k * 1.4, WL, z + Math.sin(a) * k * 1.4], [Math.cos(a) * v, rnd(7, 19) * Math.sqrt(k + 0.2), Math.sin(a) * v], rnd(0.28, 0.8), [0.62, 0.74, 0.80], 0, rnd(1, 2)); }
  }
  // ---- loose bits ---- kinds: 0 solid, 1 fire, 2 smoke, 3 spray, 4 spark
  cube(kind, p, v, s, col, temp, life) {
    const c = this.c, S = this.S; let i = this.next;
    for (let t = 0; t < 40 && c[i * S + 18] > 0; t++) i = (i + 1) % MAX_CUBE;
    this.next = (i + 1) % MAX_CUBE; this.live++; const o = i * S;
    c[o] = p[0]; c[o + 1] = p[1]; c[o + 2] = p[2]; c[o + 3] = s; const q = qnorm([rnd(-1, 1), rnd(-1, 1), rnd(-1, 1), rnd(0.2, 1)]); c[o + 4] = q[0]; c[o + 5] = q[1]; c[o + 6] = q[2]; c[o + 7] = q[3];
    c[o + 8] = v[0]; c[o + 9] = v[1]; c[o + 10] = v[2]; const w = kind === 0 ? 9 : 3; c[o + 11] = rnd(-w, w); c[o + 12] = rnd(-w, w); c[o + 13] = rnd(-w, w);
    c[o + 14] = col[0]; c[o + 15] = col[1]; c[o + 16] = col[2]; c[o + 17] = temp; c[o + 18] = life; c[o + 19] = life; c[o + 20] = kind; c[o + 21] = 0; c[o + 22] = 0;
  }
  chip(p, s, m, v) { const k = m * 3, sh = rnd(0.86, 1); this.cube(0, p, v, s * rnd(1, 1.9), [paletteRGB[k] * sh, paletteRGB[k + 1] * sh, paletteRGB[k + 2] * sh], Math.min(6, paletteE[m]) || (Math.random() < 0.1 ? -rnd(1300, 1900) : 0), rnd(1.1, 2.6)); }
  fire(p, v, s, T, life) { if (Math.random() < 0.72) this.cube(1, p, v, s, [1, 1, 1], T, life * 1.15); }
  smoke(p, v, s, life, col) { const g = 0.16; if (col) { this.cube(2, p, v, s, col, 0, life); return; } this.cube(2, p, [v[0] + rnd(-2, 2), v[1] + rnd(1, 4), v[2] + rnd(-2, 2)], s, [g, g * 0.97, g * 0.94], 0, life); }
  spark(p, v, life = rnd(0.2, 0.5)) { this.cube(4, p, v, rnd(0.14, 0.26), [1, 1, 1], rnd(2300, 3400), life); }
  stepCubes(dt, eye, ox, oz) {
    const c = this.c, S = this.S, out = this.out; let n = 0, np = 0; this.nPuffs = 0; if (!this.live) return 0; const P = this.puffs;
    for (let i = 0; i < MAX_CUBE; i++) {
      const o = i * S; if (c[o + 18] <= 0) continue;
      c[o + 18] -= dt; if (c[o + 18] <= 0 || Math.abs(c[o] - eye[0]) > 360 || Math.abs(c[o + 2] - eye[2]) > 360) { c[o + 18] = 0; continue; }
      const kind = c[o + 20], age = 1 - c[o + 18] / c[o + 19]; let s = c[o + 3], vx = c[o + 8], vy = c[o + 9], vz = c[o + 10];
      const px = c[o], py = c[o + 1], pz = c[o + 2];
      const drag = kind === 1 ? 3.4 : kind === 2 ? 2.2 : kind === 4 ? 1.5 : 0.35 + 0.012 * Math.hypot(vx, vy, vz) / Math.max(s, 0.3), k = Math.max(0, 1 - drag * dt);
      vx *= k; vz *= k; vy = vy * k - (kind === 1 ? -9 : kind === 2 ? -3.5 : kind === 4 ? G * 0.6 : G) * dt;
      if (!c[o + 22]) {
        let x = px + vx * dt, y = py + vy * dt, z = pz + vz * dt;
        if ((kind === 0 || kind === 3 || kind === 4) && y < 96) {
          if (y < WL - 0.3 && py >= WL - 0.3 && !solid(x, y, z)) {
            if (kind !== 0 || c[o + 21] === 99) c[o + 18] = Math.min(c[o + 18], 0.02);
            else { if (Math.random() < 0.3) this.ripple(x, z, 1.3, -0.22 * Math.min(1, Math.abs(vy) * 0.06)); c[o + 21] = 99; c[o + 17] = 0; }
            vx *= 0.25; vz *= 0.25; vy *= 0.12;
          } else if (y < WL - 0.3) { vy = Math.max(vy, -2.2); vx *= 0.94; vz *= 0.94; }
          if (solid(x, y, z)) { // bounce off whichever face was crossed
            const e1 = 0.34; let v1 = Math.abs(vy);
            if (solid(px, y, pz)) { vy = -vy * e1; vx *= 0.62; vz *= 0.62; y = py; }
            if (solid(x, py, pz)) { vx = -vx * e1; x = px; }
            if (solid(px, py, z)) { vz = -vz * e1; z = pz; }
            if (solid(x, y, z)) { x = px; y = py; z = pz; if (solid(x, y, z)) y += 0.6; }
            c[o + 11] *= 0.6; c[o + 12] *= 0.6; c[o + 13] *= 0.6;
            if (v1 < 2.2 && Math.abs(vx) + Math.abs(vz) < 1.6) { c[o + 22] = 1; vx = vy = vz = 0; c[o + 18] = Math.min(c[o + 18], 0.7); }
          }
        }
        c[o] = x; c[o + 1] = y; c[o + 2] = z; c[o + 8] = vx; c[o + 9] = vy; c[o + 10] = vz;
        const wx = c[o + 11] * dt / 2, wy = c[o + 12] * dt / 2, wz = c[o + 13] * dt / 2, qx = c[o + 4], qy = c[o + 5], qz = c[o + 6], qw = c[o + 7];
        let a0 = qx + wx * qw + wy * qz - wz * qy, a1 = qy - wx * qz + wy * qw + wz * qx, a2 = qz + wx * qy - wy * qx + wz * qw, a3 = qw - wx * qx - wy * qy - wz * qz; const l = 1 / Math.sqrt(a0 * a0 + a1 * a1 + a2 * a2 + a3 * a3);
        c[o + 4] = a0 * l; c[o + 5] = a1 * l; c[o + 6] = a2 * l; c[o + 7] = a3 * l;
      }
      if (kind !== 0) { // gas and spray: soft puffs that swell as they go
        let e = 0, r = c[o + 14], g = c[o + 15], b = c[o + 16], k = 1; const sd = (i * 0.6180339) % 1;
        if (kind === 1) { const bb = blackbody(c[o + 17] * (1 - age * 0.5)); r = bb[0]; g = bb[1]; b = bb[2]; e = Math.min(7, bb[3] * 0.34); s *= 1.15 + 1.75 * Math.sqrt(age); }
        else if (kind === 4) { const bb = blackbody(c[o + 17] * (1 - age * 0.45)); r = bb[0]; g = bb[1]; b = bb[2]; e = Math.min(14, bb[3]) * (1 - age); s *= 0.42 * (1 - age * 0.6); }
        else if (kind === 2) { s *= 1.1 + 2.2 * Math.sqrt(age); k = 0.72 * Math.min(1, age * 9 + 0.2); }
        else { s *= 1.3 + 1.5 * age; k = 0.85; }
        const w = np++ * 16; P[w] = c[o] - ox; P[w + 1] = c[o + 1]; P[w + 2] = c[o + 2] - oz; P[w + 3] = s; P[w + 4] = vx; P[w + 5] = vy; P[w + 6] = vz; P[w + 7] = sd; P[w + 8] = r; P[w + 9] = g; P[w + 10] = b; P[w + 11] = e; P[w + 12] = kind; P[w + 13] = age; P[w + 14] = sd * 6.283 + age * (sd - 0.5) * 2; P[w + 15] = k; continue;
      }
      let e = 0, r = c[o + 14], g = c[o + 15], b = c[o + 16]; s *= 0.62 * Math.min(1, (1 - age) * 5); if (c[o + 17] > 0) e = c[o + 17] * (1 - age); else if (c[o + 17] < 0) { const bb = blackbody(-c[o + 17] * (1 - age * 0.6)), h = bb[3] * 0.5; e = h; if (h > 0.3) { r = bb[0]; g = bb[1]; b = bb[2]; } }
      const w = n * 16; out[w] = c[o] - ox; out[w + 1] = c[o + 1]; out[w + 2] = c[o + 2] - oz; out[w + 3] = s; out[w + 4] = c[o + 4]; out[w + 5] = c[o + 5]; out[w + 6] = c[o + 6]; out[w + 7] = c[o + 7];
      out[w + 8] = Math.min(1, r); out[w + 9] = Math.min(1, g); out[w + 10] = Math.min(1, b); out[w + 11] = e; out[w + 12] = c[o] - px; out[w + 13] = c[o + 1] - py; out[w + 14] = c[o + 2] - pz; out[w + 15] = i % 97; n++;
    }
    this.live = n + np; this.nPuffs = np; return n;
  }
  // furthest first, so near smoke covers far smoke
  sortPuffs(cam, ox, oz) { const P = this.puffs, n = this.nPuffs, O = this.order, S = this.sorted, F = cam.F, d = new Float32Array(n), x = cam.p[0] - ox, y = cam.p[1], z = cam.p[2] - oz; O.length = n; for (let i = 0; i < n; i++) { O[i] = i; d[i] = (P[i * 16] - x) * F[0] + (P[i * 16 + 1] - y) * F[1] + (P[i * 16 + 2] - z) * F[2]; } O.sort((a, b) => d[b] - d[a]); for (let i = 0; i < n; i++) S.set(P.subarray(O[i] * 16, O[i] * 16 + 16), i * 16); return S; }
  clear() { this.c.fill(0); while (this.pieces.length) this.drop(0); this.drops.length = 0; }
  flush(list) { for (const b of list) if (b?.dirty && b.slot) { b.dirty = false; const own = owner(b.model), n = b.a.length, k = this.skin || (this.skin = new Uint8Array(65536)); for (let i = 0; i < n; i++) k[i] = b.a[own[i]] ? 255 : 0; this.R.uploadModel(b.slot, k.subarray(0, n), b.w, b.h, b.d); } }
}
function pick3(p) { return p.pos.map((v) => v + rnd(-0.4, 0.4) * p.rad); }
// colour and brightness of hot matter at a temperature in kelvin
export function blackbody(T) {
  const t = Math.max(0, T - 700);
  return [1, clamp((t / 4300) ** 1.15 * 1.25, 0.02, 1), clamp((Math.max(0, T - 2000) / 4600) ** 1.4 * 1.3, 0.004, 1), 5.5 * (Math.max(0, T - 500) / 1900) ** 3.6];
}
