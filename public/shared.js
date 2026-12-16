// Shared by the browser and the Node server: the track, the car physics and the bot driver.
// Units: metres, seconds. d = sideways offset from the track centre line (right is positive).

export const CFG = {
  vmax: 88,          // top speed, m/s (about 317 km/h)
  halfWidth: 11,     // asphalt half width
  kerb: 1.5,         // kerb strip outside the asphalt
  wall: 16,          // distance of the tyre wall from the centre line
  push: 0.03,        // how hard corners push a fast car wide
  laps: 3,
  maxCars: 8,
};

// Control points of the circuit (x, z). Closed loop, start/finish on the first straight.
const CONTROL = [
  [0, 0], [150, -6], [300, -6], [400, 30], [440, 120], [400, 210], [310, 240],
  [250, 190], [190, 215], [185, 300], [110, 360], [-10, 350], [-90, 290],
  [-80, 190], [-150, 130], [-150, 50], [-80, 0],
];
const SCALE = 1.85;

function catmull(p0, p1, p2, p3, t) {
  // centripetal Catmull-Rom, one segment (Barry-Goldman)
  const a = 0.5;
  const d01 = Math.pow(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), a) || 1e-4;
  const d12 = Math.pow(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]), a) || 1e-4;
  const d23 = Math.pow(Math.hypot(p3[0] - p2[0], p3[1] - p2[1]), a) || 1e-4;
  const t0 = 0, t1 = t0 + d01, t2 = t1 + d12, t3 = t2 + d23;
  const tt = t1 + (t2 - t1) * t;
  const lerp = (A, B, ta, tb) => [
    (A[0] * (tb - tt) + B[0] * (tt - ta)) / (tb - ta),
    (A[1] * (tb - tt) + B[1] * (tt - ta)) / (tb - ta),
  ];
  const A1 = lerp(p0, p1, t0, t1), A2 = lerp(p1, p2, t1, t2), A3 = lerp(p2, p3, t2, t3);
  const B1 = lerp(A1, A2, t0, t2), B2 = lerp(A2, A3, t1, t3);
  return lerp(B1, B2, t1, t2);
}

