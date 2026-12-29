// WebGL2 renderer. See shaders.js for what each pass does.
import * as S from './shaders.js';
import { paletteData } from './palette.js';
import { H, N } from './gen.js';

const W = 512, FH = H / 4;

export const MAX_OBJ = 48, MAX_CUBE = 2600, MAX_SHOT = 1100;
const HALT = Array.from({ length: 32 }, (_, i) => {
  const h = (b) => { let f = 1, r = 0, k = i + 1; while (k) { f /= b; r += f * (k % b); k = Math.floor(k / b); } return r - 0.5; };
  return [h(2), h(3)];
});

function cloudMap() { // smooth tiling noise, contrast stretched to fill the byte
  const n = 256, a = new Float32Array(n * n), h = (x, y, s) => { let v = Math.imul(x * 374761393 + y * 668265263 + s * 1274126177, 1274126177); v ^= v >>> 13; v = Math.imul(v, 0x85ebca6b); return ((v ^ (v >>> 16)) >>> 0) / 4294967296; };
  for (const [c, w, s] of [[32, 1, 1], [16, 0.55, 2], [8, 0.26, 3], [4, 0.1, 4]]) { const m = n / c; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const ix = Math.floor(x / c), iy = Math.floor(y / c); let u = x / c - ix, v = y / c - iy; u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v); const X = (ix + 1) % m, Y = (iy + 1) % m, p = h(ix, iy, s), q = h(X, iy, s), r = h(ix, Y, s), t = h(X, Y, s); a[y * n + x] += w * (p + (q - p) * u + (r - p + (p - q - r + t) * u) * v); } }
  let lo = 9, hi = -9; for (const v of a) { lo = Math.min(lo, v); hi = Math.max(hi, v); } const out = [Uint8Array.from(a, (v) => (v - lo) / (hi - lo) * 255)];
  for (let l = 1; l < 3; l++) { const s = out[l - 1], w = n >> l; out.push(Uint8Array.from({ length: w * w }, (_, i) => { const p = (i % w) * 2 + (i / w | 0) * w * 4; return Math.max(s[p], s[p + 1], s[p + w * 2], s[p + w * 2 + 1]); })); } // the thickest cloud in each block
  return out;
}

