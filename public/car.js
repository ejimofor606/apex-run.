// A detailed open-wheel race car built from lofted body sections, wings, halo and wheels.
// The car faces +Z. Origin sits on the ground between the axles.
import * as THREE from 'three';

function loft(stations, mat) {
  // each station: z, wb (bottom half width), wt (top half width), yb, yt
  const ring = 6;
  const pos = [], idx = [];
  for (const s of stations) {
    const wm = Math.max(s.wb, s.wt) * 1.02, ym = s.yb + (s.yt - s.yb) * 0.45;
    const pts = [[-s.wb, s.yb], [s.wb, s.yb], [wm, ym], [s.wt, s.yt], [-s.wt, s.yt], [-wm, ym]];
    for (const p of pts) pos.push(p[0], p[1], s.z);
  }
  for (let i = 0; i < stations.length - 1; i++) {
    for (let j = 0; j < ring; j++) {
      const a = i * ring + j, b = i * ring + ((j + 1) % ring), c = (i + 1) * ring + j, d = (i + 1) * ring + ((j + 1) % ring);
      idx.push(a, c, b, b, c, d);
    }
  }
  // end caps
  const cap = (base, flip) => {
    for (let j = 1; j < ring - 1; j++) flip ? idx.push(base, base + j + 1, base + j) : idx.push(base, base + j, base + j + 1);
  };
  cap(0, false);
  cap((stations.length - 1) * ring, true);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return new THREE.Mesh(g, mat);
}

function box(w, h, d, mat, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  return m;
}

function strut(a, b, r, mat) {
  const va = new THREE.Vector3(...a), vb = new THREE.Vector3(...b);
  const len = va.distanceTo(vb);
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 6), mat);
  m.position.copy(va).add(vb).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), vb.clone().sub(va).normalize());
  return m;
}

function numberTexture(num, fg, bg) {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 96;
  const g = c.getContext('2d');
  g.fillStyle = bg; g.fillRect(0, 0, 128, 96);
  g.fillStyle = fg; g.font = 'italic 800 78px "Barlow Condensed", Impact, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(String(num), 64, 52);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const shared = {};
function sharedMats() {
  if (shared.carbon) return shared;
  shared.carbon = new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.45, metalness: 0.35 });
  shared.tire = new THREE.MeshStandardMaterial({ color: 0x121212, roughness: 0.92, metalness: 0 });
  shared.rim = new THREE.MeshStandardMaterial({ color: 0x2a2d31, roughness: 0.35, metalness: 0.8 });
  shared.visor = new THREE.MeshStandardMaterial({ color: 0x0c1218, roughness: 0.08, metalness: 0.95 });
  shared.light = new THREE.MeshStandardMaterial({ color: 0xff2a1a, emissive: 0xff2a1a, emissiveIntensity: 1.6 });
  shared.metal = new THREE.MeshStandardMaterial({ color: 0x8a9096, roughness: 0.35, metalness: 0.85 });
  shared.stripe = new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.5, metalness: 0.1 });
  return shared;
}