function buildTrack() {
  const n = CONTROL.length;
  const dense = [];
  for (let i = 0; i < n; i++) {
    const p0 = CONTROL[(i - 1 + n) % n], p1 = CONTROL[i], p2 = CONTROL[(i + 1) % n], p3 = CONTROL[(i + 2) % n];
    for (let k = 0; k < 60; k++) {
      const q = catmull(p0, p1, p2, p3, k / 60);
      dense.push([q[0] * SCALE, q[1] * SCALE]);
    }
  }
  // arc length
  const cum = [0];
  for (let i = 1; i <= dense.length; i++) {
    const a = dense[i - 1], b = dense[i % dense.length];
    cum.push(cum[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const length = cum[cum.length - 1];
  const N = Math.round(length / 2);
  const step = length / N;
  const px = new Float64Array(N), pz = new Float64Array(N);
  let j = 0;
  for (let i = 0; i < N; i++) {
    const target = i * step;
    while (cum[j + 1] < target) j++;
    const f = (target - cum[j]) / (cum[j + 1] - cum[j] || 1);
    const a = dense[j], b = dense[(j + 1) % dense.length];
    px[i] = a[0] + (b[0] - a[0]) * f;
    pz[i] = a[1] + (b[1] - a[1]) * f;
  }
  const tx = new Float64Array(N), tz = new Float64Array(N), phi = new Float64Array(N), kappa = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const a = (i - 1 + N) % N, b = (i + 1) % N;
    const dx = px[b] - px[a], dz = pz[b] - pz[a];
    const l = Math.hypot(dx, dz);
    tx[i] = dx / l; tz[i] = dz / l;
    phi[i] = Math.atan2(tx[i], tz[i]);
  }
  for (let i = 0; i < N; i++) {
    let dphi = phi[(i + 1) % N] - phi[i];
    while (dphi > Math.PI) dphi -= 2 * Math.PI;
    while (dphi < -Math.PI) dphi += 2 * Math.PI;
    kappa[i] = dphi / step;
  }
  // smooth curvature a little
  const ks = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    let sum = 0;
    for (let k = -4; k <= 4; k++) sum += kappa[(i + k + N) % N];
    ks[i] = sum / 9;
  }
  return { N, length, step, px, pz, tx, tz, phi, kappa: ks };
}

export const TRACK = buildTrack();
export const LAP = TRACK.length;

const _out = { x: 0, z: 0, tx: 0, tz: 0, nx: 0, nz: 0, phi: 0, kappa: 0 };
export function trackAt(s, out = _out) {
  const L = TRACK.length;
  let u = ((s % L) + L) % L / TRACK.step;
  const i = Math.floor(u) % TRACK.N, k = (i + 1) % TRACK.N, f = u - Math.floor(u);
  out.x = TRACK.px[i] + (TRACK.px[k] - TRACK.px[i]) * f;
  out.z = TRACK.pz[i] + (TRACK.pz[k] - TRACK.pz[i]) * f;
  let tx = TRACK.tx[i] + (TRACK.tx[k] - TRACK.tx[i]) * f;
  let tz = TRACK.tz[i] + (TRACK.tz[k] - TRACK.tz[i]) * f;
  const l = Math.hypot(tx, tz) || 1;
  tx /= l; tz /= l;
  out.tx = tx; out.tz = tz;
  out.nx = -tz; out.nz = tx; // right-hand side
  out.phi = Math.atan2(tx, tz);
  out.kappa = TRACK.kappa[i] + (TRACK.kappa[k] - TRACK.kappa[i]) * f; // positive = turning left
  return out;
}

export function worldPos(s, d, out = { x: 0, z: 0, phi: 0 }) {
  const t = trackAt(s);
  out.x = t.x + t.nx * d;
  out.z = t.z + t.nz * d;
  out.phi = t.phi;
  return out;
}

// Staggered starting grid like the real thing: two lanes, every car 8 m behind the one in front.
export function gridSlot(i) { return { s: -(10 + i * 8), d: i % 2 === 0 ? -4.2 : 4.2 }; }

// ---- stunts, items and traps ------------------------------------------------
// Jump ramps and item boxes sit on the straightest parts of the lap.
function pickStraights() {
  const STEP = 10, n = Math.floor(LAP / STEP);
  const k = (i) => Math.abs(TRACK.kappa[Math.floor(((i * STEP) % LAP) / TRACK.step) % TRACK.N]);
  const cand = [];
  for (let i = 0; i < n; i++) {
    const s = i * STEP;
    if (s > LAP - 560 || s < 350) continue;            // keep the start straight clear
    let worst = 0;
    for (let w = -10; w <= 16; w++) worst = Math.max(worst, k(i + w));
    cand.push({ s, worst });
  }
  cand.sort((p, q) => p.worst - q.worst);
  const picked = [];
  for (const c of cand) {
    if (picked.every((p) => Math.abs(p.s - c.s) > 650)) picked.push(c);
    if (picked.length === 4) break;
  }
  return picked.map((p) => p.s).sort((x, y) => x - y);
}
const _ST = pickStraights();
export const RAMPS = _ST.map((s) => ({ s, d: 0 }));
export const RAMP_HS = 5, RAMP_HW = 6;
// item boxes in groups of three, spread between the ramps
export const ITEMBOXES = [];
_ST.forEach((s, gi) => {
  const gs = (s + LAP * 0.125) % LAP;
  [-6, 0, 6].forEach((d, bi) => ITEMBOXES.push({ s: gs, d, id: gi * 3 + bi }));
});

export function launchOnRamps(c) {
  if (c.air > 0 || c.v < 35) return false;
  const sl = ((c.s % LAP) + LAP) % LAP;
  for (const r of RAMPS) {
    if (Math.abs(wrapDs(sl - r.s)) < RAMP_HS && Math.abs(c.d - r.d) < RAMP_HW) {
      c.airTotal = 0.75 + c.v / 85; c.air = c.airTotal; c.airT = 0;
      c.airPeak = 1.2 + c.v / 40; c.trickDone = 0; c.landed = false;
      return true;
    }
  }
  return false;
}
// boost from stunts: how many tricks in one jump -> 2x, 4x, 6x, 8x
export const BOOST_TIERS = { 2: { k: 0.06, t: 1.2 }, 4: { k: 0.10, t: 1.9 }, 6: { k: 0.14, t: 2.7 }, 8: { k: 0.18, t: 3.6 } };
export const trickMult = (n) => (n <= 0 ? 0 : Math.min(8, n * 2));
export function giveBoost(c, mult) {
  const tier = BOOST_TIERS[mult]; if (!tier) return;
  c.boostT = Math.max(c.boostT || 0, tier.t); c.boostK = tier.k;
}
// crashes
export function wipeout(c) { c.spinT = 1.0; c.stunT = 1.2; c.v *= 0.35; c.boostT = 0; c.pedal = 0; }   // landed badly
export function killCar(c) { c.spinT = 1.2; c.stunT = 2.2; c.v *= 0.15; c.boostT = 0; c.pedal = 0; }     // death bat
export function trapHit(c) { c.spinT = 1.4; c.stunT = 1.8; c.v *= 0.1; c.boostT = 0; c.pedal = 0; }      // fake box
export function hitsHazard(c, h) { return !(c.air > 0) && Math.abs(wrapDs(c.s - h.s)) < 2.6 && Math.abs(c.d - h.d) < 2.4; }
export function hitsBox(c, b) { return !(c.air > 0) && Math.abs(wrapDs(c.s - b.s)) < 3 && Math.abs(c.d - b.d) < 2.6; }
export const TRAP_LIFE = 40;

export function newCarState(s = 0, d = 0) {
  return { s, d, v: 0, lat: 0, steer: 0, pedal: 0, yaw: 0, offTrack: false, wall: false, slip: false };
}

// One physics step. input = { throttle: bool, steer: -1..1 }
export function stepCar(c, input, dt, slip = false) {
  const t = trackAt(c.s);
  // special states: stunned (no drive), spinning out on oil, boosting
  if (c.stunT > 0) { c.stunT -= dt; input = { throttle: false, steer: input.steer }; }
  if (c.spinT > 0) { c.spinT -= dt; input = { throttle: false, steer: Math.sin(c.spinT * 15) * 0.95 }; c.v = Math.max(0, c.v - 10 * dt); }
  const boosting = c.boostT > 0;
  if (boosting) c.boostT -= dt;
  // in the air: no ground contact, only a little steering
  const air = c.air > 0;
  c.h = 0;
  if (air) {
    c.airT += dt; c.air -= dt;
    const u = Math.min(1, c.airT / c.airTotal);
    c.h = 4 * c.airPeak * u * (1 - u);
    if (c.air <= 0) { c.air = 0; c.h = 0; c.landed = true; }
  }
  const off = !air && Math.abs(c.d) > CFG.halfWidth + CFG.kerb;        // grass / gravel
  const onKerb = !air && !off && Math.abs(c.d) > CFG.halfWidth;         // kerb strip
  c.offTrack = off; c.onKerb = onKerb;
  c.slip = slip;

  // pedal builds the longer you hold it
  const target = input.throttle ? 1 : 0;
  const rate = input.throttle ? 2.6 : 6;
  c.pedal += Math.sign(target - c.pedal) * Math.min(Math.abs(target - c.pedal), rate * dt);

  let vmax = CFG.vmax * (c.topMul || 1) * (slip ? 1.05 : 1) * (boosting ? 1 + (c.boostK || 0.1) : 1) * (off ? 0.38 : onKerb ? 0.93 : 1);
  const power = 26 * (c.accelMul || 1) * Math.pow(Math.max(0, 1 - c.v / vmax), 1.15) + (slip ? 7 : 0) + (boosting ? 180 * (c.boostK || 0.1) : 0);
  const drag = 7 + 0.0045 * c.v * c.v;
  let a = c.pedal * power - (1 - c.pedal) * drag;
  if (!air) a -= Math.abs(c.steer) * c.v * 0.07;      // steering scrubs speed
  if (off) a -= 32 * Math.min(1, c.v / 30);   // grass and gravel slow you hard, but never trap you: a slow car can always crawl back
  else if (onKerb) a -= 4;
  if (c.wall) a -= 30;
  c.v = Math.max(0, c.v + a * dt);

  // steering
  c.steer += (input.steer - c.steer) * Math.min(1, dt * 9);
  const authority = 11 * (1 - 0.4 * c.v / CFG.vmax) * Math.min(1, c.v / 7) * (air ? 0.35 : 1);
  const push = t.kappa * c.v * c.v * CFG.push * (air ? 0.3 : 1);
  c.lat = c.steer * authority + push;
  c.d += c.lat * dt;

  c.wall = false;
  const w = CFG.wall;
  if (c.d > w) { c.d = w; c.wall = true; c.lat = Math.min(c.lat, 0); }
  if (c.d < -w) { c.d = -w; c.wall = true; c.lat = Math.max(c.lat, 0); }

  c.s += c.v * dt;
  const wantYaw = Math.atan2(c.lat, Math.max(c.v, 8));
  c.yaw += (Math.max(-0.45, Math.min(0.45, wantYaw)) - c.yaw) * Math.min(1, dt * 8);
}

// ---- solid iron: the two gantry pillars over the start/finish line
export const PILLARS = [{ s: 3, d: -(CFG.halfWidth + 3.2) }, { s: 3, d: CFG.halfWidth + 3.2 }];
export function resolveObstacles(car, onHit) {
  const PILLAR_HS = 0.4 + CAR_LEN / 2, PILLAR_HD = 0.4 + CAR_W / 2;
  for (const p of PILLARS) {
    const ds = wrapDs(car.s - p.s), dd = car.d - p.d;
    if (Math.abs(ds) >= PILLAR_HS || Math.abs(dd) >= PILLAR_HD) continue;
    const px = PILLAR_HS - Math.abs(ds), py = PILLAR_HD - Math.abs(dd);
    if (px / PILLAR_HS < py / PILLAR_HD) {          // hit the pillar head on: stop dead
      car.s += (ds >= 0 ? 1 : -1) * px;
      car.v = Math.min(car.v, 6) * 0.5;
    } else {                                         // scrape along it
      car.d += (dd >= 0 ? 1 : -1) * py;
      car.v *= 0.93;
    }
    if (onHit) onHit(p);
  }
}

export function gearFor(v) {
  return Math.max(1, Math.min(8, 1 + Math.floor((v / (CFG.vmax * 1.02)) * 8)));
}

// Driver used by the server bots and by a player's own car after they finish.
const wrapDs = (ds) => { const L = LAP; return ((ds + L / 2) % L + L) % L - L / 2; };

export function botInput(c, skill, laneBias = 0, top = 1, others = null) {
  let worst = 0, sign = 0;
  for (let k = 10; k <= 90; k += 10) {
    const t = trackAt(c.s + k);
    if (Math.abs(t.kappa) > worst) { worst = Math.abs(t.kappa); sign = Math.sign(t.kappa); }
  }
  const vCorner = worst > 1e-4 ? Math.sqrt(3.3 / (CFG.push * worst)) : 999;
  const cornerFactor = 0.74 + 1.3 * (skill - 0.8);   // better drivers carry more speed through corners
  // top speed is the same maximum for everyone; skill only decides how hard a driver takes the corners
  c.topMul = top; c.accelMul = 1;   // same acceleration as the player
  let vTarget = Math.min(CFG.vmax * top * (c.boostT > 0 ? 1 + (c.boostK || 0.1) : 1), vCorner * cornerFactor);
  let dTarget = -sign * Math.min(5.5, worst * 160) + laneBias;

  // traffic: steer around a car ahead (pass alongside, never through) and lift if boxed in
  let brake = false;
  if (others) {
    let near = null, nearDs = 1e9;
    for (const o of others) {
      const ds = wrapDs(o.s - c.s);
      if (ds > 0 && ds < 26 && Math.abs(o.d - c.d) < 2.7 && ds < nearDs) { near = o; nearDs = ds; }
    }
    if (near) {
      const lim = CFG.halfWidth - 1.6;
      let side = c.d >= near.d ? 1 : -1;
      if (Math.abs(near.d + side * 3.3) > lim) side = -side;
      dTarget = near.d + side * 3.3;
      if (nearDs < 9 && c.v > near.v + 1) brake = true;
    }
    // a car alongside: hold the lane
    for (const o of others) {
      const ds = wrapDs(o.s - c.s);
      if (Math.abs(ds) < 5.5 && Math.abs(o.d - c.d) < 3.4 && Math.abs(o.d - c.d) >= 1.6) { dTarget = c.d + (c.d >= o.d ? 0.6 : -0.6); }
    }
  }
  const throttle = c.v < vTarget && !brake;
  const here = trackAt(c.s + 12);
  const authority = 11 * (1 - 0.4 * c.v / CFG.vmax) * Math.min(1, c.v / 7);
  const comp = authority > 0.5 ? -(here.kappa * c.v * c.v * CFG.push) / authority : 0;
  let steer = comp + (dTarget - c.d) * 0.22;
  steer = Math.max(-1, Math.min(1, steer));
  return { throttle, steer };
}

// ---- car-to-car physics: cars are solid, so you can only pass by driving alongside
export const CAR_LEN = 5.2, CAR_W = 2.0;
// list items: { car:{s,d,v}, fixed:boolean }. Fixed cars are reference positions that do not move.
export function resolveCollisions(list, onHit) {
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const A = list[i], B = list[j];
      if (A.fixed && B.fixed) continue;
      if (A.car.air > 0 || B.car.air > 0) continue;   // jumping cars fly over the traffic
      const ds = wrapDs(B.car.s - A.car.s), dd = B.car.d - A.car.d;
      if (Math.abs(ds) >= CAR_LEN || Math.abs(dd) >= CAR_W) continue;
      const px = CAR_LEN - Math.abs(ds), py = CAR_W - Math.abs(dd);
      if (px / CAR_LEN < py / CAR_W) {
        // nose to tail: the car behind cannot go through the car in front
        const rear = ds > 0 ? A : B, front = ds > 0 ? B : A;
        const closing = rear.car.v - front.car.v;
        if (front.fixed) rear.car.s -= px;
        else if (rear.fixed) front.car.s += px;
        else { rear.car.s -= px * 0.7; front.car.s += px * 0.3; }
        if (closing > 0) {
          if (!rear.fixed) rear.car.v = Math.max(0, front.car.v - 0.5 + closing * 0.05);
          if (!front.fixed) front.car.v += closing * 0.18;
          if (onHit && closing > 2) onHit(rear, front, closing);
        }
      } else {
        // side by side: push apart and rub a little speed off
        const dir = dd >= 0 ? 1 : -1; // B is on the + side
        if (A.fixed) B.car.d += dir * py;
        else if (B.fixed) A.car.d -= dir * py;
        else { A.car.d -= dir * py / 2; B.car.d += dir * py / 2; }
        if (!A.fixed) A.car.v *= 0.996;
        if (!B.fixed) B.car.v *= 0.996;
        if (onHit && py > 0.5) onHit(A, B, 2.5);
      }
      for (const X of [A, B]) if (!X.fixed) { const w = CFG.wall; if (X.car.d > w) X.car.d = w; if (X.car.d < -w) X.car.d = -w; }
    }
  }
}

