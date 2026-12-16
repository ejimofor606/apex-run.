import * as THREE from 'three';
import { CFG, LAP, TRACK, trackAt, worldPos, newCarState, stepCar, botInput, inSlipstream, gearFor, CAR_COLORS, fmtTime, resolveCollisions, resolveObstacles, launchOnRamps, giveBoost, trickMult, wipeout, killCar, trapHit, hitsHazard, hitsBox, ITEMBOXES } from './shared.js';
import { buildCar } from './car.js';
import { buildWorld, makeBoxMesh, makeBatMesh, makeBoomMesh } from './world.js';
import { LocalWS } from './solo.js';

const $ = (id) => document.getElementById(id);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const POINTS = [25, 20, 16, 13, 11, 10, 9, 8];
const q = new URLSearchParams(location.search);

// ------------------------------------------------------------------ renderer
const renderer = new THREE.WebGLRenderer({ canvas: $('gl'), antialias: devicePixelRatio < 2, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, 1, 0.3, 2500);
const { sun, setSky, boxes, ramps } = buildWorld(scene);
const hazards = new Map();   // fake item boxes in the road: id -> { id, s, d, by, mesh }
const bats = new Map();      // death bats in flight: id -> { id, s, d, at, mesh }
const booms = [];            // short explosion effects
function clearHazards() { for (const h of hazards.values()) scene.remove(h.mesh); hazards.clear(); for (const b of bats.values()) scene.remove(b.mesh); bats.clear(); for (const b of booms) scene.remove(b.mesh); booms.length = 0; }
function resize() {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize); resize();

// ------------------------------------------------------------------ state
const S = {
  ws: null, me: null, code: '', host: null, players: [], laps: CFG.laps, bots: true,
  status: 'home',            // home | lobby | countdown | racing | results
  offset: 0, synced: false, startAt: 0,
  fin: new Map(), standings: [], points: new Map(), awarded: false,
  finished: false, myFinishMs: 0, lapTimes: [], lapStart: 0, lapsDone: 0, bestLap: null,
  lastSend: 0, lastPos: 0, posAt: 0, contactCd: 0, hintHide: 0, lightsDone: false,
};
const cars = new Map();
const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} } };
const SOLO = !!window.__SOLO;
if (SOLO) document.body.classList.add('solo');
let myColor = Number(store.get('apexColor')) || 0;
let myName = store.get('apexName') || '';
let camHeading = 0, orbit = 0;

// ------------------------------------------------------------------ cars
function makeEntity(p, s, d) {
  const col = CAR_COLORS[p.color % CAR_COLORS.length];
  const group = buildCar(col.body, col.accent, p.number % 100);
  scene.add(group);
  const e = { id: p.id, name: p.name, color: p.color, number: p.number, isBot: p.isBot, group, isMe: p.id === S.me,
    s, d, v: 0, yaw: 0, target: { s, d, v: 0, yaw: 0, at: performance.now() }, car: null, tag: null, spin: 0 };
  if (e.isMe) e.car = newCarState(s, d);
  cars.set(p.id, e);
  return e;
}
function clearCars() {
  for (const e of cars.values()) { scene.remove(e.group); if (e.tag) e.tag.remove(); }
  cars.clear();
}
function gridSlot(i) { return { s: -(10 + Math.floor(i / 2) * 9), d: i % 2 === 0 ? -3.6 : 3.6 }; }

function placeCar(e, dt) {
  const w = worldPos(e.s, e.d);
  const g = e.group;
  g.position.set(w.x, e.car ? (e.car.h || 0) : (e.target.h || 0), w.z);
  const spinning = e.car ? e.car.spinT > 0 : e.target.x;
  if (spinning) e.spin += dt * 11;
  else if (e.spin > 0) { const lim = Math.ceil(e.spin / (2 * Math.PI)) * 2 * Math.PI; e.spin = e.spin + dt * 11 >= lim ? 0 : e.spin + dt * 11; }
  g.rotation.y = w.phi - e.yaw + e.spin;
  const parts = g.userData.parts;
  const vf = e.v / CFG.vmax;
  // body motion follows the physics: roll in corners, pitch under braking and power, a little vibration at speed
  const sdt = Math.max(dt, 1 / 120);
  const acc = e.pv === undefined || dt === 0 ? 0 : (e.v - e.pv) / sdt; e.pv = e.v;
  e.acc = (e.acc || 0) + (clamp(acc, -60, 40) - (e.acc || 0)) * Math.min(1, dt * 6);
  const stNow = e.car ? e.car.steer : clamp(e.yaw * 2.2, -1, 1);
  e.rollS = (e.rollS || 0) + (-stNow * vf * 0.085 - (e.rollS || 0)) * Math.min(1, dt * 7);
  e.pitchS = (e.pitchS || 0) + (clamp(-e.acc * 0.0022, -0.06, 0.045) - (e.pitchS || 0)) * Math.min(1, dt * 7);
  const buzz = vf > 0.05 ? (Math.random() - 0.5) * (0.012 + 0.02 * vf + (e.car && e.car.offTrack ? 0.05 : 0)) : 0;
  parts.rotation.z = -(e.yaw) * 0.25 + e.rollS;
  parts.rotation.x = e.pitchS;
  parts.position.y = buzz;
  if (g.userData.brake) g.userData.brake.emissiveIntensity = e.acc < -8 ? 5 : 1.6;
  g.rotation.x = e.car ? (e.pt || 0) : (e.target.pt || 0);
  g.rotation.z = e.car ? (e.rl || 0) : (e.target.rl || 0);
  const ped = e.car ? e.car.pedal : 0.5;
  const wh = g.userData.wheels;
  for (const k of ['fl', 'fr', 'rl', 'rr']) wh[k].spin.rotation.x += (e.v * dt) / wh[k].r;
  const st = e.car ? e.car.steer : clamp(e.yaw * 2.2, -1, 1);
  wh.fl.steer.rotation.y = wh.fr.steer.rotation.y = -st * 0.42;
}

// preview cars in menus
function showPreview() {
  clearCars();
  const list = S.status === 'lobby' ? S.players.filter((p) => !p.isBot) : [{ id: -1, name: myName || 'You', color: myColor, number: 1, isBot: false }];
  list.forEach((p, i) => { const g = gridSlot(i); makeEntity(p, g.s, g.d); });
  for (const e of cars.values()) placeCar(e, 0);
}

// ------------------------------------------------------------------ networking
function send(o) { if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(o)); }
const serverNow = () => Date.now() + S.offset;

