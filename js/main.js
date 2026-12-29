import { Renderer } from './render.js';
import { Game, MAXHP } from './game.js';
import { Sfx } from './audio.js';
import { ENV } from './env.js';
import { clamp, qrot, add, dist } from './math.js';

const $ = (id) => document.getElementById(id), root = document.documentElement, canvas = $('view');
const store = { get(k, d) { try { return JSON.parse(localStorage.getItem('overflight.' + k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem('overflight.' + k, JSON.stringify(v)); } catch { /* private mode */ } } };
const coarse = matchMedia('(pointer: coarse)').matches, calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const sfx = new Sfx(); let R, game, last = 0, paused = false, screen = 'load', place = 0, busy = false, tick = 0;
const show = (s) => { screen = s; root.dataset.screen = s; };
const wait = () => new Promise((r) => requestAnimationFrame(r));

// ---------- picture quality ----------
const Q = { mode: store.get('quality', 'auto'), scale: 1, tier: 1, times: [], hold: 0, ceil: 1, up: 0, capped: false };
const TIERS = [{ cap: 1.25, px: 0.7e6, s: 0.52, lo: 0.38, hi: 0.7 }, { cap: 1.75, px: 1.2e6, s: 0.56, lo: 0.38, hi: 0.85 }, { cap: 2, px: 2.6e6, s: 0.64, lo: 0.42, hi: 1 }];
function setTier(t) { Q.tier = t; Q.scale = TIERS[t].s; Q.ceil = TIERS[t].hi; Q.hold = 120; Q.times.length = 0; if (R) { R.q = t; fit(); } }
function pickTier() { setTier(Q.mode === 'low' ? 0 : Q.mode === 'high' ? 2 : coarse ? 1 : 2); Q.capped = false; Q.was = 0; }
function fit() {
  const w = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight, T = TIERS[Q.tier]; let d = Math.min(devicePixelRatio || 1, T.cap); d *= Math.min(1, Math.sqrt(T.px / (w * h * d * d)));
  R.resize(w * d, h * d, Q.scale); game.aspect = w / h;
}
function pace(ms) { // keep it smooth: trade ray resolution for frame rate
  if (Q.hold-- > 0 || document.hidden || ms > 250) return; Q.times.push(ms); if (Q.times.length < 45) return;
  const a = Q.times.sort((x, y) => x - y)[26]; Q.times.length = 0; const T = TIERS[Q.tier];
  if (a > 19.5 && !Q.capped) {
    if (Q.was && Q.n > 1 && a > Q.was * 0.95) { Q.capped = true; Q.scale = Q.from; Q.hold = 60; fit(); return; } // the screen itself is running slower; lowering detail will not help
    if (!Q.was) { Q.was = a; Q.from = Q.scale; Q.n = 0; } Q.n++;
    if (Q.scale > T.lo + 0.01) { Q.ceil = Math.min(Q.ceil, Q.scale * 0.97); Q.scale = Math.max(T.lo, Q.scale * (a > 30 ? 0.78 : 0.89)); Q.hold = 24; fit(); } else if (Q.tier > 0 && Q.mode === 'auto') { Q.was = 0; setTier(Q.tier - 1); }
  } else { Q.was = 0; if (a < 17.6 && Q.scale < Q.ceil - 0.02 && ++Q.up > 5) { Q.up = 0; Q.scale = Math.min(Q.ceil, Q.scale * 1.07); Q.hold = 24; fit(); } }
}

// ---------- building a place ----------
const bar = (v) => { $('bar').style.transform = `scaleX(${v})`; };
async function build(progress) { // terrain first, then let the light settle
  let p = 1, all = 0, n = 0; while (p > 0 && n++ < 1500) { p = game.build(game.me.pos, 30); all = Math.max(all, p); game.world.upload(24); progress?.(1 - p / all); if (p < 60 && !progress) break; await wait(); }
  for (let i = 0; i < 9; i++) { const f = game.frame(0); f.probeOnly = true; f.warm = 8; R.render(f); await wait(); }
}
async function enter(biome, first) {
  busy = true; $('boss').classList.remove('on'); if (!first) { root.classList.add('dark'); await new Promise((r) => setTimeout(r, 260)); }
  game.menu(biome); sfx.place = biome; sfx.heat = 0; await build(first ? (v) => bar(0.5 + v * 0.5) : null);
  root.classList.remove('dark'); busy = false; Q.hold = 60; Q.times.length = 0; last = 0;
}

// ---------- in flight ----------
const hud = {}, put = (id, v) => { if (hud[id] !== v) { hud[id] = v; $(id).textContent = v; } };
$('hull').innerHTML = '<i></i>'.repeat(MAXHP); $('marks').innerHTML = '<i></i>'.repeat(10); const marks = [...$('marks').children];
const flash = (el, ms) => { clearTimeout(el._t); el.classList.add('on'); el._t = setTimeout(() => el.classList.remove('on'), ms); };
const move = (el, x, y, extra = '') => { el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)${extra}`; };
function drawHud() {
  const m = game.me, W = canvas.clientWidth, H = canvas.clientHeight; put('score', Math.round(game.score).toLocaleString('en-GB'));
  const hp = Math.max(0, m.hp); if (hud.hp !== hp) { hud.hp = hp; flash($('hull'), 3000); $('hull').classList.toggle('low', hp < 3); [...$('hull').children].forEach((e, i) => { e.className = i < hp ? 'on' : i < 4 ? '' : 'spare'; }); $('hull').setAttribute('aria-label', `Hull ${hp} of ${MAXHP}`); }
  const th = Math.round(game.throttle * 100); if (hud.th !== th) { hud.th = th; $('throttle').style.setProperty('--t', th / 100); flash($('throttle'), 1400); } const full = game.charge >= 1; if (hud.full !== full) { hud.full = full; $('pulse').classList.toggle('on', full); }
  if (game.boss) { const f = Math.max(0, Math.round(game.boss.hp / game.boss.max * 200) / 200); if (hud.b !== f) { hud.b = f; $('bossBar').style.transform = `scaleX(${f})`; } }
  const sees = !m.dead && game.white < 0.2; $('sight').style.opacity = sees ? 1 : 0; if (!sees) { marks.forEach((e) => { e.className = ''; }); return; }
  const a = game.project(add(m.pos, qrot(game.aim, [0, 0, 1]), 170)); move($('aim'), a[0] * W, (1 - a[1]) * H);
  $('aim').className = game.target && !game.target.dead ? 'on' : '';
  let n = 0; for (const [list, cls] of [[game.foes, 'foe'], [game.picks, 'pick']]) for (const b of list) { // a dot at the edge for what you cannot see
    if (n >= marks.length) break; const p = game.project(b.pos); let x = p[0] * 2 - 1, y = p[1] * 2 - 1; if (p[2] > 0 && Math.abs(x) < 0.97 && Math.abs(y) < 0.97) continue; if (p[2] < 0 && Math.abs(x) < 0.2 && Math.abs(y) < 0.2) y = -1;
    const px = x * W / 2, py = -y * H / 2, l = Math.hypot(px, py), k = Math.min((W / 2 - 14) / Math.abs(px / l), (H / 2 - 74) / Math.abs(py / l || 1e-6)); marks[n].className = cls; move(marks[n], W / 2 + px / l * k, H / 2 + py / l * k); n++; }
  for (; n < marks.length; n++) if (marks[n].className) marks[n].className = '';
}
// One line of help at a time, only on early flights, gone as soon as you have done it.
const HINTS = { touch: [['steer', 'Drag to steer'], ['speed', 'Slide the right edge for speed'], ['roll', 'Double tap to roll through shots'], ['pulse', 'Tap Pulse to clear the sky']], keys: [['steer', () => `Steer with ${wasd()} or the arrows`], ['speed', () => `${cap('KeyE')} is faster, ${cap('KeyQ')} is slower`], ['roll', () => `${cap('KeyR')} rolls through shots`], ['pulse', () => 'Space clears the sky']] };
const learned = new Set(store.get('learned', [])), tag = (k) => (by === 'touch' ? k : 'keys ' + k); let hintT = 0; // touch and keys are learned separately
const learn = (k) => { if (!learned.has(tag(k)) && hud.hint === k) { learned.add(tag(k)); store.set('learned', [...learned]); hintT = 0.9; } };
function hints(dt) {
  if (screen !== 'play') return; if (game.auto) { if (hud.hint) { hud.hint = null; $('hint').classList.remove('on'); $('throttle').classList.remove('shown'); } return; } const h = HINTS[by === 'touch' ? 'touch' : 'keys'].find(([k]) => !learned.has(tag(k))), ok = h && game.phase === 'waves' && (h[0] !== 'pulse' || game.charge >= 1) && (h[0] !== 'roll' || game.st > 14); if (hintT > 0) { hintT -= dt; if (hintT <= 0) $('hint').classList.remove('on'); hud.hint = null; return; }
  const k = ok ? h[0] : null; $('throttle').classList.toggle('shown', k === 'speed'); if (hud.hint !== k) { hud.hint = k; if (k) $('hint').textContent = typeof h[1] === 'string' ? h[1] : h[1](); $('hint').classList.toggle('on', !!k); }
}
function events() {
  for (const [k, v] of game.events.splice(0)) {
    if (k === 'sector') { $('placeName').textContent = v.name; flash($('place'), 2200); sfx.place = ENV.indexOf(v); sfx.heat = 1; }
    else if (k === 'toast') { $('toast').textContent = v; flash($('toast'), 1700); } else if (k === 'warn') { $('placeName').textContent = v; flash($('place'), 2200); sfx.heat = 2; }
    else if (k === 'boss') $('boss').classList.toggle('on', !!v); else if (k === 'clear') { $('toast').textContent = `${v} cleared`; flash($('toast'), 2600); sfx.heat = 1; }
    else if (k === 'load') { busy = true; build().then(() => { busy = false; game.loaded = true; last = 0; Q.hold = 60; }); } else if (k === 'over') over();
  }
}
function over() {
  const s = Math.round(game.score), best = store.get('best3d', 0), rec = s > best && !flown; if (rec) store.set('best3d', s); overT = performance.now(); $('overScore').textContent = s.toLocaleString('en-GB');
  $('overBest').textContent = flown ? 'Flown on autopilot' : rec ? 'New best' : !best ? '' : `Best ${best.toLocaleString('en-GB')}`; sfx.heat = 0; $('boss').classList.remove('on'); show('over'); stayAwake(); $('again').focus({ preventScroll: true });
}

// ---------- actions ----------
let eager = null, overT = 0, flown = false; // flown: the autopilot had a hand in this flight
function setAuto(v, quiet) {
  if (game.auto === v && !quiet) return; game.auto = v; if (v) flown = true; $('auto').classList.toggle('on', v); $('autoSet').textContent = v ? 'Autopilot on' : 'Autopilot off'; stayAwake();
  if (!quiet && screen === 'play') { $('toast').textContent = v ? 'Steer to take over' : 'You have control'; flash($('toast'), 1700); }
}
let awake = null; // on autopilot nobody touches the screen, so ask it to stay on
function stayAwake() {
  const want = () => game.auto && screen === 'play'; if (!want()) { awake?.release().catch(() => {}); awake = null; } else if (!awake || awake.released) navigator.wakeLock?.request('screen').then((l) => { if (want()) awake = l; else l.release(); }).catch(() => {});
}
function start(auto) { if (busy) { eager = screen === 'menu' ? { auto } : null; return; } eager = null; flown = false; sfx.unlock(); sfx.play('tap'); game.begin(); game.stick = { x: 0, y: 0 }; show('play'); setAuto(auto, true); canvas.focus({ preventScroll: true }); }
async function again() { if (busy || performance.now() - overT < 600) return; // you may still be pressing Space
  sfx.unlock(); show('wait'); await enter(place, false); start(game.auto); }
async function home() { if (busy) return; if (paused) setPause(false); show('wait'); await enter(place, false); best(); show('menu'); }
function setPause(v) { if (v && (screen !== 'play' || busy)) return; if (!v && screen !== 'pause') { paused = false; return; } paused = v; show(v ? 'pause' : 'play'); sfx.rest(v); drop(); if (v) $('resume').focus({ preventScroll: true }); else last = 0; stayAwake(); }
const best = () => { const b = store.get('best3d', 0); $('best').textContent = b ? `Best ${b.toLocaleString('en-GB')}` : ''; };
$('places').innerHTML = ENV.map((e, i) => `<button type="button" id="place-${i}" data-i="${i}" aria-pressed="${i === 0}">${e.name}</button>`).join('');
async function pick(i) { // choosing again while a place is still being built just changes where you end up
  if (i === place || screen !== 'menu') return; sfx.unlock(); sfx.play('tap'); place = i; store.set('place', place); mark(); if (busy) return;
  let p; do { p = place; await enter(p, false); } while (p !== place); if (eager) start(eager.auto);
}
$('places').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) pick(+b.dataset.i); });
const mark = () => [...$('places').children].forEach((b, i) => b.setAttribute('aria-pressed', i === place));
$('fly').onclick = () => start(false); $('watch').onclick = () => start(true); $('autoSet').onclick = () => setAuto(!game.auto); $('again').onclick = again; $('home').onclick = home; $('quit').onclick = home; $('resume').onclick = () => setPause(false); $('pause').onclick = () => setPause(true);
const pulse = () => { if (game.charge >= 1) learn('pulse'); game.pulse(); }; $('pulse').addEventListener('pointerdown', (e) => { e.stopPropagation(); e.preventDefault(); pulse(); }); $('pulse').addEventListener('click', pulse);
const toggle = (cls, key, def, text, apply) => { let v = store.get(key, def); const set = () => { document.querySelectorAll('.' + cls).forEach((b) => { b.textContent = text(v); }); apply(v); }; document.querySelectorAll('.' + cls).forEach((b) => { b.onclick = () => { v = cls === 'quality' ? { auto: 'high', high: 'low', low: 'auto' }[v] : !v; store.set(key, v); sfx.unlock(); set(); }; }); set(); return () => { v = !v; store.set(key, v); set(); }; };
let invert = false, dive = true, flipSound = () => {};

// ---------- controls ----------
const keys = new Set(); let stick = null, lever = null, by = coarse ? 'touch' : 'keys', cursorT = 0, side = 1, tapT = 0, tapX = 0; const RAD = 62;
const DIR = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1], KeyA: [-1, 0], KeyD: [1, 0], KeyW: [0, 1], KeyS: [0, -1] };
let caps = null; navigator.keyboard?.getLayoutMap?.().then((m) => { caps = m; keyList(); }).catch(() => {}); // letters as printed on this keyboard
const cap = (code) => (caps?.get(code) || code.slice(3)).toUpperCase(), wasd = () => ['KeyW', 'KeyA', 'KeyS', 'KeyD'].map(cap).join('');
const keyList = () => { $('keys').innerHTML = [[`${wasd()} or arrows`, 'Steer'], [`${cap('KeyE')} and ${cap('KeyQ')}`, 'Faster, slower'], [cap('KeyR'), 'Roll'], ['Space', 'Pulse'], [cap('KeyT'), 'Autopilot'], [cap('KeyM'), 'Sound'], ...(document.fullscreenEnabled ? [[cap('KeyF'), 'Full screen']] : [])].map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join(''); };
const using = (v) => { by = v; root.dataset.by = v; }; using(by); keyList();
const steer = (x, y) => { game.stick = { x: clamp(x, -1, 1), y: clamp((by === 'keys' ? dive : invert) ? -y : y, -1, 1) }; if (Math.hypot(x, y) > 0.35) { if (game.auto) setAuto(false); learn('steer'); } };
const drop = () => { stick = lever = null; keys.clear(); $('stick').classList.remove('on'); if (game) game.stick = { x: 0, y: 0 }; };
canvas.addEventListener('pointerdown', (e) => {
  if (screen !== 'play' || e.pointerType === 'mouse') return; const w = canvas.clientWidth, x = e.clientX, y = e.clientY; e.preventDefault(); using('touch');
  if (x > w - 78 && !lever) { setAuto(false); lever = { id: e.pointerId, y, t: game.throttle }; $('throttle').classList.add('held'); return; } if (stick) return;
  if (e.timeStamp - tapT < 300 && Math.abs(x - tapX) < 70) { setAuto(false); learn('roll'); game.roll(Math.abs(game.me.sx) > 0.2 ? Math.sign(game.me.sx) : x < w / 2 ? -1 : 1); tapT = 0; } else { tapT = e.timeStamp; tapX = x; }
  stick = { id: e.pointerId, x, y }; move($('stick'), x, y); move($('knob'), 0, 0); $('stick').classList.add('on');
});
addEventListener('pointermove', (e) => {
  if (e.pointerType === 'mouse') { root.classList.add('cursor'); clearTimeout(cursorT); cursorT = setTimeout(() => root.classList.remove('cursor'), 1500); return; } // the mouse only works the buttons
  if (screen !== 'play') return;
  if (lever?.id === e.pointerId) { game.throttle = clamp(lever.t + (lever.y - e.clientY) / (canvas.clientHeight * 0.34), 0, 1); if (Math.abs(game.throttle - lever.t) > 0.15) learn('speed'); return; }
  if (stick?.id !== e.pointerId) return; let dx = e.clientX - stick.x, dy = e.clientY - stick.y; const l = Math.hypot(dx, dy); if (l > RAD) { stick.x += dx * (1 - RAD / l); stick.y += dy * (1 - RAD / l); dx *= RAD / l; dy *= RAD / l; move($('stick'), stick.x, stick.y); } move($('knob'), dx, dy); steer(dx / RAD, -dy / RAD);
});
for (const t of ['pointerup', 'pointercancel']) addEventListener(t, (e) => { if (stick?.id === e.pointerId) { stick = null; $('stick').classList.remove('on'); if (game) game.stick = { x: 0, y: 0 }; } if (lever?.id === e.pointerId) { lever = null; $('throttle').classList.remove('held'); } });
const arrows = () => { let x = 0, y = 0; for (const k of keys) if (DIR[k]) { x += DIR[k][0]; y += DIR[k][1]; } steer(clamp(x, -1, 1), clamp(y, -1, 1)); };
const fullScreen = () => { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen?.().catch(() => {}); };
const PANEL = { menu: 'fly', pause: 'resume', over: 'again' };
addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return; const k = e.code, d = DIR[k];
  if (k === 'KeyM') { if (!e.repeat) { sfx.unlock(); flipSound(); } return; } if (k === 'KeyF') { if (!e.repeat) fullScreen(); return; }
  if (screen !== 'play') { // every panel works without a mouse
    if (!PANEL[screen]) return; const onButton = e.target.closest?.('button');
    if (k === 'Escape' || k === 'KeyP') { if (e.repeat) return; if (screen === 'pause') setPause(false); else if (screen === 'over') home(); }
    else if (d && screen === 'menu') { if (e.repeat) return; if (d[0]) { const n = ENV.length; pick((place + d[0] + n) % n); if (onButton?.dataset.i) $('place-' + place).focus(); } }
    else if (d) { const all = [...$(PANEL[screen]).closest('.panel').querySelectorAll('button')].filter((b) => b.offsetParent), n = all.indexOf(onButton) + (d[0] || -d[1]); all[clamp(n, 0, all.length - 1)].focus(); }
    else if (k === 'KeyT' && screen === 'menu') start(true);
    else if ((k === 'Enter' || k === 'Space') && !onButton) { if (!e.repeat) $(PANEL[screen]).click(); } else return;
    e.preventDefault(); return;
  }
  if (d) { keys.add(k); using('keys'); arrows(); } else if (k === 'KeyE' || k === 'KeyQ') { setAuto(false); keys.add(k); learn('speed'); } else if (k === 'KeyT') { if (!e.repeat) setAuto(!game.auto); }
  else if (k === 'KeyR') { if (!e.repeat) { setAuto(false); learn('roll'); side = Math.abs(game.me.sx) > 0.2 ? Math.sign(game.me.sx) : -side; game.roll(side); } }
  else if (k === 'Space') { if (!e.repeat) pulse(); } else if (k === 'Escape' || k === 'KeyP') { if (!e.repeat) setPause(true); } else return;
  if (by === 'touch') using('keys'); e.preventDefault();
});
addEventListener('keyup', (e) => { if (keys.delete(e.code) && DIR[e.code]) arrows(); });
addEventListener('blur', drop); document.addEventListener('visibilitychange', () => { if (document.hidden) setPause(true); else last = 0; });
canvas.addEventListener('contextmenu', (e) => e.preventDefault()); canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); fail('The graphics chip reset. Reload the page to fly again.'); });

// ---------- main loop ----------
function loop(now) { requestAnimationFrame(loop); if (busy || window.__hold) return; const ms = last ? now - last : 16.7; if (screen !== 'play' && ms < 10) return; // fast screens: 60 or 72 a second is plenty behind a menu
  last = now; if (paused) return; pace(ms); step(Math.min(ms / 1000, 1 / 24), now / 1000); }
function step(dt, t) {
  if (!game.me) return;
  if (keys.has('KeyE')) game.throttle = Math.min(1, game.throttle + dt * 0.8); if (keys.has('KeyQ')) game.throttle = Math.max(0, game.throttle - dt * 0.8);
  if (tick++ % 3 === 0) game.build(game.me.pos); game.world.upload(2); game.still = calm; game.update(dt); events(); if (busy) return; const v = Math.hypot(...game.me.vel); sfx.engine(clamp((v - 26) / 80, 0, 1.3), game.me.thr, !game.me.dead && screen !== 'over');
  const f = game.frame(t); if (screen === 'play') { drawHud(); hints(dt); } R.render(f);
}
const fail = (t) => { $('loadText').textContent = t; $('load').classList.add('bad'); show('load'); };

(async () => {
  show('load'); flipSound = toggle('sound', 'sound', true, (v) => (v ? 'Sound on' : 'Sound off'), (v) => sfx.mute(!v)); toggle('invert', 'invert', false, (v) => (v ? 'Up dives' : 'Up climbs'), (v) => { invert = v; }); toggle('dive', 'dive', true, (v) => (v ? 'Up dives' : 'Up climbs'), (v) => { dive = v; }); // keys push like a stick, a finger or mouse points
  try {
    R = new Renderer(canvas); game = new Game(R, (k, p, pos) => { const d = pos && game.me ? dist(pos, game.me.pos) : 0; sfx.play(k, p, clamp(1.15 - d / 260, 0.08, 1)); }); await wait(); bar(0.04); await R.compile((v) => bar(0.04 + v * 0.46));
  } catch (e) { console.error(e); return fail(['webgl2', 'float', 'size'].includes(e.message) ? 'This browser cannot run the ray tracer. Try a current version of Chrome, Safari, Edge or Firefox.' : 'The ray tracer could not start on this device.'); }
  toggle('quality', 'quality', 'auto', (v) => ({ auto: 'Detail auto', high: 'Detail high', low: 'Detail low' }[v]), (v) => { Q.mode = v; pickTier(); }); place = clamp(store.get('place', 0) | 0, 0, ENV.length - 1); mark(); await enter(place, true); best(); show('menu'); new ResizeObserver(fit).observe(canvas); requestAnimationFrame(loop);
  window.overflight = { game, R, step, enter, build, Q, fit, show, sfx, keys, learned };
})();
