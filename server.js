// F1 Apex Run server: static files, rooms with join codes, bots, race timing and results.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { CFG, LAP, newCarState, stepCar, botInput, inSlipstream, CAR_COLORS, DIFFICULTY, botSkills, effSkill, effTop, resolveCollisions, EVENTS, scoreRace } from './public/shared.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

function serveFile(res, file) {
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  let p = decodeURIComponent(url.pathname);
  if (p === '/health') { res.writeHead(200); res.end('ok'); return; }
  if (p.startsWith('/vendor/')) {
    const f = path.normalize(path.join(__dirname, 'node_modules/three/build', p.slice(8)));
    if (!f.startsWith(path.join(__dirname, 'node_modules/three/build'))) { res.writeHead(403); res.end(); return; }
    return serveFile(res, f);
  }
  if (p === '/') p = '/index.html';
  const f = path.normalize(path.join(__dirname, 'public', p));
  if (!f.startsWith(path.join(__dirname, 'public'))) { res.writeHead(403); res.end(); return; }
  serveFile(res, f);
});

// ---------------------------------------------------------------- rooms
const rooms = new Map();
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function makeCode() {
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
    const row = Math.floor(i / 2);
    const s = -(10 + row * 9);
    const d = i % 2 === 0 ? -3.6 : 3.6;
    p.car = newCarState(s, d);
    p.lapTimes = []; p.finishTime = null; p.lapStart = 0; p.lastT = 0; p.lastS = s;
    grid[p.id] = { s, d };
  });
  room.status = 'countdown';
  room.startAt = Date.now() + 6000;
  room.firstFinishAt = null;
  broadcast(room, { type: 'countdown', startAt: room.startAt, laps: room.laps, mode: room.mode, event: room.event, events: EVENTS.length, eventName: EVENTS[(room.event - 1) % EVENTS.length].name, sky: room.mode === 'champ' ? EVENTS[(room.event - 1) % EVENTS.length].sky : 0, grid, players: publicPlayers(room), lapLength: LAP });
  setTimeout(() => { if (room.status === 'countdown') room.status = 'racing'; }, 6000);

  let last = Date.now(), snapAcc = 0;
  room.sim = setInterval(() => {
    const now = Date.now();
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (room.status === 'countdown') return;
    const raceMs = now - room.startAt;
    const cars = [...room.players.values()];
    const leadS = Math.max(0, ...cars.filter((c) => !c.isBot).map((c) => c.car.s));
    for (const p of cars) {
      if (!p.isBot) continue;
      const others = cars.filter((o) => o !== p).map((o) => o.car);
      const input = botInput(p.car, effSkill(p, leadS), p.lane, effTop(p, leadS, room.laps), others);
      const prevS = p.car.s;
      stepCar(p.car, input, dt, inSlipstream(p.car, others));
      p.prevS = prevS;
    }
    // solid cars: bots cannot drive through each other or through you
    resolveCollisions(cars.map((p) => ({ car: p.car, fixed: !p.isBot })));
    for (const p of cars) if (p.isBot) noteProgress(room, p, p.prevS, p.car.s, raceMs - dt * 1000, raceMs);
    snapAcc += dt;
    if (snapAcc >= 1 / 15) {
      snapAcc = 0;
      broadcast(room, {
        type: 'snap', t: raceMs,
        cars: cars.filter((p) => p.isBot).map((p) => ({ id: p.id, s: round(p.car.s), d: round(p.car.d), v: round(p.car.v), y: round(p.car.yaw, 3) })),
      });
    }
    checkEnd(room, now);
  }, 1000 / 30);
}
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

// ---------------------------------------------------------------- sockets
const wss = new WebSocketServer({ server });
wss.on('connection', (ws) => {
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    const room = ws.roomCode ? rooms.get(ws.roomCode) : null;
    const me = room ? room.players.get(ws.playerId) : null;
    switch (m.type) {
      case 'sync': send(ws, { type: 'syncr', t0: m.t0, ts: Date.now() }); break;
      case 'create': {
        const code = makeCode();
        const r = { code, host: null, status: 'lobby', players: new Map(), laps: CFG.laps, fillBots: true, difficulty: 'medium', mode: 'quick', event: 1, totals: new Map(), sim: null };
        rooms.set(code, r);
        const p = addHuman(r, ws, m.name, m.color);
        send(ws, { type: 'joined', you: p.id });
        broadcast(r, lobbyState(r));
        break;
      }
      case 'join': {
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
        if (m.mode === 'quick' || m.mode === 'champ') { room.mode = m.mode; room.event = 1; room.totals = new Map(); }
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
        const prevS = me.car.s, prevT = me.lastT;
        me.car.s = s; me.car.d = Number(m.d) || 0; me.car.v = Number(m.v) || 0; me.car.yaw = Number(m.y) || 0;
        if (t > prevT) noteProgress(room, me, prevS, s, prevT, t);
        me.lastT = t;
        // relay to everyone else
        const msg = JSON.stringify({ type: 'car', id: me.id, s: round(s), d: round(me.car.d), v: round(me.car.v), y: round(me.car.yaw, 3) });
        for (const p of room.players.values()) if (!p.isBot && p !== me && p.ws && p.ws.readyState === 1) p.ws.send(msg);
        break;
      }
      case 'next':
        if (room && me && room.host === me.id && room.status === 'results' && room.mode === 'champ' && room.event < EVENTS.length) { room.event++; nextEvent(room); }
        break;
      case 'again':
        if (room && me && room.host === me.id && (room.status === 'results' || room.status === 'racing' || room.status === 'countdown')) resetRoomToLobby(room);
        break;
    }
  });
  ws.on('close', () => {
    const room = ws.roomCode ? rooms.get(ws.roomCode) : null;
    if (!room) return;
    room.players.delete(ws.playerId);
    const humans = [...room.players.values()].filter((p) => !p.isBot);
    if (!humans.length) { clearInterval(room.sim); clearTimeout(room.endTimer); rooms.delete(room.code); return; }
    if (room.host === ws.playerId) room.host = humans[0].id;
    broadcast(room, lobbyState(room));
  });
});

server.listen(PORT, () => console.log(`F1 Apex Run on http://localhost:${PORT}`));