// Slipstream: is there a car just ahead of me in the same lane?
export function inSlipstream(me, others) {
  for (const o of others) {
    const ds = o.s - me.s;
    if (ds > 4 && ds < 32 && Math.abs(o.d - me.d) < 2.8 && o.v > 25) return true;
  }
  return false;
}

// Bot skill ranges per difficulty (skill scales top speed and cornering speed)
export const DIFFICULTY = {
  easy: [0.66, 0.77],
  medium: [0.82, 0.92],
  hard: [0.94, 1.0],
};
export function botSkill(level) {
  const r = DIFFICULTY[level] || DIFFICULTY.medium;
  return r[0] + Math.random() * (r[1] - r[0]);
}

// One entry per bot slot. Every bot can reach the same top speed as you (easy bots a bit less);
// skill is how hard they take corners. On Hard the two fastest bots are rivals fighting for the win,
// and the rest are spread out at clearly different paces behind them.
export function botSkills(level, n) {
  const arr = [];
  const lane = () => (Math.random() - 0.5) * 2.5;
  const spread = (from, to, count, extra) => Array.from({ length: count }, (_, i) => ({ skill: from - ((from - to) * i) / Math.max(1, count - 1), lane: lane(), ...extra }));
  if (level === 'hard') {
    // a front group of three that drive at your top speed and chase you down whenever you lead,
    // then four chasers close behind
    // real top speeds in km/h: 320, 312, 308, 304, 300, 296, 292 (you top out near 317)
    const T = (kmh) => kmh / 3.6 / CFG.vmax;
    arr.push({ skill: 1.26, top: T(320), band: 0.1, rival: true, hunter: 0.12, lane: -1.2 }, { skill: 1.23, top: T(312), band: 0.1, hunter: 0.09, rival: true, lane: 1.2 }, { skill: 1.2, top: T(308), band: 0.1, rival: true, lane: -0.4 });
    arr.push(...spread(1.12, 1.0, n - 3, { band: 0.06, rival: false }).map((o, i) => ({ ...o, top: T(304 - i * 4) })));
  } else if (level === 'easy') {
    arr.push(...spread(0.77, 0.66, n, { top: 0.93, band: 0, rival: false }));
  } else {
    const T = (kmh) => kmh / 3.6 / CFG.vmax;
    arr.push({ skill: 0.985, top: T(292), band: 0.05, rival: true, hunter: 0.05, lane: 0.6 });
    arr.push(...spread(0.95, 0.86, n - 1, { band: 0.03, rival: false }).map((o, i) => ({ ...o, top: T(291 - i * 0.7) })));
  }
  return arr;
}