export function buildCar(bodyHex, accentHex, number) {
  const S = sharedMats();
  const body = new THREE.MeshStandardMaterial({ color: new THREE.Color(bodyHex), roughness: 0.28, metalness: 0.45 });
  const accent = new THREE.MeshStandardMaterial({ color: new THREE.Color(accentHex), roughness: 0.4, metalness: 0.2 });
  const g = new THREE.Group();
  const parts = new THREE.Group();
  g.add(parts);

  // chassis from nose to gearbox
  parts.add(loft([
    { z: 3.0, wb: 0.05, wt: 0.045, yb: 0.12, yt: 0.2 },
    { z: 2.4, wb: 0.11, wt: 0.09, yb: 0.13, yt: 0.29 },
    { z: 1.7, wb: 0.2, wt: 0.16, yb: 0.14, yt: 0.38 },
    { z: 1.0, wb: 0.3, wt: 0.26, yb: 0.15, yt: 0.55 },
    { z: 0.35, wb: 0.34, wt: 0.3, yb: 0.16, yt: 0.62 },
    { z: -0.4, wb: 0.34, wt: 0.24, yb: 0.16, yt: 0.64 },
  ], body));
  // engine cover and airbox
  parts.add(loft([
    { z: 0.15, wb: 0.2, wt: 0.14, yb: 0.5, yt: 0.86 },
    { z: -0.35, wb: 0.24, wt: 0.15, yb: 0.5, yt: 0.96 },
    { z: -1.0, wb: 0.26, wt: 0.1, yb: 0.45, yt: 0.8 },
    { z: -1.9, wb: 0.2, wt: 0.07, yb: 0.35, yt: 0.6 },
    { z: -2.55, wb: 0.13, wt: 0.05, yb: 0.28, yt: 0.46 },
  ], body));
  // sidepods
  for (const sx of [-1, 1]) {
    const pod = loft([
      { z: 0.95, wb: 0.1, wt: 0.07, yb: 0.17, yt: 0.34 },
      { z: 0.35, wb: 0.22, wt: 0.18, yb: 0.17, yt: 0.5 },
      { z: -0.6, wb: 0.27, wt: 0.18, yb: 0.17, yt: 0.5 },
      { z: -1.5, wb: 0.2, wt: 0.09, yb: 0.17, yt: 0.38 },
      { z: -2.1, wb: 0.1, wt: 0.04, yb: 0.17, yt: 0.3 },
    ], body);
    pod.position.x = sx * 0.6;
    parts.add(pod);
    // inlet shadow and livery stripe
    parts.add(box(0.2, 0.17, 0.04, S.carbon, sx * 0.6, 0.38, 0.9));
    parts.add(box(0.012, 0.05, 1.3, accent, sx * (0.6 + 0.255), 0.32, -0.45));
  }
  // floor
  parts.add(box(1.5, 0.045, 4.1, S.carbon, 0, 0.1, -0.35));
  parts.add(box(1.0, 0.03, 0.5, S.carbon, 0, 0.17, -2.5));

  // front wing
  parts.add(box(1.95, 0.03, 0.34, S.carbon, 0, 0.1, 2.95));
  for (const sx of [-1, 1]) {
    const f1 = box(0.78, 0.028, 0.26, accent, sx * 0.55, 0.17, 2.9); f1.rotation.x = -0.12; parts.add(f1);
    const f2 = box(0.7, 0.025, 0.2, S.carbon, sx * 0.55, 0.23, 2.82); f2.rotation.x = -0.18; parts.add(f2);
    parts.add(box(0.025, 0.24, 0.62, accent, sx * 0.985, 0.21, 2.9));
  }
  parts.add(box(0.07, 0.1, 0.45, S.carbon, 0, 0.16, 2.78));

  // rear wing
  parts.add(box(1.04, 0.03, 0.22, S.carbon, 0, 0.56, -2.6));
  const main = box(1.06, 0.04, 0.4, accent, 0, 0.9, -2.48); main.rotation.x = 0.08; parts.add(main);
  const flap = box(1.06, 0.03, 0.26, body, 0, 1.0, -2.6); flap.rotation.x = 0.22; parts.add(flap);
  for (const sx of [-1, 1]) parts.add(box(0.03, 0.56, 0.7, accent, sx * 0.55, 0.78, -2.5));
  parts.add(box(0.06, 0.38, 0.16, S.carbon, 0, 0.72, -2.4));
  parts.add(box(0.14, 0.06, 0.02, S.light, 0, 0.42, -2.78));

  // cockpit, halo, driver
  parts.add(box(0.4, 0.04, 0.7, S.visor, 0, 0.625, 0.5));
  const halo = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.02, 6, 18, Math.PI), S.carbon);
  halo.rotation.y = Math.PI / 2; halo.position.set(0, 0.62, 0.35); halo.scale.set(1, 0.85, 1.25);
  parts.add(halo);
  parts.add(strut([0, 0.62, 1.0], [0, 0.85, 0.7], 0.022, S.carbon));
  parts.add(strut([0.17, 0.62, 0.25], [0.01, 0.86, 0.38], 0.014, S.carbon));
  parts.add(strut([-0.17, 0.62, 0.25], [-0.01, 0.86, 0.38], 0.014, S.carbon));
  const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.135, 16, 12), accent);
  helmet.position.set(0, 0.77, 0.12); parts.add(helmet);
  const vis = new THREE.Mesh(new THREE.SphereGeometry(0.115, 12, 8), S.visor);
  vis.position.set(0, 0.78, 0.2); vis.scale.set(1, 0.42, 0.7); parts.add(vis);
  for (const sx of [-1, 1]) {
    parts.add(strut([sx * 0.3, 0.6, 0.95], [sx * 0.46, 0.7, 0.92], 0.01, S.carbon));
    parts.add(box(0.14, 0.07, 0.025, S.carbon, sx * 0.5, 0.71, 0.92));
  }

  // race number on both sides of the airbox
  const tex = numberTexture(number, '#ffffff', '#' + new THREE.Color(accentHex).getHexString());
  const plateMat = new THREE.MeshBasicMaterial({ map: tex });
  for (const sx of [-1, 1]) {
    const p = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.3), plateMat);
    p.position.set(sx * 0.152, 0.76, -0.55);
    p.rotation.y = sx * Math.PI / 2;
    parts.add(p);
  }

  // wheels with suspension
  const wheels = {};
  const defs = [
    ['fl', -1, 1.75, 0.33, 0.33, 0.3], ['fr', 1, 1.75, 0.33, 0.33, 0.3],
    ['rl', -1, -1.55, 0.36, 0.36, 0.4], ['rr', 1, -1.55, 0.36, 0.36, 0.4],
  ];
  for (const [key, sx, z, y, r, w] of defs) {
    const x = sx * (key[0] === 'f' ? 0.83 : 0.82);
    const steer = new THREE.Group();
    steer.position.set(x, y, z);
    const spin = new THREE.Group();
    const tyre = new THREE.Mesh(new THREE.CylinderGeometry(r, r, w, 28), S.tire);
    tyre.rotation.z = Math.PI / 2;
    const rim = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.62, r * 0.62, w + 0.012, 18), S.rim);
    rim.rotation.z = Math.PI / 2;
    const ring = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.78, r * 0.78, w + 0.004, 24), accent);
    ring.rotation.z = Math.PI / 2;
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.2, r * 0.2, w + 0.03, 10), S.metal);
    hub.rotation.z = Math.PI / 2;
    spin.add(tyre, ring, rim, hub);
    // a marker so spin is visible
    const mark = box(w + 0.02, 0.03, r * 0.5, S.stripe, 0, r * 0.45, 0);
    spin.add(mark);
    steer.add(spin);
    parts.add(steer);
    wheels[key] = { steer, spin, r };
    // wishbones
    const inner = x - sx * 0.52;
    parts.add(strut([inner, 0.26, z + 0.22], [x - sx * 0.14, y, z], 0.012, S.carbon));
    parts.add(strut([inner, 0.3, z - 0.22], [x - sx * 0.14, y + 0.03, z], 0.012, S.carbon));
  }

  g.userData.wheels = wheels;
  g.userData.parts = parts;
  { const bl = shared.light.clone(); g.traverse((o) => { if (o.material === shared.light) o.material = bl; }); g.userData.brake = bl; }
  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; } });
  return g;
}