export class Renderer {
  constructor(canvas) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance', desynchronized: false });
    if (!gl) throw new Error('webgl2');
    if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) throw new Error('float');
    if (gl.getParameter(gl.MAX_3D_TEXTURE_SIZE) < W) throw new Error('size');
    this.par = gl.getExtension('KHR_parallel_shader_compile');
    this.gl = gl; this.canvas = canvas; this.pr = {};
    this.frame = 0; this.seed = 0; this.gc = null; this.reset = 1; this.scale = 0; this.q = 1;
    this.objData = new Float32Array(8 * 4 * MAX_OBJ); this.sph = new Float32Array(4 * MAX_OBJ); this.lo = [0, 0, 0]; this.hi = [0, 0, 0];
    this.freeSmall = []; this.freeBig = [];
    for (let y = 1; y < 4; y++) for (let z = 0; z < 4; z++) for (let x = 0; x < 4; x++) this.freeSmall.push([x * 32, y * 16, z * 32]);
    for (let z = 0; z < 2; z++) for (let x = 0; x < 2; x++) this.freeBig.push([x * 64, 0, z * 64]);
  }
  async compile(tick) {
    const gl = this.gl, list = {
      terrain: [S.FULL, S.G_TERRAIN], obj: [S.G_OBJ_VS, S.G_OBJ], cube: [S.G_CUBE_VS, S.G_CUBE], probe: [S.FULL, S.PROBE], beam: [S.FULL, S.BEAM], shaft: [S.FULL, S.SHAFT], light: [S.FULL, S.LIGHT],
      ripple: [S.FULL, S.RIPPLE], taa: [S.FULL, S.TAA], lens: [S.FULL, S.LENS], shot: [S.SHOT_VS, S.SHOT], down: [S.FULL, S.DOWN], up: [S.FULL, S.UP], final: [S.FULL, S.FINAL],
    };
    const jobs = Object.entries(list).map(([k, [v, f]]) => {
      const p = gl.createProgram(), sh = [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]].map(([t, src]) => { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s); return s; });
      gl.linkProgram(p); return { k, p, sh };
    });
    let done = 0;
    for (const j of jobs) {
      if (this.par) while (!gl.getProgramParameter(j.p, this.par.COMPLETION_STATUS_KHR) && !gl.isContextLost()) await new Promise((r) => setTimeout(r, 16));
      if (!gl.getProgramParameter(j.p, gl.LINK_STATUS)) throw new Error(j.k + ': ' + j.sh.map((s) => gl.getShaderInfoLog(s)).join(' ') + gl.getProgramInfoLog(j.p));
      this.pr[j.k] = { p: j.p, u: new Map() };
      tick?.(++done / jobs.length);
      await new Promise((r) => setTimeout(r, 0));
    }
    this.setup();
  }
  tex(target, int, w, h, d, o = {}) {
    const gl = this.gl, t = gl.createTexture(); gl.bindTexture(target, t);
    if (target === gl.TEXTURE_3D) gl.texStorage3D(target, o.levels || 1, int, w, h, d); else gl.texStorage2D(target, o.levels || 1, int, w, h);
    const f = o.linear ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, f);
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, o.levels ? (o.linear ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST_MIPMAP_NEAREST) : f);
    const wr = o.repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, wr); gl.texParameteri(target, gl.TEXTURE_WRAP_T, wr);
    return t;
  }
  fbo(cols, depth) {
    const gl = this.gl, f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    cols.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
    if (depth) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
    gl.drawBuffers(cols.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    return f;
  }
  setup() {
    const gl = this.gl, T2 = gl.TEXTURE_2D, T3 = gl.TEXTURE_3D;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.vox = this.tex(T3, gl.R8, W, H, W, { levels: 6 }); this.farV = this.tex(T3, gl.R8, W, FH, W, { levels: 4 });
    this.mod = this.tex(T3, gl.R8, 128, 64, 128);
    this.pal = this.tex(T2, gl.RGBA8, 256, 3); gl.texSubImage2D(T2, 0, 0, 0, 256, 3, gl.RGBA, gl.UNSIGNED_BYTE, paletteData);
    this.obj = this.tex(T2, gl.RGBA32F, 8, MAX_OBJ);
    this.cloud = this.tex(T2, gl.R8, 256, 256, 0, { linear: 1, repeat: 1, levels: 3 }); cloudMap().forEach((a, l) => gl.texSubImage2D(T2, l, 0, 0, 256 >> l, 256 >> l, gl.RED, gl.UNSIGNED_BYTE, a));
    this.gi = [0, 1].map(() => { const t = [0, 1, 2, 3].map(() => this.tex(T2, gl.RGBA16F, 1024, 128)); return { t, f: this.fbo(t) }; });
    this.rip = [0, 1].map(() => { const t = this.tex(T2, gl.RG16F, 512, 512, 0, { linear: 1, repeat: 1 }); return { t, f: this.fbo([t]) }; });
    for (const f of [this.gi[0].f, this.gi[1].f, this.rip[0].f, this.rip[1].f]) { gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); }
    this.vao0 = gl.createVertexArray();
    const inst = (n, max) => {
      const v = gl.createVertexArray(), b = gl.createBuffer(); gl.bindVertexArray(v); gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, max * n * 16, gl.DYNAMIC_DRAW);
      for (let i = 0; i < n; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, n * 16, i * 16); gl.vertexAttribDivisor(i, 1); }
      return { v, b, n };
    };
    this.cubeI = inst(4, MAX_CUBE); this.shotI = inst(4, MAX_SHOT);
    gl.bindVertexArray(null);
  }
  resize(w, h, scale) {
    w = Math.max(16, Math.round(w)); h = Math.max(16, Math.round(h));
    const gl = this.gl, T2 = gl.TEXTURE_2D, rw = Math.max(16, Math.round(w * scale)), rh = Math.max(16, Math.round(h * scale));
    const drop = (a) => a?.forEach((o) => { if (o.t) gl.deleteTexture(o.t); if (o.f) gl.deleteFramebuffer(o.f); });
    if (w !== this.w || h !== this.h) {
      this.w = w; this.h = h; this.canvas.width = w; this.canvas.height = h;
      drop(this.hist); drop(this.scene && [this.scene]); drop(this.bl);
      const mk = (a, b) => { const t = this.tex(T2, gl.RGBA16F, a, b, 0, { linear: 1 }); return { t, f: this.fbo([t]), w: a, h: b }; };
      this.hist = [mk(w, h), mk(w, h)]; this.scene = mk(w, h); this.bl = [];
      for (let i = 0, a = w >> 1, b = h >> 1; i < 6 && a > 7 && b > 7; i++, a >>= 1, b >>= 1) this.bl.push(mk(a, b));
      this.reset = 1; this.rw = 0;
    }
    if (rw !== this.rw || rh !== this.rh) {
      this.rw = rw; this.rh = rh;
      drop(this.low);
      const g0 = this.tex(T2, gl.RGBA8, rw, rh), g1 = this.tex(T2, gl.RGBA8, rw, rh), g2 = this.tex(T2, gl.RGBA16F, rw, rh), gd = this.tex(T2, gl.DEPTH_COMPONENT24, rw, rh), c = this.tex(T2, gl.RGBA16F, rw, rh);
      const sw = Math.ceil(rw / 4), sh = Math.ceil(rh / 4), sf = this.tex(T2, gl.R8, sw, sh, 0, { linear: 1 }), bw = Math.ceil(rw / 8), bh = Math.ceil(rh / 8), bt = this.tex(T2, gl.R16F, bw, bh);
      this.low = [{ t: g0, f: this.fbo([g0, g1, g2], gd) }, { t: g1 }, { t: g2 }, { t: gd }, { t: c, f: this.fbo([c]) }, { t: sf, f: this.fbo([sf]), w: sw, h: sh }, { t: bt, f: this.fbo([bt]), w: bw, h: bh }];
    }
    this.scale = scale;
  }
  // ---- uploads ----
  uploadChunk(lod, i, k, data) {
    const gl = this.gl; gl.bindTexture(gl.TEXTURE_3D, lod ? this.farV : this.vox); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    data.forEach((a, l) => { const n = N >> l; gl.texSubImage3D(gl.TEXTURE_3D, l, i * n, 0, k * n, n, (lod ? FH : H) >> l, n, gl.RED, gl.UNSIGNED_BYTE, a); });
  }
  uploadBox(world, x0, y0, z0, w, h, d) { // a crater; one voxel row at a time where it crosses the window's seam
    const gl = this.gl; gl.bindTexture(gl.TEXTURE_3D, this.vox); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const a = x0 & 511, w1 = Math.min(w, W - a), parts = w1 < w ? [[a, 0, w1], [0, w1, w - w1]] : [[a, 0, w]];
    for (const [tx, ox, pw] of parts) for (let z = 0; z < d; z++) {
      const buf = new Uint8Array(pw * h); for (let y = 0; y < h; y++) for (let x = 0; x < pw; x++) buf[x + pw * y] = world.at(x0 + ox + x, y0 + y, z0 + z);
      gl.texSubImage3D(gl.TEXTURE_3D, 0, tx, y0, (z0 + z) & 511, pw, h, 1, gl.RED, gl.UNSIGNED_BYTE, buf);
    }
  }
  alloc(w, h, d) {
    const big = w > 32 || h > 16 || d > 32, l = big ? this.freeBig : this.freeSmall;
    const s = l.pop(); return s ? { base: s, big } : null;
  }
  release(s) { if (s) (s.big ? this.freeBig : this.freeSmall).push(s.base); }
  uploadModel(slot, a, w, h, d) {
    const gl = this.gl, [x, y, z] = slot.base; gl.bindTexture(gl.TEXTURE_3D, this.mod); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage3D(gl.TEXTURE_3D, 0, x, y, z, w, h, d, gl.RED, gl.UNSIGNED_BYTE, a);
  }
  // ---- helpers ----
  use(k) { this.cur = this.pr[k]; this.gl.useProgram(this.cur.p); this.unit = 0; }
  L(n) { let l = this.cur.u.get(n); if (l === undefined) { l = this.gl.getUniformLocation(this.cur.p, n); this.cur.u.set(n, l); } return l; }
  f(n, ...v) { const l = this.L(n), g = this.gl; if (l === null) return; v.length === 1 ? g.uniform1f(l, v[0]) : v.length === 2 ? g.uniform2f(l, ...v) : v.length === 3 ? g.uniform3f(l, ...v) : g.uniform4f(l, ...v); }
  i(n, v) { const l = this.L(n); if (l !== null) this.gl.uniform1i(l, v); }
  t(n, t, target = this.gl.TEXTURE_2D) { const l = this.L(n), g = this.gl; if (l === null) return; g.activeTexture(g.TEXTURE0 + this.unit); g.bindTexture(target, t); g.uniform1i(l, this.unit++); }
  cam(s) {
    const c = s.cam, p = s.prev, ox = s.ox, oz = s.oz;
    this.f('uCam', c.p[0] - ox, c.p[1], c.p[2] - oz); this.f('uR', ...c.R); this.f('uU', ...c.U); this.f('uF', ...c.F); this.f('uP', c.fx, c.fy, this.A, this.B);
    this.f('uPCam', p.p[0] - ox, p.p[1], p.p[2] - oz); this.f('uPR', ...p.R); this.f('uPU', ...p.U); this.f('uPF', ...p.F); this.f('uPP', p.fx, p.fy);
    this.f('uJit', ...this.jit); this.f('uRes', this.rw, this.rh); this.f('uTime', s.time % 1000); this.i('uFrame', this.frame); this.i('uQ', this.q);
  }
  env(e) { this.f('uSunD', ...e.sun); this.f('uSunC', ...e.sunC); this.f('uSunR', e.sunR); this.f('uSkyZ', ...e.skyZ); this.f('uSkyH', ...e.skyH); this.f('uSky2', e.cloud, e.stars, Math.cos(e.disc), e.glare); this.t('uCloud', this.cloud); }
  vol(s) { this.t('uVox', this.vox, this.gl.TEXTURE_3D); this.t('uFar', this.farV, this.gl.TEXTURE_3D); this.f('uWin', ...s.win); this.f('uTop', s.top); this.t('uPal', this.pal); this.t('uMod', this.mod, this.gl.TEXTURE_3D); this.t('uObj', this.obj); this.i('uObjN', this.objN);
    const l = this.objN ? this.L('uOS[0]') : null; if (l !== null) { this.gl.uniform4fv(l, this.sph, 0, this.objN * 4); this.f('uOA', ...this.lo); this.f('uOB', ...this.hi); } }
  target(f, w, h) { const g = this.gl; g.bindFramebuffer(g.FRAMEBUFFER, f); g.viewport(0, 0, w, h); }
  tri() { this.gl.drawArrays(this.gl.TRIANGLES, 0, 3); }
  // ---- one frame ----
  render(s) {
    const g = this.gl, near = 1.2, far = 1400;
    if (g.isContextLost()) return;
    this.A = (far + near) / (far - near); this.B = -2 * far * near / (far - near);
    const j = HALT[this.frame % 32]; this.jit = [j[0] * 2 / this.rw, j[1] * 2 / this.rh];
    this.objN = Math.min(s.objs.length, MAX_OBJ);
    const d = this.objData, lo3 = this.lo.fill(1e9), hi3 = this.hi.fill(-1e9);
    for (let i = 0; i < this.objN; i++) {
      const o = s.objs[i], b = o.slot.base, k = i * 32, x = o.pos[0] - s.ox, y = o.pos[1], z = o.pos[2] - s.oz, r = o.rad;
      d[k] = x; d[k + 1] = y; d[k + 2] = z; d[k + 3] = r; d[k + 4] = o.q[0]; d[k + 5] = o.q[1]; d[k + 6] = o.q[2]; d[k + 7] = o.q[3];
      d[k + 8] = b[0]; d[k + 9] = b[1]; d[k + 10] = b[2]; d[k + 11] = o.scale; d[k + 12] = o.w; d[k + 13] = o.h; d[k + 14] = o.d; d[k + 15] = o.flash || 0;
      d[k + 16] = o.com[0]; d[k + 17] = o.com[1]; d[k + 18] = o.com[2]; d[k + 19] = o.glow ?? 1; d[k + 20] = o.ppos[0] - s.ox; d[k + 21] = o.ppos[1]; d[k + 22] = o.ppos[2] - s.oz; d[k + 23] = 0;
      d[k + 24] = o.pq[0]; d[k + 25] = o.pq[1]; d[k + 26] = o.pq[2]; d[k + 27] = o.pq[3];
      this.sph.set(d.subarray(k, k + 4), i * 4);
      lo3[0] = Math.min(lo3[0], x - r); lo3[1] = Math.min(lo3[1], y - r); lo3[2] = Math.min(lo3[2], z - r); hi3[0] = Math.max(hi3[0], x + r); hi3[1] = Math.max(hi3[1], y + r); hi3[2] = Math.max(hi3[2], z + r);
    }
    g.activeTexture(g.TEXTURE0); g.bindTexture(g.TEXTURE_2D, this.obj);
    if (this.objN) g.texSubImage2D(g.TEXTURE_2D, 0, 0, 0, 8, this.objN, g.RGBA, g.FLOAT, d, 0);
    const up = (I, a, n) => { if (n) { g.bindBuffer(g.ARRAY_BUFFER, I.b); g.bufferSubData(g.ARRAY_BUFFER, 0, a, 0, n * I.n * 4); } };
    up(this.cubeI, s.cubes, s.nCubes); up(this.shotI, s.shots, s.nShots);
    g.disable(g.DEPTH_TEST); g.disable(g.BLEND); g.disable(g.CULL_FACE); g.disable(g.SCISSOR_TEST); g.depthMask(false);

    g.bindVertexArray(this.vao0);

    // water
    const nd = Math.min(14, s.drops.length); this.quiet = nd || s.calm ? 0 : (this.quiet || 0) + 1;
    if (this.quiet < 300) { // once the water has settled there is nothing to work out
    this.use('ripple'); this.rip.reverse(); this.target(this.rip[0].f, 512, 512); this.t('uT', this.rip[1].t);
    for (let i = 0; i < nd; i++) this.f(`uDrop[${i}]`, ...s.drops[i]);
    this.i('uN', nd); this.f('uClear', 0, s.calm ? 2 : 0); this.tri();
    }

    // probes: those in view and new ones first, settled and unseen ones less often
    const X = s.cam.p[0] - s.ox + s.cam.F[0] * 40, Z = s.cam.p[2] - s.oz + s.cam.F[2] * 40, gc = [Math.round(X / 4), Math.round(Z / 4), Math.round(X / 16), Math.round(Z / 16)];
    const w4 = (v, o, k) => v - o / k, gp = this.gc ? [w4(this.gc[0], s.ox - this.go[0], 4), w4(this.gc[1], s.oz - this.go[1], 4), w4(this.gc[2], s.ox - this.go[0], 16), w4(this.gc[3], s.oz - this.go[1], 16)] : gc.map((v) => v + 9999);
    this.gc = gc; this.go = [s.ox, s.oz]; g.viewport(0, 0, 1024, 128);
    for (let i = 0; i < (s.warm || (this.q > 1 ? 2 : 1)); i++) {
      this.seed++; this.gi.reverse(); this.use('probe'); this.cam(s); this.env(s.env); this.vol(s); this.target(this.gi[0].f, 1024, 128); for (let k = 0; k < 4; k++) this.t('uE' + k, this.gi[1].t[k]);
      this.f('uGc', ...gc); this.f('uGp', ...(i ? gc : gp)); this.i('uSeed', this.seed); this.i('uStride', s.warm ? 1 : [6, 3, 2][this.q]); this.f('uAmb', ...s.amb); this.tri();
    }
    if (s.probeOnly) { this.frame++; return; }

    // G-buffer
    const lo = this.low, bm = lo[6]; this.use('beam'); this.target(bm.f, bm.w, bm.h); this.cam(s); this.vol(s); this.tri();
    this.target(lo[0].f, this.rw, this.rh); g.enable(g.DEPTH_TEST); g.depthMask(true); g.depthFunc(g.LESS); g.clearDepth(1); g.clear(g.DEPTH_BUFFER_BIT);
    g.depthFunc(g.ALWAYS); this.use('terrain'); this.cam(s); this.vol(s); this.t('uBeam', bm.t); this.tri(); g.depthFunc(g.LESS);
    if (this.objN) { this.use('obj'); this.cam(s); this.vol(s); g.enable(g.CULL_FACE); g.cullFace(g.FRONT); g.drawArraysInstanced(g.TRIANGLES, 0, 36, this.objN); g.disable(g.CULL_FACE); }
    if (s.nCubes) { this.use('cube'); this.cam(s); g.bindVertexArray(this.cubeI.v); g.drawArraysInstanced(g.TRIANGLES, 0, 36, s.nCubes); g.bindVertexArray(this.vao0); }
    g.disable(g.DEPTH_TEST); g.depthMask(false);

    // light shafts
    const e = s.env, sf = lo[5];
    if (this.q && e.fog[3] > 0) { this.use('shaft'); this.target(sf.f, sf.w, sf.h); this.cam(s); this.vol(s); this.f('uSunD', ...e.sun); this.t('gD', lo[3].t); this.tri(); }

    // lighting
    this.use('light'); this.target(lo[4].f, this.rw, this.rh); this.cam(s); this.env(e); this.vol(s);
    this.t('g0', lo[0].t); this.t('g1', lo[1].t); this.t('g2', lo[2].t); this.t('gD', lo[3].t);
    for (let i = 0; i < 4; i++) this.t('uE' + i, this.gi[0].t[i]); this.t('uRip', this.rip[0].t); this.t('uShaft', sf.t); this.f('uShS', 0.25 / sf.w, 0.25 / sf.h); this.f('uGc', ...gc);
    const nl = Math.min(12, s.lights.length);
    for (let i = 0; i < nl; i++) { const l = s.lights[i]; this.f(`uLP[${i}]`, l.p[0] - s.ox, l.p[1], l.p[2] - s.oz, l.r); this.f(`uLC[${i}]`, l.c[0] * l.i, l.c[1] * l.i, l.c[2] * l.i); }
    this.i('uLN', nl); this.f('uFog', ...e.fog); this.f('uAmb', ...s.amb); this.f('uVeil', ...s.veil); this.f('uWhite', s.white); this.f('uAbs', ...e.abs); this.f('uScat', ...e.scat); this.f('uFill', e.fill); this.f('uCaus', e.caus); this.tri();

    // temporal upscale to full size
    this.hist.reverse(); this.use('taa'); this.target(this.hist[0].f, this.w, this.h);
    this.t('uCur', lo[4].t); this.t('uVel', lo[2].t); this.t('uDep', lo[3].t); this.t('uHist', this.hist[1].t);
    this.f('uRes', this.rw, this.rh); this.f('uOut', this.w, this.h); this.f('uJpx', ...j); this.f('uReset', this.reset || s.cut ? 1 : 0); this.reset = 0; this.tri();

    this.use('lens'); this.target(this.scene.f, this.w, this.h); this.t('uT', this.hist[0].t); this.f('uRush', ...s.rush); this.tri();
    if (s.nShots) { this.use('shot'); this.cam(s); this.t('uDep', lo[3].t); this.f('uOut', this.w, this.h); this.f('uBoost', (1.7 / e.exp) * (1 - s.white)); g.enable(g.BLEND); g.blendFunc(g.ONE, g.ONE_MINUS_SRC_ALPHA); g.bindVertexArray(this.shotI.v); g.drawArraysInstanced(g.TRIANGLE_STRIP, 0, 4, s.nShots); g.disable(g.BLEND); g.bindVertexArray(this.vao0); }

    // bloom
    this.use('down'); let src = this.scene;
    this.bl.forEach((b, i) => { this.unit = 0; this.target(b.f, b.w, b.h); this.t('uT', src.t); this.f('uPx', 1 / src.w, 1 / src.h); this.f('uFirst', i ? 0 : 1); this.tri(); src = b; });
    this.use('up'); g.enable(g.BLEND); g.blendFunc(g.CONSTANT_ALPHA, g.ONE_MINUS_CONSTANT_ALPHA); g.blendColor(0, 0, 0, 0.62);
    for (let i = this.bl.length - 2; i >= 0; i--) { const b = this.bl[i], c = this.bl[i + 1]; this.unit = 0; this.target(b.f, b.w, b.h); this.t('uT', c.t); this.f('uPx', 1 / c.w, 1 / c.h); this.f('uK', 1); this.tri(); }
    g.disable(g.BLEND);

    this.use('final'); this.target(null, this.w, this.h); this.t('uT', this.scene.t); this.t('uB', this.bl[0].t); this.f('uOut', this.w, this.h);
    this.f('uExp', e.exp * (s.expK ?? 1)); this.f('uSat', e.sat); this.f('uTint', ...e.tint); this.f('uBloom', e.bloom); this.f('uTime', s.time % 100); this.f('uHurt', s.hurt || 0);
    for (let i = 0; i < 4; i++) { const w = s.shocks[i]; this.f(`uSh[${i}]`, ...(w || [0, 0, 0, 0])); }
    this.tri(); this.frame++;
  }
}
