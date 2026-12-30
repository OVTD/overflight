// WebGL2 renderer. See shaders.js for what each pass does.
import * as S from './shaders.js';
import { paletteData } from './palette.js';
import { KIND, N, H, VERTS, STRIDE } from './gen.js';
import { hull, HULLS } from './hulls.js';
import { PROPS } from './props.js';
import { ambient } from './env.js';

export const MAX_OBJ = 64, MAX_CUBE = 2600, MAX_SHOT = 1100;
const HALT = Array.from({ length: 32 }, (_, i) => { const h = (b) => { let f = 1, r = 0, k = i + 1; while (k) { f /= b; r += f * (k % b); k = Math.floor(k / b); } return r - 0.5; }; return [h(2), h(3)]; });
const REACH = [36, 112, 340, 1000], EVERY = [1, 1, 3, 10]; // shadow maps: half width of each, and how many frames each one lasts
const FACE = [[[0, 0, -1], [0, -1, 0], [1, 0, 0]], [[0, 0, 1], [0, -1, 0], [-1, 0, 0]], [[1, 0, 0], [0, 0, 1], [0, 1, 0]], [[1, 0, 0], [0, 0, -1], [0, -1, 0]], [[1, 0, 0], [0, -1, 0], [0, 0, 1]], [[-1, 0, 0], [0, -1, 0], [0, 0, -1]]]; // right, up and forward for each side of the panorama
const MOD = [256, 64, 256]; // room for what is left of each hull: 64 blocks of 64 x 16 x 64
const SEE = { [KIND.lamp]: 260, [KIND.bush]: 330, [KIND.boulder]: 420, [KIND.car]: 240 }, LEAFY = new Set([KIND.conifer, KIND.leafy, KIND.park, KIND.bush]);

function cloudMap() { // smooth tiling noise, contrast stretched to fill the byte
  const n = 256, a = new Float32Array(n * n), h = (x, y, s) => { let v = Math.imul(x * 374761393 + y * 668265263 + s * 1274126177, 1274126177); v ^= v >>> 13; v = Math.imul(v, 0x85ebca6b); return ((v ^ (v >>> 16)) >>> 0) / 4294967296; };
  for (const [c, w, s] of [[32, 1, 1], [16, 0.55, 2], [8, 0.26, 3], [4, 0.1, 4]]) { const m = n / c; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const ix = Math.floor(x / c), iy = Math.floor(y / c); let u = x / c - ix, v = y / c - iy; u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v); const X = (ix + 1) % m, Y = (iy + 1) % m, p = h(ix, iy, s), q = h(X, iy, s), r = h(ix, Y, s), t = h(X, Y, s); a[y * n + x] += w * (p + (q - p) * u + (r - p + (p - q - r + t) * u) * v); } }
  let lo = 9, hi = -9; for (const v of a) { lo = Math.min(lo, v); hi = Math.max(hi, v); } return Uint8Array.from(a, (v) => (v - lo) / (hi - lo) * 255);
}
const mul = (a, b) => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3]; return o; };