// Final-lap hunter: one bot gets a burst of extra speed when the leading human is ahead of it on the last lap,
// so a big lead still turns into a fight. The boost fades to nothing as it closes in.
export function effTop(p, leadS, laps) {
  if (!p.hunter) return p.top;
  if (leadS < LAP * (laps - 1) - 40) return p.top;
  const gap = leadS - p.car.s;
  if (gap <= 6) return p.top * (1 + p.hunter * 0.25);   // on your tail: keep pushing to pass
  return p.top * (1 + p.hunter * Math.min(1, 0.35 + gap / 120));
}

// Bots with a band catch up when the leading human is ahead of them (never above skill 1.08).
export function effSkill(p, leadS) {
  if (!p.band) return p.skill;
  const adj = Math.max(-0.02, Math.min(p.band, (leadS - p.car.s) / 160));
  return Math.min(1.45, p.skill + adj);
}

// ---- championship
export const POINTS = [25, 20, 16, 13, 11, 10, 9, 8];
// sky: index into the time-of-day presets used by the 3D world
export const EVENTS = [
  { name: 'Riviera Dawn', sky: 1 },
  { name: 'Midday Sprint', sky: 2 },
  { name: 'Golden Hour', sky: 3 },
  { name: 'Dusk Cup', sky: 4 },
  { name: 'Night Finale', sky: 5 },
];
// Scores one race. rows: standings rows with a `key`. totals: Map key -> championship points.
// Returns rows with `pts` (points earned) and the championship board sorted best first.
export function scoreRace(rows, totals, champ) {
  const scored = rows.map((r) => ({ ...r, pts: r.finished ? POINTS[r.pos - 1] || 0 : 0 }));
  if (champ) for (const r of scored) totals.set(r.key, (totals.get(r.key) || 0) + r.pts);
  const board = scored.map((r) => ({ key: r.key, id: r.id, name: r.name, color: r.color, isBot: r.isBot, total: totals.get(r.key) || 0, gained: r.pts, pos: r.pos }))
    .sort((a, b) => b.total - a.total || a.pos - b.pos);
  return { rows: scored, board };
}

export const CAR_COLORS = [
  { name: 'Rosso', body: '#E10600', accent: '#111111' },
  { name: 'Teal', body: '#00A19B', accent: '#FFFFFF' },
  { name: 'Papaya', body: '#FF8000', accent: '#111111' },
  { name: 'Navy', body: '#1E41FF', accent: '#FFD700' },
  { name: 'Silver', body: '#C9CCD1', accent: '#E10600' },
  { name: 'Lime', body: '#7FD13B', accent: '#111111' },
  { name: 'Violet', body: '#7A3CFF', accent: '#FFFFFF' },
  { name: 'Gold', body: '#F2B705', accent: '#111111' },
];

export function fmtTime(ms) {
  if (ms == null || !isFinite(ms)) return '--:--.---';
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = Math.floor(ms % 1000);
  return `${m}:${String(s).padStart(2, '0')}.${String(r).padStart(3, '0')}`;
}
