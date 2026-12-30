// Keeps two windows of terrain around you: fine ground nearby, 4x coarser out to the horizon.
import { genChunk, H, WL, N, TOPS } from './gen.js';
import { M } from './palette.js';
export { H, WL, N, TOPS };
export const GRID = 16; // chunks across each window: 512 units near, 2048 far

export class World {
  constructor(R) {
    this.R = R; this.near = new Array(GRID * GRID).fill(null); this.key = [new Array(GRID * GRID).fill(null), new Array(GRID * GRID).fill(null)];
    this.biome = 0; this.epoch = 0; this.jobs = new Map(); this.done = []; this.id = 0; this.workers = []; this.scars = [];
    try {
      const n = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 4) - 2));
      for (let i = 0; i < n; i++) { const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }); w.busy = 0; w.t0 = 0; w.onmessage = (e) => { w.busy--; w.ok = true; this.finish(e.data[0], e.data[1]); }; w.onerror = (e) => { e.preventDefault?.(); this.lose(w); }; this.workers.push(w); }
    } catch { this.workers = []; }
  }
  lose(w) { // no workers here: build on the page instead
    this.workers = this.workers.filter((o) => o !== w); for (const [id, j] of this.jobs) if (j.w === w) { this.jobs.delete(id); this.key[j.lod][j.slot] = null; }
  }
  at(x, y, z) {
    if (y < 0) return 1; if (y >= H) return 0;
    const c = this.near[((x >> 5) & 15) + GRID * ((z >> 5) & 15)]; return c ? c[(x & 31) + N * (y + H * (z & 31))] : 0;
  }
  solid(x, y, z) { return this.at(Math.floor(x), Math.floor(y), Math.floor(z)) !== 0; }
  ground(x, z) { // height of the first open cell, water included
    x = Math.floor(x); z = Math.floor(z); const c = this.near[((x >> 5) & 15) + GRID * ((z >> 5) & 15)]; if (!c) return WL;
    let i = (x & 31) + N * (H - 1 + H * (z & 31)); for (let y = H - 1; y > 0; y--, i -= N) if (c[i]) return Math.max(WL, y + 1); return WL;
  }
  water(x, z) { return !this.at(Math.floor(x), WL - 1, Math.floor(z)); }
  load(biome) { this.biome = biome; this.epoch++; this.jobs.clear(); this.done.length = 0; this.near.fill(null); for (const k of this.key) k.fill(null); this.scars.length = 0; this.R.clearWorld(); }
  // Ask for whatever is missing around x, z. Returns how many chunks are still to come.
  want(x, z, budget = 3) {
    const now = performance.now(); for (const w of this.workers) if (!w.ok && w.busy && now - w.t0 > 5000) this.lose(w); // blocked without saying so
    const list = [];
    for (let lod = 0; lod < 2; lod++) {
      const s = lod ? N * 4 : N, cx = Math.round(x / s), cz = Math.round(z / s), key = this.key[lod];
      for (let j = -8; j < 8; j++) for (let i = -8; i < 8; i++) {
        const gx = cx + i, gz = cz + j, slot = (gx & 15) + GRID * (gz & 15), k = gx + ',' + gz;
        if (key[slot] === k) continue; const d = Math.hypot((gx + 0.5) * s - x, (gz + 0.5) * s - z); list.push([d * (lod ? 0.42 : 1), lod, gx, gz, slot, k]);
      }
    }
    let pending = this.jobs.size + this.done.length; if (!list.length) return pending;
    list.sort((a, b) => a[0] - b[0]); const cap = this.workers.length ? this.workers.length * 3 : 999;
    let room = cap - this.jobs.size;
    for (const [, lod, gx, gz, slot, k] of list) {
      if (room-- <= 0 || (!this.workers.length && performance.now() - now > budget)) break; this.key[lod][slot] = k; const id = ++this.id, j = { lod, gx, gz, slot, ep: this.epoch };
      if (this.workers.length) { const w = this.workers.reduce((a, b) => (a.busy <= b.busy ? a : b)); if (!w.t0) w.t0 = now; w.busy++; j.w = w; this.jobs.set(id, j); w.postMessage([id, this.biome, lod, gx, gz]); }
      else { this.jobs.set(id, j); this.finish(id, genChunk(this.biome, lod, gx, gz)); }
    }
    return pending + list.length;
  }
  finish(id, data) { const j = this.jobs.get(id); if (!j) return; this.jobs.delete(id); if (j.ep === this.epoch) this.done.push([j, data]); }
  upload(max) { // spread uploads over frames
    let n = 0; while (this.done.length && n < max) { const [j, d] = this.done.shift(); if (!j.lod) this.near[j.slot] = d.vox; this.R.uploadChunk(j.lod, j.slot, j.gx, j.gz, d); n++; } return n;
  }
  cool(dt) { for (const s of this.scars) s.hot *= Math.exp(-dt * 0.9); }
  set(x, y, z, m) { const c = this.near[((x >> 5) & 15) + GRID * ((z >> 5) & 15)]; if (c) c[(x & 31) + N * (y + H * (z & 31))] = m; }
  // Blow a hole and return the bits knocked loose
  carve(cx, cy, cz, r) {
    const x0 = Math.floor(cx - r), y0 = Math.max(2, Math.floor(cy - r)), z0 = Math.floor(cz - r), x1 = Math.floor(cx + r), y1 = Math.min(H - 1, Math.floor(cy + r)), z1 = Math.floor(cz + r), loose = [];
    if (y1 < y0) return loose;
    for (let z = z0; z <= z1; z++) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const m = this.at(x, y, z); if (!m) continue; const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy, z + 0.5 - cz) + Math.random() * 1.2;
      if (d < r - 1) { this.set(x, y, z, 0); loose.push(x + 0.5, y + 0.5, z + 0.5, m); } else if (d < r) this.set(x, y, z, Math.random() < 0.04 ? M.ember : M.scorch);
    }
    if (loose.length) { this.R.dent(cx, cy, cz, r); this.scars.push({ p: [cx, cy, cz], r: r * 1.25 + 0.6, hot: 1 }); if (this.scars.length > 14) this.scars.shift(); } return loose;
  }
}
