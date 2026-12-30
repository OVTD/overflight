// The game: flight, guns, enemies, waves, scoring. Everything moves in open 3D space.
import { Physics, blackbody, G } from './physics.js';
import { M } from './palette.js';
import { MODELS } from './models.js';
import { ENV, veil } from './env.js';
import { World, WL, TOPS } from './world.js';
import { BIOMES } from './gen.js';
import { MAX_SHOT } from './render.js';
import { clamp, lerp, smooth, rnd, pick, cross, qmul, qconj, qx, qy, qz, qrot, qspin, qnorm, qslerp, qlook, add, sub, dot, len, unit, dist } from './math.js';

export const SECTOR = 60, MAXP = 6, MAXHP = 5;
export const WEAPONS = { fan: 'Scatter', lance: 'Lance', seek: 'Seeker' };
const SLOW = 26, FAST = 104, CEIL = 170, SHOTV = 340;
const PK = { fan: 'pkFan', lance: 'pkLance', seek: 'pkSeek', hull: 'pkHull' };
const MINE = [0.86, 0.95, 1.0], THEIRS = [1.0, 0.075, 0.07];
const SPEC = {
  dart: { hp: 3, score: 50, acc: 150 }, lancer: { hp: 13, score: 150, acc: 120 }, spinner: { hp: 30, score: 400, acc: 70, spin: 2.2 },
  gunship: { hp: 58, score: 600, acc: 70 }, bomber: { hp: 120, score: 1200, acc: 60 },
  manta: { hp: 1100, score: 10000, acc: 70, boss: 1, title: 'Manta', d: 165, y: 6 }, carrier: { hp: 1400, score: 12000, acc: 60, boss: 1, title: 'Carrier', d: 150, y: -34 }, ring: { hp: 1400, score: 14000, acc: 60, boss: 1, title: 'Halo', spin: 0.3, d: 170, y: 8 },
};
const BOSS = ['manta', 'ring', 'carrier', 'manta', 'ring'];
const DUST = [[0.16, 0.16, 0.17], [0.30, 0.26, 0.19], [0.52, 0.47, 0.36], [0.56, 0.33, 0.20], [0.80, 0.85, 0.92]]; // what a crash throws up in each place
const START = [[36, 74, 0], [0, 44, 0], [0, 40, 0], [18, 46, 0], [0, 48, 0]]; // where each flight begins
const limit = (v, m) => { const l = len(v); return l > m ? v.map((x) => x * m / l) : v; };

const HULL = [[0, 0, 0], [0, 0, 2.4], [2.1, 0, -0.9], [-2.1, 0, -0.9], [0, -0.6, 0], [0, 0, -2]]; // middle, nose, wingtips, belly, tail
export class Game {
  constructor(R, sfx) {
    this.R = R; this.sfx = sfx; this.world = new World(R);
    this.ph = new Physics(R, this.world, { onCrash: (p, r) => this.onCrash(p, r), onSplash: (p) => this.sfx('splash', clamp(p.n / 500, 0.2, 1), p.pos) });
    this.t = 0; this.aspect = 1; this.trauma = 0; this.slow = 0; this.hurt = 0; this.white = 0; this.events = []; this.state = 'menu';
    this.stick = { x: 0, y: 0 }; this.throttle = 0.45; this.trigger = false; this.calm = 1; this.still = false; this.auto = false; this.plan = { x: 0, y: 0, t: 0 };
    this.sbuf = new Float32Array(MAX_SHOT * 16); this.cars = new Float32Array(8 * 700); this.zero();
  }
  zero() { this.foes = []; this.picks = []; this.shots = []; this.eb = []; this.missiles = []; this.lights = []; this.timers = []; this.shocks = []; this.wave = null; this.boss = null; this.trail = []; }
  emit(k, v) { this.events.push([k, v]); }
  after(dt, fn) { this.timers.push({ t: dt, fn }); }
  get env() { return ENV[this.world.biome]; }

  // ------------------------------------------------------------ lifecycle
  wipe() { for (const f of [...this.foes, ...this.picks]) this.ph.free(f); if (this.me) this.ph.free(this.me); this.ph.clear(); this.me = null; this.zero(); }
  place(biome) { // put the ship at the start of a place and begin building it
    if (this.me) for (const f of [...this.foes, ...this.picks]) this.ph.free(f); this.ph.clear(); const me = this.me; this.zero(); this.me = me; if (!me || me.dead) this.spawnMe();
    this.world.load(biome); const p = START[biome]; this.aim = qnorm(qmul(qy(0), qx(0.02))); this.camQ = this.aim.slice(); this.head = [0, 0, 1];
    const m = this.me; m.pos = p.slice(); m.ppos = p.slice(); m.vel = [0, 0, 55]; m.q = this.aim.slice(); m.pq = m.q; m.om = [0, 0, 0]; this.prev = null; this.cut = 2; this.calm = 1; this.trail = [];
  }
  spawnMe() { const b = this.ph.body('player'); this.me = b; Object.assign(b, { hp: 4, inv: 0, cool: 0, mcool: 0, thr: 0.45, dead: false, spin: 0, spinV: 0, grace: 0 }); b.vel = [0, 0, 55]; }
  menu(biome) { this.wipe(); this.state = 'menu'; this.place(biome); this.phase = ''; this.white = 0; }
  begin() {
    Object.assign(this, { score: 0, chain: 1, chainT: 0, weapon: 'fan', power: 1, charge: 0, kills: 0, sector: 0, state: 'play', phase: 'waves', st: 0, next: 2.2, lastDrop: 0, lastIdx: -1, deadT: 0, white: 0 });
    this.stick = { x: 0, y: 0 }; const m = this.me; m.hp = 4; m.inv = 2; this.ph.restore(m); this.throttle = 0.45; this.emit('sector', this.env); this.after(4, () => this.courier());
  }
  get level() { return this.sector + clamp(this.st / SECTOR, 0, 1); }
  // ground must exist before anyone can fly over it
  build(eye, budget) { return this.world.want(eye[0], eye[2], budget); }

  // ------------------------------------------------------------ frame of reference: a lagging heading that enemies hold station on
  basis() { const f = this.head, r = unit(cross([0, 1, 0], f)); return [f, r, cross(f, r)]; }
  spot(d, sx, sy, clear = 9) { const [f, r, u] = this.basis(), p = add(add(add(this.me.pos, f, d), r, sx), u, sy); p[1] = clamp(p[1], this.world.ground(p[0], p[2]) + clear, 150); return p; }