export class Renderer {
  constructor(canvas) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance', desynchronized: false });
    if (!gl) throw new Error('webgl2');
    if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) throw new Error('float');
    this.par = gl.getExtension('KHR_parallel_shader_compile'); this.aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    this.gl = gl; this.canvas = canvas; this.pr = {}; this.frame = 0; this.reset = 1; this.scale = 0; this.q = 1; this.chunks = [new Map(), new Map()]; this.free = [];
    for (let y = 0; y < 4; y++) for (let z = 0; z < 4; z++) for (let x = 0; x < 4; x++) this.free.push([x * 64, y * 16, z * 64]);
    this.bin = {}; this.pool = new Float32Array(8 * 4096); this.used = 0; this.casc = REACH.map((r) => ({ r, c: [0, 0, 0], draws: null, at: -99 })); this.planes = [];
  }
  async compile(tick) {
    const gl = this.gl, list = { probe: 0 }; delete list.probe;
    for (const [k, v] of Object.entries({ ground: S.GROUND, block: S.BLOCK, prop: S.PROP, craft: S.CRAFT, chip: S.CHIP })) { list[k + 'G'] = v.g; if (k !== 'chip') { list[k + 'R'] = v.r; list[k + 'S'] = v.s; } }
    for (const [k, v] of Object.entries({ bake: S.BAKE, bakeNz: S.BAKE_NZ, bakeN3: S.BAKE_N3, occlude: S.OCCLUDE, soften: S.SOFTEN, shaft: S.SHAFT, clouds: S.CLOUDS, envsky: S.ENVSKY, light: S.LIGHT, air: S.AIR, mirsky: S.MIRSKY, ripple: S.RIPPLE, taa: S.TAA, lens: S.LENS, down: S.DOWN, up: S.UP, final: S.FINAL })) list[k] = [S.FULL, v];
    list.shot = [S.SHOT_VS, S.SHOT]; list.puff = [S.PUFF_VS, S.PUFF];
    const jobs = Object.entries(list).map(([k, [v, f]]) => {
      const p = gl.createProgram(), sh = [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]].map(([t, src]) => { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s); return s; });
      gl.linkProgram(p); return { k, p, sh };
    });
    let done = 0;
    for (const j of jobs) {
      if (this.par) while (!gl.getProgramParameter(j.p, this.par.COMPLETION_STATUS_KHR) && !gl.isContextLost()) await new Promise((r) => setTimeout(r, 16));
      if (!gl.getProgramParameter(j.p, gl.LINK_STATUS)) throw new Error(j.k + ': ' + j.sh.map((s) => gl.getShaderInfoLog(s)).join(' ') + gl.getProgramInfoLog(j.p));
      this.pr[j.k] = { p: j.p, u: new Map() }; tick?.(++done / jobs.length); await new Promise((r) => setTimeout(r, 0));
    }
    this.setup();
  }
  tex(target, int, w, h, d, o = {}) {
    const gl = this.gl, t = gl.createTexture(), flat = target === gl.TEXTURE_2D; gl.bindTexture(target, t);
    if (flat) gl.texStorage2D(target, o.levels || 1, int, w, h); else gl.texStorage3D(target, o.levels || 1, int, w, h, d);
    const f = o.linear ? gl.LINEAR : gl.NEAREST; gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, f); gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, o.levels ? gl.LINEAR_MIPMAP_LINEAR : f);
    const wr = o.repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE; gl.texParameteri(target, gl.TEXTURE_WRAP_S, wr); gl.texParameteri(target, gl.TEXTURE_WRAP_T, wr); if (target === gl.TEXTURE_3D) gl.texParameteri(target, gl.TEXTURE_WRAP_R, wr);
    if (o.shadow) { gl.texParameteri(target, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE); gl.texParameteri(target, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL); }
    if (o.levels && this.aniso) gl.texParameterf(target, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(o.aniso || 1, gl.getParameter(this.aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    return t;
  }
  fbo(cols, depth) {
    const gl = this.gl, f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    cols.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0)); if (depth) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
    gl.drawBuffers(cols.length ? cols.map((_, i) => gl.COLOR_ATTACHMENT0 + i) : [gl.NONE]); return f;
  }
  buf(target, data, use = this.gl.STATIC_DRAW) { const b = this.gl.createBuffer(); this.gl.bindBuffer(target, b); this.gl.bufferData(target, data, use); return b; }
  mesh(m, many) { // a model ready to draw; attributes 3 and 4 are filled in per place when there are many
    const gl = this.gl, v = gl.createVertexArray(); gl.bindVertexArray(v); this.buf(gl.ARRAY_BUFFER, m.data); this.verts(); this.buf(gl.ELEMENT_ARRAY_BUFFER, m.index); if (many) for (const i of [3, 4]) { gl.enableVertexAttribArray(i); gl.vertexAttribDivisor(i, 1); } gl.bindVertexArray(null);
    return { v, n: m.count, t: m.index.BYTES_PER_ELEMENT === 2 ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT, data: m };
  }
  verts(ground) { const gl = this.gl; for (let i = 0; i < 3; i++) gl.enableVertexAttribArray(i); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, STRIDE, 0); gl.vertexAttribPointer(1, 4, gl.SHORT, true, STRIDE, 12); if (ground) gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, STRIDE, 20); else gl.vertexAttribIPointer(2, 4, gl.UNSIGNED_BYTE, STRIDE, 20); }
  setup() {
    const gl = this.gl, T2 = gl.TEXTURE_2D, T3 = gl.TEXTURE_3D, TA = gl.TEXTURE_2D_ARRAY; gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); this.vao0 = gl.createVertexArray(); gl.bindVertexArray(this.vao0); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    this.mod = this.tex(T3, gl.R8, ...MOD, { linear: 1 }); this.pal = this.tex(T2, gl.RGBA8, 256, 3); gl.texSubImage2D(T2, 0, 0, 0, 256, 3, gl.RGBA, gl.UNSIGNED_BYTE, paletteData);
    this.cloud = this.tex(T2, gl.R8, 256, 256, 0, { linear: 1, repeat: 1 }); gl.texSubImage2D(T2, 0, 0, 0, 256, 256, gl.RED, gl.UNSIGNED_BYTE, cloudMap());
    // surface detail and noise, drawn once
    const f = gl.createFramebuffer(), bake = (k, t, target, size, layers, set) => { this.use(k); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.viewport(0, 0, size, size); for (let i = 0; i < layers; i++) { if (target === T2) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, T2, t, 0); else gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, t, 0, i); set?.(i); this.tri(); } gl.bindTexture(target, t); gl.generateMipmap(target); return t; };
    this.det = bake('bake', this.tex(TA, gl.RGBA8, 512, 512, 8, { linear: 1, repeat: 1, levels: 10, aniso: 4 }), TA, 512, 8, (i) => this.i('uL', i));
    this.nz = bake('bakeNz', this.tex(T2, gl.RGBA8, 512, 512, 0, { linear: 1, repeat: 1, levels: 10 }), T2, 512, 1); this.n3 = bake('bakeN3', this.tex(T3, gl.RGBA8, 64, 64, 64, { linear: 1, repeat: 1, levels: 7 }), T3, 64, 64, (i) => this.f('uZ', (i + 0.5) / 64)); gl.deleteFramebuffer(f);
    this.rip = [0, 1].map(() => { const t = this.tex(T2, gl.RG16F, 512, 512, 0, { linear: 1, repeat: 1 }); return { t, f: this.fbo([t]) }; }); for (const r of this.rip) { gl.bindFramebuffer(gl.FRAMEBUFFER, r.f); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); }
    // one index list serves every patch of ground, at three densities
    const idx = []; this.dense = [1, 2, 4].map((s) => { const o = idx.length, at = (i, j) => i + 33 * j; for (let j = 0; j < 32; j += s) for (let i = 0; i < 32; i += s) { const a = at(i, j), b = at(i + s, j), c = at(i, j + s), d = at(i + s, j + s); if ((i / s + j / s) & 1) idx.push(a, c, b, b, c, d); else idx.push(a, c, d, a, d, b); } for (let e = 0; e < 4; e++) for (let i = 0; i < 32; i += s) { const p = (k) => (e === 0 ? at(k, 0) : e === 1 ? at(k, 32) : e === 2 ? at(0, k) : at(32, k)), q = (k) => 1089 + e * 33 + k, a = p(i), b = p(i + s), c = q(i), d = q(i + s); if (e === 0 || e === 3) idx.push(a, b, c, b, d, c); else idx.push(a, c, b, b, c, d); } return [o, idx.length - o]; });
    gl.bindVertexArray(null); this.groundIdx = this.buf(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx));
    this.hulls = {}; for (const n of HULLS) this.hulls[n] = this.mesh(hull(n)); this.props = {}; for (const [k, l] of Object.entries(PROPS())) this.props[k] = l.map((m) => this.mesh(m, true)); this.many = gl.createBuffer(); this.manySize = 0;
    const inst = (n, max) => { const v = gl.createVertexArray(), b = gl.createBuffer(); gl.bindVertexArray(v); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, max * n * 16, gl.DYNAMIC_DRAW); for (let i = 0; i < n; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, n * 16, i * 16); gl.vertexAttribDivisor(i, 1); } return { v, b, n }; };
    this.cubeI = inst(4, MAX_CUBE); this.shotI = inst(4, MAX_SHOT); this.puffI = inst(4, MAX_CUBE); gl.bindVertexArray(null);
  }
  resize(w, h, scale) {
    w = Math.max(16, Math.round(w)); h = Math.max(16, Math.round(h)); const gl = this.gl, T2 = gl.TEXTURE_2D, rw = Math.max(16, Math.round(w * scale)), rh = Math.max(16, Math.round(h * scale));
    const drop = (a) => a?.forEach((o) => { for (const t of [o.t, o.t2, o.d]) if (t) gl.deleteTexture(t); if (o.f) gl.deleteFramebuffer(o.f); });
    if (w !== this.w || h !== this.h) {
      this.w = w; this.h = h; this.canvas.width = w; this.canvas.height = h; drop(this.hist); drop(this.scene && [this.scene]); drop(this.bl);
      const mk = (a, b) => { const t = this.tex(T2, gl.RGBA16F, a, b, 0, { linear: 1 }); return { t, f: this.fbo([t]), w: a, h: b }; };
      this.hist = [mk(w, h), mk(w, h)]; this.scene = mk(w, h); this.bl = []; for (let i = 0, a = w >> 1, b = h >> 1; i < 6 && a > 7 && b > 7; i++, a >>= 1, b >>= 1) this.bl.push(mk(a, b)); this.reset = 1; this.rw = 0;
    }
    if (rw !== this.rw || rh !== this.rh || this.lq !== this.q) {
      this.rw = rw; this.rh = rh; this.lq = this.q; this.clear = false; drop(this.low && Object.values(this.low)); const mk = (int, a, b, o) => { a = Math.ceil(a); b = Math.ceil(b); const t = this.tex(T2, int, a, b, 0, o); return { t, f: this.fbo([t]), w: a, h: b }; };
      const g0 = this.tex(T2, gl.RGBA8, rw, rh), g1 = this.tex(T2, gl.RGB10_A2, rw, rh), g2 = this.tex(T2, gl.RGBA16F, rw, rh), gd = this.tex(T2, gl.DEPTH_COMPONENT24, rw, rh), a0 = this.tex(T2, gl.RGBA16F, rw, rh), a1 = this.tex(T2, gl.RGBA16F, rw, rh), ms = this.q > 1 ? 0.6 : this.q ? 0.5 : 0.36, mw = Math.ceil(rw * ms), mh = Math.ceil(rh * ms), mt = this.tex(T2, gl.RGBA16F, mw, mh, 0, { linear: 1, levels: 5 }), md = this.tex(T2, gl.DEPTH_COMPONENT24, mw, mh);
      this.low = { g0: { t: g0, f: this.fbo([g0, g1, g2], gd) }, g1: { t: g1 }, g2: { t: g2 }, gd: { t: gd }, lit: mk(gl.RGBA16F, rw, rh), air: { t: a0, t2: a1, f: this.fbo([a0, a1]) }, ao0: mk(gl.R8, rw / 2, rh / 2), ao: mk(gl.R8, rw / 2, rh / 2, { linear: 1 }), shaft: mk(gl.R8, rw / 4, rh / 4, { linear: 1 }), cl: mk(gl.RGBA16F, rw * (this.q > 1 ? 0.5 : 0.34), rh * (this.q > 1 ? 0.5 : 0.34), { linear: 1 }), mir: { t: mt, d: md, f: this.fbo([mt], md), w: mw, h: mh } };
    }
    const es = [64, 128, 192][this.q]; if (this.es !== es) { if (this.env) { gl.deleteTexture(this.env); this.envF.forEach((f) => gl.deleteFramebuffer(f)); gl.deleteRenderbuffer(this.envD); } this.es = es; this.envAt = -1; const C = gl.TEXTURE_CUBE_MAP; this.env = gl.createTexture(); gl.bindTexture(C, this.env); gl.texStorage2D(C, Math.floor(Math.log2(es)) + 1, gl.RGBA16F, es, es); gl.texParameteri(C, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(C, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      this.envD = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, this.envD); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, es, es); this.envF = FACE.map((_, i) => { const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + i, this.env, 0); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.envD); return f; }); }
    const ss = [1024, 1536, 2048][this.q]; if (this.ss !== ss) { if (this.sm) { gl.deleteTexture(this.sm); this.casc.forEach((c) => gl.deleteFramebuffer(c.f)); } this.ss = ss; this.sm = this.tex(gl.TEXTURE_2D_ARRAY, gl.DEPTH_COMPONENT24, ss, ss, 4, { linear: 1, shadow: 1 }); this.casc.forEach((c, i) => { c.f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, c.f); gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, this.sm, 0, i); gl.drawBuffers([gl.NONE]); c.at = -99; }); }
    this.scale = scale;
  }
  // ---- the world's pieces ----
  uploadChunk(lod, slot, gx, gz, c) {
    const gl = this.gl, S = lod ? N * 4 : N, k = this.chunks[lod].get(slot) || {}; Object.assign(k, { x: gx * S, z: gz * S, s: S, lo: c.lo, hi: c.hi, inst: c.inst, mesh: c.mesh, boxes: c.box.length / 12, big: c.big, live: true });
    if (c.mesh) { if (!k.v) { k.v = gl.createVertexArray(); gl.bindVertexArray(k.v); k.b = this.buf(gl.ARRAY_BUFFER, c.mesh, gl.DYNAMIC_DRAW); this.verts(true); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.groundIdx); gl.bindVertexArray(null); } else { gl.bindBuffer(gl.ARRAY_BUFFER, k.b); gl.bufferSubData(gl.ARRAY_BUFFER, 0, c.mesh); } }
    if (k.boxes) { if (!k.bv) { k.bv = gl.createVertexArray(); gl.bindVertexArray(k.bv); k.bb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, k.bb); for (let i = 0; i < 3; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 48, i * 16); gl.vertexAttribDivisor(i, 1); } gl.bindVertexArray(null); } gl.bindBuffer(gl.ARRAY_BUFFER, k.bb); gl.bufferData(gl.ARRAY_BUFFER, c.box, gl.STATIC_DRAW); }
    k.pad = 0; k.top = k.hi; for (let i = 0; i < c.inst.length; i += 8) { const t = c.inst[i + 7]; k.pad = Math.max(k.pad, t === KIND.arch ? 32 : t === KIND.bridge ? 24 : 12); k.top = Math.max(k.top, t === KIND.arch ? 52 : c.inst[i + 1] + 16); } this.chunks[lod].set(slot, k);
  }
  clearWorld() { for (const m of this.chunks) for (const k of m.values()) k.live = false; for (const c of this.casc) c.at = -99; }
  // A blast: scoop the ground out where it is open to the sky, blacken what is left, and fell what stood there.
  dent(x, y, z, r) {
    const gl = this.gl, R = r * 1.7 + 1.5; for (const k of this.chunks[0].values()) {
      if (!k.live || x < k.x - R || z < k.z - R || x > k.x + 32 + R || z > k.z + 32 + R) continue; const I = k.inst; for (let i = 0; i < I.length; i += 8) if (I[i + 7] <= KIND.boulder && I[i + 6] > 0 && Math.hypot(I[i] + k.x - x, I[i + 2] + k.z - z) < r + 0.7 && y > I[i + 1] - r && y < I[i + 1] + I[i + 6] + r) I[i + 6] = -1;
      if (!k.mesh) continue; const f = new Float32Array(k.mesh), n = new Int16Array(k.mesh), u = new Uint8Array(k.mesh), lx = x - k.x - 0.5, lz = z - k.z - 0.5; let hit = false;
      for (let j = Math.max(0, Math.floor(lz - R)); j <= Math.min(32, Math.ceil(lz + R)); j++) for (let i = Math.max(0, Math.floor(lx - R)); i <= Math.min(32, Math.ceil(lx + R)); i++) { const v = i + 33 * j, h = f[v * 6 + 1], d = Math.hypot(i - lx, j - lz), e = Math.hypot(d, (h - y) * 0.8); if (e > R) continue; hit = true; u[v * 24 + 23] = Math.max(u[v * 24 + 23], 255 * Math.min(1, (1 - e / R) * 2.2)); const q = r * r - d * d; if (q > 0 && n[v * 12 + 7] > 16000) f[v * 6 + 1] = Math.max(2, Math.min(h, y - Math.sqrt(q) * 0.62)); }
      if (!hit) continue; const H_ = (i, j) => f[(Math.min(32, Math.max(0, i)) + 33 * Math.min(32, Math.max(0, j))) * 6 + 1];
      for (let j = Math.max(1, Math.floor(lz - R) - 1); j <= Math.min(31, Math.ceil(lz + R) + 1); j++) for (let i = Math.max(1, Math.floor(lx - R) - 1); i <= Math.min(31, Math.ceil(lx + R) + 1); i++) { const nx = H_(i - 1, j) - H_(i + 1, j), nz = H_(i, j - 1) - H_(i, j + 1), l = 32767 / Math.hypot(nx, 2, nz), v = (i + 33 * j) * 12 + 6; n[v] = nx * l; n[v + 1] = 2 * l; n[v + 2] = nz * l; }
      gl.bindBuffer(gl.ARRAY_BUFFER, k.b); gl.bufferSubData(gl.ARRAY_BUFFER, 0, k.mesh);
    }
  }
  alloc() { const s = this.free.pop(); return s ? { base: s } : null; }
  release(s) { if (s) this.free.push(s.base); }
  uploadModel(slot, a, w, h, d) { const gl = this.gl, [x, y, z] = slot.base; gl.bindTexture(gl.TEXTURE_3D, this.mod); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texSubImage3D(gl.TEXTURE_3D, 0, x, y, z, w, h, d, gl.RED, gl.UNSIGNED_BYTE, a); }
  // ---- helpers ----
  use(k) { this.cur = this.pr[k]; this.gl.useProgram(this.cur.p); this.unit = 0; }
  L(n) { let l = this.cur.u.get(n); if (l === undefined) { l = this.gl.getUniformLocation(this.cur.p, n); this.cur.u.set(n, l); } return l; }
  f(n, ...v) { const l = this.L(n), g = this.gl; if (l === null) return; v.length === 1 ? g.uniform1f(l, v[0]) : v.length === 2 ? g.uniform2f(l, ...v) : v.length === 3 ? g.uniform3f(l, ...v) : g.uniform4f(l, ...v); }
  i(n, v) { const l = this.L(n); if (l !== null) this.gl.uniform1i(l, v); }
  m4(n, m) { const l = this.L(n); if (l !== null) this.gl.uniformMatrix4fv(l, false, m); }
  t(n, t, target = this.gl.TEXTURE_2D) { const l = this.L(n), g = this.gl; if (l === null) return; g.activeTexture(g.TEXTURE0 + this.unit); g.bindTexture(target, t); g.uniform1i(l, this.unit++); }
  target(f, w, h) { const g = this.gl; g.bindFramebuffer(g.FRAMEBUFFER, f); g.viewport(0, 0, w, h); }
  tri() { this.gl.drawArrays(this.gl.TRIANGLES, 0, 3); }
  // everything a shader might want to know about this frame; it takes what it declares
  frameSet(s, vp) {
    const g = this.gl, c = s.cam, p = s.prev, ox = s.ox, oz = s.oz, e = s.env, A = s.ambient;
    this.f('uCam', c.p[0] - ox, c.p[1], c.p[2] - oz); this.f('uR', ...c.R); this.f('uU', ...c.U); this.f('uF', ...c.F); this.f('uP', c.fx, c.fy, this.A, this.B); this.f('uPCam', p.p[0] - ox, p.p[1], p.p[2] - oz); this.f('uPR', ...p.R); this.f('uPU', ...p.U); this.f('uPF', ...p.F); this.f('uPP', p.fx, p.fy);
    this.f('uJit', ...this.jit); this.f('uRes', this.rw, this.rh); this.f('uTime', s.time % 1000); this.i('uFrame', this.frame); this.i('uQ', this.q); this.i('uBiome', s.biome); this.f('uOrg', ((ox % 10240) + 10240) % 10240, ((oz % 10240) + 10240) % 10240); if (vp) this.m4('uVP', vp);
    this.f('uSunD', ...e.sun); this.f('uSunC', ...e.sunC); this.f('uSkyZ', ...e.skyZ); this.f('uSkyH', ...e.skyH); this.f('uSky2', e.cloud, e.stars, Math.cos(e.disc), e.glare); this.t('uCloud', this.cloud); this.f('uAmbU', ...A.U); this.f('uAmbH', ...A.H); this.f('uAmbB', ...A.B); this.f('uFog', ...e.fog);
    this.t('uDet', this.det, g.TEXTURE_2D_ARRAY); this.t('uNz', this.nz); this.t('uPal', this.pal); this.t('uN3', this.n3, g.TEXTURE_3D); this.t('uMod', this.mod, g.TEXTURE_3D); this.f('uWin', ...s.win); this.f('uMirY', s.plane); this.f('uCan', this.q ? 430 : 290, this.q ? 520 : 360);
    this.t('uEnv', this.env, g.TEXTURE_CUBE_MAP); if (this.L('uSM') !== null) { this.t('uSM', this.sm, g.TEXTURE_2D_ARRAY); this.casc.forEach((c, i) => this.m4(`uSL[${i}]`, this.shadowMat(c, ox, oz, false))); this.f('uSR', ...this.casc.map((c) => c.r * 2 / this.ss)); }
  }
  scars(s) { const l = s.scars; for (let i = 0; i < l.length; i++) this.f(`uScar[${i}]`, l[i].p[0] - s.ox, l[i].p[1], l[i].p[2] - s.oz, l[i].r); for (let i = 0; i < l.length; i++) this.f(`uHot[${i}]`, l[i].hot); this.i('uScars', l.length); }
  lamps(s) { const nl = Math.min(12, s.lights.length); for (let i = 0; i < nl; i++) { const l = s.lights[i]; this.f(`uLP[${i}]`, l.p[0] - s.ox, l.p[1], l.p[2] - s.oz, l.r); this.f(`uLC[${i}]`, l.c[0] * l.i, l.c[1] * l.i, l.c[2] * l.i); } this.i('uLN', nl); }
  shadowMat(c, ox, oz, clip) { const [X, Y, Z] = c.axes || [[1, 0, 0], [0, 1, 0], [0, 0, 1]], k = clip ? 2 : 1, a = k / (2 * c.r), d = k / (2 * (c.r + 280)), o = [c.c[0] - ox, c.c[1], c.c[2] - oz], b = clip ? 0 : 0.5, m = new Float32Array(16); for (let i = 0; i < 3; i++) { m[i * 4] = X[i] * a; m[i * 4 + 1] = Y[i] * a; m[i * 4 + 2] = Z[i] * d; } const D = (v) => v[0] * o[0] + v[1] * o[1] + v[2] * o[2]; m[12] = b - D(X) * a; m[13] = b - D(Y) * a; m[14] = b - D(Z) * d; m[15] = 1; return m; }
  viewProj(c, ox, oz, jx, jy) { const { R, U, F, fx, fy } = c, p = [c.p[0] - ox, c.p[1], c.p[2] - oz], m = new Float32Array(16), dt = (v) => -(v[0] * p[0] + v[1] * p[1] + v[2] * p[2]), r = dt(R), u = dt(U), f = dt(F); for (let i = 0; i < 3; i++) { m[i * 4] = R[i] * fx - F[i] * jx; m[i * 4 + 1] = U[i] * fy - F[i] * jy; m[i * 4 + 2] = F[i] * this.A; m[i * 4 + 3] = F[i]; } m[12] = r * fx - f * jx; m[13] = u * fy - f * jy; m[14] = f * this.A + this.B; m[15] = f; return m; }
  frustum(m) { const P = []; for (const [a, s] of [[0, 1], [0, -1], [1, 1], [1, -1], [2, 1]]) P.push([m[3] + s * m[a], m[7] + s * m[4 + a], m[11] + s * m[8 + a], m[15] + s * m[12 + a]]); return (x0, y0, z0, x1, y1, z1) => { for (const [a, b, c, d] of P) if (a * (a > 0 ? x1 : x0) + b * (b > 0 ? y1 : y0) + c * (c > 0 ? z1 : z0) + d < 0) return false; return true; }; }
  inLight(c, ox, oz) { const [X, Y] = c.axes, o = [c.c[0] - ox, c.c[1], c.c[2] - oz], r = c.r; return (x0, y0, z0, x1, y1, z1) => { const m = [(x0 + x1) / 2 - o[0], (y0 + y1) / 2 - o[1], (z0 + z1) / 2 - o[2]], h = [(x1 - x0) / 2, (y1 - y0) / 2, (z1 - z0) / 2]; for (const A of [X, Y]) if (Math.abs(A[0] * m[0] + A[1] * m[1] + A[2] * m[2]) > r + Math.abs(A[0]) * h[0] + Math.abs(A[1]) * h[1] + Math.abs(A[2]) * h[2]) return false; return true; }; }
  // Which patches of ground are in view, and which trees and houses, sorted into one run per mesh.
  gather(s, see, { bias = 0, trees = 1e9, fine = 1, coarse = 1, thin = 1, far = true } = {}) {
    const ox = s.ox, oz = s.oz, cx = s.cam.p[0] - ox, cz = s.cam.p[2] - oz, cy = s.cam.p[1], [wx, wz, wh] = s.win, g = [], blocks = [], bin = {}; for (const k in bin) bin[k].n = 0;
    for (let lod = 0; lod < 2; lod++) for (const k of this.chunks[lod].values()) {
      if (!k.live) continue; const x0 = k.x - ox, z0 = k.z - oz, S = k.s, x1 = x0 + S, z1 = z0 + S, dx = Math.max(x0 - cx, cx - x1, 0), dz = Math.max(z0 - cz, cz - z1, 0), d = Math.hypot(dx, dz);
      const inside = x0 > wx - wh + 6 && x1 < wx + wh - 6 && z0 > wz - wh + 6 && z1 < wz + wh - 6, outside = x1 < wx - wh - 6 || x0 > wx + wh + 6 || z1 < wz - wh - 6 || z0 > wz + wh + 6; if (lod && !far) continue;
      if ((lod ? !inside : !outside) && k.mesh && see(x0, k.lo - 6, z0, x1 + 1, k.hi + (lod ? 11 : 1), z1 + 1)) g.push([d, k, lod, lod ? (d > 420 * coarse ? 1 : 0) + (coarse < 1 ? 1 : 0) : d > 110 * fine ? (d > 170 * fine ? 2 : 1) : 0]);
      if (k.boxes && see(x0 - 4, 0, z0 - 4, x1 + 26, 97, z1 + 34)) blocks.push([d, k, d < 210 * fine ? k.boxes : k.big]);
      const I = k.inst; if (!I.length || d > trees || (lod ? inside : outside) || !see(x0 - k.pad, k.lo - 1, z0 - k.pad, x1 + k.pad, k.top, z1 + k.pad)) continue;
      for (let i = 0; i < I.length; i += 8) {
        if (I[i + 6] <= 0) continue; const x = I[i] + x0, y = I[i + 1], z = I[i + 2] + z0, near = Math.max(Math.abs(x - wx), Math.abs(z - wz)) < wh; if (near === !!lod) continue; const t = I[i + 7], q = Math.hypot(x - cx, y - cy, z - cz); if (q > (SEE[t] || 560) || q > trees) continue;
        const leaf = LEAFY.has(t); if (leaf && thin < 1 && q > 160 && I[i + 5] > thin) continue; const M = this.props[t], L = Math.min(M.length - 1, (q < (leaf ? 48 : 90) * fine ? 0 : q < (leaf ? 150 : 1e9) * fine ? 1 : 2) + bias), key = t * 4 + L, b = bin[key] || (bin[key] = this.bin[key] || (this.bin[key] = { a: new Float32Array(1024), n: 0 })); if (!b.on) { b.on = true; b.n = 0; }
        if (b.n + 8 > b.a.length) { const a = new Float32Array(b.a.length * 2); a.set(b.a); b.a = a; } const o = b.n; b.a[o] = x; b.a[o + 1] = y; b.a[o + 2] = z; b.a[o + 3] = I[i + 3]; b.a[o + 4] = I[i + 4]; b.a[o + 5] = I[i + 5]; b.a[o + 6] = I[i + 6]; b.a[o + 7] = 0; b.n += 8;
      }
    }
    const runs = [], add = (mesh, a, n, leaf) => { if (this.used + n > this.pool.length) { const p = new Float32Array(Math.max(this.pool.length * 2, this.used + n)); p.set(this.pool); this.pool = p; } this.pool.set(n === a.length ? a : a.subarray(0, n), this.used); runs.push([mesh, this.used * 4, n / 8, leaf]); this.used += n; };
    for (const key in bin) { const b = bin[key]; b.on = false; if (b.n) add(this.props[key >> 2][key & 3], b.a, b.n, LEAFY.has(key >> 2)); } if (s.nCars) add(this.props[KIND.car][0], s.cars, s.nCars * 8, false);
    g.sort((a, b) => a[0] - b[0]); blocks.sort((a, b) => a[0] - b[0]); return { g, blocks, runs };
  }
  // Draw the solid world one way or another: G for the picture, R for the view in the water, S for a shadow map.
  solids(s, how, d, vp, see) {
    const g = this.gl, cull = how === 'S' ? 0 : how === 'R' ? g.CCW : g.CW; if (cull) { g.frontFace(cull); g.cullFace(g.BACK); }
    const objs = s.objs.filter((o) => { const r = o.rad + 1, x = o.pos[0] - s.ox, y = o.pos[1], z = o.pos[2] - s.oz; return see(x - r, y - r, z - r, x + r, y + r, z + r); });
    if (objs.length) { g.disable(g.CULL_FACE); this.use('craft' + how); this.frameSet(s, vp); for (const o of objs) { const m = this.hulls[o.hull], b = o.slot.base, c = o.com, f = o.off || [0, 0, 0]; this.f('uPos', o.pos[0] - s.ox, o.pos[1], o.pos[2] - s.oz, o.scale); this.f('uPos0', o.ppos[0] - s.ox, o.ppos[1], o.ppos[2] - s.oz, o.scale); this.f('uRot', ...o.q); this.f('uRot0', ...o.pq); this.f('uCom', c[0] + f[0], c[1] + f[1], c[2] + f[2]); this.f('uBase', ...b); this.f('uDim', o.w, o.h, o.d); this.f('uCrop', ...f); this.f('uTorn', o.torn ? 1 : 0); this.f('uLook', o.flash || 0, o.glow ?? 1, o.half, o.panel); g.bindVertexArray(m.v); g.drawElements(g.TRIANGLES, m.n, m.t, 0); } }
    if (d.blocks.length) { if (cull) g.enable(g.CULL_FACE); this.use('block' + how); this.frameSet(s, vp); for (const [, k, n] of d.blocks) { this.f('uOff', k.x - s.ox, 0, k.z - s.oz); g.bindVertexArray(k.bv); g.drawArraysInstanced(g.TRIANGLES, 0, 36, n); } }
    if (d.runs.length) { g.disable(g.CULL_FACE); this.use('prop' + how); this.frameSet(s, vp); for (const [m, o, n] of d.runs) { g.bindVertexArray(m.v); g.bindBuffer(g.ARRAY_BUFFER, this.many); g.vertexAttribPointer(3, 4, g.FLOAT, false, 32, o); g.vertexAttribPointer(4, 4, g.FLOAT, false, 32, o + 16); g.drawElementsInstanced(g.TRIANGLES, m.n, m.t, 0, n); } }
    if (d.g.length) { if (cull) g.enable(g.CULL_FACE); this.use('ground' + how); this.frameSet(s, vp); let was = -1; for (const [, k, lod, q] of d.g) { if (lod !== was) this.f('uFar', was = lod); this.f('uOff', k.x - s.ox, 0, k.z - s.oz); g.bindVertexArray(k.v); const [o, n] = this.dense[Math.min(2, q)]; g.drawElements(g.TRIANGLES, n, g.UNSIGNED_SHORT, o * 2); } }
    g.disable(g.CULL_FACE); g.frontFace(g.CCW); g.bindVertexArray(this.vao0);
  }
  // ---- one frame ----
  render(s) {
    const g = this.gl, near = 0.8, far = 2600; if (g.isContextLost()) return; this.A = (far + near) / (far - near); this.B = -2 * far * near / (far - near);
    const j = HALT[this.frame % 32], e = s.env, lo = this.low, cut = this.reset || s.cut; this.jit = [j[0] * 2 / this.rw, j[1] * 2 / this.rh]; s.ambient = ambient(e); s.plane = s.biome === 0 ? 12 : 9.72; s.objs = s.objs.slice(0, MAX_OBJ); this.used = 0;
    const up = (I, a, n) => { if (n) { g.bindBuffer(g.ARRAY_BUFFER, I.b); g.bufferSubData(g.ARRAY_BUFFER, 0, a, 0, n * I.n * 4); } }; up(this.cubeI, s.cubes, s.nCubes); up(this.shotI, s.shots, s.nShots); up(this.puffI, s.puffs, s.nPuffs);

    // decide what each view will draw, then send every tree and house over in one go
    const vp = this.viewProj(s.cam, s.ox, s.oz, ...this.jit), mir = new Float32Array([1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 2 * s.plane, 0, 1]), vm = mul(this.viewProj(s.cam, s.ox, s.oz, 0, 0), mir), see = this.frustum(vp), seeM = this.frustum(vm), main = this.gather(s, see, { fine: [0.6, 1, 1.4][this.q], thin: this.q ? 1 : 0.6, trees: this.q ? 520 : 360 });
    const wet = this.q || s.biome !== 0, glass = wet ? this.gather(s, seeM, { bias: 1, fine: 0.7, coarse: 0.5, trees: this.q ? 330 : 170, thin: 0.7 }) : null, sun = e.sun, X = [sun[2], 0, -sun[0]], xl = Math.hypot(...X); for (let i = 0; i < 3; i++) X[i] /= xl; const Z = sun.map((v) => -v), Y = [Z[1] * X[2] - Z[2] * X[1], Z[2] * X[0] - Z[0] * X[2], Z[0] * X[1] - Z[1] * X[0]], due = [];
    this.casc.forEach((c, i) => { if (!cut && this.frame - c.at < EVERY[i] * (this.q ? 1 : 2)) return; c.at = this.frame - (cut ? i : 0); c.axes = [X, Y, Z]; const f = s.cam.F, k = i === 3 ? 0.35 : 0.72, t = [s.cam.p[0] + f[0] * c.r * k, i > 1 ? 30 : s.cam.p[1] + f[1] * c.r * k, s.cam.p[2] + f[2] * c.r * k], px = c.r * 2 / this.ss; const D = (a) => Math.round((a[0] * t[0] + a[1] * t[1] + a[2] * t[2]) / px) * px, u = D(X), v = D(Y), w = Z[0] * t[0] + Z[1] * t[1] + Z[2] * t[2]; c.c = [0, 1, 2].map((q) => X[q] * u + Y[q] * v + Z[q] * w);
      const see = this.inLight(c, s.ox, s.oz); due.push([c, see, this.gather(s, see, { bias: i ? 2 : 1, trees: i > 2 ? 0 : c.r * 1.6 + 30, fine: i > 1 ? 0.5 : 1, coarse: i > 2 ? 0.4 : 1, far: i > 1 })]); });
    const faces = []; for (let k = cut || this.envAt < 0 ? 6 : 1; k > 0; k--) { this.envAt = ((this.envAt ?? -1) + 1) % 6; const [R, U, F] = FACE[this.envAt], e2 = { ...s, cam: { p: s.probe, R, U, F, fx: 1, fy: 1 }, plane: s.biome === 0 ? -99 : 9.72, objs: [], nCars: 0 }, m = this.viewProj(e2.cam, s.ox, s.oz, 0, 0), see = this.frustum(m); faces.push([this.envAt, e2, m, see, this.gather(e2, see, { bias: 2, trees: this.q ? 170 : 90, thin: 0.7, fine: 0.3, coarse: 0.3 })]); }
    if (this.used) { g.bindBuffer(g.ARRAY_BUFFER, this.many); if (this.manySize < this.used * 4) { this.manySize = this.used * 6; g.bufferData(g.ARRAY_BUFFER, this.manySize, g.STREAM_DRAW); } g.bufferSubData(g.ARRAY_BUFFER, 0, this.pool, 0, this.used); }
    g.disable(g.DEPTH_TEST); g.disable(g.BLEND); g.disable(g.CULL_FACE); g.disable(g.SCISSOR_TEST); g.depthMask(false); g.bindVertexArray(this.vao0);

    // water: once it has settled there is nothing to work out
    const nd = Math.min(14, s.drops.length); this.quiet = nd || s.calm ? 0 : (this.quiet || 0) + 1; if (this.quiet < 300) { this.use('ripple'); this.rip.reverse(); this.target(this.rip[0].f, 512, 512); this.t('uT', this.rip[1].t); for (let i = 0; i < nd; i++) this.f(`uDrop[${i}]`, ...s.drops[i]); this.i('uN', nd); this.f('uClear', 0, s.calm ? 2 : 0); this.tri(); }

    // shadow maps
    g.enable(g.DEPTH_TEST); g.depthMask(true); g.depthFunc(g.LEQUAL); g.clearDepth(1); g.enable(g.POLYGON_OFFSET_FILL); g.polygonOffset(1.6, 3); g.colorMask(false, false, false, false);
    for (const [c, see, d] of due) { this.target(c.f, this.ss, this.ss); g.clear(g.DEPTH_BUFFER_BIT); this.solids(s, 'S', d, this.shadowMat(c, s.ox, s.oz, true), see); } g.disable(g.POLYGON_OFFSET_FILL); g.colorMask(true, true, true, true);

    // what surrounds the ship, one side of a box at a time: paint, glass and ice reflect it
    for (const [i, e2, m, see, d] of faces) { this.target(this.envF[i], this.es, this.es); g.clear(g.DEPTH_BUFFER_BIT); g.disable(g.DEPTH_TEST); g.depthMask(false); this.use('envsky'); this.frameSet(e2); this.f('uScat', ...e.scat); this.tri(); g.enable(g.DEPTH_TEST); g.depthMask(true); this.solids(e2, 'R', d, m, see); } g.activeTexture(g.TEXTURE0); g.bindTexture(g.TEXTURE_CUBE_MAP, this.env); g.generateMipmap(g.TEXTURE_CUBE_MAP);

    // the world upside down, as the water will show it
    if (wet) { const m = lo.mir; this.target(m.f, m.w, m.h); g.clear(g.DEPTH_BUFFER_BIT); g.disable(g.DEPTH_TEST); g.depthMask(false); this.use('mirsky'); this.frameSet(s); this.tri(); g.enable(g.DEPTH_TEST); g.depthMask(true); this.solids(s, 'R', glass, vm, seeM); if (s.nShots && this.q) { g.depthMask(false); this.shots(s, s.plane, 1); g.depthMask(true); } if (s.biome === 0) { g.activeTexture(g.TEXTURE0); g.bindTexture(g.TEXTURE_2D, m.t); g.generateMipmap(g.TEXTURE_2D); } }

    // the picture itself, as surfaces: colour, slope, movement
    this.target(lo.g0.f, this.rw, this.rh); g.clear(g.DEPTH_BUFFER_BIT); this.solids(s, 'G', main, vp, see); if (s.nCubes) { this.use('chipG'); this.frameSet(s, vp); g.bindVertexArray(this.cubeI.v); g.drawArraysInstanced(g.TRIANGLES, 0, 36, s.nCubes); g.bindVertexArray(this.vao0); } g.disable(g.DEPTH_TEST); g.depthMask(false);

    if (this.q) { this.use('occlude'); this.target(lo.ao0.f, lo.ao0.w, lo.ao0.h); this.frameSet(s); this.t('gD', lo.gd.t); this.t('g1', lo.g1.t); this.tri(); this.use('soften'); this.target(lo.ao.f, lo.ao.w, lo.ao.h); this.frameSet(s); this.t('gD', lo.gd.t); this.t('uT', lo.ao0.t); this.tri(); }
    const beams = this.q && e.fog[3] > 0; if (beams) { this.use('shaft'); this.target(lo.shaft.f, lo.shaft.w, lo.shaft.h); this.frameSet(s); this.t('gD', lo.gd.t); this.tri(); }
    if (e.cloud < 1) { this.use('clouds'); this.target(lo.cl.f, lo.cl.w, lo.cl.h); this.frameSet(s); this.f('uCR', lo.cl.w, lo.cl.h); this.tri(); } else if (!this.clear || cut) { this.target(lo.cl.f, lo.cl.w, lo.cl.h); g.clearColor(0, 0, 0, 1); g.clear(g.COLOR_BUFFER_BIT); } this.clear = e.cloud >= 1;

    this.use('light'); this.target(lo.lit.f, this.rw, this.rh); this.frameSet(s); this.t('gD', lo.gd.t); this.t('g0', lo.g0.t); this.t('g1', lo.g1.t); this.t('g2', lo.g2.t); this.t('uAO', lo.ao.t); this.t('uMir', lo.mir.t); this.lamps(s); this.scars(s); this.f('uFill', e.fill); this.f('uCaus', e.caus); this.tri();
    this.use('air'); this.target(lo.air.f, this.rw, this.rh); this.frameSet(s); this.t('gD', lo.gd.t); this.t('uLit', lo.lit.t); this.t('uVelIn', lo.g2.t); this.t('uMir', lo.mir.t); this.t('uRip', this.rip[0].t); this.t('uShaft', lo.shaft.t); this.t('uCl', lo.cl.t); this.lamps(s); this.f('uAbs', ...e.abs); this.f('uScat', ...e.scat); this.f('uVeil', ...s.veil); this.f('uWhite', s.white); this.f('uCaus', e.caus); this.f('uShN', beams ? 1 : 0); this.tri();

    // temporal upscale to full size
    this.hist.reverse(); this.use('taa'); this.target(this.hist[0].f, this.w, this.h); this.t('uCur', lo.air.t); this.t('uVel', lo.air.t2); this.t('uHist', this.hist[1].t); this.f('uRes', this.rw, this.rh); this.f('uOut', this.w, this.h); this.f('uJpx', ...j); this.f('uReset', cut ? 1 : 0); this.reset = 0; this.tri();
    this.use('lens'); this.target(this.scene.f, this.w, this.h); this.t('uT', this.hist[0].t); this.f('uRush', ...s.rush); this.tri();
    if (s.nPuffs) { this.use('puff'); this.frameSet(s); this.t('uDep', lo.gd.t); this.f('uOut', this.w, this.h); this.f('uBoost', (0.9 / e.exp) * (1 - s.white)); g.enable(g.BLEND); g.blendFunc(g.ONE, g.ONE_MINUS_SRC_ALPHA); g.bindVertexArray(this.puffI.v); g.drawArraysInstanced(g.TRIANGLE_STRIP, 0, 4, s.nPuffs); g.disable(g.BLEND); g.bindVertexArray(this.vao0); }
    if (s.nShots) this.shots(s, 0, (1.7 / e.exp) * (1 - s.white));

    // bloom
    this.use('down'); let src = this.scene; this.bl.forEach((b, i) => { this.unit = 0; this.target(b.f, b.w, b.h); this.t('uT', src.t); this.f('uPx', 1 / src.w, 1 / src.h); this.f('uFirst', i ? 0 : 1); this.tri(); src = b; });
    this.use('up'); g.enable(g.BLEND); g.blendFunc(g.CONSTANT_ALPHA, g.ONE_MINUS_CONSTANT_ALPHA); g.blendColor(0, 0, 0, 0.62); for (let i = this.bl.length - 2; i >= 0; i--) { const b = this.bl[i], c = this.bl[i + 1]; this.unit = 0; this.target(b.f, b.w, b.h); this.t('uT', c.t); this.f('uPx', 1 / c.w, 1 / c.h); this.f('uK', 1); this.tri(); } g.disable(g.BLEND);

    this.use('final'); this.target(null, this.w, this.h); this.t('uT', this.scene.t); this.t('uB', this.bl[0].t); this.f('uOut', this.w, this.h); this.f('uExp', e.exp * (s.expK ?? 1)); this.f('uSat', e.sat); this.f('uTint', ...e.tint); this.f('uBloom', e.bloom); this.f('uTime', s.time % 100); this.f('uHurt', s.hurt || 0);
    for (let i = 0; i < 4; i++) { const w = s.shocks[i]; this.f(`uSh[${i}]`, ...(w || [0, 0, 0, 0])); } this.tri(); this.frame++;
  }
  shots(s, flip, boost) { const g = this.gl; this.use('shot'); this.frameSet(s); this.t('uDep', this.low.gd.t); this.f('uOut', this.w, this.h); this.f('uBoost', boost); this.f('uFlip', flip); g.enable(g.BLEND); g.blendFunc(g.ONE, g.ONE_MINUS_SRC_ALPHA); g.bindVertexArray(this.shotI.v); g.drawArraysInstanced(g.TRIANGLE_STRIP, 0, 4, s.nShots); g.disable(g.BLEND); g.bindVertexArray(this.vao0); }
}
