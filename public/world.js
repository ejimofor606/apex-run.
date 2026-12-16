// The circuit and its surroundings: asphalt, kerbs, walls, grass, trees, grandstand, gantry, sky.
import * as THREE from 'three';
import { RAMPS, RAMP_HS, RAMP_HW, ITEMBOXES, gridSlot, worldPos, TRACK, CFG, trackAt } from './shared.js';

function noiseTexture(size, base, vary, repeatX, repeatY, dots = 0) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.fillStyle = base; g.fillRect(0, 0, size, size);
  const img = g.getImageData(0, 0, size, size);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (Math.random() - 0.5) * vary;
    img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
  for (let i = 0; i < dots; i++) {
    g.fillStyle = `rgba(${Math.random() < 0.5 ? '255,255,255' : '0,0,0'},${Math.random() * 0.08})`;
    g.beginPath(); g.arc(Math.random() * size, Math.random() * size, Math.random() * 5 + 1, 0, 7); g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeatX, repeatY);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

// strip between two offsets along the whole track. returns BufferGeometry
function ribbon(d0, d1, y, { vScale = 1 / 14, colors = null, segLen = 0, y1 = null } = {}) {
  const N = TRACK.N;
  const pos = [], uv = [], col = [], idx = [];
  const t = { x: 0, z: 0, nx: 0, nz: 0 };
  let vtx = 0;
  if (!segLen) {
    for (let i = 0; i <= N; i++) {
      const s = i * TRACK.step;
      const q = trackAt(s, t);
      pos.push(q.x + q.nx * d0, y, q.z + q.nz * d0, q.x + q.nx * d1, y1 ?? y, q.z + q.nz * d1);
      uv.push(0, s * vScale, 1, s * vScale);
      if (i < N) idx.push(i * 2, i * 2 + 2, i * 2 + 1, i * 2 + 1, i * 2 + 2, i * 2 + 3);
    }
  } else {
    // flat-coloured quads in alternating segments (kerbs, barriers)
    const per = Math.max(1, Math.round(segLen / TRACK.step));
    for (let i = 0; i < N; i++) {
      const c = colors[Math.floor(i / per) % colors.length];
      const a = trackAt(i * TRACK.step, t), ax = a.x, az = a.z, anx = a.nx, anz = a.nz;
      const b = trackAt((i + 1) * TRACK.step, t);
      pos.push(ax + anx * d0, y, az + anz * d0, ax + anx * d1, y1 ?? y, az + anz * d1,
        b.x + b.nx * d0, y, b.z + b.nz * d0, b.x + b.nx * d1, y1 ?? y, b.z + b.nz * d1);
      for (let k = 0; k < 4; k++) col.push(c.r, c.g, c.b);
      idx.push(vtx, vtx + 2, vtx + 1, vtx + 1, vtx + 2, vtx + 3);
      vtx += 4;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  if (uv.length) g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  if (col.length) g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// time of day presets: 0 is the classic afternoon, 1 to 5 are the championship events
export const SKIES = [
  { sky: ['#5E96D6', '#A9CBEA', '#F3E1BE', '#F6E7C8'], fog: 0xf0dfbf, hemi: 1.15, hemiC: 0xcfe3ff, sun: 2.6, sunC: 0xfff0d0 },
  { sky: ['#7fa6e0', '#cfe0f0', '#f7ead0', '#f9eed8'], fog: 0xf2e6cf, hemi: 1.1, hemiC: 0xd8e6ff, sun: 2.2, sunC: 0xffe9cc },
  { sky: ['#4f8fd8', '#a9cbea', '#e6eef3', '#eef2f4'], fog: 0xe8eef2, hemi: 1.3, hemiC: 0xdbe9ff, sun: 3.0, sunC: 0xfff6e8 },
  { sky: ['#4a6fb0', '#e8a070', '#f6d49a', '#f8dca8'], fog: 0xf0cfa0, hemi: 1.0, hemiC: 0xffd9b0, sun: 2.4, sunC: 0xffc890 },
  { sky: ['#2b3a6b', '#8a5a7a', '#e59a6a', '#eaa878'], fog: 0x9a7a8a, hemi: 0.8, hemiC: 0xb8a0c8, sun: 1.4, sunC: 0xff9a70 },
  { sky: ['#070d24', '#142048', '#2a3566', '#34406e'], fog: 0x1a2342, hemi: 0.6, hemiC: 0x6f85c8, sun: 0.8, sunC: 0x9fb4ff },
];
function skyTexture(stops = SKIES[0].sky) {
  const c = document.createElement('canvas'); c.width = 16; c.height = 512;
  const g = c.getContext('2d');
  const gr = g.createLinearGradient(0, 0, 0, 512);
  gr.addColorStop(0, stops[0]); gr.addColorStop(0.55, stops[1]); gr.addColorStop(0.82, stops[2]); gr.addColorStop(1, stops[3]);
  g.fillStyle = gr; g.fillRect(0, 0, 16, 512);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function checkerTexture(cols, rows) {
  const c = document.createElement('canvas'); c.width = cols * 32; c.height = rows * 32;
  const g = c.getContext('2d');
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    g.fillStyle = (x + y) % 2 ? '#101418' : '#f4f1ea';
    g.fillRect(x * 32, y * 32, 32, 32);
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

function bannerTexture() {
  const c = document.createElement('canvas'); c.width = 1024; c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#0B1620'; g.fillRect(0, 0, 1024, 128);
  g.fillStyle = '#FF6347'; g.fillRect(0, 0, 1024, 10); g.fillRect(0, 118, 1024, 10);
  g.fillStyle = '#FBF1DC'; g.font = 'italic 800 84px "Barlow Condensed", Impact, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('F1 APEX RUN', 512, 68);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

function crowdTexture() {
  const c = document.createElement('canvas'); c.width = 256; c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = '#3b4650'; g.fillRect(0, 0, 256, 64);
  const cols = ['#e8e1d0', '#ff6347', '#4c8dff', '#ffc93c', '#2ec4b6', '#f2f2f2', '#c9d1d8'];
  for (let i = 0; i < 900; i++) {
    g.fillStyle = cols[Math.floor(Math.random() * cols.length)];
    g.fillRect(Math.random() * 256, Math.random() * 64, 2.5, 3);
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

export function buildWorld(scene) {
  const hex = (h) => { const c = new THREE.Color(h); return c; };

  // sky and light
  scene.background = skyTexture();
  scene.fog = new THREE.Fog(0xf0dfbf, 260, 1300);
  const hemi = new THREE.HemisphereLight(0xcfe3ff, 0x8a8a5a, 1.15);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff0d0, 2.6);
  sun.position.set(-120, 180, 90);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  const sc = sun.shadow.camera; sc.left = -40; sc.right = 40; sc.top = 40; sc.bottom = -40; sc.near = 1; sc.far = 500;
  sun.shadow.bias = -0.0006;
  scene.add(sun); scene.add(sun.target);

  // grass
  const grassTex = noiseTexture(256, '#6f8f3e', 26, 420, 420, 60);
  const grass = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), new THREE.MeshStandardMaterial({ map: grassTex, roughness: 1 }));
  grass.rotation.x = -Math.PI / 2; grass.position.set(150, -0.06, 150);
  grass.receiveShadow = true;
  scene.add(grass);

  // asphalt
  const asphaltTex = noiseTexture(512, '#33383d', 30, 1, 1, 220);
  const asphalt = new THREE.Mesh(
    ribbon(-CFG.halfWidth, CFG.halfWidth, 0.0, { vScale: 1 / 16 }),
    new THREE.MeshStandardMaterial({ map: asphaltTex, roughness: 0.92, side: THREE.DoubleSide }));
  asphalt.receiveShadow = true;
  scene.add(asphalt);

  // racing line rubber
  const rubber = new THREE.Mesh(ribbon(-2.2, 2.2, 0.012, { vScale: 1 / 16 }),
    new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.1, depthWrite: false, side: THREE.DoubleSide }));
  scene.add(rubber);

  // edge lines
  const white = new THREE.MeshBasicMaterial({ color: 0xf1ece0, side: THREE.DoubleSide });
  for (const sg of [-1, 1]) {
    const a = sg < 0 ? -CFG.halfWidth + 0.15 : CFG.halfWidth - 0.45;
    scene.add(new THREE.Mesh(ribbon(a, a + 0.3, 0.015), white));
  }

  // kerbs
  const kerbCols = [hex('#d9261c'), hex('#f1ece0')];
  const kerbMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide });
  for (const sg of [-1, 1]) {
    const a = sg < 0 ? -CFG.halfWidth - CFG.kerb : CFG.halfWidth, b = sg < 0 ? -CFG.halfWidth : CFG.halfWidth + CFG.kerb;
    const k = new THREE.Mesh(ribbon(a, b, 0.03, { segLen: 3, colors: kerbCols }), kerbMat);
    k.receiveShadow = true;
    scene.add(k);
  }
  // run-off gravel
  const gravelMat = new THREE.MeshStandardMaterial({ color: 0xb9ab86, roughness: 1, side: THREE.DoubleSide });
  for (const sg of [-1, 1]) {
    const a = sg < 0 ? -CFG.wall : CFG.halfWidth + CFG.kerb, b = sg < 0 ? -CFG.halfWidth - CFG.kerb : CFG.wall;
    scene.add(new THREE.Mesh(ribbon(a, b, 0.005), gravelMat));
  }
  // tyre walls and advertising barrier
  const wallCols = [hex('#0f2a44'), hex('#f1ece0'), hex('#0f2a44'), hex('#ff6347')];
  const wallMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide });
  for (const sg of [-1, 1]) {
    const w = new THREE.Mesh(ribbon(sg * (CFG.wall + 0.3), sg * (CFG.wall + 0.3), 0, { segLen: 8, colors: wallCols, y1: 1.15 }), wallMat);
    // ribbon with identical d0,d1 and different y: vertical wall
    w.castShadow = false;
    scene.add(w);
    // top rail
    scene.add(new THREE.Mesh(ribbon(sg * (CFG.wall + 0.3), sg * (CFG.wall + 0.9), 1.15), new THREE.MeshStandardMaterial({ color: 0x20262c, side: THREE.DoubleSide })));
  }

  // start / finish line and grid boxes
  const finish = new THREE.Mesh(new THREE.PlaneGeometry(CFG.halfWidth * 2, 2.4),
    new THREE.MeshBasicMaterial({ map: checkerTexture(22, 2), side: THREE.DoubleSide }));
  const t0 = trackAt(0);
  finish.rotation.x = -Math.PI / 2;
  finish.rotation.z = Math.atan2(t0.tx, t0.tz) + Math.PI / 2;
  finish.rotation.order = 'YXZ';
  finish.position.set(t0.x, 0.02, t0.z);
  // place using a group so rotation is simple
  const fg = new THREE.Group();
  fg.position.set(t0.x, 0.025, t0.z);
  fg.rotation.y = t0.phi;
  const fm = new THREE.Mesh(new THREE.PlaneGeometry(CFG.halfWidth * 2, 2.4), new THREE.MeshBasicMaterial({ map: checkerTexture(22, 2), side: THREE.DoubleSide }));
  fm.rotation.x = -Math.PI / 2;
  fg.add(fm);
  scene.add(fg);
  for (let i = 0; i < 8; i++) {
    const { s, d } = gridSlot(i);
    const q = trackAt(s);
    const box = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 0.18), new THREE.MeshBasicMaterial({ color: 0xf1ece0 }));
    box.rotation.x = -Math.PI / 2; box.rotation.z = -q.phi;
    box.position.set(q.x + q.nx * d, 0.02, q.z + q.nz * d);
    scene.add(box);
  }

  // gantry over the line
  const gantry = new THREE.Group();
  gantry.position.set(t0.x + t0.tx * 3, 0, t0.z + t0.tz * 3);
  gantry.rotation.y = t0.phi;
  const pillarMat = new THREE.MeshStandardMaterial({ color: 0x232b33, roughness: 0.6, metalness: 0.4 });
  for (const sx of [-1, 1]) {
    const p = new THREE.Mesh(new THREE.BoxGeometry(0.8, 8.5, 0.8), pillarMat);
    p.position.set(sx * (CFG.halfWidth + 3.2), 4.25, 0);
    gantry.add(p);
  }
  const beam = new THREE.Mesh(new THREE.BoxGeometry(CFG.halfWidth * 2 + 7, 2.2, 1.0), pillarMat);
  beam.position.set(0, 8.2, 0); gantry.add(beam);
  const banner = new THREE.Mesh(new THREE.PlaneGeometry(CFG.halfWidth * 2 + 6, 1.9), new THREE.MeshBasicMaterial({ map: bannerTexture() }));
  banner.position.set(0, 8.2, -0.52); banner.rotation.y = Math.PI;
  gantry.add(banner);
  const banner2 = banner.clone(); banner2.position.z = 0.52; banner2.rotation.y = 0; gantry.add(banner2);
  scene.add(gantry);

  // grandstand on the outer side of the main straight, facing the track
  const crowd = crowdTexture(); crowd.repeat.set(8, 1);
  const standMat = new THREE.MeshStandardMaterial({ map: crowd, roughness: 0.9 });
  const concrete = new THREE.MeshStandardMaterial({ color: 0xb9bcc0, roughness: 0.9 });
  const makeStand = (sCenter, sign, len) => {
    const q = trackAt(sCenter);
    const g = new THREE.Group();
    g.position.set(q.x + q.nx * sign * 26, 0, q.z + q.nz * sign * 26);
    g.rotation.y = q.phi + (sign > 0 ? 0 : Math.PI);
    // local x points away from the track on the right side after the rotation fix below
    for (let r = 0; r < 7; r++) {
      const step = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.0 + r * 1.0, len), r % 2 ? standMat : concrete);
      step.position.set(-r * 2.0 * (sign > 0 ? 1 : 1), (1.0 + r * 1.0) / 2, 0);
      step.position.x = r * 2.0;
      g.add(step);
    }
    const roof = new THREE.Mesh(new THREE.BoxGeometry(16, 0.4, len + 2), new THREE.MeshStandardMaterial({ color: 0x0b1620, roughness: 0.6 }));
    roof.position.set(7, 11, 0);
    g.add(roof);
    for (const sz of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.4, 11, 0.4), pillarMat);
      post.position.set(1.5, 5.5, sz * (len / 2));
      g.add(post);
    }
    scene.add(g);
    return g;
  };
  const standGroup = makeStand(60, 1, 120);
  // our right vector is (-tz, tx); local +x after rotation.y = phi is (cos phi, -sin phi) = -right, so flip x
  standGroup.scale.x = -1;
  standGroup.children.forEach((c) => { if (c.material) c.material.side = THREE.DoubleSide; });

  // scenery: trees and palms away from the road
  const samples = [];
  for (let i = 0; i < TRACK.N; i += 3) samples.push([TRACK.px[i], TRACK.pz[i]]);
  const minDist = (x, z) => { let m = 1e9; for (const p of samples) { const d = (p[0] - x) ** 2 + (p[1] - z) ** 2; if (d < m) m = d; } return Math.sqrt(m); };
  const rng = mulberry(7);
  const trunkGeo = new THREE.CylinderGeometry(0.25, 0.4, 3.2, 6); trunkGeo.translate(0, 1.6, 0);
  const crownGeo = new THREE.IcosahedronGeometry(2.4, 0); crownGeo.translate(0, 5.2, 0);
  const treeCount = 760;
  const trunks = new THREE.InstancedMesh(trunkGeo, new THREE.MeshStandardMaterial({ color: 0x5b4330, roughness: 1 }), treeCount);
  const crowns = new THREE.InstancedMesh(crownGeo, new THREE.MeshStandardMaterial({ color: 0x3f7a3a, roughness: 0.9, flatShading: true }), treeCount);
  const frondGeo = new THREE.ConeGeometry(0.7, 5.2, 4); frondGeo.rotateX(Math.PI / 2); frondGeo.translate(0, 0, 2.6);
  const palmCount = 220;
  const palmTrunks = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.22, 0.34, 8, 6).translate(0, 4, 0), new THREE.MeshStandardMaterial({ color: 0x8a6a45, roughness: 1 }), palmCount);
  const fronds = new THREE.InstancedMesh(frondGeo, new THREE.MeshStandardMaterial({ color: 0x4d8f3b, roughness: 0.9, flatShading: true, side: THREE.DoubleSide }), palmCount * 6);
  const m4 = new THREE.Matrix4(), q4 = new THREE.Quaternion(), e4 = new THREE.Euler(), v3 = new THREE.Vector3(), s3 = new THREE.Vector3();
  let ti = 0, pi = 0, tries = 0;
  while ((ti < treeCount || pi < palmCount) && tries++ < 60000) {
    const x = -700 + rng() * 1800, z = -600 + rng() * 1500;
    const d = minDist(x, z);
    if (d < (CFG.wall + 14)) continue;
    // keep stand area clear
    if (Math.hypot(x - 60, z - 26) < 40) continue;
    if (rng() < 0.38 && pi < palmCount) {
      const sc = 0.8 + rng() * 0.6;
      m4.compose(v3.set(x, 0, z), q4.setFromEuler(e4.set(0, rng() * 6, (rng() - 0.5) * 0.12)), s3.set(sc, sc, sc));
      palmTrunks.setMatrixAt(pi, m4);
      for (let f = 0; f < 6; f++) {
        const a = (f / 6) * Math.PI * 2 + rng() * 0.4;
        m4.compose(v3.set(x, 8 * sc, z), q4.setFromEuler(e4.set(0.55, a, 0, 'YXZ')), s3.set(sc, sc, sc));
        fronds.setMatrixAt(pi * 6 + f, m4);
      }
      pi++;
    } else if (ti < treeCount) {
      const sc = 0.8 + rng() * 1.2;
      m4.compose(v3.set(x, 0, z), q4.setFromEuler(e4.set(0, rng() * 6, 0)), s3.set(sc, sc * (0.9 + rng() * 0.4), sc));
      trunks.setMatrixAt(ti, m4); crowns.setMatrixAt(ti, m4);
      ti++;
    }
  }
  trunks.count = ti; crowns.count = ti; palmTrunks.count = pi; fronds.count = pi * 6;
  [trunks, crowns, palmTrunks, fronds].forEach((m) => { m.instanceMatrix.needsUpdate = true; scene.add(m); });

  // far hills, low poly pyramids
  const hillMat = new THREE.MeshStandardMaterial({ color: 0x8a79c4, roughness: 1, flatShading: true });
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2 + rng();
    const r = 1000 + rng() * 300;
    const h = 90 + rng() * 160;
    const hill = new THREE.Mesh(new THREE.ConeGeometry(110 + rng() * 120, h, 4), hillMat);
    hill.position.set(150 + Math.cos(a) * r, h / 2 - 4, 150 + Math.sin(a) * r);
    hill.rotation.y = rng() * 3;
    scene.add(hill);
  }

  const setSky = (i) => {
    const p = SKIES[i] || SKIES[0];
    if (scene.background && scene.background.dispose) scene.background.dispose();
    scene.background = skyTexture(p.sky);
    scene.fog.color.setHex(p.fog);
    hemi.intensity = p.hemi; hemi.color.setHex(p.hemiC);
    sun.intensity = p.sun; sun.color.setHex(p.sunC);
  };
  // jump ramps and item boxes on the straights
  const ramps = RAMPS.map((r) => {
    const w = worldPos(r.s, r.d);
    const g = makeRampMesh();
    g.position.set(w.x, 0, w.z); g.rotation.y = w.phi;
    scene.add(g);
    return g;
  });
  const boxes = ITEMBOXES.map((b) => {
    const w = worldPos(b.s, b.d);
    const mesh = makeBoxMesh(false);
    mesh.position.set(w.x, 1.3, w.z);
    scene.add(mesh);
    return { id: b.id, mesh, baseY: 1.3 };
  });
  return { sun, setSky, ramps, boxes };
}

