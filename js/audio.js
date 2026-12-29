// All sound is synthesised: no samples to download.
export class Sfx {
  constructor() { this.on = true; this.last = {}; this.place = 0; this.heat = 0; this.near = 1; }
  unlock() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {}); return; }
    const A = window.AudioContext || window.webkitAudioContext; if (!A) return;
    try { this.build(new A({ latencyHint: 'interactive' })); this.timer = setInterval(() => this.music(), 120); } catch { this.ctx = null; }
  }
  build(ctx) {
    this.ctx = ctx; const c = ctx.createDynamicsCompressor(); c.threshold.value = -16; c.ratio.value = 5; c.attack.value = 0.004; c.release.value = 0.18;
    this.out = ctx.createGain(); this.out.gain.value = this.on ? 0.8 : 0; c.connect(this.out).connect(ctx.destination); this.bus = c;
    this.mus = ctx.createGain(); this.mus.gain.value = 0.5; this.mus.connect(c);
    const d = ctx.createDelay(1); d.delayTime.value = 0.36; const f = ctx.createGain(); f.gain.value = 0.42; const lp = ctx.createBiquadFilter(); lp.frequency.value = 1800; d.connect(lp).connect(f).connect(d); d.connect(this.mus); this.echo = d;
    const n = ctx.sampleRate * 2, b = ctx.createBuffer(1, n, ctx.sampleRate), x = b.getChannelData(0); for (let i = 0; i < n; i++) x[i] = Math.random() * 2 - 1; this.noise = b; this.next = ctx.currentTime + 0.1; this.step = 0;
    // engine: rushing air over a low drone, both follow your speed
    const s = ctx.createBufferSource(), o = ctx.createOscillator(); this.air = ctx.createBiquadFilter(); this.airG = ctx.createGain(); this.drone = o; this.droneG = ctx.createGain(); const q = ctx.createBiquadFilter(); q.frequency.value = 210;
    s.buffer = b; s.loop = true; this.air.type = 'bandpass'; this.air.Q.value = 0.6; this.airG.gain.value = 0; this.droneG.gain.value = 0; o.type = 'sawtooth'; o.frequency.value = 50; s.connect(this.air).connect(this.airG).connect(c); o.connect(q).connect(this.droneG).connect(c); s.start(); o.start();
  }
  engine(v, thr, on) { if (!this.ctx) return; const t = this.ctx.currentTime, k = on ? 1 : 0; this.air.frequency.setTargetAtTime(240 + v * 900, t, 0.12); this.airG.gain.setTargetAtTime(k * (0.018 + v * 0.05), t, 0.15); this.drone.frequency.setTargetAtTime(46 + v * 34 + thr * 16, t, 0.12); this.droneG.gain.setTargetAtTime(k * (0.05 + thr * 0.05), t, 0.15); }
  mute(v) { this.on = !v; if (this.ctx) this.out.gain.setTargetAtTime(v ? 0 : 0.8, this.ctx.currentTime, 0.03); }
  rest(v) { if (this.ctx) v ? this.ctx.suspend().catch(() => {}) : this.ctx.resume().catch(() => {}); }
  env(g, t, a, peak, d) { peak = Math.max(0.0002, peak * this.near); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + a); g.gain.exponentialRampToValueAtTime(0.0001, t + a + d); }
  tone(type, f0, f1, dur, vol, o = {}) {
    const c = this.ctx, t = o.at ?? c.currentTime, s = c.createOscillator(), g = c.createGain(); s.type = type; s.frequency.setValueAtTime(f0, t); s.frequency.exponentialRampToValueAtTime(Math.max(10, f1), t + dur); this.env(g, t, o.a || 0.003, vol, dur);
    let n = s; if (o.lp) { const q = c.createBiquadFilter(); q.type = 'lowpass'; q.frequency.setValueAtTime(o.lp, t); q.Q.value = o.q || 0.5; if (o.lp1) q.frequency.exponentialRampToValueAtTime(o.lp1, t + dur); n = n.connect(q); }
    n.connect(g).connect(o.to || this.bus); if (o.echo) { const e = c.createGain(); e.gain.value = o.echo; g.connect(e).connect(this.echo); } s.start(t); s.stop(t + dur + (o.a || 0) + 0.05);
  }
  hiss(type, f0, f1, dur, vol, o = {}) {
    const c = this.ctx, t = o.at ?? c.currentTime, s = c.createBufferSource(), q = c.createBiquadFilter(), g = c.createGain(); s.buffer = this.noise; s.loop = true; q.type = type; q.Q.value = o.q || 0.7; q.frequency.setValueAtTime(f0, t); q.frequency.exponentialRampToValueAtTime(f1, t + dur); this.env(g, t, o.a || 0.002, vol, dur); s.connect(q).connect(g).connect(this.bus); s.start(t, Math.random()); s.stop(t + dur + (o.a || 0) + 0.05);
  }
  play(k, p, near = 1) {
    this.near = near; this.fx(k, p); this.near = 1;
  }
  fx(k, p) {
    if (!this.ctx || !this.on || this.ctx.state !== 'running') return; const t = this.ctx.currentTime, gap = { shot: 0.05, hit: 0.045, eshot: 0.07, boom: 0.05, splash: 0.12, missile: 0.1 }[k] || 0; if (gap && t - (this.last[k] || 0) < gap) return; this.last[k] = t; const r = 0.94 + Math.random() * 0.12;
    if (k === 'shot') { if (p === 'lance') { this.tone('sawtooth', 1250 * r, 340, 0.1, 0.035, { lp: 3600, lp1: 700 }); this.hiss('highpass', 5200, 3000, 0.03, 0.022); } else { this.tone('triangle', 780 * r, 210, 0.065, 0.05); this.hiss('bandpass', 3400, 1500, 0.035, 0.03); } }
    else if (k === 'missile') this.hiss('bandpass', 500, 2400, 0.28, 0.05, { a: 0.03 });
    else if (k === 'hit') this.hiss('bandpass', 2900 * r, 1700, 0.045, 0.05, { q: 3 });
    else if (k === 'eshot') this.tone('sine', 420 * r, 260, 0.08, 0.028);
    else if (k === 'boom') { const s = Math.min(5, p); this.hiss('lowpass', 1500 + s * 500, 60, 0.35 + s * 0.3, Math.min(0.55, 0.16 + s * 0.09)); this.tone('sine', 105 * r, 26, 0.3 + s * 0.2, Math.min(0.6, 0.2 + s * 0.1)); if (s > 1.5) this.hiss('bandpass', 420, 130, 0.9 + s * 0.2, 0.1, { a: 0.05 }); }
    else if (k === 'splash') { this.hiss('bandpass', 1500, 420, 0.5 + p * 0.4, 0.1 + p * 0.1, { a: 0.012 }); this.tone('sine', 160, 50, 0.25, 0.12 * p + 0.02); }
    else if (k === 'pick') [0, 4, 7, 12].forEach((n, i) => this.tone('triangle', 523 * 2 ** (n / 12), 523 * 2 ** (n / 12), 0.2, 0.06, { at: t + i * 0.055, echo: 0.5 }));
    else if (k === 'hurt') { this.tone('sawtooth', 210, 45, 0.45, 0.22, { lp: 1400, lp1: 160 }); this.hiss('bandpass', 900, 200, 0.3, 0.25); }
    else if (k === 'pulse') { this.tone('sine', 70, 34, 1.1, 0.5); this.hiss('bandpass', 180, 2600, 0.7, 0.2, { a: 0.08 }); }
    else if (k === 'warn') for (let i = 0; i < 3; i++) { this.tone('square', 196, 194, 0.3, 0.05, { at: t + i * 0.45, lp: 900 }); this.tone('square', 277, 275, 0.3, 0.035, { at: t + i * 0.45, lp: 900 }); }
    else if (k === 'travel') { this.hiss('bandpass', 140, 1700, 2.4, 0.16, { a: 1.4 }); this.tone('sawtooth', 45, 90, 2.4, 0.08, { a: 1.2, lp: 300, lp1: 900 }); }
    else if (k === 'roll') this.hiss('bandpass', 300, 1900, 0.42, 0.13, { a: 0.09 });
    else if (k === 'tap') this.tone('triangle', 620, 560, 0.05, 0.05);
  }
  music() { // a slow, sparse score; each place has its own key
    const c = this.ctx; if (!c || !this.on || c.state !== 'running') { if (c) this.next = c.currentTime + 0.1; return; }
    if (this.next < c.currentTime) this.next = c.currentTime + 0.05;
    const beat = 60 / 104 / 2, root = [38, 43, 41, 40, 37][this.place], chords = [[[0, 7, 10, 15], [-4, 3, 8, 12], [-2, 5, 10, 14], [-5, 2, 7, 10]], [[0, 7, 12, 16], [-3, 4, 9, 12], [5, 9, 12, 17], [-5, 2, 7, 11]], [[0, 7, 11, 16], [5, 9, 12, 16], [-3, 4, 7, 12], [-5, 2, 7, 11]], [[0, 7, 10, 13], [1, 5, 8, 13], [-2, 5, 8, 12], [0, 5, 8, 12]], [[0, 7, 14, 15], [-4, 3, 7, 12], [3, 7, 10, 14], [-2, 5, 9, 14]]][this.place];
    const hz = (n) => 440 * 2 ** ((n - 69) / 12);
    while (this.next < c.currentTime + 0.45) {
      const s = this.step, bar = Math.floor(s / 16) % 4, ch = chords[bar], t = this.next;
      if (s % 16 === 0) ch.forEach((n, i) => this.tone(i % 2 ? 'sawtooth' : 'triangle', hz(root + 12 + n) * (1 + (i - 1.5) * 0.0016), hz(root + 12 + n), beat * 17, 0.024, { at: t, a: beat * 3, lp: 420 + this.heat * 500, lp1: 760 + this.heat * 900, to: this.mus }));
      if (this.heat > 0 && s % 2 === 0) this.tone('triangle', hz(root - 12 + ch[0] + (s % 16 === 14 ? 7 : 0)), hz(root - 12 + ch[0]), beat * 1.4, 0.15, { at: t, lp: 340, to: this.mus });
      if (this.heat > 0 && s % 8 === 4) { const g = c.createGain(); g.connect(this.mus); this.hissAt(t, g); }
      if ([0, 3, 6, 10, 11, 14][(s * 5 + bar) % 6] === s % 16 || (this.heat > 1 && s % 4 === 2)) this.tone('sine', hz(root + 36 + ch[(s * 3 + bar) % 4]), hz(root + 36 + ch[(s * 3 + bar) % 4]), 0.32, 0.03, { at: t, echo: 0.7, to: this.mus });
      this.step++; this.next += beat;
    }
  }
  hissAt(t, to) { const c = this.ctx, s = c.createBufferSource(), q = c.createBiquadFilter(), g = c.createGain(); s.buffer = this.noise; q.type = 'highpass'; q.frequency.value = 6000; this.env(g, t, 0.001, 0.035, 0.05); s.connect(q).connect(g).connect(to); s.start(t, Math.random()); s.stop(t + 0.1); }
}
