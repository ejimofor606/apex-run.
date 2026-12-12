// Offline stand-in for the game server: runs the room, the bots and the results inside the page,
// so the game can be played from a single file with no server (solo against bots).
import { CFG, LAP, newCarState, stepCar, botInput, inSlipstream, CAR_COLORS, DIFFICULTY, botSkills, effSkill, effTop, resolveCollisions, EVENTS, scoreRace } from './shared.js';

const BOT_NAMES = ['Vega', 'Rook', 'Nova', 'Kite', 'Blaze', 'Onyx', 'Ember', 'Drift'];
const round = (x, k = 2) => Math.round(x * 10 ** k) / 10 ** k;

export class LocalWS {
  constructor() {
    this.readyState = 0;
    this.room = null;
    setTimeout(() => { this.readyState = 1; this.onopen && this.onopen(); }, 30);
  }
  emit(obj) { setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify(obj) }), 0); }
  close() { this.stop(); }
  stop() { if (this.room) { clearInterval(this.room.sim); clearTimeout(this.room.timer); } }
  lobby() {
    const r = this.room;
    return { type: 'lobby', code: 'SOLO', host: 1, status: r.status, laps: r.laps, bots: true, difficulty: r.difficulty, mode: r.mode, event: r.event, events: EVENTS.length,
      players: [{ id: 1, name: r.me.name, color: r.me.color, number: 1, isBot: false }] };
  }
  send(raw) {
    const m = JSON.parse(raw);
    const r = this.room;
    switch (m.type) {
      case 'sync': this.emit({ type: 'syncr', t0: m.t0, ts: Date.now() }); break;
      case 'create': {
        const name = String(m.name || '').replace(/[^\p{L}\p{N} _.-]/gu, '').trim().slice(0, 14) || 'Driver';
        const color = Number.isInteger(m.color) && m.color >= 0 && m.color < CAR_COLORS.length ? m.color : 0;
        this.room = { status: 'lobby', laps: CFG.laps, difficulty: 'medium', mode: 'quick', event: 1, totals: new Map(), players: new Map(), me: { id: 1, name, color, isBot: false, number: 1 } };
        this.room.players.set(1, { ...this.room.me, key: 'h1', car: newCarState(), lapTimes: [], finishTime: null, lapStart: 0 });
        this.emit({ type: 'joined', you: 1 });
        this.emit(this.lobby());
        break;
      }
      case 'join': this.emit({ type: 'error', msg: 'Joining friends needs the online version. Here you race solo against bots.' }); break;
      case 'settings': if (r && r.status === 'lobby') { if (m.laps) r.laps = Math.max(1, Math.min(10, m.laps | 0)); if (m.difficulty && DIFFICULTY[m.difficulty]) r.difficulty = m.difficulty; if (m.mode === 'quick' || m.mode === 'champ') { r.mode = m.mode; r.event = 1; r.totals = new Map(); } this.emit(this.lobby()); } break;
      case 'color': if (r && r.status === 'lobby') { r.me.color = m.color; r.players.get(1).color = m.color; this.emit(this.lobby()); } break;
      case 'start': if (r && r.status === 'lobby') this.start(); break;
      case 'next': if (r && r.status === 'results' && r.mode === 'champ' && r.event < EVENTS.length) { r.event++; this.stop(); for (const [id, p] of r.players) if (p.isBot) r.players.delete(id); const me = r.players.get(1); me.finishTime = null; me.lapTimes = []; me.car = newCarState(); r.status = 'lobby'; this.start(); } break;
      case 'again': if (r && r.status !== 'lobby') { r.event = 1; r.totals = new Map(); this.stop(); for (const [id, p] of r.players) if (p.isBot) r.players.delete(id); const me = r.players.get(1); me.finishTime = null; me.lapTimes = []; me.car = newCarState(); r.status = 'lobby'; this.emit(this.lobby()); } break;
      case 'st': {
        if (!r || r.status === 'lobby') return;
        const me = r.players.get(1);
        const prevS = me.car.s, prevT = me.lastT || 0;
        me.car.s = m.s; me.car.d = m.d; me.car.v = m.v; me.car.yaw = m.y;
        if (m.t > prevT) this.progress(me, prevS, m.s, prevT, m.t);
        me.lastT = m.t;
        break;
      }
    }
  }
  start() {
    const r = this.room;
    const me = r.players.get(1);
    let b = 0;
    const skills = botSkills(r.difficulty, CFG.maxCars - r.players.size);
    const used = new Set([me.color]);
    while (r.players.size < CFG.maxCars) {
      const id = 100 + b;
      let color = 0; while (used.has(color)) color++;
      used.add(color);
      r.players.set(id, { id, key: 'b' + b, isBot: true, name: BOT_NAMES[b % 8], color, number: 10 + b, car: newCarState(), lapTimes: [], finishTime: null, lapStart: 0,
        skill: skills[b].skill, top: skills[b].top, hunter: skills[b].hunter, band: skills[b].band, rival: skills[b].rival, lane: skills[b].lane });
      b++;
    }
    const order = [...[...r.players.values()].filter((p) => p.isBot), me]; // you start last
    const grid = {};
    order.forEach((p, i) => {
      const s = -(10 + Math.floor(i / 2) * 9), d = i % 2 === 0 ? -3.6 : 3.6;
      p.car = newCarState(s, d); p.lapTimes = []; p.finishTime = null; p.lapStart = 0; p.lastT = 0;
      grid[p.id] = { s, d };
    });
    r.status = 'countdown'; r.startAt = Date.now() + 6000; r.ending = false; r.firstFinishAt = null;
    this.emit({ type: 'countdown', startAt: r.startAt, laps: r.laps, mode: r.mode, event: r.event, events: EVENTS.length, eventName: EVENTS[(r.event - 1) % EVENTS.length].name, sky: r.mode === 'champ' ? EVENTS[(r.event - 1) % EVENTS.length].sky : 0, grid, lapLength: LAP,
      players: [...r.players.values()].map((p) => ({ id: p.id, name: p.name, color: p.color, number: p.number, isBot: p.isBot })) });
    let last = Date.now(), acc = 0;
    r.sim = setInterval(() => {
      const now = Date.now(); const real = Math.min(0.5, (now - last) / 1000); last = now;
      if (r.status === 'countdown' && now >= r.startAt) r.status = 'racing';
      if (r.status !== 'racing') return;
      const raceMs = now - r.startAt;
      const all = [...r.players.values()];
      // fixed 1/60 s steps in real time so a slow phone does not slow the bots down
      r.accStep = (r.accStep || 0) + real;
      let t = raceMs - r.accStep * 1000;
      while (r.accStep >= 1 / 60) {
        const dt = 1 / 60;
        t += dt * 1000;
        for (const p of all) {
          if (!p.isBot) continue;
          p.prevS = p.car.s;
          stepCar(p.car, botInput(p.car, effSkill(p, r.players.get(1).car.s), p.lane, effTop(p, r.players.get(1).car.s, r.laps), all.filter((o) => o !== p).map((o) => o.car)), dt, inSlipstream(p.car, all.filter((o) => o !== p).map((o) => o.car)));
        }
        resolveCollisions(all.map((p) => ({ car: p.car, fixed: !p.isBot })));
        for (const p of all) if (p.isBot) this.progress(p, p.prevS, p.car.s, t - dt * 1000, t);
        r.accStep -= dt;
      }
      acc += real;
      if (acc >= 1 / 15) {
        acc = 0;
        this.emit({ type: 'snap', t: raceMs, cars: all.filter((p) => p.isBot).map((p) => ({ id: p.id, s: round(p.car.s), d: round(p.car.d), v: round(p.car.v), y: round(p.car.yaw, 3) })) });
      }
      this.checkEnd(now);
    }, 1000 / 30);
  }
  progress(p, prevS, newS, prevT, newT) {
    const r = this.room;
    if (p.finishTime != null) return;
    const a = Math.floor(Math.max(0, prevS) / LAP), b = Math.floor(Math.max(0, newS) / LAP);
    for (let lap = a + 1; lap <= b; lap++) {
      const f = newS > prevS ? (lap * LAP - prevS) / (newS - prevS) : 1;
      const tc = prevT + (newT - prevT) * Math.max(0, Math.min(1, f));
      p.lapTimes.push(tc - (p.lapStart || 0)); p.lapStart = tc;
      if (lap >= r.laps) { p.finishTime = tc; if (!r.firstFinishAt) r.firstFinishAt = Date.now(); this.emit({ type: 'standings', standings: this.standings(), final: false }); break; }
    }
  }
  standings() {
    const all = [...this.room.players.values()];
    const fin = all.filter((p) => p.finishTime != null).sort((x, y) => x.finishTime - y.finishTime);
    const rest = all.filter((p) => p.finishTime == null).sort((x, y) => y.car.s - x.car.s);
    const win = fin[0] ? fin[0].finishTime : null;
    const row = (p, pos, fin2) => ({ id: p.id, key: p.key, name: p.name, color: p.color, isBot: p.isBot, number: p.number, pos,
      time: fin2 ? p.finishTime : null, gap: fin2 ? p.finishTime - win : null, finished: fin2, best: p.lapTimes.length ? Math.min(...p.lapTimes) : null });
    return [...fin.map((p, i) => row(p, i + 1, true)), ...rest.map((p, i) => row(p, fin.length + i + 1, false))];
  }
  checkEnd(now) {
    const r = this.room;
    if (r.status !== 'racing' || r.ending) return;
    if (r.players.get(1).finishTime == null) return;
    r.ending = true;
    const started = Date.now();
    const tick = () => {
      const left = [...r.players.values()].some((p) => p.isBot && p.finishTime == null);
      if (!left || Date.now() - started > 12000) {
        r.status = 'results'; clearInterval(r.sim);
        const sc = scoreRace(this.standings(), r.totals, r.mode === 'champ');
        this.emit({ type: 'results', standings: sc.rows, board: sc.board, laps: r.laps, difficulty: r.difficulty, mode: r.mode, event: r.event, events: EVENTS.length, eventName: EVENTS[(r.event - 1) % EVENTS.length].name, nextName: EVENTS[r.event % EVENTS.length].name });
      } else r.timer = setTimeout(tick, 250);
    };
    r.timer = setTimeout(tick, 1500);
  }
}