  // ------------------------------------------------------------ your ship
  autopilot(climb) {
    const m = this.me, f = qrot(this.aim, [0, 0, 1]), W = this.world, h = Math.atan2(f[0], f[2]), g = (a, d) => W.ground(m.pos[0] + Math.sin(h + a) * d, m.pos[2] + Math.cos(h + a) * d);
    let top = 0; for (const d of [0, 20, 45, 75, 105]) top = Math.max(top, g(0, d)); const l = Math.max(g(-0.5, 60), g(-0.35, 100)), r = Math.max(g(0.5, 60), g(0.35, 100));
    const alt = climb ? 400 : Math.max(top + 13, WL + 24); return { x: clamp((l - r) * 0.012 + Math.sin(this.t * 0.31) * 0.12, -0.55, 0.55), y: clamp((alt - m.pos[1]) * 0.03 - f[1] * 2.2, -0.7, climb ? 0.55 : 0.9) };
  }
  // Plays the game: tries a set of turns, flies each one ahead in its head, and takes the one that stays
  // clear of shots, walls and craft while bringing the nose onto a target.
  pilot(dt) {
    const m = this.me, P = this.plan; if ((P.t -= dt) > 0) return P; P.t = 0.05;
    const W = this.world, v = Math.max(20, len(m.vel)), ag = lerp(1.3, 0.85, clamp((v - SLOW) / (FAST - SLOW), 0, 1)), f0 = qrot(this.aim, [0, 0, 1]), r0 = qrot(this.aim, [1, 0, 0]), u0 = qrot(this.aim, [0, 1, 0]);
    // where the nose should point: at the best target, or on along open air
    let T = this.boss, bs = 1e9; if (!T) for (const b of this.foes) { const d = sub(b.pos, m.pos), l = len(d), s = l * (1.6 - dot(d, f0) / l) - (b === this.target ? 25 : 0); if (l < 330 && s < bs) { bs = s; T = b; } }
    let want, far = 1e9; if (T) { far = dist(T.pos, m.pos); want = unit(sub(add(T.pos, sub(T.vel, m.vel), Math.min(0.8, far / SHOTV)), m.pos)); if (!this.sight(m.pos, T.pos)) want = unit(add(want, [0, 0.7, 0])); }
    else { let g = 0; for (const d of [0, 30, 60, 95]) g = Math.max(g, W.ground(m.pos[0] + this.head[0] * d, m.pos[2] + this.head[2] * d)); want = unit([this.head[0], clamp((g + 26 - m.pos[1]) * 0.02, -0.4, 0.6), this.head[2]]); }
    this.throttle = T && far < 100 + T.rad ? 0.2 : 0.5;
    const near = this.eb.filter((e) => { const d = sub(e.p, m.pos), q = sub(e.v, m.vel), l = len(d); return l < 170 && (l < 14 || dot(d, q) < 0); }), craft = this.foes.filter((b) => dist(b.pos, m.pos) < b.rad + 150);
    const c = (k) => Math.sign(k) * Math.abs(k) ** 1.35, px = clamp(dot(want, r0) * 3.4 * (dot(want, f0) < 0 ? 9 : 1), -1, 1), py = clamp(dot(want, u0) * 3.4, -1, 1), tries = [[px, py], [P.x, P.y], [0, 0]]; for (let i = 0; i < 8; i++) for (const k of [0.5, 1]) tries.push([Math.cos(i * Math.PI / 4) * k, Math.sin(i * Math.PI / 4) * k]);
    let best = null; for (const [x, y] of tries) {
      let f = f0, p = m.pos, vel = m.vel, sx = m.sx || 0, sy = m.sy || 0, cost = Math.hypot(x - P.x, y - P.y) * 0.6, struck = 9; const h = 0.11, hit = near.map(() => false);
      for (let i = 1; i <= 13; i++) {
        const t = i * h, r = unit(cross([0, 1, 0], f)), u = cross(f, r), q = p, e = 1 - Math.exp(-h * 9); sx += (c(x) - sx) * e; sy += (c(y) - sy) * e; f = unit(add(add(f, r, sx * 1.35 * ag * h), u, sy * 1.25 * ag * h)); vel = add(vel, sub(f.map((k) => k * v), vel), 1 - Math.exp(-5 * h)); p = add(p, vel, h); const soon = 1.6 - t * 0.7;
        let g = W.ground(p[0], p[2]); if (p[1] < 110) for (const s of [-3.5, 3.5]) g = Math.max(g, W.ground(p[0] + r[0] * s, p[2] + r[2] * s)); const up = p[1] - g; if (up < 3.5) { cost += 60 * soon; if (t < struck) struck = t; } else if (up < 9) cost += (9 - up) * 0.35 * soon; if (p[1] > 145) cost += (p[1] - 145) * 0.3;
        for (const b of craft) { const s = dist(p, add(b.pos, b.vel, t)) - b.rad * (b.spec.boss ? 0.95 : 1) - 5, k = b.spec.boss ? 14 : 4; if (s < 0) cost += 24 * soon; else if (s < k) cost += (1 - s / k) * 5 * soon; }
        for (let j = 0; j < near.length; j++) { // closest approach of each shot during this step
          if (hit[j]) continue; const o = near[j], a = add(o.p, o.v, t - h), ax = a[0] - q[0], ay = a[1] - q[1], az = a[2] - q[2], dx = o.v[0] * h - p[0] + q[0], dy = o.v[1] * h - p[1] + q[1], dz = o.v[2] * h - p[2] + q[2], k = clamp(-(ax * dx + ay * dy + az * dz) / (dx * dx + dy * dy + dz * dz + 1e-6), 0, 1), s = Math.hypot(ax + dx * k, ay + dy * k, az + dz * k) - o.r * 0.7 - 1.6;
          if (s < 0.7) { hit[j] = true; cost += 16 * soon; if (t < struck) struck = t; } else if (s < 3) cost += (3 - s) * 0.5 * soon;
        }
        if (i === 4 || i === 9) cost += (1 - dot(f, want)) * 7;
        if (best && cost > best.cost) break;
      }
      if (!best || cost < best.cost) best = { x, y, cost, struck };
    }
    P.x = best.x; P.y = best.y; const close = near.reduce((n, e) => n + (dist(e.p, m.pos) < 45), 0);
    if (best.struck < 0.34 && close && m.inv <= 0) { if (this.charge >= 1) this.pulse(); else if (m.grace <= 0) { const s = P.x >= 0 ? 1 : -1, ok = (d) => !W.solid(...add(m.pos, r0, d * 9)) && !W.solid(...add(m.pos, r0, d * 16)); if (ok(s)) this.roll(s); else if (ok(-s)) this.roll(-s); } }
    if (this.charge >= 1 && (close > 16 || (this.boss && far < 200 && near.length > 26) || (m.hp < 2 && close > 5))) this.pulse();
    return P;
  }
  roll(dir) { const m = this.me; if (this.state !== 'play' || m.dead || Math.abs(m.spin) > 0.5) return; m.spin = -dir * 6.2832; m.grace = 0.45; const r = qrot(this.aim, [1, 0, 0]); m.vel = add(m.vel, r, dir * 30); this.sfx('roll'); }
  fly(dt) {
    const m = this.me, W = this.world, auto = this.state !== 'play' || this.phase === 'climb' || this.phase === 'arrive'; let { x, y } = auto ? this.autopilot(this.phase === 'climb') : this.auto ? this.pilot(dt) : this.stick;
    if (this.state !== 'menu') { m.inv -= dt; m.grace -= dt; if (m.inv <= 0) m.hurt = false; }
    m.snag = Math.max(0, (m.snag || 0) - dt); const v = len(m.vel), v01 = clamp((v - SLOW) / (FAST - SLOW), 0, 1), ag = lerp(1.3, 0.85, v01), c = (k) => Math.sign(k) * Math.abs(k) ** 1.35; x = c(clamp(x, -1, 1)); y = c(clamp(y, -1, 1));
    m.sx = lerp(m.sx || 0, x, 1 - Math.exp(-dt * 9)); m.sy = lerp(m.sy || 0, y, 1 - Math.exp(-dt * 9));
    // the stick turns a target attitude; loops are allowed, and letting go brings the wings level
    let A = qmul(qmul(this.aim, qx(-m.sy * 1.25 * ag * dt)), qy(m.sx * 1.35 * ag * dt)); let f = qrot(A, [0, 0, 1]); const r = qrot(A, [1, 0, 0]), u = qrot(A, [0, 1, 0]), flat = Math.hypot(f[0], f[2]);
    const k = (u[1] < 0 ? (Math.abs(m.sy) > 0.25 ? 0 : 2) : 2.6) * flat; A = qmul(A, qz(-Math.atan2(r[1], u[1]) * Math.min(1, k * dt)));
    // low over open ground the ship eases itself up; walls are your problem
    const here = W.ground(m.pos[0], m.pos[2]); let gh = here; for (const s of [0.25, 0.55, 0.9]) gh = Math.max(gh, W.ground(m.pos[0] + m.vel[0] * s, m.pos[2] + m.vel[2] * s)); const clear = m.pos[1] - gh;
    if (clear < 7 && gh - here < 9 && f[1] < 0.3) A = qmul(A, qx(-clamp((7 - clear) / 7, 0, 1.6) * 1.25 * dt)); if (m.pos[1] > CEIL - 25 && f[1] > 0 && this.phase !== 'climb') A = qmul(A, qx(clamp((m.pos[1] - CEIL + 25) / 25, 0, 1) * 1.6 * f[1] * dt * (u[1] < 0 ? -1 : 1)));
    this.aim = A = qnorm(A);
    // barrel roll: a full turn about the nose
    const w0 = m.spin; m.spin = Math.abs(m.spin) < 0.02 ? 0 : m.spin - Math.sign(m.spin) * Math.min(Math.abs(m.spin), 11.5 * dt); const spinRate = (m.spin - w0) / dt;
    const want = qmul(A, qmul(qz(-m.sx * 1.12 - m.spin), qx(-m.sy * 0.12))), n0 = qrot(m.q, [0, 0, 1]); this.attitude(m, want, 150, 21, dt, n0.map((q) => q * -spinRate));
    const n = qrot(m.q, [0, 0, 1]);
    // engine against quadratic drag, gravity along the path, wings pulling the velocity onto the nose
    const thr = this.phase === 'climb' ? 1.3 : auto ? 0.4 : this.throttle; m.thr += (thr - m.thr) * Math.min(1, dt * 2.6); const VT = SLOW + (FAST - SLOW) * m.thr ** 1.2, along = dot(m.vel, n), a = clamp(0.021 * (VT * VT - v * v), -62, 66) - n[1] * G * 0.9;
    const perp = add(m.vel, n, -along), hold = Math.exp(-(2 + v * 0.045) * dt); m.vel = add(perp.map((q) => q * hold), n, Math.max(16, along + a * dt)); for (let n = Math.ceil(len(m.vel) * dt / 0.7) || 1, i = 0; i < n; i++) { const was = m.pos; m.pos = add(m.pos, m.vel, dt / n); if (m.pos[1] < 99 && this.touchGround(m, was)) break; m.safe = m.pos; } if (m.pos[1] > CEIL && this.phase !== 'climb') { m.pos[1] = CEIL; m.vel[1] = Math.min(0, m.vel[1]); }
    this.head = unit(lerp3(this.head, unit([f[0], f[1] * 0.4, f[2]]), 1 - Math.exp(-dt * 1.3)));
    // vapour peels off the wingtips in hard turns
    this.trailT = (this.trailT || 0) + dt; if (this.trailT > 0.022) { this.trailT = 0; const g = clamp((Math.abs(m.sx) + Math.abs(m.sy) * 0.8) * (0.35 + v01) - 0.42 + (m.spin ? 0.6 : 0), 0, 1); this.trail.push([add(m.pos, qrot(m.q, [2.15, 0, -1.1])), add(m.pos, qrot(m.q, [-2.15, 0, -1.1])), g]); if (this.trail.length > 46) this.trail.shift(); }
    // jet wash over water
    const h = m.pos[1] - WL; if (h < 26 && W.water(m.pos[0], m.pos[2])) { this.ph.ripple(m.pos[0] - n[0] * 3, m.pos[2] - n[2] * 3, 2.2 + h * 0.16, -0.26 * (1 - h / 28)); if (h < 8) for (let i = 0; i < 2; i++) { const s = rnd() < 0.5 ? 1 : -1, r2 = qrot(this.aim, [1, 0, 0]); this.ph.cube(3, [m.pos[0] - n[0] * 3 + r2[0] * s, WL, m.pos[2] - n[2] * 3 + r2[2] * s], [m.vel[0] * 0.35 + r2[0] * s * rnd(5, 12), rnd(7, 16) * (1 - h / 11), m.vel[2] * 0.35 + r2[2] * s * rnd(5, 12)], rnd(0.18, 0.5), [0.62, 0.74, 0.8], 0, rnd(0.5, 1.1)); } }
    if (this.state === 'play' && !auto) this.shoot(dt);
  }
  touching(m, at) { for (const l of HULL) { const p = add(at, qrot(m.q, l)); if (this.world.solid(...p)) return p; } return null; }
  touchGround(m, was) { // true if the ship ran into something; it is then back in open air beside it
    const W = this.world, hit = this.touching(m, m.pos);
    if (!hit && m.pos[1] < WL + 0.7 && W.water(m.pos[0], m.pos[2])) { const s = -m.vel[1]; m.pos[1] = WL + 0.8; m.vel[1] = Math.max(6, s * 0.4); this.aim = qmul(this.aim, qx(-0.25)); this.ph.splash(m.pos[0], m.pos[2], clamp(s * 0.05, 0.5, 1.6)); this.sfx('splash', 0.7); if (s > 30) this.wound([0, 1, 0]); return true; }
    if (!hit) return false; let n = [0, 0.05, 0]; for (let x = -2; x <= 2; x++) for (let y = -2; y <= 2; y++) for (let z = -2; z <= 2; z++) if (!W.solid(hit[0] + x, hit[1] + y, hit[2] + z)) n = add(n, [x, y, z]); n = unit(n);
    const vn = dot(m.vel, n), f = qrot(this.aim, [0, 0, 1]); if (vn < 0) m.vel = add(m.vel, n, -1.55 * vn).map((q) => q * 0.72);
    // step back to where there was room, then out along the wall's face as far as there is room
    m.pos = !W.solid(...was) ? was : m.safe && !W.solid(...m.safe) ? m.safe : [was[0], W.ground(was[0], was[2]) + 4, was[2]];
    for (let i = 0; i < 6; i++) { const p = add(m.pos, n, 0.35); if (W.solid(...p) || (i > 2 && !this.touching(m, m.pos))) break; m.pos = p; }
    m.snag = Math.min(2, (m.snag || 0) + 0.2); const up = m.snag > 1 ? 1.1 : 0; if (up) m.vel[1] = Math.max(m.vel[1], 18); // caught in a corner: climb out of it
    const out = unit(add(add(add(f, n, -1.25 * Math.min(0, dot(f, n))), n, 0.25), [0, up, 0])); this.aim = qlook(out); m.om = m.om.map(() => rnd(-5, 5));
    for (let i = 0; i < 9; i++) this.ph.spark(hit, add(m.vel, [rnd(-22, 22), rnd(-6, 26), rnd(-22, 22)], 0.7)); if (-vn > 9 && this.state === 'play') { const l = W.carve(hit[0], hit[1], hit[2], 2.7); for (let i = 0; i < l.length; i += 4) if (Math.random() < 0.5) this.ph.chip([l[i], l[i + 1], l[i + 2]], 0.7, l[i + 3], add(n.map((q) => q * 12), [rnd(-9, 9), rnd(0, 12), rnd(-9, 9)])); this.wound(n, 1); } else this.trauma = Math.max(this.trauma, 0.3);
    return true;
  }
  // The ship and another craft are both solid. The ship's path is followed in the other craft's own frame,
  // so it makes no difference which of them was moving or turning. Returns where they first touch.
  meet(b) {
    const m = this.me, ph = this.ph, was = { pos: b.ppos, q: b.pq, scale: b.scale, com: b.com }, A = (x, y, z) => (x < 0 || y < 0 || z < 0 || x >= b.w || y >= b.h || z >= b.d ? 0 : b.a[x + b.w * (y + b.h * z)]); let best = null;
    for (const l of HULL) {
      const p = ph.toLocal(was, ...add(m.ppos, qrot(m.pq, l))), e = ph.toLocal(b, ...add(m.pos, qrot(m.q, l))), d = sub(e, p), n = Math.ceil(len(d) / 0.6) + 1;
      for (let i = 0; i <= n; i++) { const k = i / n; if (best && k >= best.k) break; const x = Math.floor(p[0] + d[0] * k), y = Math.floor(p[1] + d[1] * k), z = Math.floor(p[2] + d[2] * k), v = A(x, y, z); if (v) { best = { k, back: Math.max(0, i - 1) / n, cell: [x, y, z, v], d }; break; } }
    }
    if (!best) return null; const [x, y, z] = best.cell, came = best.k > 0 ? unit(best.d) : [0, 0, 0]; let s = [0, 0, 0]; // the open side it came from
    for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) for (let k = -3; k <= 3; k++) if (!A(x + i, y + j, z + k) && i * came[0] + j * came[1] + k * came[2] <= 0) s = add(s, [i, j, k]);
    best.n = len(s) > 1 ? qrot(b.q, unit(s)) : unit(sub(m.pos, b.pos)); return best;
  }
  ram(b) {
    const c = this.meet(b); if (!c) return false; const m = this.me, ph = this.ph, n = c.n, was = { pos: b.ppos, q: b.pq, scale: b.scale, com: b.com }, L0 = ph.toLocal(was, ...m.ppos), L1 = ph.toLocal(b, ...m.pos), over = () => HULL.some((l) => ph.filled(b, add(m.pos, qrot(m.q, l))));
    m.pos = add(ph.toWorld(b, ...add(L0, sub(L1, L0), c.back)), n, 0.3); for (let i = 0; i < 16 && over(); i++) m.pos = add(m.pos, n, 0.5); const out = unit(sub(m.pos, b.pos)); for (let i = 0; i < 90 && over(); i++) m.pos = add(m.pos, out, 1);
    const vn = dot(sub(m.vel, add(b.vel, cross(b.om, sub(m.pos, b.pos)))), n); if (vn < 14) m.vel = add(m.vel, n, Math.max(14 - vn, -1.5 * vn));
    const f = qrot(this.aim, [0, 0, 1]); this.aim = qlook(unit(add(add(f, n, -1.25 * Math.min(0, dot(f, n))), n, 0.25))); if (m.pos[1] < 99 && this.touching(m, m.pos)) this.touchGround(m, m.pos);
    if (this.t - (b.ramT ?? -9) > 0.35) { b.ramT = this.t; this.hit(b, b.spec.boss ? 8 : 16, n.map((v) => -v), c.cell, m.pos); this.wound(n, 1); } return true;
  }
  brush(p) { // loose wreckage gives way to the ship
    const c = this.meet(p); if (!c) return; const m = this.me; p.sleep = false; p.vel = add(m.vel, c.n, -22); p.pos = add(p.pos, c.n, -1.2); p.om = p.om.map((v) => v + rnd(-3, 3)); m.vel = add(m.vel, c.n, 5); this.trauma = Math.max(this.trauma, 0.3); this.ph.spark(m.pos, add(m.vel, c.n, 12));
  }
  // Highest thing under a big craft, wingtip to wingtip, and how far it hangs below its own middle.
  floor(b, ahead) {
    const X = [0, 1, 2].map((i) => qrot(b.q, [i === 0, i === 1, i === 2].map(Number))), h = [b.w, b.h, b.d].map((v) => v * b.scale / 2), ext = (k) => Math.abs(X[0][k]) * h[0] + Math.abs(X[1][k]) * h[1] + Math.abs(X[2][k]) * h[2], ex = ext(0), ez = ext(2), eye = this.me.pos; let top = 0;
    for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) { const x = b.pos[0] + b.vel[0] * ahead + ex * i / 3, z = b.pos[2] + b.vel[2] * ahead + ez * j / 3; top = Math.max(top, Math.max(Math.abs(x - eye[0]), Math.abs(z - eye[2])) > 235 ? TOPS[this.world.biome] : this.world.ground(x, z)); }
    return top + ext(1) + 2;
  }
  attitude(b, want, kp, kd, dt, ff = [0, 0, 0]) { const e = qmul(want, qconj(b.q)), s = e[3] < 0 ? -2 : 2; for (let i = 0; i < 3; i++) b.om[i] += (e[i] * s * kp + (ff[i] - b.om[i]) * kd) * dt; b.om = limit(b.om, 16); b.q = qspin(b.q, b.om, dt); }

  // ------------------------------------------------------------ guns
  sight(a, b) { const d = sub(b, a), l = len(d), n = Math.min(90, l / 4); for (let i = 2; i < n - 1; i++) { const p = add(a, d, i / n); if (p[1] < 96 && this.world.solid(...p)) return false; } return true; }
  findTarget() {
    const m = this.me, f = qrot(this.aim, [0, 0, 1]); let best = null, bs = 1e9; for (const b of this.foes) { const d = sub(b.pos, m.pos), l = len(d), ang = Math.max(0, Math.acos(clamp(dot(d, f) / l, -1, 1)) - b.rad * 0.5 / l); if (l > 300 || ang > 0.34) continue; const s = ang * (1 + l / 260) - (b === this.target ? 0.05 : 0); if (s < bs) { bs = s; best = b; best.ang = ang; } }
    this.target = best && this.sight(m.pos, best.pos) ? best : null;
  }
  shot(l, d, spd, dmg, w, hl, pierce, power) { const m = this.me, p = add(m.pos, qrot(m.q, l)); if (this.shots.length < 240) this.shots.push({ p, d, v: add(m.vel, d, spd), dmg, w, l: hl, pierce, power, t: 0 }); }
  shoot(dt) {
    const m = this.me, L = this.power; m.cool -= dt; m.mcool -= dt; if ((this.scan = (this.scan || 0) - dt) <= 0) { this.scan = 0.08; this.findTarget(); } const tg = this.target && !this.target.dead ? this.target : null;
    if (!((tg && tg.ang < 0.25) || this.trigger)) return;
    let d = qrot(this.aim, [0, 0, 1]); if (tg) { const t = dist(tg.pos, m.pos) / SHOTV, lead = unit(sub(add(tg.pos, sub(tg.vel, m.vel), t), m.pos)), a = Math.acos(clamp(dot(d, lead), -1, 1)); d = unit(lerp3(d, lead, Math.min(1, 0.16 / Math.max(a, 1e-3)))); }
    const q = qlook(d, qrot(this.aim, [0, 1, 0])), cone = (a, ph) => qrot(q, [Math.sin(a) * Math.cos(ph), Math.sin(a) * Math.sin(ph), Math.cos(a)]);
    if (m.cool <= 0) {
      if (this.weapon === 'fan') { m.cool = L > 3 ? 0.095 : 0.11; const rings = [[[2, 0.004]], [[3, 0.012]], [[1, 0], [4, 0.022]], [[1, 0], [6, 0.03]], [[3, 0.012], [7, 0.042]], [[4, 0.014], [10, 0.05]]][L - 1]; for (const [n, a] of rings) for (let i = 0; i < n; i++) { const ph = i / n * 6.2832 + this.t * 2.4 * (n > 2 ? 1 : 0); this.shot([Math.cos(ph) * 1.3, Math.sin(ph) * 0.25, 1.6], cone(a, ph), SHOTV, 1.05, 0.13, 2.1, 0, 6); } }
      else if (this.weapon === 'lance') { m.cool = 0.16; const n = [1, 2, 2, 3, 4, 5][L - 1], dm = [3.1, 2.3, 3, 2.9, 3, 3.3][L - 1]; for (let i = 0; i < n; i++) { const k = i - (n - 1) / 2; this.shot([k * 0.9, 0, 2.4], d, 460, dm, 0.17 + L * 0.02, 6.5 + L * 0.8, 1 + (L >> 1), 9); } }
      else { m.cool = 0.12; for (const s of [-1, 1]) this.shot([s * 0.6, 0, 1.6], cone(0.004, s > 0 ? 0 : Math.PI), SHOTV, 0.8 + L * 0.08, 0.12, 2, 0, 6); }
      this.sfx('shot', this.weapon);
    }
    if (this.weapon === 'seek' && m.mcool <= 0) { m.mcool = 0.66 - L * 0.025; const n = [2, 2, 4, 4, 6, 8][L - 1]; for (let i = 0; i < n; i++) { const ph = i / n * 6.2832 + 0.4, o = qrot(this.aim, [Math.cos(ph), Math.sin(ph) * 0.7, 0.55]); this.missiles.push({ p: add(m.pos, o, 1.5), d: unit(o), v: 40, base: m.vel.map((v) => v * 0.9), t: 0, dmg: 3.1 + L * 0.35 }); } this.sfx('missile'); }
  }

  // ------------------------------------------------------------ enemies
  foe(kind, pos, ai, o = {}) {
    const s = SPEC[kind], b = this.ph.body(kind); if (!b) return null; const L = this.sector * 0.16;
    Object.assign(b, { kind, spec: s, hp: s.hp * (1 + L * (s.boss ? 0.8 : 1)) * (s.boss ? 0.62 + 0.2 * this.power : 0.84 + 0.08 * this.power), ai, t: 0, fire: rnd(0.8, 1.8), volley: 0, yaw: 0, sx: 0, sy: 0, ...o });
    b.max = b.hp; b.pos = pos; b.pos[1] = Math.max(b.pos[1], this.world.ground(pos[0], pos[2]) + 10); b.ppos = pos.slice(); b.vel = this.me.vel.slice(); b.q = qlook(sub(this.me.pos, pos)); b.pq = b.q; if (s.boss) { b.pos[1] = Math.max(b.pos[1], this.floor(b, 0)); b.ppos = b.pos.slice(); } this.foes.push(b); return b;
  }
  courier() { this.foe('dart', this.spot(250, rnd(-30, 30), 12), 'weave', { carry: 'fan', hp: 5, gap: 80, sx: 0, sy: 5, amp: 16, stay: 30, quiet: true }); }
  get bv() { return 46 + Math.min(20, this.level * 3.4); }
  gun(b, i) { const g = b.model.guns[i % b.model.guns.length]; return this.ph.toWorld(b, b.model.w / 2 + g[0], b.com[1], b.model.d / 2 + g[1]); }
  // Shots are fired in your frame of reference, so holding course gets you hit and changing it does not.
  round(p, d, s, r = 0.95) { if (this.eb.length < 380) this.eb.push({ p: p.slice(), v: add(this.me.vel, d, s), r, t: 0 }); }
  axes(p) { const f = unit(sub(this.me.pos, p)), r = unit(cross([0, 1, 0], f)); return [f, r, cross(f, r)]; }
  aimed(p, s = this.bv, r) { this.round(p, unit(sub(this.me.pos, p)), s, r); this.sfx('eshot', 0, p); }
  cone(p, n, a, ph = 0, s = this.bv, r) { const [f, x, y] = this.axes(p), c = Math.cos(a), k = Math.sin(a); for (let i = 0; i < n; i++) { const t = ph + i / n * 6.2832; this.round(p, add(add(f.map((v) => v * c), x, k * Math.cos(t)), y, k * Math.sin(t)), s, r); } this.sfx('eshot', 0, p); }
  fan(p, n, arc, tilt = 0, s = this.bv, r) { const [f, x, y] = this.axes(p); for (let i = 0; i < n; i++) { const a = (i / (n - 1) - 0.5) * arc, c = Math.cos(a), k = Math.sin(a); this.round(p, add(add(f.map((v) => v * c), x, k * Math.cos(tilt)), y, k * Math.sin(tilt)), s, r); } this.sfx('eshot', 0, p); }

  nextWave() {
    const L = this.level, side = () => (Math.random() < 0.5 ? -1 : 1), pool = [
      [3, 0, () => { const n = 5 + Math.min(4, L | 0), x = rnd(-24, 24), y = rnd(-4, 16); for (let i = 0; i < n; i++) { const k = i - (n - 1) / 2; this.foe('dart', this.spot(330 + Math.abs(k) * 16, x + k * 14, y + Math.abs(k) * 3), 'pass', { sx: k * 7, sy: rnd(-5, 7), shooter: i % 2 === 0 }); } return 5.5; }],
      [3, 0, () => { const n = 3 + Math.min(4, L | 0), s = side(); for (let i = 0; i < n; i++) this.after(i * 0.45, () => this.foe('dart', this.spot(60, s * 110, 26), 'weave', { gap: 78 + i * 13, amp: 20, ph: i * 0.9, sy: 5 + (i % 3) * 6, stay: 10, shooter: i % 2 === 1 })); return 7.5; }],
      [3, 0.2, () => { const n = 2 + Math.min(2, L * 0.7 | 0); for (let i = 0; i < n; i++) this.foe('lancer', this.spot(300, (i - (n - 1) / 2) * 60, 24), 'duel', { gap: 105 + i * 8, sx: (i - (n - 1) / 2) * 34, sy: rnd(0, 18), stay: 11 }); return 8; }],
      [2, 0.45, () => { const n = L > 1.6 ? 2 : 1; for (let i = 0; i < n; i++) this.foe('spinner', this.spot(290, (i - (n - 1) / 2) * 60, 16), 'mine', { gap: 125, sx: (i - (n - 1) / 2) * 46, sy: 9, stay: 13 }); return 8; }],
      [2, 0.6, () => { const n = L > 2.4 ? 2 : 1; for (let i = 0; i < n; i++) this.foe('gunship', this.spot(320, (i ? 1 : -1) * 30, 0), 'gun', { gap: 125, sx: (i ? 1 : -1) * 22, sy: 2, stay: 17 }); return 9; }],
      [2, 0.7, () => { const s = side(); this.foe('bomber', this.spot(230, s * 130, 26), 'bomb', { gap: 150, from: s, sy: 14, stay: 19, carry: 'any' }); this.after(1.5, () => { for (const k of [-1, 1]) this.foe('dart', this.spot(300, k * 60, 20), 'weave', { gap: 95, amp: 12, ph: k, sx: k * 26, sy: 4, stay: 9, shooter: true }); }); return 9; }],
    ];
    const ok = pool.filter((p, i) => L >= p[1] && i !== this.lastIdx); let r = rnd(ok.reduce((a, p) => a + p[0], 0)), w = ok[0]; for (const p of ok) { r -= p[0]; if (r <= 0) { w = p; break; } } this.lastIdx = pool.indexOf(w); return w[2]();
  }
  think(b, dt) { // each pilot asks for a velocity; mass and thrust decide what it gets
    const m = this.me, W = this.world, s = b.spec, L = this.level, to = sub(m.pos, b.pos), d = len(to), ahead = -dot(to, this.head); b.t += dt; b.fire -= dt; const can = this.state === 'play' && !m.dead && ahead > 24 && d < 260 && this.phase !== 'climb' && b.fire < 0;
    let want, face = to, up = [0, 1, 0], S = Math.sin, t = b.t; const hold = (T, k = 1.5, vm = 85) => add(m.vel, limit(sub(T, b.pos).map((v) => v * k), vm)); const leave = t > (b.stay || 99);
    if (b.ai === 'pass') { const [, r, u] = this.basis(); if (!b.gone && (ahead < 34 || t > 9)) { b.gone = b.vel.slice(); } want = b.gone ? unit(b.gone).map((v) => v * 95) : unit(sub(add(add(add(m.pos, r, b.sx), u, b.sy), m.vel, 0.35), b.pos)).map((v) => v * 52); face = b.vel; if (can && b.shooter && ahead > 90 && !b.gone) { b.fire = 1.7; this.aimed(this.gun(b, 0)); } }
    else if (leave && !s.boss) { const [, r] = this.basis(); want = add(add([0, 70, 0], r, Math.sign(dot(r, sub(b.pos, m.pos)) || 1) * 95), this.head, 60); face = b.vel; }
    else if (b.ai === 'weave') { const T = this.spot(b.gap, (b.sx || 0) + S(t * 1.25 + (b.ph || 0)) * b.amp, b.sy + S(t * 0.9 + (b.ph || 0) * 1.7) * 7); want = hold(T); face = add(this.head.map((v) => v * 60), sub(want, m.vel), 0.8); if (can && b.shooter && t > 1.5) { b.fire = 2.3 - Math.min(1, L * 0.2); this.aimed(b.pos); } }
    else if (b.ai === 'duel') { const T = this.spot(b.gap, b.sx + S(t * 0.8 + b.sx) * 18, b.sy + S(t * 1.1) * 8); want = hold(T); if (can && t > 1.2) { b.volley++; b.fire = b.volley % 4 ? 0.13 : 1.7 - Math.min(0.7, L * 0.14); this.aimed(this.gun(b, b.volley), this.bv + 8); if (b.volley % 4 === 0 && L > 0.8) this.cone(b.pos, 5, 0.06, rnd(6)); } }
    else if (b.ai === 'mine') { const T = this.spot(b.gap, b.sx + S(t * 0.6) * 14, b.sy + S(t * 0.8) * 6); want = hold(T, 1.1); if (can && t > 1.2) { b.fire = 0.15; b.ang = (b.ang || 0) + 0.42; const n = L > 2 ? 3 : 2; this.cone(b.pos, n, 0.05 + 0.09 * (0.5 + 0.5 * S(t * 1.3)), b.ang, this.bv * 0.88); } }
    else if (b.ai === 'gun') { const T = this.spot(b.gap, b.sx + S(t * 0.5) * 24, b.sy, 14); want = hold(T, 1.1, 60); if (can && t > 1.5) { b.volley++; if (b.volley % 4 === 0) { this.cone(b.pos, 16, 0.13, rnd(1), this.bv * 0.85); this.cone(b.pos, 8, 0.05, rnd(1), this.bv * 0.85); b.fire = 1.6; } else { this.fan(this.gun(b, b.volley), 5, 0.26, b.volley % 2 ? 0 : 1.57); b.fire = 0.8; } } }
    else if (b.ai === 'bomb') { const T = this.spot(b.gap, b.from * lerp(95, -95, t / 17), b.sy, 16); want = hold(T, 0.9, 60); face = add(cross([0, 1, 0], this.head).map((v) => v * -b.from), this.head, 0.5); if (can && t > 1.5) { b.fire = 1.7; b.volley++; this.cone(b.pos, 14 + (L * 2 | 0), b.volley % 2 ? 0.16 : 0.09, b.volley * 0.2, this.bv * 0.78, 1.4); this.aimed(b.pos, this.bv * 0.78, 1.4); } }
    else { const T = this.spot(s.d + S(t * 0.23) * 22, S(t * 0.37) * 34, s.y + S(t * 0.5) * 9, 34); T[1] = Math.max(T[1], this.floor(b, 0.8)); want = hold(T, 0.9, 70); const near = b.rad + 45; if (d < near) want = add(want, unit(sub(b.pos, m.pos)), (near - d) * 3); this.bossThink(b, dt, can, d); }
    // stay out of the scenery
    const gy = Math.max(W.ground(b.pos[0], b.pos[2]), W.ground(b.pos[0] + b.vel[0] * 0.6, b.pos[2] + b.vel[2] * 0.6)) + 5 + b.rad * 0.5; if (b.pos[1] < gy) want[1] = Math.max(want[1], (gy - b.pos[1]) * 3 + 8);
    const a = limit(sub(want, b.vel).map((v) => v * 4.5), s.acc * (b.t < 3 ? 1.7 : 1)); b.vel = add(b.vel, a, dt); b.pos = add(b.pos, b.vel, dt); if (s.boss) { const lo = this.floor(b, 0); if (b.pos[1] < lo) { b.pos[1] = Math.min(lo, b.pos[1] + 90 * dt); b.vel[1] = Math.max(b.vel[1], 0); } } up = add(up, a, s.boss ? 0.002 : 0.011);
    let q; const dir = unit(to); if (b.kind === 'ring') { b.yaw += s.spin * dt; q = qmul(qlook(cross(dir, unit(cross([0, 1, 0], dir))), dir), qy(b.yaw)); } else if (b.kind === 'manta') q = qmul(qlook(to, up), qx(0.62)); else if (b.kind === 'carrier') q = qmul(qlook(this.head, up), qmul(qy(S(t * 0.3) * 0.5), qz(S(t * 0.24) * 0.35))); else if (s.spin) { b.yaw += s.spin * dt; q = qmul(qlook(cross(dir, unit(cross([0, 1, 0], dir))), dir), qy(b.yaw)); } else q = qlook(face, up);
    this.attitude(b, q, s.boss ? 9 : 46, s.boss ? 5.5 : 11, dt);
    if (b.pos[1] < 96 && W.solid(...b.pos) && !s.boss && (b.stuck = (b.stuck || 0) + dt) > 0.12) this.kill(b, b.vel);
  }
  bossThink(b, dt, can, d) {
    const L = this.sector, f = b.hp / b.max, hot = f < 0.4 ? 0.75 : 1, v = this.bv * 0.95; if (b.t < 2.5) return; b.p -= dt; if (!(b.p > 0)) { b.mode = ((b.mode ?? -1) + 1) % 4; b.p = [5.5, 5, 5.5, 4.5][b.mode]; b.fire = 1; b.volley = 0; } if (!can) return; b.volley++;
    if (b.mode === 0) { b.fire = 0.8 * hot; this.fan(this.gun(b, b.volley), 6 + Math.min(3, L), 0.3, b.volley * 0.8, v); this.aimed(this.gun(b, b.volley + 1), v); }
    else if (b.mode === 1) { b.fire = 0.12 * hot; b.ang = (b.ang || 0) + 0.33; this.cone(b.pos, f < 0.5 ? 4 : 3, 0.03 + 0.15 * Math.abs(Math.sin(b.t * 0.9)), b.ang, v * 0.88, 1.25); }
    else if (b.mode === 2) { b.fire = 1.1 * hot; const n = 14 + L * 2; for (const [k, a] of [[n, 0.17], [n >> 1, 0.10], [4, 0.035]]) this.cone(b.pos, k, a, b.volley * 0.3 + a * 9, v * 0.8, 1.35); }
    else { b.fire = 0.16; this.aimed(this.gun(b, b.volley), v * 1.35, 1.05); if (b.volley % 5 === 0) this.cone(b.pos, 8, 0.07, rnd(1), v * 1.1); }
    if (f < 0.55 && L > 0 && Math.random() < 0.02 && this.foes.length < 5) for (const s of [-1, 1]) this.foe('dart', this.spot(280, s * 70, 20), 'pass', { sx: s * 6, sy: 2, shooter: true });
  }

  // ------------------------------------------------------------ damage
  boom(p, size, T = 3000, vel = [0, 0, 0]) { // fireball, light, pressure wave, sound
    const n = Math.round(9 + size * (size > 2 ? 22 : 16)), dir = () => { const z = rnd(-1, 1), a = rnd(6.2832), s = Math.sqrt(1 - z * z); return [s * Math.cos(a), z, s * Math.sin(a)]; };
    for (let i = 0; i < n; i++) { const d = dir(), v = rnd(4, 19) * Math.sqrt(size); this.ph.fire(add(p, d, rnd(size * 1.3)), add(vel.map((q) => q * 0.8), d, v), rnd(0.6, 1.6) * (0.7 + size * 0.2), T * rnd(0.62, 1.18), rnd(0.3, 0.8) * (0.7 + size * 0.14)); }
    for (let i = 0; i < size * 2; i++) { const d = dir(); this.ph.smoke(add(p, d, size), add(vel.map((q) => q * 0.7), d, rnd(4, 11)), rnd(0.8, 1.5) * (0.7 + size * 0.2), rnd(0.9, 2.1)); }
    for (let i = 0; i < 4 + size * 3; i++) this.ph.spark(p, add(vel.map((q) => q * 0.9), dir(), rnd(26, 80)));
    this.lights.push({ p: p.slice(), v: vel.map((q) => q * 0.8), c: blackbody(T).slice(0, 3), i: 90 * size * size + 60, k: 7 / Math.sqrt(size), r: 30 + size * 16 }); if (size > 1.2) this.shocks.push({ p: p.slice(), t: 0, k: Math.min(1.2, size * 0.26), v: 70 });
    const R = 12 + size * 8; for (const b of [...this.foes, ...this.ph.pieces]) { const d = sub(b.pos, p), l = len(d); if (l > R || l < 0.1) continue; this.ph.impulse(b, d.map((v) => v / l * (1 - l / R) * size * 8 * Math.min(b.mass, 260)), [rnd(-1, 1), rnd(-1, 1), rnd(-1, 1)]); }
    const near = this.me ? clamp(1 - dist(p, this.me.pos) / 170, 0, 1) : 0; this.trauma = Math.min(1, this.trauma + size * 0.16 * near); this.sfx('boom', size, p);
  }
  hit(b, dmg, d, cell, at) {
    if (cell[3] === M.core) dmg *= 1.8; const boss = b.spec.boss; b.hp -= dmg; b.flash = boss ? Math.min(0.045, b.flash + 0.03) : Math.min(0.4, b.flash + 0.2);
    this.ph.impulse(b, d.map((v) => v * dmg * (boss ? 2 : Math.min(9, b.mass * 0.09))), sub(at, b.pos)); const k = this.ph.erode(b, cell, Math.min(4.6, boss ? 1.06 + dmg * 0.07 : 1.0 + dmg * 0.22), d.map((v) => v * -9));
    for (let i = 0; i < 2 + dmg * 0.6; i++) this.ph.spark(at, add(add(b.vel, d, -rnd(10, 40)), [rnd(-24, 24), rnd(-18, 24), rnd(-24, 24)]), rnd(0.15, 0.35)); this.sfx('hit', 0, at);
    b.lost = (b.lost || 0) + k; if (b.lost > (boss ? 60 : 24) && b.hp > 0) { b.lost = 0; if (this.ph.shed(b) > 40) this.boom(at, 1, 2600, b.vel); } if (boss && (b.hits = (b.hits || 0) + 1) % 12 === 0) { let c = 0; for (const m of b.a) if (m === M.core) c++; b.core0 ??= c; if (c < b.core0 * 0.35) b.hp = 0; else b.hp = Math.min(b.hp, b.max * (c / b.core0 + 0.12)); } // no core, no boss
    if (b.hp <= 0 || b.n < b.n0 * (boss ? 0.2 : 0.3)) this.kill(b, d.map((v) => v * 12));
  }
  kill(b, push = [0, 0, 0]) {
    if (b.dead) return; b.dead = true; const s = b.spec, boss = s.boss; this.chainT = 3.2; this.score += Math.round(s.score * Math.floor(this.chain)); this.kills++; this.chain = Math.min(8, this.chain + (boss ? 2 : 0.2 + s.hp * 0.004)); this.charge = Math.min(1, this.charge + (boss ? 1 : 0.022 + s.hp * 0.0013));
    this.boom(b.pos, boss ? 7 : clamp(b.rad * 0.24, 1.1, 3.4), boss ? 3700 : 3100, b.vel); b.vel = add(b.vel, push); b.om = b.om.map((v) => v + rnd(-3, 3)); this.ph.shatter(b, boss ? 8 : b.n > 900 ? 4 : b.n > 350 ? 3 : 2, boss ? 20 : 13, boss ? 7 : 4);
    if (b.carry) this.drop(b.carry === 'any' ? pick(['fan', 'lance', 'seek']) : b.carry, b.pos); else if (!boss && this.st - this.lastDrop > 22 && s.hp > 10) this.drop(this.me.hp <= 2 && Math.random() < 0.6 ? 'hull' : pick(['fan', 'lance', 'seek']), b.pos);
    this.ph.free(b); this.foes.splice(this.foes.indexOf(b), 1); if (this.target === b) this.target = null;
    if (boss) {
      this.slow = 1.4; this.boss = null; this.phase = 'clear'; for (const e of this.eb) this.ph.spark(e.p, add(e.v, [rnd(-9, 9), rnd(-9, 9), rnd(-9, 9)])); this.eb = []; const p = b.pos.slice(), v = b.vel.slice();
      for (let i = 0; i < 8; i++) this.after(0.22 + i * 0.22, () => this.boom(add(add(p, v, 0.2 + i * 0.16), [rnd(-26, 26), rnd(-22, 10), rnd(-26, 26)]), rnd(2, 3.8), 3200, v.map((q) => q * 0.6)));
      this.after(0.9, () => { this.drop('hull', add(p, [-8, 0, 0])); this.drop(pick(['fan', 'lance', 'seek']), add(p, [8, 0, 0])); }); this.after(7, () => this.travel()); this.emit('boss', null); this.emit('clear', this.env.name);
    }
  }
  drop(type, p) { this.lastDrop = this.st; const b = this.ph.body(PK[type]); if (!b) return; Object.assign(b, { type, t: 0, c: 1 }); b.pos = p.slice(); b.ppos = p.slice(); b.vel = this.me.vel.slice(); b.om = [1, 2, 0.6]; this.picks.push(b); }
  take(b) {
    const m = this.me; let text; if (b.type === 'hull') { if (m.hp < MAXHP) { m.hp++; text = 'Hull repaired'; } else { this.score += 1000; text = '1,000'; } this.ph.restore(m); } else { const same = this.weapon === b.type; this.weapon = b.type; if (this.power < MAXP) this.power++; else if (same) this.score += 1000; text = `${WEAPONS[b.type]} ${this.power}`; }
    this.emit('toast', text); this.sfx('pick'); this.lights.push({ p: m.pos.slice(), v: m.vel.slice(), c: { fan: [1, 0.75, 0.3], lance: [0.5, 0.85, 1], seek: [0.5, 1, 0.6], hull: [1, 1, 1] }[b.type], i: 90, k: 4, r: 40 }); for (let i = 0; i < 16; i++) { const a = i / 16 * 6.283; this.ph.spark(m.pos, add(m.vel, qrot(m.q, [Math.cos(a) * 26, Math.sin(a) * 26, 0])), 0.35); }
  }
  wound(d, hard = 0) {
    const m = this.me; if (m.dead || this.state !== 'play' || m.inv > 0 || this.white > 0.3 || (!hard && m.grace > 0)) return; m.hp--; m.inv = 1.8; m.hurt = true; this.hurt = 1; this.trauma = Math.min(1, this.trauma + 0.65); this.chain = 1; this.slow = 0.2; this.sfx('hurt'); d = unit(d);
    m.vel = add(m.vel, d, 16); m.om = m.om.map(() => rnd(-9, 9)); const c = this.ph.anyCell(m, this.ph.toLocal(m, ...add(m.pos, d, -3))); if (c) this.ph.erode(m, c, 6, d.map((v) => v * -8), 0.05); for (let i = 0; i < 8; i++) this.ph.fire(add(m.pos, d, -1), add(m.vel, [rnd(-9, 9), rnd(-9, 9), rnd(-9, 9)]), rnd(0.25, 0.6), rnd(2000, 3000), rnd(0.2, 0.5));
    for (const e of this.eb) if (dist(e.p, m.pos) < 26) e.dead = true; if (m.hp <= 0) { m.dead = true; this.boom(m.pos, 2.4, 3600, m.vel); this.ph.shatter(m, 4, 9, 5); this.slow = 1.6; this.deadT = 2.6; }
  }
  pulse() {
    const m = this.me; if (this.state !== 'play' || !m || m.dead || this.charge < 1) return; this.charge = 0; this.wave = { p: m.pos.slice(), v: m.vel.slice(), r: 3, hit: new Set() }; this.sfx('pulse'); this.trauma = Math.min(1, this.trauma + 0.35); m.inv = Math.max(m.inv, 1.2); this.lights.push({ p: m.pos.slice(), v: m.vel.slice(), c: [0.55, 0.8, 1], i: 1600, k: 2.4, r: 150 }); this.shocks.push({ p: m.pos.slice(), v3: m.vel, t: 0, k: 1.4, v: 120 });
  }
  onCrash(p, r) { const s = clamp(r * 0.4, 0.8, 2.6); this.boom([p[0], p[1] + 1, p[2]], s, 2500, [0, 6, 0]); for (let i = 0; i < r * 3; i++) { const a = rnd(6.283), v = rnd(3, 13); this.ph.smoke([p[0] + Math.cos(a) * r, p[1] + 1, p[2] + Math.sin(a) * r], [Math.cos(a) * v, rnd(1, 6), Math.sin(a) * v], rnd(1.2, 2.6), rnd(1.2, 2.6), DUST[this.world.biome]); } }
  // climb into cloud, swap the world underneath, come out over the next place
  travel() { if (this.state !== 'play' || this.me.dead) return; this.phase = 'climb'; this.ct = 0; this.eb = []; this.sfx('travel'); }

  // ------------------------------------------------------------ step
  update(dt) {
    const raw = dt; if (this.slow > 0) { this.slow -= raw; dt *= 0.32 + 0.68 * smooth(0.35, 0, this.slow); } const m = this.me, ph = this.ph, play = this.state === 'play'; this.t += dt; this.dtFrame = dt; ph.drops.length = 0;
    this.hurt = Math.max(0, this.hurt - raw * 1.8); this.trauma = Math.max(0, this.trauma - dt * 1.5); if (!m) return;
    for (let i = this.timers.length - 1; i >= 0; i--) { const k = this.timers[i]; if (!k) continue; k.t -= dt; if (k.t <= 0) { this.timers.splice(i, 1); k.fn(); } }
    m.ppos = m.pos.slice(); m.pq = m.q; m.flash = 0; if (!m.dead) this.fly(dt); else { m.vel = m.vel.map((q) => q * Math.exp(-dt * 0.5)); const p = add(m.pos, m.vel, dt * 0.35); if (p[1] < WL + 2 || this.world.solid(...p)) m.vel = [0, 0, 0]; else m.pos = p; }
    if (play) this.direct(dt, raw); if (this.deadT > 0 && (this.deadT -= raw) <= 0) { this.state = 'over'; this.emit('over'); } if ((this.chainT -= dt) < 0 && this.chain > 1) this.chain = Math.max(1, this.chain - dt * 1.5);
    for (const b of [...this.foes]) {
      b.ppos = b.pos.slice(); b.pq = b.q; b.flash = Math.max(0, b.flash - dt * 6); this.think(b, dt); if (b.dead) continue; if (b.spec.boss && dist(b.pos, m.pos) > 430) { b.pos = this.spot(385, 0, 30); b.pos[1] = Math.max(b.pos[1], this.floor(b, 0)); b.ppos = b.pos.slice(); b.vel = m.vel.slice(); } // you cannot outrun a boss: it comes round in front
      const d = dist(b.pos, m.pos); if (d > 460 || (b.gone && dot(sub(b.pos, m.pos), this.head) < -90)) { ph.free(b); this.foes.splice(this.foes.indexOf(b), 1); continue; }
      if (b.hp < b.max * 0.45 && Math.random() < dt * (b.spec.boss ? 30 : 14)) { const p = add(b.pos, [rnd(-0.5, 0.5) * b.rad, rnd(-0.2, 0.2) * b.rad, rnd(-0.5, 0.5) * b.rad]); ph.fire(p, b.vel.map((v) => v * 0.8), rnd(0.8, 1.8), rnd(1500, 2500), 0.5); ph.smoke(p, b.vel.map((v) => v * 0.5), rnd(0.9, 1.4), 1.2); }
      if (!m.dead && d < b.rad + 8 && !this.ram(b) && !b.spec.boss && !b.dead) { const c = ph.trace(b, m.ppos, add(m.pos, m.vel, dt), 1.2); if (c) { const n = unit(sub(m.pos, b.pos)); this.hit(b, b.spec.boss ? 8 : 16, n.map((v) => -v), c, m.pos); m.vel = add(m.vel, n, 34); this.wound(n, 1); } }
    }
    for (let i = 0; i < this.foes.length; i++) for (let j = i + 1; j < this.foes.length; j++) { const a = this.foes[i], b = this.foes[j], v = sub(b.pos, a.pos), r = (a.rad + b.rad) * 0.9, d = len(v); if (d < r && d > 0.1) { const f = (r - d) * 34 * dt / d, s = a.mass + b.mass; a.vel = add(a.vel, v, -f * b.mass / s); b.vel = add(b.vel, v, f * a.mass / s); } }
    this.stepShots(dt); this.stepRounds(dt); this.stepMissiles(dt); this.stepPicks(dt); this.stepPulse(dt); this.world.cool(dt);
    for (const l of this.lights) { l.i *= Math.exp(-dt * l.k); if (l.v) l.p = add(l.p, l.v, dt); } this.lights = this.lights.filter((l) => l.i > 2); for (const s of this.shocks) { s.t += dt; if (s.v3) s.p = add(s.p, s.v3, dt); } this.shocks = this.shocks.filter((s) => s.t < 1.1);
    ph.stepPieces(dt, m.pos); if (!m.dead) for (const p of ph.pieces) if (p.n > 40 && dist(p.pos, m.pos) < p.rad + 5) this.brush(p);
    this.camQ = qslerp(this.camQ, this.aim, 1 - Math.exp(-dt * 7.5)); ph.flush([...this.foes, ...this.picks, m]);
  }
  direct(dt, raw) {
    const m = this.me; if (this.phase === 'waves') {
      this.st += dt; this.next -= dt; if (this.next <= 0 && this.st < SECTOR && this.foes.length < 6) this.next = (this.nextWave() * (1 - Math.min(0.35, this.sector * 0.06))) || 4;
      if (this.st >= SECTOR && !this.foes.length && !this.timers.length && !m.dead) { this.phase = 'boss'; const k = BOSS[this.sector % BOSS.length]; this.emit('warn', SPEC[k].title); this.sfx('warn'); this.after(1.6, () => { this.boss = this.foe(k, this.spot(390, 0, 30), 'boss', { fire: 1, p: 0 }); this.emit('boss', SPEC[k].title); }); } else if (this.st > SECTOR + 12) for (const f of this.foes) f.stay = 0;
    } else if (this.phase === 'climb') { this.ct += raw; this.white = smooth(0.9, 2.3, this.ct); if (this.ct > 2.4) { this.sector++; this.place((this.world.biome + 1) % BIOMES.length); this.phase = 'load'; this.emit('load'); } }
    else if (this.phase === 'load') { this.white = 1; const p = START[this.world.biome]; m.pos = p.slice(); m.ppos = p.slice(); this.camQ = this.aim.slice(); if (this.loaded) { this.loaded = false; this.phase = 'arrive'; this.ct = 0; this.cut = 2; this.prev = null; this.emit('sector', this.env); } }
    else if (this.phase === 'arrive') { this.ct += raw; this.white = 1 - smooth(0.1, 1.7, this.ct); if (this.ct > 1.8) { this.phase = 'waves'; this.st = 0; this.next = 2; this.lastDrop = -8; this.lastIdx = -1; m.inv = 1; } }
  }
  stepShots(dt) {
    const W = this.world; for (const s of this.shots) { s.t += dt; const a = s.p, b = add(a, s.v, dt);
      for (const f of this.foes) { if (f.dead || (s.last === f && s.t < s.lt)) continue; const rv = add(b, f.vel, -dt), c = this.ph.trace(f, a, rv, f.spec.boss ? 0 : 0.7); if (!c) continue; const at = this.ph.toWorld(f, c[0] + 0.5, c[1] + 0.5, c[2] + 0.5); this.hit(f, s.dmg, s.d, c, at); if (s.pierce > 0) { s.pierce--; s.last = f; s.lt = s.t + 0.05; } else s.dead = true; break; }
      if (!s.dead && b[1] < 96) for (const k of [0.33, 0.66, 1]) { const p = add(a, sub(b, a), k); if (W.solid(...p)) { s.dead = true; for (let i = 0; i < 3; i++) this.ph.spark(add(p, s.d, -1), [rnd(-20, 20), rnd(0, 24), rnd(-20, 20)], 0.25); if (Math.random() < 0.22) { const l = W.carve(...p, 1.9); for (let i = 0; i < l.length; i += 4) this.ph.chip([l[i], l[i + 1], l[i + 2]], 0.6, l[i + 3], add(s.d.map((q) => q * -10), [rnd(-8, 8), rnd(2, 14), rnd(-8, 8)])); } break; } else if (p[1] < WL) { s.dead = true; this.ph.splash(p[0], p[2], 0.12); break; } }
      s.p = b; if (s.t > 0.95) s.dead = true; } this.shots = this.shots.filter((s) => !s.dead);
  }
  stepRounds(dt) {
    const m = this.me, W = this.world; for (const e of this.eb) { e.t += dt; e.p = add(e.p, e.v, dt); const d = sub(e.p, m.pos), l = len(d); if (e.t > 6 || dot(d, this.head) < -34 || l > 420) { e.dead = true; continue; } if (e.p[1] < WL || (e.p[1] < 96 && W.solid(...e.p))) { e.dead = true; for (let i = 0; i < 2; i++) this.ph.spark(e.p, [rnd(-14, 14), rnd(0, 16), rnd(-14, 14)], 0.2); continue; }
      if (m.dead) continue; if (l < e.r * 0.7 + 1.6) { if (m.grace > 0) { e.v = add(e.v.map((v) => -v), m.vel, 1.5); e.p = add(e.p, unit(d), 3); } else { e.dead = true; this.wound(sub(e.v, m.vel)); } } else if (l < 6 && !e.g) { e.g = 1; this.charge = Math.min(1, this.charge + 0.014); this.score += 5; } } this.eb = this.eb.filter((e) => !e.dead);
  }
  stepMissiles(dt) {
    for (const s of this.missiles) { s.t += dt; let best = null, bd = 1e9; if (s.t > 0.14) for (const b of this.foes) { const d = dist(b.pos, s.p) * (dot(sub(b.pos, this.me.pos), this.head) < 0 ? 3 : 1) - (b === s.tg ? 14 : 0); if (d < bd) { bd = d; best = b; } } s.tg = best; const f = best ? unit(sub(add(best.pos, sub(best.vel, s.base), 0.12), s.p)) : this.head; s.d = unit(add(s.d, f, 6.5 * dt)); s.v = Math.min(190, s.v + 230 * dt); const a = s.p, v = add(s.base, s.d, s.v), b = add(a, v, dt); s.tr = (s.tr || 0) + dt; if (s.tr > 0.024) { s.tr = 0; this.ph.smoke(a, s.base.map((q) => q * 0.9), 0.34, 0.45); }
      for (const o of this.foes) { const c = this.ph.trace(o, a, add(b, o.vel, -dt), 1); if (c) { this.hit(o, s.dmg, s.d, c, this.ph.toWorld(o, c[0], c[1], c[2])); s.dead = true; for (let i = 0; i < 5; i++) this.ph.fire(a, add(o.vel, [rnd(-9, 9), rnd(-9, 9), rnd(-9, 9)]), rnd(0.6, 1.2), 2700, 0.35); break; } }
      s.p = b; if (s.t > 3 || (b[1] < 96 && this.world.solid(...b)) || b[1] < WL) s.dead = true; } this.missiles = this.missiles.filter((s) => !s.dead);
  }
  stepPicks(dt) {
    const m = this.me, order = ['fan', 'lance', 'seek']; for (const b of [...this.picks]) { b.t += dt; b.ppos = b.pos.slice(); b.pq = b.q; const to = sub(m.pos, b.pos), d = len(to) + 0.1; if (!m.dead && d < 5.5) { this.take(b); this.ph.free(b); this.picks.splice(this.picks.indexOf(b), 1); continue; } const want = add(m.vel, to, (14 + 50 * clamp(1 - d / 50, 0, 1) + b.t * 3) / d); b.vel = add(b.vel, sub(want, b.vel), Math.min(1, dt * 3)); b.pos = add(b.pos, b.vel, dt); b.pos[1] = Math.max(b.pos[1], this.world.ground(b.pos[0], b.pos[2]) + 3); b.q = qspin(b.q, b.om, dt);
      if (b.type !== 'hull' && b.t > 2.2 * b.c) { b.c++; b.type = order[(order.indexOf(b.type) + 1) % 3]; b.model = MODELS[PK[b.type]]; b.a.set(b.model.a); b.hull = PK[b.type]; b.flash = 0.6; } b.flash = Math.max(0, b.flash - dt * 3); if (b.t > 30) { this.ph.free(b); this.picks.splice(this.picks.indexOf(b), 1); } }
  }
  stepPulse(dt) {
    const w = this.wave; if (!w) return; w.r += 150 * dt; w.p = add(w.p, w.v, dt); if (w.r > 230) { this.wave = null; return; } for (const e of this.eb) if (dist(e.p, w.p) < w.r) { e.dead = true; this.score += 10; this.ph.spark(e.p, add(e.v, sub(e.p, w.p), 0.8), 0.4); }
    for (const b of [...this.foes]) { const d = sub(b.pos, w.p), l = len(d) || 1; if (l < w.r && !w.hit.has(b)) { w.hit.add(b); const n = d.map((v) => v / l); b.vel = add(b.vel, n, Math.min(60, 9000 / b.mass)); b.om = b.om.map(() => rnd(-5, 5)); const c = this.ph.anyCell(b, this.ph.toLocal(b, ...w.p)); if (c) this.hit(b, 42, n, c, this.ph.toWorld(b, ...c)); } } for (const p of this.ph.pieces) if (!w.hit.has(p) && dist(p.pos, w.p) < w.r) { w.hit.add(p); p.vel = add(p.vel, unit(sub(p.pos, w.p)), 32); }
  }

  // ------------------------------------------------------------ view
  camera() {
    const a = this.aspect, m = this.me, v01 = clamp((len(m.vel) - SLOW) / (FAST - SLOW), 0, 1.4), menu = this.state === 'menu', fov = (a > 1 ? 0.98 : lerp(1.30, 1.10, clamp((a - 0.45) / 0.55, 0, 1))) * (1 + 0.09 * v01), fy = 1 / Math.tan(fov / 2), s = this.still ? 0 : this.trauma ** 2, sh = (k) => (Math.sin(this.t * 34 + k * 7) + Math.sin(this.t * 53 + k * 3)) * 0.5 * s;
    let C, off, dst; if (menu) { const y = 0.75 + Math.sin(this.t * 0.09) * 0.55, f = qrot(this.camQ, [0, 0, 1]); C = qmul(qy(Math.atan2(f[0], f[2]) - y), qx(0.13)); dst = 15; off = a > 1 ? [-4.6, 0.6] : [0, -2.7]; } else { C = qmul(this.camQ, qmul(qx(0.105 + sh(1) * 0.02), qz(-(m.sx || 0) * 0.16 + sh(2) * 0.03))); dst = 13.5 + v01 * 3.5; off = [sh(3) * 0.5, a > 1 ? 3.0 : 3.5]; }
    const F = qrot(C, [0, 0, 1]), U = qrot(C, [0, 1, 0]), R = qrot(C, [1, 0, 0]); const W = this.world, B = this.foes.filter((b) => b.spec.boss && dist(b.pos, m.pos) < b.rad + 24), shut = (q) => (q[1] < 97 && W.solid(...q)) || B.some((b) => this.ph.filled(b, q)), at = (k) => { const p = add(add(add(m.pos, F, -dst * k), U, off[1] * k), R, off[0] * k); p[1] = Math.max(p[1], WL + 0.9); return p; };
    let free = 0, run = 0; for (let i = 1; i <= 24; i++) { const p = at(i / 24); if (shut(p) || shut([p[0], p[1] - 0.6, p[2]])) { if (++run > 2) break; } else { run = 0; free = i / 24; } } // twigs and lamp posts do not count
    const a0 = this.arm ?? 1, ft = this.dtFrame || 0; this.arm = this.cut ? free : clamp(free, a0 - ft * 10, a0 + ft * 1.1); let p = at(this.arm); while (this.arm > 0 && shut(p)) { this.arm = Math.max(0, this.arm - 0.04); p = at(this.arm); }
    return { p, R, U, F, fx: fy / a, fy };
  }
  project(p) { const c = this.cam, d = sub(p, c.p), w = dot(d, c.F); return [dot(d, c.R) * c.fx / Math.abs(w) * 0.5 + 0.5, dot(d, c.U) * c.fy / Math.abs(w) * 0.5 + 0.5, w]; }
  traffic(ox, oz, dt, glow) { // cars in the streets and in the lanes above them; returns how many are in sight
    const T = this.t, W = this.world, c = this.cam.p, F = this.cam.F, C = this.cars; let n = 0;
    for (let cx = Math.floor((c[0] - 170) / 32); cx <= Math.floor((c[0] + 170) / 32); cx++) { const cm = ((cx % 8) + 8) % 8; if (cm === 1) continue; if (cm !== 7) for (let k = Math.floor((c[2] - 130) / 40); k <= Math.ceil((c[2] + 130) / 40); k++) for (const l of [17.5, 31.5]) for (const s of [1.55, 7.45]) { const p = [cx * 32 + s, 17.45, k * 40 + l], d = dist(p, c); if (d < 130) glow(p, [1, 0.58, 0.26], 1.5, 0.9 * Math.min(1, (130 - d) / 40)); } for (const [lvl, base] of [[0, cm === 7 ? 26 : 12], [1, 47]]) for (const lane of [0, 1]) { if (lvl && (cx + lvl) % 2) continue; const dir = lane ? 1 : -1, x = cx * 32 + (lane ? 6.1 : 2.9), v = dir * (lvl ? 30 : cm === 7 ? 26 : 13) * (1 + (cm * 7 % 5) * 0.09), gap = lvl ? 46 : 36, off = v * T + cm * 11 + lane * 17 + lvl * 23;
      for (let k = Math.floor((c[2] - 210 - off) / gap); k <= Math.ceil((c[2] + 210 - off) / gap); k++) { const id = ((k * 73 + cm * 31 + lane * 17) % 11 + 11) % 11; if (id < 3 || n > 690) continue; const z = k * gap + off + id * 1.7, y = base + (lvl ? id * 0.5 : 0), dx = x - c[0], dy = y - c[1], dz = z - c[2]; if (dx * F[0] + dy * F[1] + dz * F[2] < -4 || Math.hypot(dx, dz) > 215 || (lvl && Math.hypot(dx, dy, dz) < 26) || W.solid(x, y + 0.5, z) || (!lvl && !W.solid(x, y - 0.9, z))) continue;
        const o = n++ * 8; C[o] = x - ox; C[o + 1] = y; C[o + 2] = z - oz; C[o + 3] = C[o + 6] = 1; C[o + 4] = lane ? 0 : Math.PI; C[o + 5] = id / 11; C[o + 7] = v * dt; for (const s of [-0.54, 0.54]) { glow([x + s, y + 0.52, z + dir * 2.0], [1, 0.90, 0.74], 0.85, 2.6); glow([x + s, y + 0.55, z - dir * 2.0], [1, 0.05, 0.03], 0.6, 1.9); } } } }
    return n;
  }
  frame(time) {
    const cam = this.camera(), prev = this.cut ? cam : this.prev || cam; this.prev = cam; this.cam = cam; const m = this.me, ph = this.ph, ox = Math.round(cam.p[0] / 2048) * 2048, oz = Math.round(cam.p[2] / 2048) * 2048, dt = this.dtFrame || 0, env = this.env; const nc = ph.stepCubes(dt, m.pos, ox, oz), puffs = ph.sortPuffs(cam, ox, oz); this.dtFrame = 0;
    const objs = [], shown = !m.dead && this.arm > 0.3; if (shown) { // squeezed against a wall, look out past the ship, not at its insides
      m.flash = m.inv > 0 && m.hurt ? 0.34 * (0.5 + 0.5 * Math.sin(this.t * 34)) : 0; objs.push(m); } objs.push(...this.foes, ...this.picks, ...ph.pieces); const S = this.sbuf; let ns = 0;
    const put = (p, l, d, w, k, sp, c, pw) => { if (ns < MAX_SHOT) S.set([p[0] - ox, p[1], p[2] - oz, l, d[0], d[1], d[2], w, c[0], c[1], c[2], pw, k, sp, 0, 0], ns++ * 16); };
    const flame = (b, c, k) => { const d = qrot(b.q, [0, 0, 1]); for (const [x, z, s] of b.model.jets) { const p = ph.toWorld(b, b.model.w / 2 + x, b.com[1], b.model.d / 2 + z), l = k * s * b.scale * 3.6 * (0.86 + 0.24 * Math.random()); put(add(p, d, -l * 0.94), l, d, s * b.scale * 1.9, 2, 0, c, 4.2); } };
    const nCars = this.world.biome === 0 ? this.traffic(ox, oz, dt, (p, c, r, k) => put(p, 0, [0, 0, 1], r, 3, 0, c, k)) : 0;
    for (const b of this.foes) if (b.model.jets.length) flame(b, [1.0, 0.30, 0.14], 0.8); const lights = [...this.lights].sort((a, b) => b.i - a.i).slice(0, 5).map((l) => ({ p: l.p, r: l.r, c: l.c, i: l.i }));
    if (shown) { const n = qrot(m.q, [0, 0, 1]); flame(m, [0.62, 0.84, 1.0], 0.9 + m.thr * 1.5);  lights.push({ p: add(m.pos, n, -3.4), r: 16, c: [0.3, 0.68, 1], i: 5 + m.thr * 7 }); }
    for (let i = 1; i < this.trail.length; i++) { const a = this.trail[i - 1], b = this.trail[i], g = Math.min(a[2], b[2]) * (i / this.trail.length); if (g > 0.02) for (const s of [0, 1]) { const d = sub(b[s], a[s]), l = len(d); if (l > 0.01) put(add(a[s], d, 0.5), l * 0.5, d.map((v) => v / l), 0.045 + (1 - i / this.trail.length) * 0.10, 4, g * 0.42, [1, 1, 1], 0.33); } }
    for (const s of this.shots) put(s.p, s.l, s.d, s.w, 0, 0, MINE, s.power); for (const s of this.missiles) { put(s.p, 0.7, s.d, 0.16, 0, 0, [0.75, 1, 0.8], 4); put(add(s.p, s.d, -1.5), 1.1, s.d, 0.24, 2, 0, [1, 0.6, 0.25], 7); }
    const near = []; for (const e of this.eb) { const d = dist(e.p, cam.p); put(e.p, 0, [0, 0, 1], e.r * Math.min(1, e.t * 7) * (0.8 + Math.min(0.7, d * 0.004)), 1, e.t * 3.2 + e.r, THEIRS, 0.8); near.push([d, e]); } near.sort((a, b) => a[0] - b[0]); for (const [, e] of near.slice(0, 11 - lights.length)) lights.push({ p: e.p, r: 17, c: THEIRS, i: 13 }); if (lights.length < 12 && this.shots.length) lights.push({ p: this.shots[this.shots.length - 1].p, r: 14, c: MINE, i: 7 });
    if (this.wave) put(this.wave.p, 0, [0, 0, 1], this.wave.r, 6, 0, MINE, 1.7 * (1 - this.wave.r / 235));
    const sh = this.shocks.slice(-4).map((s) => { const u = this.project(s.p); return u[2] > 1 ? [u[0], u[1], s.t * s.v * cam.fy / u[2] * 0.5, s.k * (1 - s.t / 1.1)] : [0, 0, 0, 0]; }), cut = this.cut > 0; if (cut) this.cut--; const calm = this.calm; this.calm = 0;
    const van = this.project(add(cam.p, unit(m.vel), 500)), v01 = clamp((len(m.vel) - 58) / (FAST - 58), 0, 1.5), rush = this.still || this.state === 'menu' ? 0 : v01 * v01 * 0.07;
    return { cam, prev, ox, oz, env, time, objs, biome: this.world.biome, cubes: ph.out, nCubes: nc, puffs, nPuffs: ph.nPuffs, cars: this.cars, nCars, scars: this.world.scars, probe: m.pos.slice(), shots: S, nShots: ns, lights, drops: ph.drops, shocks: sh, hurt: this.hurt, cut, calm, white: this.white, veil: veil(env), win: [Math.round(cam.p[0] / 32) * 32 - ox, Math.round(cam.p[2] / 32) * 32 - oz, 204, 830], rush: [van[2] > 0 ? van[0] : 0.5, van[2] > 0 ? van[1] : 0.5, rush] };
  }
}
function lerp3(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