// a wedge ramp: low at the back, a lip at the front. Faces +z, centred on the track position.
function makeRampMesh() {
  const w = RAMP_HW, l = RAMP_HS, H = 1.1;
  const v = (x, y, z) => [x, y, z];
  const A = v(-w, 0, -l), B = v(w, 0, -l), C = v(-w, H, l), D = v(w, H, l), E = v(-w, 0, l), F = v(w, 0, l);
  const tri = (p, q, r) => [...p, ...q, ...r];
  const pos = new Float32Array([
    ...tri(A, D, B), ...tri(A, C, D),          // slope
    ...tri(C, F, D), ...tri(C, E, F),          // front face
    ...tri(A, E, C), ...tri(B, D, F),          // sides
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  const g = new THREE.Group();
  const body = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0xff9b2f, roughness: 0.7, flatShading: true, side: THREE.DoubleSide }));
  g.add(body);
  // white chevrons along the slope
  for (let i = 0; i < 3; i++) {
    const z = -l + 2 + i * 3, y = (H * (z + l)) / (2 * l) + 0.04;
    const c = new THREE.Mesh(new THREE.PlaneGeometry(RAMP_HW * 1.2, 0.5), new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, toneMapped: false }));
    c.rotation.x = -Math.PI / 2 + Math.atan2(H, 2 * l); c.position.set(0, y, z);
    g.add(c);
  }
  return g;
}

