// F1 Apex Run game core: rooms, bots, race timing and results.
// Runs unchanged under Node (server.js) and inside a Cloudflare Durable Object (worker.js).
// A "conn" is any object with send(string), readyState (1 = open) and the fields playerId / roomCode.
import { launchOnRamps, giveBoost, trickMult, wipeout, killCar, trapHit, hitsHazard, hitsBox, ITEMBOXES, TRAP_LIFE, gridSlot, CFG, LAP, newCarState, stepCar, botInput, inSlipstream, CAR_COLORS, DIFFICULTY, botSkills, effSkill, effTop, resolveCollisions, EVENTS, scoreRace } from './shared.js';

// ---------------------------------------------------------------- rooms
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function makeCode(rooms) {
  for (;;) {
    let c = '';
    for (let i = 0; i < 3; i++) c += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
    c = 'APEX-' + c;
    if (!rooms.has(c)) return c;
  }
}
let nextId = 1;
const BOT_NAMES = ['Vega', 'Rook', 'Nova', 'Kite', 'Blaze', 'Onyx', 'Ember', 'Drift'];

function publicPlayers(room) {
  return [...room.players.values()].map((p) => ({ id: p.id, name: p.name, color: p.color, number: p.number, isBot: p.isBot }));
}
function send(ws, obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function broadcast(room, obj) {
  const msg = JSON.stringify(obj);
  for (const p of room.players.values()) if (!p.isBot && p.ws && p.ws.readyState === 1) p.ws.send(msg);
}
function lobbyState(room) {
  return { type: 'lobby', code: room.code, host: room.host, status: room.status, laps: room.laps, bots: room.fillBots, difficulty: room.difficulty, mode: room.mode, event: room.event, events: EVENTS.length, players: publicPlayers(room) };
}
function freeColor(room, want) {
  const used = new Set([...room.players.values()].map((p) => p.color));
  if (Number.isInteger(want) && want >= 0 && want < CAR_COLORS.length && !used.has(want)) return want;
  for (let i = 0; i < CAR_COLORS.length; i++) if (!used.has(i)) return i;
  return 0;
}
function cleanName(n, fallback) {
  n = String(n || '').replace(/[^\p{L}\p{N} _.-]/gu, '').trim().slice(0, 14);
  return n || fallback;
}
function addHuman(room, ws, name, color) {
  const id = nextId++;
  const number = [...room.players.values()].length + 1;
  const p = {
    id, key: 'h' + id, ws, isBot: false, name: cleanName(name, 'Driver ' + number), color: freeColor(room, color), number,
    car: newCarState(), lapTimes: [], finishTime: null, lastT: 0, lastS: 0, ready: false,
  };
  room.players.set(id, p);
  ws.playerId = id; ws.roomCode = room.code;
  if (!room.host) room.host = id;
  return p;
}

function resetRoomToLobby(room) {
  clearInterval(room.sim); room.sim = null;
  clearTimeout(room.endTimer); room.endTimer = null;
  for (const [id, p] of room.players) if (p.isBot) room.players.delete(id);
  for (const p of room.players.values()) { p.finishTime = null; p.lapTimes = []; p.car = newCarState(); }
  room.status = 'lobby'; room.event = 1; room.totals = new Map();
  broadcast(room, lobbyState(room));
}

// keep the championship going: clear the race but not the points
function nextEvent(room) {
  clearInterval(room.sim); room.sim = null;
  clearTimeout(room.endTimer); room.endTimer = null;
  for (const [id, p] of room.players) if (p.isBot) room.players.delete(id);
  for (const p of room.players.values()) { p.finishTime = null; p.lapTimes = []; p.car = newCarState(); p.finished = false; }
  room.ending = false; room.status = 'lobby';
  startRace(room);
}

function startRace(room) {
  if (room.status !== 'lobby') return;
  const humans = [...room.players.values()].filter((p) => !p.isBot);
  if (room.fillBots) {
    let b = 0;
    const skills = botSkills(room.difficulty, Math.max(0, CFG.maxCars - room.players.size));
    while (room.players.size < CFG.maxCars) {
      const sk = skills[b];
      const id = nextId++;
      const color = freeColor(room);
      room.players.set(id, {
        id, key: 'b' + b, ws: null, isBot: true, name: BOT_NAMES[b % BOT_NAMES.length], color, number: 10 + b,
        car: newCarState(), lapTimes: [], finishTime: null, skill: sk.skill, top: sk.top, hunter: sk.hunter, band: sk.band, rival: sk.rival, lane: sk.lane,
      });
      b++;
    }
  }
  // starting grid: humans first (host on pole), then bots
  // humans start at the back of the grid so there are cars to chase
  const order = [...[...room.players.values()].filter((p) => p.isBot), ...humans];
  const grid = {};
  order.forEach((p, i) => {
    const { s, d } = gridSlot(i);
    p.car = newCarState(s, d);
    p.lapTimes = []; p.finishTime = null; p.lapStart = 0; p.lastT = 0; p.lastS = s;
    grid[p.id] = { s, d };
  });
  room.status = 'countdown';
  room.startAt = Date.now() + 6000;
  room.firstFinishAt = null;
  broadcast(room, { type: 'countdown', startAt: room.startAt, laps: room.laps, mode: room.mode, event: room.event, events: EVENTS.length, eventName: EVENTS[(room.event - 1) % EVENTS.length].name, sky: room.mode === 'champ' ? EVENTS[(room.event - 1) % EVENTS.length].sky : 0, grid, players: publicPlayers(room), lapLength: LAP });
  setTimeout(() => { if (room.status === 'countdown') room.status = 'racing'; }, 6000);

  // item use by bots: only the rival bots, only on Medium and Hard
  const lvl = room.difficulty;
  for (const p of room.players.values()) if (p.isBot) {
    p.itemUser = room.mode === 'stunt' && p.rival && lvl !== 'easy';
    p.item = null; p.itemAt = 0; p.boxLap = {}; p.plan = null;
  }
  room.hazards = new Map(); room.bats = new Map(); room.hzId = 1; room.simSec = 0; room.batCd = 8;

  let last = Date.now(), snapAcc = 0, acc = 0, simMs = 0, secAcc = 0;
  room.sim = setInterval(() => {
    const now = Date.now();
    // real-time sim in fixed 1/60 s steps. Cloudflare's clock only moves on I/O, so there each tick is 1/30 s
    acc += room.fixedStep ? 1 / 30 : Math.min(0.25, (now - last) / 1000);
    last = now;
    if (room.status === 'countdown') { acc = 0; return; }
    let guard = 0;
    while (acc >= 1 / 60 && guard++ < 16) {
      acc -= 1 / 60;
      simMs += 1000 / 60; room.simSec = simMs / 1000;
      simStep(room, 1 / 60, simMs);
    }
    snapAcc += 1 / 30;
    if (snapAcc >= 1 / 15 - 1e-6) {
      snapAcc = 0;
      const cars = [...room.players.values()];
      broadcast(room, {
        type: 'snap', t: simMs,
        cars: cars.filter((p) => p.isBot).map((p) => ({ id: p.id, s: round(p.car.s), d: round(p.car.d), v: round(p.car.v), y: round(p.car.yaw, 3), b: p.car.boostT > 0 ? 1 : 0, x: p.car.spinT > 0 ? 1 : 0, h: round(p.car.h || 0), pt: round(botPitch(p), 2) })),
        bats: [...room.bats.values()].map((b) => ({ id: b.id, s: round(b.s), d: round(b.d), tg: b.target })),
      });
    }
    // fake boxes wear off
    for (const [id, h] of room.hazards) if (room.simSec - h.t > TRAP_LIFE) { room.hazards.delete(id); broadcast(room, { type: 'hz', del: id }); }
    checkEnd(room, now);
  }, 1000 / 30);
}

// how far a bot has rotated in the air (whole turns, so it lands straight)
function botPitch(p) {
  const c = p.car;
  if (!(c.air > 0) || !p.plan) return 0;
  return (c.airT / c.airTotal) * Math.PI * 2 * p.plan.n;
}

const rankOf = (room, p) => 1 + [...room.players.values()].filter((o) => o !== p && o.car.s > p.car.s).length;

// one 1/60 s physics step for every bot, plus bats and traps
function simStep(room, dt, raceMs) {
  const cars = [...room.players.values()];
  const leadS = Math.max(0, ...cars.filter((c) => !c.isBot).map((c) => c.car.s));
  const lvl = room.difficulty;
  for (const p of cars) {
    if (!p.isBot) continue;
    const c = p.car;
    const others = cars.filter((o) => o !== p).map((o) => o.car);
    const input = botInput(c, effSkill(p, leadS), p.lane, effTop(p, leadS, room.laps), others);
    const prevS = c.s;
    stepCar(c, input, dt, inSlipstream(c, others));
    p.prevS = prevS;
    // jump ramps: bots do tricks too. Harder levels land bigger combos
    if (room.mode === 'stunt' && launchOnRamps(c)) {
      const top = p.rival ? 1 : 0;
      const n = lvl === 'hard' ? 2 + top + (Math.random() < 0.5 ? 1 : 0) : lvl === 'medium' ? 1 + top + (Math.random() < 0.4 ? 1 : 0) : (Math.random() < 0.5 ? 1 : 0) + (Math.random() < 0.25 ? 1 : 0);
      const failP = lvl === 'hard' ? 0.03 : lvl === 'medium' ? 0.08 : 0.2;
      p.plan = { n: Math.min(4, n), fail: Math.random() < failP };
    }
    if (c.landed) {
      c.landed = false;
      if (p.plan) { if (p.plan.fail) wipeout(c); else if (p.plan.n > 0) giveBoost(c, trickMult(p.plan.n)); p.plan = null; }
    }
    // item boxes
    if (p.itemUser && !p.item) {
      const lap = Math.floor(Math.max(0, c.s) / LAP);
      for (const b of ITEMBOXES) {
        if ((p.boxLap[b.id] ?? -1) >= lap || !hitsBox(c, b)) continue;
        p.boxLap[b.id] = lap;
        const rank = rankOf(room, p);
        p.item = rank === 1 ? 'trap' : (Math.random() < (rank >= 5 ? 0.75 : 0.55) ? 'bat' : 'trap');
        p.itemAt = room.simSec + (lvl === 'hard' ? 1 + Math.random() * 3 : 3 + Math.random() * 5);
        break;
      }
    }
    if (p.item && room.simSec > p.itemAt) useItem(room, p);
    for (const [id, h] of room.hazards) {
      if (h.by !== p.id && hitsHazard(c, h)) { trapHit(c); room.hazards.delete(id); broadcast(room, { type: 'hz', del: id }); }
    }
  }
  stepBats(room, dt);
  // solid cars: bots cannot drive through each other or through you
  resolveCollisions(cars.map((p) => ({ car: p.car, fixed: !p.isBot })));
  for (const p of cars) if (p.isBot) noteProgress(room, p, p.prevS, p.car.s, raceMs - dt * 1000, raceMs);
}

// an item is used: the death bat flies at the leader, the fake box waits in the road behind you
function useItem(room, p, item = p.item) {
  const car = p.car;
  if (item === 'bat') {
    if (room.simSec < room.batCd || rankOf(room, p) === 1) return false;           // the leader cannot throw a bat forward
    const cars = [...room.players.values()].filter((o) => o !== p);
    const lead = cars.reduce((best, o) => (!best || o.car.s > best.car.s ? o : best), null);
    if (!lead || lead.car.s <= car.s) return false;
    const id = room.hzId++;
    room.bats.set(id, { id, s: car.s + 8, d: car.d, by: p.id, target: lead.id, t: room.simSec, hit: new Set() });
    room.batCd = room.simSec + 6;
    if (lead.ws) send(lead.ws, { type: 'warn', kind: 'bat', by: p.name });
  } else {
    const id = room.hzId++;
    const h = { id, kind: 'trap', s: car.s - 9, d: Math.max(-8, Math.min(8, car.d)), by: p.id, t: room.simSec };
    room.hazards.set(id, h);
    broadcast(room, { type: 'hz', add: { id, kind: 'trap', s: round(h.s), d: round(h.d), by: h.by } });
  }
  p.item = null;
  return true;
}

// the death bat: flies fast along the track toward the leader and wrecks every car it passes through
function stepBats(room, dt) {
  const cars = [...room.players.values()];
  for (const [id, b] of room.bats) {
    const target = room.players.get(b.target);
    b.s += 125 * dt;
    if (target) { const dd = target.car.d - b.d; b.d += Math.max(-16 * dt, Math.min(16 * dt, dd)); }
    let done = !target || room.simSec - b.t > 16;
    for (const o of cars) {
      if (o.id === b.by || b.hit.has(o.id) || o.car.air > 0) continue;
      if (Math.abs(wrapD(o.car.s - b.s)) < 3.6 && Math.abs(o.car.d - b.d) < 2.8) {
        b.hit.add(o.id);
        if (o.isBot) killCar(o.car); else send(o.ws, { type: 'killed', by: room.players.get(b.by) ? room.players.get(b.by).name : 'Rival' });
        broadcast(room, { type: 'fx', kind: 'boom', s: round(o.car.s), d: round(o.car.d) });
        if (o.id === b.target) done = true;
      }
    }
    if (done) room.bats.delete(id);
  }
}

const wrapD = (ds) => ((ds + LAP / 2) % LAP + LAP) % LAP - LAP / 2;
const round = (x, k = 2) => Math.round(x * 10 ** k) / 10 ** k;

// lap and finish bookkeeping, shared by bots and human reports. times are race milliseconds
function noteProgress(room, p, prevS, newS, prevT, newT) {
  if (p.finishTime != null) return;
  const lapsDone = (s) => Math.floor(Math.max(0, s) / LAP);
  const a = lapsDone(prevS), b = lapsDone(newS);
  for (let lap = a + 1; lap <= b; lap++) {
    const boundary = lap * LAP;
    const f = newS > prevS ? (boundary - prevS) / (newS - prevS) : 1;
    const tc = prevT + (newT - prevT) * Math.max(0, Math.min(1, f));
    p.lapTimes.push(tc - (p.lapStart || 0));
    p.lapStart = tc;
    if (lap >= room.laps) {
      p.finishTime = tc;
      p.finished = true;
      if (!room.firstFinishAt) room.firstFinishAt = Date.now();
      broadcast(room, { type: 'standings', standings: buildStandings(room), final: false });
      break;
    }
  }
}

function progress(p) { return p.car.s; }

function buildStandings(room, estimate = false) {
  const all = [...room.players.values()];
  const fin = all.filter((p) => p.finishTime != null).sort((x, y) => x.finishTime - y.finishTime);
  const rest = all.filter((p) => p.finishTime == null).sort((x, y) => progress(y) - progress(x));
  const winner = fin[0] ? fin[0].finishTime : null;
  const rows = [];
  fin.forEach((p, i) => rows.push(row(p, i + 1, p.finishTime, winner != null ? p.finishTime - winner : 0, true)));
  rest.forEach((p, i) => rows.push(row(p, fin.length + i + 1, null, null, false)));
  return rows;
}
function row(p, pos, time, gap, finished) {
  const best = p.lapTimes.length ? Math.min(...p.lapTimes) : null;
  return { id: p.id, key: p.key, name: p.name, color: p.color, isBot: p.isBot, number: p.number, pos, time, gap, finished, best };
}

function checkEnd(room, now) {
  if (room.status !== 'racing' || room.ending) return;
  const humans = [...room.players.values()].filter((p) => !p.isBot);
  const allHumansDone = humans.length > 0 && humans.every((p) => p.finishTime != null);
  const timedOut = room.firstFinishAt && now - room.firstFinishAt > 60000;
  if (allHumansDone || timedOut || humans.length === 0) {
    room.ending = true;
    // give bots time to cross the line (up to 12s), then close the results
    const started = Date.now();
    const tick = () => {
      const left = [...room.players.values()].some((p) => p.isBot && p.finishTime == null);
      if (!left || Date.now() - started > 12000) endRace(room);
      else room.endTimer = setTimeout(tick, 250);
    };
    room.endTimer = setTimeout(tick, allHumansDone ? 1500 : 300);
  }
}

function endRace(room) {
  if (room.status !== 'racing') return;
  room.status = 'results';
  room.ending = false;
  clearInterval(room.sim); room.sim = null;
  const champ = room.mode === 'champ';
  const sc = scoreRace(buildStandings(room), room.totals, champ);
  broadcast(room, { type: 'results', standings: sc.rows, board: sc.board, laps: room.laps, difficulty: room.difficulty, mode: room.mode, event: room.event, events: EVENTS.length, eventName: EVENTS[(room.event - 1) % EVENTS.length].name, nextName: EVENTS[room.event % EVENTS.length].name });
}

// ---------------------------------------------------------------- messages
export function handleMessage(conn, raw, rooms) {
  let m; try { m = JSON.parse(raw); } catch { return; }
  const ws = conn;
  const room = ws.roomCode ? rooms.get(ws.roomCode) : null;
  const me = room ? room.players.get(ws.playerId) : null;
  switch (m.type) {
    case 'sync': send(ws, { type: 'syncr', t0: m.t0, ts: Date.now() }); break;
    case 'create': {
      if (room) return;
      const hint = typeof ws.codeHint === 'string' && /^APEX-[A-Z0-9]{3}$/.test(ws.codeHint) && !rooms.has(ws.codeHint) ? ws.codeHint : null;
      if (ws.codeHint && !hint) return send(ws, { type: 'error', msg: 'Could not make a race, try again.' });
      const code = hint || makeCode(rooms);
      const r = { code, host: null, status: 'lobby', players: new Map(), laps: CFG.laps, fillBots: true, difficulty: 'medium', mode: 'quick', event: 1, totals: new Map(), sim: null, fixedStep: !!ws.fixedStep };
      rooms.set(code, r);
      const p = addHuman(r, ws, m.name, m.color);
      send(ws, { type: 'joined', you: p.id });
      broadcast(r, lobbyState(r));
      break;
    }
    case 'join': {
      if (room) return;
      const code = String(m.code || '').toUpperCase().replace(/\s/g, '');
      const r = rooms.get(code.startsWith('APEX-') ? code : 'APEX-' + code);
      if (!r) return send(ws, { type: 'error', msg: 'No race found with that code.' });
      if (r.status !== 'lobby') return send(ws, { type: 'error', msg: 'That race has already started.' });
      if ([...r.players.values()].filter((p) => !p.isBot).length >= CFG.maxCars) return send(ws, { type: 'error', msg: 'That race is full.' });
      const p = addHuman(r, ws, m.name, m.color);
      send(ws, { type: 'joined', you: p.id });
      broadcast(r, lobbyState(r));
      break;
    }
    case 'settings': {
      if (!room || !me || room.host !== me.id || room.status !== 'lobby') return;
      if (m.laps) room.laps = Math.max(1, Math.min(10, m.laps | 0));
      if (typeof m.bots === 'boolean') room.fillBots = m.bots;
      if (m.difficulty && DIFFICULTY[m.difficulty]) room.difficulty = m.difficulty;
      if (m.mode === 'quick' || m.mode === 'champ' || m.mode === 'stunt') { room.mode = m.mode; room.event = 1; room.totals = new Map(); }
      broadcast(room, lobbyState(room));
      break;
    }
    case 'color': {
      if (!room || !me || room.status !== 'lobby') return;
      me.color = freeColor(room, m.color);
      broadcast(room, lobbyState(room));
      break;
    }
    case 'start':
      if (room && me && room.host === me.id) startRace(room);
      break;
    case 'st': { // a player's own car state, timed by their own race clock
      if (!room || !me || room.status === 'lobby' || me.isBot) return;
      const s = Number(m.s), t = Number(m.t);
      if (!isFinite(s) || !isFinite(t)) return;
      let prevS = me.car.s, prevT = me.lastT;
      // validate: no impossible speed, no jumping ahead, no clock running ahead of the server
      const raceNow = Date.now() - room.startAt;
      const tt = Math.min(t, raceNow + 1500);
      let ns = s;
      if (tt > prevT) { const lim = 125 * ((tt - prevT) / 1000) + 12; ns = Math.max(prevS - 25, Math.min(prevS + lim, s)); } else ns = Math.max(prevS - 25, Math.min(prevS + 12, s));
      me.car.s = ns; me.car.d = Math.max(-40, Math.min(40, Number(m.d) || 0)); me.car.v = Math.max(0, Math.min(125, Number(m.v) || 0)); me.car.yaw = Math.max(-3.2, Math.min(3.2, Number(m.y) || 0));
      me.car.air = Number(m.h) > 0.4 ? 1 : 0;   // airborne cars fly over bats and traps
      if (tt > prevT) { noteProgress(room, me, prevS, ns, prevT, tt); me.lastT = tt; }
      // relay to everyone else
      const msg = JSON.stringify({ type: 'car', id: me.id, s: round(ns), d: round(me.car.d), v: round(me.car.v), y: round(me.car.yaw, 3), b: m.b ? 1 : 0, x: m.x ? 1 : 0, h: round(m.h || 0), pt: round(m.pt || 0, 2), rl: round(m.rl || 0, 2) });
      for (const p of room.players.values()) if (!p.isBot && p !== me && p.ws && p.ws.readyState === 1) p.ws.send(msg);
      break;
    }
    case 'useitem': { // you throw the item you picked up (3 s between throws)
      if (!room || !me || room.status !== 'racing' || me.isBot || room.mode !== 'stunt') return;
      const now = Date.now();
      if (me.itemAt && now - me.itemAt < 3000) return;
      const ok = useItem(room, me, m.item === 'bat' ? 'bat' : 'trap');
      if (ok) me.itemAt = now;
      send(ws, { type: 'itemres', ok, item: m.item });
      break;
    }
    case 'hzhit': { // you drove over a fake box: it is used up
      if (!room || !me || room.status !== 'racing') return;
      const h = room.hazards && room.hazards.get(m.id | 0);
      if (!h || h.by === me.id) return;
      if (Math.abs(wrapD(me.car.s - h.s)) > 12) return;
      room.hazards.delete(h.id);
      broadcast(room, { type: 'hz', del: h.id, boom: 1 });
      break;
    }
    case 'next':
      if (room && me && room.host === me.id && room.status === 'results' && room.mode === 'champ' && room.event < EVENTS.length) { room.event++; nextEvent(room); }
      break;
    case 'again':
      if (room && me && room.host === me.id && (room.status === 'results' || room.status === 'racing' || room.status === 'countdown')) resetRoomToLobby(room);
      break;
}
}

export function handleClose(conn, rooms) {
  const room = conn.roomCode ? rooms.get(conn.roomCode) : null;
  if (!room) return;
  room.players.delete(conn.playerId);
  const humans = [...room.players.values()].filter((p) => !p.isBot);
  if (!humans.length) { clearInterval(room.sim); clearTimeout(room.endTimer); rooms.delete(room.code); return; }
  if (room.host === conn.playerId) room.host = humans[0].id;
  broadcast(room, lobbyState(room));
}