const normCode = (c) => { c = String(c || '').toUpperCase().replace(/\s/g, ''); return c.startsWith('APEX-') ? c : 'APEX-' + c; };
function connect(kind, code) {
  return new Promise((resolve, reject) => {
    // /ws?new=1 asks for a fresh room, /ws?room=APEX-XXX goes to that room (Cloudflare runs one room per address)
    const target = kind === 'host' ? 'new=1' : 'room=' + encodeURIComponent(normCode(code));
    const ws = SOLO ? new LocalWS() : new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?${target}`);
    S.ws = ws; S.wsTarget = target;
    let best = Infinity, first = false;
    ws.onopen = () => {
      for (let i = 0; i < 6; i++) setTimeout(() => send({ type: 'sync', t0: Date.now() }), i * 140);
    };
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.type === 'syncr') {
        const rtt = Date.now() - m.t0;
        if (rtt < best) { best = rtt; S.offset = m.ts + rtt / 2 - Date.now(); }
        if (!first) { first = true; S.synced = true; resolve(); }
        return;
      }
      onMsg(m);
    };
    ws.onerror = () => reject(new Error('connection'));
    ws.onclose = () => { if (S.status !== 'closing') banner('Connection lost. Reload the page to rejoin.'); };
  });
}
function banner(text) { const b = $('banner'); b.textContent = text; b.classList.remove('hidden'); }

function onMsg(m) {
  switch (m.type) {
    case 'joined': S.me = m.you; break;
    case 'error': $('homeError').textContent = m.msg; break;
    case 'lobby': onLobby(m); break;
    case 'countdown': onCountdown(m); break;
    case 'snap': for (const c of m.cars) setTarget(c.id, c); onBats(m.bats || []); break;
    case 'car': setTarget(m.id, m); break;
    case 'standings': S.standings = m.standings; for (const r of m.standings) if (r.finished) S.fin.set(r.id, r.time); if (!$('finish').classList.contains('hidden')) renderBoard(false); break;
    case 'results': onResults(m); break;
    case 'hz': onHazard(m); break;
    case 'killed': {
      const me = cars.get(S.me);
      if (me && S.status === 'racing' && !S.finished) { killCar(me.car); S.shake = 0.9; S.trickN = 0; $('combo').classList.add('hidden'); toast(`Death bat from ${m.by}`, true); flashWarn(false); }
      break;
    }
    case 'warn': toast('Death bat incoming! Jump a ramp or dodge', true); flashWarn(true); break;
    case 'fx': if (m.kind === 'boom') addBoom(m.s, m.d); break;
    case 'itemres':
      if (m.ok) { setItem(null); S.itemLock = performance.now() + 3000; toast(m.item === 'bat' ? 'Death bat sent' : 'Fake box dropped'); }
      else toast(m.item === 'bat' ? 'No one ahead to hit' : 'Cannot use now', true);
      break;
  }
}
function onBats(list) {
  const seen = new Set();
  for (const b of list) {
    seen.add(b.id);
    let e = bats.get(b.id);
    if (!e) { e = { id: b.id, mesh: makeBatMesh() }; scene.add(e.mesh); bats.set(b.id, e); }
    e.s = b.s; e.d = b.d; e.at = performance.now();
  }
  for (const [id, e] of bats) if (!seen.has(id)) { scene.remove(e.mesh); bats.delete(id); }
}
function flashWarn(on) { const el = $('warn'); el.classList.toggle('bat', on); el.classList.remove('hidden'); el.classList.remove('go'); void el.offsetWidth; el.classList.add('go'); }
function addBoom(sv, d) {
  const w = worldPos(sv, d); const mesh = makeBoomMesh(); mesh.position.set(w.x, 1.2, w.z); scene.add(mesh);
  booms.push({ mesh, t: 0 }); S.shake = Math.max(S.shake || 0, 0.25);
}
function onHazard(m) {
  if (m.clear) { clearHazards(); return; }
  if (m.add) {
    const a = m.add;
    if (hazards.has(a.id)) return;
    const mesh = makeBoxMesh(true);
    const w = worldPos(a.s, a.d);
    mesh.position.set(w.x, 1.3, w.z);
    scene.add(mesh);
    hazards.set(a.id, { id: a.id, s: a.s, d: a.d, by: a.by, mesh });
  }
  if (m.del != null) { const h = hazards.get(m.del); if (h) { if (m.boom) addBoom(h.s, h.d); scene.remove(h.mesh); hazards.delete(m.del); } }
}
// the one item you carry: a death bat or a fake box
function setItem(it) {
  S.item = it; const b = $('itemBtn');
  b.classList.toggle('ready', !!it); b.dataset.item = it || '';
  $('itemName').textContent = it === 'bat' ? 'BAT' : it === 'trap' ? 'FAKE BOX' : 'ITEM';
}
function useItem() {
  if (S.status !== 'racing' || S.finished || !S.item || performance.now() < (S.itemLock || 0)) return;
  send({ type: 'useitem', item: S.item });
}
function pickItem(rank, total) {
  // the leader only ever gets the fake box; the further back, the more often you get the death bat
  if (rank <= 1) return 'trap';
  const pBat = rank >= total ? 0.9 : 0.35 + 0.55 * (rank - 1) / Math.max(1, total - 1);
  return Math.random() < pBat ? 'bat' : 'trap';
}
$('itemBtn').onpointerdown = (e) => { useItem(); e.stopPropagation(); e.preventDefault(); };
// stunts: in the air, tap TRICK, press X or flick the screen
const TRICK_T = 0.38;
function doTrick(dir) {
  const car = cars.get(S.me) && cars.get(S.me).car;
  if (!car || !(car.air > 0) || S.finished) return;
  if (car.air < 0.3 && (S.trickAnim || 0) <= 0) return;   // too late to start another one
  if ((S.trickAnim || 0) > 0.12) return;                   // one trick at a time
  S.trickN = (S.trickN || 0) + 1; S.trickAnim = TRICK_T; S.trickDir = dir || (S.trickN % 2 ? 'flip' : 'roll');
  updateCombo();
}
function updateCombo() {
  const el = $('combo'), m = trickMult(S.trickN || 0);
  if (!m) { el.classList.add('hidden'); return; }
  el.classList.remove('hidden'); el.textContent = m + 'x'; el.classList.remove('pulse'); void el.offsetWidth; el.classList.add('pulse');
}
$('trickBtn').onpointerdown = (e) => { doTrick(); e.stopPropagation(); e.preventDefault(); };
function setTarget(id, c) {
  const e = cars.get(id);
  if (!e || e.isMe) return;
  e.target.s = c.s; e.target.d = c.d; e.target.v = c.v; e.target.yaw = c.y || 0; e.target.x = c.x || 0; e.target.h = c.h || 0; e.target.pt = c.pt || 0; e.target.rl = c.rl || 0; e.target.at = performance.now();
}

// ------------------------------------------------------------------ menus
function renderSwatches(el, taken, onPick) {
  el.innerHTML = '';
  CAR_COLORS.forEach((c, i) => {
    const b = document.createElement('button');
    b.className = 'sw' + (i === myColor ? ' sel' : '') + (taken.has(i) && i !== myColor ? ' taken' : '');
    b.style.background = c.body;
    b.setAttribute('aria-label', 'Colour ' + c.name);
    b.onclick = () => { if (taken.has(i) && i !== myColor) return; onPick(i); };
    el.appendChild(b);
  });
}
function pickColor(i) {
  myColor = i; store.set('apexColor', i);
  renderSwatches($('homeColors'), new Set(), pickColor);
  if (S.status === 'home') showPreview();
}
function showScreen(name) {
  for (const id of ['home', 'lobby']) $(id).classList.toggle('hidden', id !== name);
}
function onLobby(m) {
  const wasRace = S.status !== 'lobby';
  S.code = m.code; S.host = m.host; S.players = m.players; S.laps = m.laps; S.bots = m.bots; S.level = m.difficulty || 'medium'; S.mode = m.mode || 'quick'; S.event = m.event || 1; S.events = m.events || 1;
  if (wasRace) {
    $('bbr').classList.add('hidden');
    S.status = 'lobby';
    $('hud').classList.add('hidden'); $('finish').classList.add('hidden'); $('lights').classList.add('hidden'); $('touch').classList.add('hidden');
    showScreen('lobby');
    showPreview();
  } else if (cars.size !== S.players.filter((p) => !p.isBot).length || [...cars.values()].some((e) => { const p = S.players.find((x) => x.id === e.id); return !p || p.color !== e.color; })) {
    showPreview();
  }
  const mine = S.players.find((p) => p.id === S.me);
  if (mine) myColor = mine.color;
  $('lobbyCode').textContent = m.code;
  const humans = S.players.filter((p) => !p.isBot);
  $('count').textContent = `${humans.length} / ${CFG.maxCars}`;
  const grid = $('grid'); grid.innerHTML = '';
  for (let i = 0; i < CFG.maxCars; i++) {
    const p = humans[i];
    const d = document.createElement('div');
    if (p) {
      d.className = 'slot' + (p.id === S.me ? ' me' : '');
      const dot = document.createElement('span'); dot.className = 'dot'; dot.style.background = CAR_COLORS[p.color].body;
      const nm = document.createElement('b'); nm.textContent = p.id === S.me ? p.name + ' (you)' : p.name;
      d.append(dot, nm);
      if (p.id === S.host) { const c = document.createElement('span'); c.className = 'crown'; c.textContent = 'HOST'; d.appendChild(c); }
    } else {
      d.className = 'slot empty';
      d.textContent = m.bots ? 'Bot fills in' : 'Open slot';
    }
    grid.appendChild(d);
  }
  const taken = new Set(S.players.filter((p) => p.id !== S.me).map((p) => p.color));
  renderSwatches($('lobbyColors'), taken, (i) => send({ type: 'color', color: i }));
  const isHost = S.host === S.me;
  $('hostTag').textContent = isHost ? 'You are host' : 'Joined';
  document.querySelectorAll('#levels button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.level === S.level)));
  document.querySelectorAll('#modes button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === S.mode)));
  $('modeNote').textContent = S.mode === 'champ' ? `${S.events} events, each on a different time of day. Points: 25, 20, 16, 13, 11, 10, 9, 8.` : S.mode === 'stunt' ? 'One race with ramps, stunt boosts, item boxes, death bats and fake boxes.' : 'Classic: pure racing. Race again when it ends.';
  $('lapsVal').textContent = m.laps; $('botsToggle').checked = m.bots;
  $('settings').style.opacity = isHost ? 1 : 0.6; $('settings').style.pointerEvents = isHost ? 'auto' : 'none';
  $('startBtn').classList.toggle('hidden', !isHost);
  $('waitMsg').classList.toggle('hidden', isHost);
}

$('homeColors') && renderSwatches($('homeColors'), new Set(), pickColor);
$('name').value = myName;
if (q.get('room')) { $('code').value = q.get('room').toUpperCase(); }
function readName() { myName = $('name').value.trim().slice(0, 14); store.set('apexName', myName); }
async function go(kind) {
  readName();
  $('homeError').textContent = '';
  if (!SOLO && S.ws && S.ws.readyState === 1 && S.wsTarget !== (kind === 'host' ? 'new=1' : 'room=' + encodeURIComponent(normCode($('code').value)))) { S.ws.onclose = null; S.ws.close(); S.ws = null; }
  try { if (!S.ws || S.ws.readyState !== 1) await connect(kind, $('code').value); } catch { $('homeError').textContent = 'Could not reach the game server.'; return; }
  if (kind === 'host') send({ type: 'create', name: myName, color: myColor });
  else send({ type: 'join', code: $('code').value.trim(), name: myName, color: myColor });
}
$('hostBtn').onclick = () => go('host');
$('joinBtn').onclick = () => { if (!$('code').value.trim()) { $('homeError').textContent = 'Enter the race code your friend shared.'; return; } go('join'); };
$('code').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('joinBtn').click(); });
const shareUrl = () => `${location.origin}/?room=${S.code}`;
$('copyBtn').onclick = async () => {
  try { await navigator.clipboard.writeText(shareUrl()); } catch { const t = document.createElement('input'); t.value = shareUrl(); document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); }
  $('copyBtn').textContent = 'Copied'; setTimeout(() => ($('copyBtn').textContent = 'Copy link'), 1200);
};
$('shareBtn').onclick = () => {
  if (navigator.share) navigator.share({ title: 'F1 Apex Run', text: `Race me on F1 Apex Run! Code ${S.code}`, url: shareUrl() }).catch(() => {});
  else $('copyBtn').click();
};
$('lapsMinus').onclick = () => send({ type: 'settings', laps: Math.max(1, S.laps - 1) });
$('lapsPlus').onclick = () => send({ type: 'settings', laps: Math.min(10, S.laps + 1) });
document.querySelectorAll('#modes button').forEach((b) => { b.onclick = () => send({ type: 'settings', mode: b.dataset.mode }); });
document.querySelectorAll('#levels button').forEach((b) => { b.onclick = () => send({ type: 'settings', difficulty: b.dataset.level }); });
$('botsToggle').onchange = (e) => send({ type: 'settings', bots: e.target.checked });
$('startBtn').onclick = () => send({ type: 'start' });
$('againBtn').onclick = () => send({ type: 'again' });
$('leaveBtn').onclick = () => { S.status = 'closing'; location.href = location.pathname; };

// ------------------------------------------------------------------ controls: hold to push, drag to steer
const ctl = { pointer: false, steer: 0, up: false, left: false, right: false, id: null, anchor: 0, finger: 0 };
const canDrive = () => (S.status === 'racing' || S.status === 'countdown') && $('finish').classList.contains('hidden');
const RANGE = 64;
addEventListener('pointerdown', (e) => {
  initAudio();
  if (!canDrive() || e.target.closest('button') || ctl.id !== null) return;
  ctl.id = e.pointerId; ctl.pointer = true; ctl.anchor = ctl.finger = e.clientX; ctl.steer = 0; ctl.y0 = e.clientY;
  const t = $('touch'); t.classList.remove('hidden');
  $('touchRing').style.left = e.clientX + 'px'; $('touchRing').style.top = e.clientY + 'px';
  $('touchDot').style.left = e.clientX + 'px'; $('touchDot').style.top = e.clientY + 'px';
  e.preventDefault();
});
addEventListener('pointermove', (e) => {
  if (e.pointerId !== ctl.id) return;
  ctl.finger = e.clientX;
  { const cc = cars.get(S.me); if (cc && cc.car && cc.car.air > 0 && Math.abs(e.clientY - ctl.y0) > 55) { ctl.y0 = e.clientY; doTrick(); } }
  let dx = ctl.finger - ctl.anchor;
  if (Math.abs(dx) > RANGE) { ctl.anchor = ctl.finger - Math.sign(dx) * RANGE; dx = Math.sign(dx) * RANGE; }
  ctl.steer = Math.abs(dx) < 5 ? 0 : dx / RANGE;
  $('touchRing').style.left = ctl.anchor + 'px';
  $('touchDot').style.left = ctl.finger + 'px'; $('touchDot').style.top = e.clientY + 'px';
});
const release = (e) => { if (e.pointerId !== ctl.id) return; ctl.id = null; ctl.pointer = false; ctl.steer = 0; $('touch').classList.add('hidden'); };
addEventListener('pointerup', release); addEventListener('pointercancel', release);
addEventListener('keydown', (e) => { if (e.target.tagName === 'INPUT') return; initAudio(); if (e.key === 'ArrowUp' || e.key === 'w' || e.key === ' ') ctl.up = true; if (e.key === 'ArrowLeft' || e.key === 'a') ctl.left = true; if (e.key === 'ArrowRight' || e.key === 'd') ctl.right = true; if (e.key === 'e' || e.key === 'q') useItem(); if (e.key === 'x' || e.key === 'ArrowDown' || e.key === 's') doTrick(); });
addEventListener('keyup', (e) => { if (e.key === 'ArrowUp' || e.key === 'w' || e.key === ' ') ctl.up = false; if (e.key === 'ArrowLeft' || e.key === 'a') ctl.left = false; if (e.key === 'ArrowRight' || e.key === 'd') ctl.right = false; });
addEventListener('contextmenu', (e) => e.preventDefault());
function readInput() {
  return { throttle: ctl.pointer || ctl.up, steer: clamp(ctl.steer + (ctl.right ? 1 : 0) - (ctl.left ? 1 : 0), -1, 1) };
}

// ------------------------------------------------------------------ sound
const audio = { ctx: null, on: true };
function initAudio() {
  if (audio.ctx) { if (audio.ctx.state === 'suspended') audio.ctx.resume(); return; }
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const o1 = ctx.createOscillator(), o2 = ctx.createOscillator(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    o1.type = 'sawtooth'; o2.type = 'square'; f.type = 'lowpass'; f.Q.value = 2; g.gain.value = 0;
    o1.connect(f); o2.connect(f); f.connect(g); g.connect(ctx.destination);
    o1.start(); o2.start();
    Object.assign(audio, { ctx, o1, o2, f, g });
  } catch { /* no audio */ }
}
function updateAudio(v, pedal, active) {
  if (!audio.ctx) return;
  const gr = gearFor(v), top = CFG.vmax * 1.02;
  const lo = ((gr - 1) / 8) * top, hi = (gr / 8) * top;
  const rpm = v < 1 ? 0.12 : 0.25 + 0.75 * clamp((v - lo) / (hi - lo), 0, 1);
  const now = audio.ctx.currentTime, fr = 55 + rpm * 300;
  audio.o1.frequency.setTargetAtTime(fr, now, 0.04); audio.o2.frequency.setTargetAtTime(fr * 0.5, now, 0.04);
  audio.f.frequency.setTargetAtTime(500 + rpm * 1800 * (0.4 + 0.6 * pedal), now, 0.05);
  audio.g.gain.setTargetAtTime(audio.on && active ? 0.035 + 0.05 * pedal : 0, now, 0.08);
}
const CAM_NAMES = ['Far camera', 'Close camera', 'Top camera'];
S.cam = +store.get('cam', 0) || 0;
$('cam').onclick = (e) => { S.cam = ((S.cam || 0) + 1) % 3; store.set('cam', S.cam); toast(CAM_NAMES[S.cam]); e.stopPropagation(); };
$('mute').onclick = (e) => { audio.on = !audio.on; $('mute').classList.toggle('off', !audio.on); e.stopPropagation(); };

// ------------------------------------------------------------------ race flow
function onCountdown(m) {
  S.status = 'countdown'; S.startAt = m.startAt; S.laps = m.laps;
  S.fin = new Map(); S.standings = []; S.awarded = false; S.finished = false; S.lapTimes = []; S.lapStart = 0; S.lapsDone = 0; S.bestLap = null;
  S.lastPos = 0; S.lightsDone = false; S.hintHide = 0;
  S.trickN = 0; S.trickAnim = 0; S.takenBox = {}; S.itemLock = 0; setItem(null); clearHazards(); $('combo').classList.add('hidden');
  clearCars();
  S.players = m.players;
  for (const p of m.players) { const g = m.grid[p.id]; makeEntity(p, g.s, g.d); }
  showScreen(''); $('finish').classList.add('hidden'); $('bbr').classList.add('hidden');
  setSky(m.mode === 'champ' ? m.sky : 0); S.mode = m.mode || 'quick'; S.event = m.event || 1; S.events = m.events || 1;
  for (const r of ramps) r.visible = S.mode === 'stunt';
  $('hud').classList.remove('hidden');
  $('lights').classList.remove('hidden'); $('go').classList.add('hidden');
  document.querySelectorAll('.gantry i').forEach((i) => i.classList.remove('on'));
  $('posTotal').textContent = m.players.length; $('lapTotal').textContent = m.laps;
  $('hint').style.opacity = 1;
  const me = cars.get(S.me);
  camHeading = trackAt(me.s).phi;
  // name tags
  $('tags').innerHTML = '';
  for (const e of cars.values()) if (!e.isMe) { const t = document.createElement('div'); t.className = 'nametag'; t.textContent = e.name; $('tags').appendChild(t); e.tag = t; }
}

function standingOrder() {
  const list = [...cars.values()];
  const fin = list.filter((e) => S.fin.has(e.id)).sort((a, b) => S.fin.get(a.id) - S.fin.get(b.id));
  const rest = list.filter((e) => !S.fin.has(e.id)).sort((a, b) => b.s - a.s);
  return [...fin, ...rest];
}

function toast(text, bad = false) {
  const el = $('toast'); el.innerHTML = '';
  const d = document.createElement('div'); d.textContent = text; if (bad) d.className = 'bad';
  el.appendChild(d); setTimeout(() => { if (d.parentNode === el) d.remove(); }, 1500);
}

function onLapOrFinish(me, raceMs) {
  const over = me.car.s - S.lapsDone * LAP;
  const tc = raceMs - (over / Math.max(me.car.v, 1)) * 1000;
  S.lapTimes.push(tc - S.lapStart); S.lapStart = tc;
  S.bestLap = Math.min(...S.lapTimes);
  if (S.lapsDone >= S.laps) {
    S.finished = true; S.myFinishMs = tc; S.fin.set(me.id, tc);
    $('touch').classList.add('hidden'); ctl.id = null; ctl.pointer = false;
    showFinish();
  } else toast(`Lap ${S.lapsDone + 1}`);
}

function showFinish() {
  const order = standingOrder();
  const pos = order.findIndex((e) => e.isMe) + 1;
  $('finPos').textContent = 'P' + pos;
  $('finLine').textContent = pos === 1 ? 'A drive to remember.' : pos === 2 ? 'So close. Next time.' : pos === 3 ? 'Podium finish!' : 'Keep pushing, the next one is yours.';
  $('finTime').textContent = fmtTime(S.myFinishMs);
  $('finBest').textContent = fmtTime(S.bestLap);
  $('boardTitle').textContent = 'Live standings'; $('boardNote').textContent = 'others are still racing';
  $('rivalry').classList.add('hidden'); $('againBtn').classList.add('hidden'); $('againWait').classList.add('hidden');
  $('finish').classList.remove('hidden');
  renderBoard(false);
}

function renderBoard(final) {
  const board = $('board'); board.innerHTML = '';
  let rows = S.standings;
  if (!rows.length) {
    rows = standingOrder().map((e, i) => ({ id: e.id, name: e.name, color: e.color, pos: i + 1, finished: S.fin.has(e.id), time: S.fin.get(e.id) ?? null, gap: null }));
  }
  // pos for the local player can lead the server list by a moment: trust local finish for time
  const winnerTime = rows.find((r) => r.finished)?.time;
  rows.forEach((r, i) => {
    const el = document.createElement('div');
    el.className = 'rowr' + (r.id === S.me ? ' me' : '') + (r.pos === 1 && r.finished ? ' win' : '') + (!r.finished ? ' wait' : '');
    if (final) el.style.animationDelay = ((rows.length - 1 - i) * 0.16) + 's';
    const p = document.createElement('div'); p.className = 'p'; p.textContent = 'P' + r.pos;
    const n = document.createElement('div'); n.className = 'n';
    const dot = document.createElement('span'); dot.className = 'dot'; dot.style.background = CAR_COLORS[r.color % CAR_COLORS.length].body;
    const nm = document.createElement('b'); nm.textContent = r.name;
    n.append(dot, nm);
    const t = document.createElement('div'); t.className = 't';
    if (r.finished) {
      const gap = r.pos === 1 ? 'LEADER' : '+' + ((r.time - winnerTime) / 1000).toFixed(3);
      t.innerHTML = `${fmtTime(r.time)}<small style="display:block;font-size:13px;color:var(--muted);font-weight:600">${gap}</small>`;
    } else t.textContent = final ? 'DNF' : 'racing...';
    const g = document.createElement('div'); g.className = 'g pts';
    if (final) g.textContent = r.finished ? '+' + (POINTS[r.pos - 1] || 0) : '+0';
    el.append(p, n, t, g);
    board.appendChild(el);
  });
}

function onResults(m) {
  S.standings = m.standings; S.status = 'results'; S.res = m;
  if (m.difficulty) S.level = m.difficulty;
  S.mode = m.mode || 'quick'; S.event = m.event || 1; S.events = m.events || 1;
  for (const r of m.standings) if (r.finished) S.fin.set(r.id, r.time);
  S.finished = true;
  $('finish').classList.add('hidden');
  showBbr('results');
}
function bbRow(i, rank, name, sub, right, sub2, me) {
  const el = document.createElement('div');
  el.className = 'bb-row' + (me ? ' me' : '');
  const rk = document.createElement('i'); rk.className = 'rk'; rk.textContent = rank;
  const nm = document.createElement('span'); nm.className = 'nm';
  const b = document.createElement('b'); b.textContent = name;
  const sm = document.createElement('small'); sm.textContent = sub;
  nm.append(b, sm);
  const pt = document.createElement('span'); pt.className = 'pts'; pt.textContent = right;
  if (sub2) { const s2 = document.createElement('s'); s2.textContent = sub2; pt.appendChild(s2); }
  el.append(rk, nm, pt);
  return el;
}
function showBbr(stage) {
  const m = S.res; if (!m) return;
  S.bbStage = stage;
  const champ = S.mode === 'champ', isHost = S.host === S.me, last = S.event >= S.events;
  const rows = $('bbRows'); rows.innerHTML = '';
  const foot = $('bbFoot'); foot.innerHTML = '';
  const btn = $('bbContinue'), wait = $('bbWait'), leave = $('bbLeave');
  const win = m.standings.find((r) => r.finished);
  const carName = (c) => CAR_COLORS[c % CAR_COLORS.length].name;
  if (stage === 'results') {
    $('bbTitle').textContent = 'Results';
    const w = win ? win.time : 0;
    m.standings.forEach((r, i) => {
      const time = r.finished ? (r.pos === 1 ? fmtTime(r.time) : '+' + ((r.time - w) / 1000).toFixed(3)) : 'DNF';
      rows.appendChild(bbRow(i, r.pos, r.name, carName(r.color) + (r.finished && r.pos !== 1 ? ' · ' + fmtTime(r.time) : ''), champ ? '+' + r.pts : time, champ ? time : null, r.id === S.me));
    });
    const best = m.standings.filter((r) => r.best != null).sort((a, b) => a.best - b.best)[0];
    foot.textContent = champ ? `${m.eventName} · Event ${S.event} of ${S.events}` : 'Race complete';
    if (best) { const sm = document.createElement('small'); sm.textContent = `Fastest lap ${best.name} ${fmtTime(best.best)}`; foot.appendChild(sm); }
    wait.classList.add('hidden'); leave.classList.add('hidden'); btn.classList.remove('hidden');
    if (champ) { btn.textContent = 'Continue'; }
    else if (isHost) btn.textContent = 'Race again';
    else { btn.classList.add('hidden'); wait.textContent = 'Waiting for the host to start another race...'; wait.classList.remove('hidden'); }
    if (!champ) leave.classList.remove('hidden');
  } else {
    $('bbTitle').textContent = last ? 'Final standings' : 'Standings';
    (m.board || []).forEach((r, i) => {
      rows.appendChild(bbRow(i, i + 1, r.name, carName(r.color), r.total, r.gained ? '+' + r.gained : null, r.id === S.me));
    });
    if (last) {
      const champion = m.board[0];
      foot.textContent = `${champion ? champion.name : ''} is the champion!`;
      btn.textContent = 'Finish';
      if (!isHost) { btn.classList.add('hidden'); wait.textContent = 'Waiting for the host...'; wait.classList.remove('hidden'); } else { btn.classList.remove('hidden'); wait.classList.add('hidden'); }
    } else {
      foot.textContent = `Next: ${m.nextName}  EVENT ${S.event + 1} of ${S.events}`;
      btn.textContent = 'Play';
      if (!isHost) { btn.classList.add('hidden'); wait.textContent = 'Waiting for the host to start the next event...'; wait.classList.remove('hidden'); } else { btn.classList.remove('hidden'); wait.classList.add('hidden'); }
    }
    leave.classList.remove('hidden');
  }
  $('bbr').classList.remove('hidden'); $('bbr').scrollTop = 0;
}
$('bbContinue').onclick = () => {
  if (S.bbStage === 'results') {
    if (S.mode === 'champ') showBbr('standings'); else send({ type: 'again' });
  } else if (S.event >= S.events) send({ type: 'again' });
  else send({ type: 'next' });
};
$('bbLeave').onclick = () => { S.status = 'closing'; location.href = location.pathname; };

// ------------------------------------------------------------------ HUD
const bars = $('bars'); for (let i = 0; i < 10; i++) bars.appendChild(document.createElement('i'));
const barEls = [...bars.children];
const mm = $('minimap').getContext('2d');
const bb = (() => { let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (let i = 0; i < TRACK.N; i++) { x0 = Math.min(x0, TRACK.px[i]); x1 = Math.max(x1, TRACK.px[i]); z0 = Math.min(z0, TRACK.pz[i]); z1 = Math.max(z1, TRACK.pz[i]); } return { x0, x1, z0, z1 }; })();
function mapPt(x, z) { const sc = 100 / Math.max(bb.x1 - bb.x0, bb.z1 - bb.z0); return [10 + (x - bb.x0) * sc, 10 + (z - bb.z0) * sc]; }
let mmAcc = 0;
function drawMinimap() {
  mm.clearRect(0, 0, 120, 120);
  mm.lineWidth = 4; mm.strokeStyle = 'rgba(251,241,220,.55)'; mm.beginPath();
  for (let i = 0; i <= TRACK.N; i += 4) { const [x, y] = mapPt(TRACK.px[i % TRACK.N], TRACK.pz[i % TRACK.N]); i ? mm.lineTo(x, y) : mm.moveTo(x, y); }
  mm.closePath(); mm.stroke();
  for (const e of cars.values()) {
    const w = worldPos(e.s, e.d); const [x, y] = mapPt(w.x, w.z);
    mm.fillStyle = e.isMe ? '#FF6347' : CAR_COLORS[e.color % CAR_COLORS.length].body;
    mm.beginPath(); mm.arc(x, y, e.isMe ? 5 : 3.2, 0, 7); mm.fill();
    if (e.isMe) { mm.strokeStyle = '#fff'; mm.lineWidth = 1.5; mm.stroke(); }
  }
}

function updateHud(me, raceMs) {
  const kmh = Math.round(me.car.v * 3.6);
  $('speed').textContent = kmh;
  $('gear').textContent = me.car.v < 1 ? 1 : gearFor(me.car.v);
  const on = Math.round((me.car.v / CFG.vmax) * 10);
  barEls.forEach((b, i) => { b.className = i < on ? (i >= 8 ? 'hot' : 'on') : ''; });
  $('clock').textContent = fmtTime(S.finished ? S.myFinishMs : Math.max(0, raceMs));
  const order = standingOrder();
  const pos = order.findIndex((e) => e.isMe) + 1;
  $('pos').textContent = pos;
  $('lap').textContent = clamp(Math.floor(Math.max(0, me.car.s) / LAP) + 1, 1, S.laps);
  $('slip').classList.toggle('on', me.car.slip);
  $('speedfx').style.opacity = clamp((me.car.v - 55) / 30, 0, 1) * 0.8;
  return pos;
}

function updateTags() {
  const v = new THREE.Vector3();
  for (const e of cars.values()) {
    if (!e.tag) continue;
    v.set(e.group.position.x, 1.9, e.group.position.z);
    const dist = v.distanceTo(camera.position);
    v.project(camera);
    if (v.z > 1 || v.z < -1 || dist > 90 || dist < 4) { e.tag.style.display = 'none'; continue; }
    e.tag.style.display = 'block';
    e.tag.style.left = ((v.x * 0.5 + 0.5) * innerWidth) + 'px';
    e.tag.style.top = ((-v.y * 0.5 + 0.5) * innerHeight) + 'px';
    e.tag.style.opacity = clamp(1.3 - dist / 90, 0.25, 1);
  }
}

// ------------------------------------------------------------------ main loop
let last = performance.now();
const autodrive = q.get('autodrive') === '1';
function frame(nowMs) {
  const rawDt = Math.min(0.25, (nowMs - last) / 1000);
  const dt = Math.min(0.05, rawDt); last = nowMs;
  const racing = S.status === 'countdown' || S.status === 'racing' || S.status === 'results';

  if (racing && cars.size) {
    const me = cars.get(S.me);
    const raceMs = serverNow() - S.startAt;
    if (S.status === 'countdown' && raceMs >= 0) { S.status = 'racing'; S.hintHide = performance.now() + 5000; }
    // start lights
    if (!S.lightsDone) {
      const lamps = document.querySelectorAll('.gantry i');
      const n = raceMs < -5000 ? 0 : clamp(Math.floor((raceMs + 5000) / 1000) + 1, 0, 5);
      lamps.forEach((l, i) => l.classList.toggle('on', raceMs < 0 && i < n));
      if (raceMs >= 0) { $('go').classList.remove('hidden'); lamps.forEach((l) => l.classList.remove('on')); S.lightsDone = true; setTimeout(() => $('lights').classList.add('hidden'), 900); }
    }
    if (S.hintHide && performance.now() > S.hintHide) $('hint').style.opacity = 0;

    // own car
    const car = me.car;
    if (S.status !== 'countdown') {
      const others = [...cars.values()].filter((e) => !e.isMe);
      const slip = inSlipstream(car, others);
      let inp;
      if (S.finished) { const bi = botInput(car, 0.97, 0, 1, others); inp = { throttle: car.v < 30, steer: bi.steer }; } // cool-down lap
      else if (autodrive) inp = botInput(car, 0.97, 0, 1, others);
      else inp = readInput();
      S.stun = Math.max(0, (S.stun || 0) - rawDt);
      if (S.stun > 0) inp = { throttle: false, steer: inp.steer };   // after a hit you lose drive for a moment
      const prevLaps = S.lapsDone;
      // fixed 1/60 s physics steps in real time, so slow phones do not play in slow motion
      S.acc = (S.acc || 0) + rawDt;
      let guard = 0;
      const refs = others.map((o) => ({ car: o, fixed: true }));
      const mine = { car, fixed: false };
      S.contactCd -= rawDt;
      while (S.acc >= 1 / 60 && guard++ < 15) {
        stepCar(car, inp, 1 / 60, slip);
        if (!S.finished && S.status === 'racing') {
          if (S.mode === 'stunt' && launchOnRamps(car)) { S.trickN = 0; S.trickAnim = 0; S.shake = Math.max(S.shake || 0, 0.2); toast('Air! Tap TRICK or flick'); }
          if (car.landed) {
            car.landed = false;
            const n = S.trickN || 0, bad = (S.trickAnim || 0) > 0.18;
            S.trickN = 0; S.trickAnim = 0; me.pt = 0; me.rl = 0; $('combo').classList.add('hidden');
            if (bad) { wipeout(car); S.shake = 0.6; toast('Bad landing!', true); }
            else if (n > 0) { giveBoost(car, trickMult(n)); S.shake = 0.3; toast(`${trickMult(n)}x BOOST`); }
          }
          for (const h of hazards.values()) {
            if (h.by !== S.me && hitsHazard(car, h)) {
              trapHit(car); S.shake = 0.7; toast('Fake box! Wrecked', true);
              send({ type: 'hzhit', id: h.id }); addBoom(h.s, h.d); scene.remove(h.mesh); hazards.delete(h.id); break;
            }
          }
          for (const b of (S.mode === 'stunt' ? boxes : [])) {
            const def = ITEMBOXES.find((x) => x.id === b.id); const lap = Math.floor(Math.max(0, car.s) / LAP);
            if (S.takenBox[b.id] !== lap && !S.item && hitsBox(car, def)) {
              S.takenBox[b.id] = lap; const total = S.players.length || 8;
              setItem(pickItem(S.lastPos || total, total)); toast(S.item === 'bat' ? 'Death bat!' : 'Fake box!');
            }
          }
        }
        // solid cars: you cannot drive through anyone, only pass alongside
        resolveCollisions([mine, ...refs], (a, b) => {
          if ((a.car === car || b.car === car) && S.contactCd <= 0) {
            S.contactCd = 0.6; S.shake = 0.35; S.stun = 0.45;
            car.v *= 0.78; car.pedal = 0;                 // a hit costs you speed, so others can pass
            if (!S.finished) toast('Contact', true);
          }
        });
        resolveObstacles(car, () => {
          if (S.contactCd <= 0) { S.contactCd = 0.6; S.shake = 0.5; S.stun = 0.6; car.pedal = 0; if (!S.finished) toast('Gantry hit', true); }
        });
        S.acc -= 1 / 60;
      }
      if (car.offTrack && !S.finished) {
        S.shake = Math.max(S.shake || 0, 0.14);               // rumble on the grass
        if (performance.now() - (S.offAt || 0) > 1500) { S.offAt = performance.now(); toast('Off track', true); }
      }
      if ((S.trickAnim || 0) > 0) {
        S.trickAnim = Math.max(0, S.trickAnim - rawDt);
        const k = 1 - S.trickAnim / TRICK_T, ang = k * Math.PI * 2;
        if (S.trickDir === 'flip') me.pt = -ang; else me.rl = ang;
        if (S.trickAnim === 0) { me.pt = 0; me.rl = 0; }
      }
      if (autodrive && car.air > 0 && (S.trickN || 0) < 2 && car.air > 0.35) doTrick();
      const done = Math.floor(Math.max(0, car.s) / LAP);
      if (done > S.lapsDone && !S.finished) { S.lapsDone = done; onLapOrFinish(me, raceMs); }
      if (nowMs - S.lastSend > 50 && S.status === 'racing') {
        S.lastSend = nowMs;
        send({ type: 'st', s: car.s, d: car.d, v: car.v, y: car.yaw, t: raceMs, b: car.boostT > 0 ? 1 : 0, x: car.spinT > 0 ? 1 : 0, h: Math.round((car.h || 0) * 100) / 100, pt: Math.round((me.pt || 0) * 100) / 100, rl: Math.round((me.rl || 0) * 100) / 100 });
      }
    }
    me.s = car.s; me.d = car.d; me.v = car.v; me.yaw = car.yaw;
    for (const bx of boxes) { if (S.mode !== 'stunt') { bx.mesh.visible = false; continue; } const def = ITEMBOXES.find((x) => x.id === bx.id); bx.mesh.visible = S.takenBox[bx.id] !== Math.floor(Math.max(0, car.s) / LAP) || !S.takenBox.hasOwnProperty(bx.id); bx.mesh.rotation.y += dt * 1.6; bx.mesh.position.y = bx.baseY + Math.sin(nowMs / 350 + bx.id) * 0.15; }
    for (const h of hazards.values()) { h.mesh.rotation.y += dt * 1.6; h.mesh.position.y = 1.3 + Math.sin(nowMs / 350 + h.id) * 0.15; }
    $('trickBtn').classList.toggle('show', car.air > 0 && !S.finished);
    $('itemBtn').classList.toggle('show', S.mode === 'stunt' && S.status === 'racing' && !S.finished);
    // death bats in flight
    for (const [id, b] of bats) { if (nowMs - b.at > 600) { scene.remove(b.mesh); bats.delete(id); continue; }
      const sv = b.s + 125 * Math.min(0.25, (nowMs - b.at) / 1000), w = worldPos(sv, b.d);
      b.mesh.position.set(w.x, 1.4 + Math.sin(nowMs / 90) * 0.25, w.z); b.mesh.rotation.y = w.phi;
      const fl = Math.sin(nowMs / 50) * 0.6; b.mesh.userData.wings[0].rotation.z = fl; b.mesh.userData.wings[1].rotation.z = -fl; }
    for (let i = booms.length - 1; i >= 0; i--) { const b = booms[i]; b.t += dt; const k = b.t / 0.55;
      b.mesh.scale.setScalar(1 + k * 7); b.mesh.material.opacity = Math.max(0, 0.9 * (1 - k));
      if (k >= 1) { scene.remove(b.mesh); booms.splice(i, 1); } }
    $('hud').classList.toggle('boosting', car.boostT > 0);

    // other cars: smooth toward the latest report
    for (const e of cars.values()) {
      if (e.isMe) continue;
      const t = e.target, age = Math.min(0.25, (performance.now() - t.at) / 1000);
      e.s += (t.s + t.v * age - e.s) * Math.min(1, dt * 12);
      e.d += (t.d - e.d) * Math.min(1, dt * 10);
      e.v += (t.v - e.v) * Math.min(1, dt * 8);
      e.yaw += (t.yaw - e.yaw) * Math.min(1, dt * 8);
    }
    for (const e of cars.values()) placeCar(e, dt);

    // HUD + overtakes
    const pos = updateHud(me, raceMs);
    if (S.status === 'racing' && !S.finished && performance.now() - S.posAt > 300) {
      S.posAt = performance.now();
      if (S.lastPos && pos < S.lastPos) { toast(`P${pos} overtake`); $('pos').classList.add('up'); setTimeout(() => $('pos').classList.remove('up'), 900); }
      S.lastPos = pos;
    }
    mmAcc += dt; if (mmAcc > 0.066) { mmAcc = 0; drawMinimap(); }
    updateAudio(car.v, car.pedal, S.status !== 'countdown' || true);

    // chase camera
    const w = worldPos(me.s, me.d);
    const tgt = trackAt(me.s).phi - me.yaw * 0.35;
    let dh = tgt - camHeading; while (dh > Math.PI) dh -= 2 * Math.PI; while (dh < -Math.PI) dh += 2 * Math.PI;
    camHeading += dh * Math.min(1, dt * 7);
    const fx = Math.sin(camHeading), fz = Math.cos(camHeading);
    const vf = me.v / CFG.vmax;
    const CAMS = [
      { back: 13.5, up: 5.4, look: 24, fov: 56 },   // far: sees the road ahead
      { back: 8.4, up: 2.7, look: 14, fov: 58 },    // close
      { back: 17, up: 12, look: 20, fov: 54 },      // top
    ];
    const cm = CAMS[S.cam || 0];
    // the camera drops back when you accelerate or boost and moves in when you brake
    S.camPull = (S.camPull || 0) + (clamp((me.acc || 0) * 0.05, -1, 2.2) + (car.boostT > 0 ? 1.6 : 0) - (S.camPull || 0)) * Math.min(1, dt * 3);
    const back = cm.back + vf * 1.8 + S.camPull, up = cm.up + vf * 0.35;
    const hh = car.h || 0;
    camera.position.set(w.x - fx * back, up + hh * 0.7, w.z - fz * back);
    S.shake = Math.max(0, (S.shake || 0) - dt);
    if (S.shake > 0) { camera.position.x += (Math.random() - 0.5) * S.shake * 1.2; camera.position.y += (Math.random() - 0.5) * S.shake * 0.8; }
    camera.lookAt(w.x + fx * cm.look, 0.9 + hh * 0.5, w.z + fz * cm.look);
    camera.fov += ((cm.fov + vf * 18 + (car.boostT > 0 ? 10 : 0)) - camera.fov) * Math.min(1, dt * 4);
    camera.updateProjectionMatrix();
    sun.position.set(w.x - 120, 180, w.z + 90); sun.target.position.set(w.x, 0, w.z);
    updateTags();
  } else {
    // menu camera: slow orbit around the parked cars
    orbit += dt * 0.18;
    const list = [...cars.values()];
    let cx = 0, cz = 0;
    for (const e of list) { const w = worldPos(e.s, e.d); cx += w.x; cz += w.z; }
    if (list.length) { cx /= list.length; cz /= list.length; } else { const w = worldPos(-10, 0); cx = w.x; cz = w.z; }
    const rad = 9 + Math.min(5, list.length * 1.2);
    camera.position.set(cx + Math.cos(orbit + 0.6) * rad, 2.6 + Math.sin(orbit * 0.7) * 0.5, cz + Math.sin(orbit + 0.6) * rad);
    camera.lookAt(cx, 0.8, cz);
    camera.fov = 48; camera.updateProjectionMatrix();
    sun.position.set(cx - 120, 180, cz + 90); sun.target.position.set(cx, 0, cz);
    for (const e of list) placeCar(e, dt);
    updateAudio(0, 0, false);
  }
  // the results panel covers the scene: stop drawing it so slow phones can keep the panel smooth
  if (!(S.status === 'results' && !$('bbr').classList.contains('hidden'))) renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

// start in the home screen with a showcase car
showScreen('home');
showPreview();
requestAnimationFrame(frame);
window.__apex = { S, cars, ctl, camera, renderer, scene, hazards, bats, boxes };