function boxTexture(fake) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  const gr = g.createLinearGradient(0, 0, 128, 128);
  if (fake) { gr.addColorStop(0, '#ff8a3a'); gr.addColorStop(1, '#e0402a'); } else { gr.addColorStop(0, '#ffe36a'); gr.addColorStop(1, '#ffb52e'); }
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  g.lineWidth = 8; g.strokeStyle = 'rgba(255,255,255,0.85)'; g.strokeRect(4, 4, 120, 120);
  g.fillStyle = '#fff'; g.font = 'bold 84px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('?', 64, 70);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
export function makeBoxMesh(fake) {
  return new THREE.Mesh(new THREE.BoxGeometry(1.9, 1.9, 1.9), new THREE.MeshBasicMaterial({ map: boxTexture(fake), toneMapped: false }));
}

// the death bat
export function makeBatMesh() {
  const g = new THREE.Group();
  const dark = new THREE.MeshStandardMaterial({ color: 0x2a1740, roughness: 0.6, flatShading: true });
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.8, 8, 6), dark); body.scale.set(1, 0.9, 1.5); g.add(body);
  const eyeM = new THREE.MeshBasicMaterial({ color: 0xff2a2a, toneMapped: false });
  for (const x of [-0.3, 0.3]) { const e = new THREE.Mesh(new THREE.SphereGeometry(0.16, 6, 4), eyeM); e.position.set(x, 0.2, 1.05); g.add(e); }
  const wingGeo = new THREE.BufferGeometry();
  wingGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0.8, 3.4, 0.4, 0.2, 0, 0, -0.9, 3.4, 0.4, 0.2, 2.2, 0.2, -1.2]), 3));
  wingGeo.setIndex([0, 1, 2, 2, 1, 3, 1, 4, 3]);
  wingGeo.computeVertexNormals();
  const wl = new THREE.Mesh(wingGeo, new THREE.MeshStandardMaterial({ color: 0x4b2a78, side: THREE.DoubleSide, flatShading: true }));
  const wr = wl.clone(); wr.scale.x = -1;
  g.add(wl, wr); g.userData.wings = [wl, wr];
  const glow = new THREE.PointLight(0xff3030, 2.2, 14); glow.position.y = 0.6; g.add(glow);
  return g;
}
// a quick orange blast
export function makeBoomMesh() {
  return new THREE.Mesh(new THREE.SphereGeometry(1, 14, 10), new THREE.MeshBasicMaterial({ color: 0xffa030, transparent: true, opacity: 0.9, toneMapped: false, depthWrite: false }));
}

function mulberry(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
