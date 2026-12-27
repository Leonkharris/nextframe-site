// rooms: procedural furniture for every room in layout.ROOMS, plus each room's pin anchor and photo cameras.
// Furniture is parented into ctx.house.floors[floor] (house-local, y = 0 at the finished floor) and merged
// into one mesh per material per storey. Lights: 3 real point lights in total, everything else emissive.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { textures, interiorEnv, projectUV } from './surfaces.js';

const PI = Math.PI;

// Debug record of every whole furniture piece (kind, pose, local bounding box). Read by __crest.exportForBlender();
// it only observes the geometry the Batch already builds, nothing drawn changes.
export const FURNITURE = [];
const _inv = new THREE.Matrix4(), _v = new THREE.Vector3();

// ---------- shared geometry + materials ----------
const GEO = {
  box: new THREE.BoxGeometry(1, 1, 1),
  cyl: new THREE.CylinderGeometry(0.5, 0.5, 1, 24),
  cylLo: new THREE.CylinderGeometry(0.5, 0.5, 1, 10),
  cone: new THREE.CylinderGeometry(0.42, 0.5, 1, 20),   // tapered pot / shade
  sph: new THREE.SphereGeometry(0.5, 14, 10),
  sphLo: new THREE.SphereGeometry(0.5, 8, 6),
  torus: new THREE.TorusGeometry(0.5, 0.035, 6, 32).rotateX(PI / 2),
};
const std = (color, rough = 0.8, metal = 0, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, ...extra });
const glow = (color, k) => new THREE.MeshStandardMaterial({ color: 0x111111, emissive: color, emissiveIntensity: k, roughness: 1 });
const MAT = {
  linen: std(0xe9e3d6, 0.95),
  sand: std(0xcdbfa6, 0.95),
  taupe: std(0x8b8070, 0.95),
  charcoal: std(0x2b2b30, 0.9),
  oak: std(0xb48a60, 0.6),
  walnut: std(0x4a3327, 0.55),
  stone: std(0xeee9e1, 0.25),
  darkstone: std(0x3a3836, 0.35),
  travertine: std(0xa99d8c, 0.5),
  black: std(0x151518, 0.4, 0.6),
  brass: std(0xb8924f, 0.3, 1),
  rugLight: std(0xc4b69e, 1),
  rugDark: std(0x4e4943, 1),
  leaf: std(0x3e5d37, 0.85),
  leaf2: std(0x5d7b3f, 0.85),
  terracotta: std(0x9a5a3e, 0.9),
  art1: std(0x7e4a35, 0.9, 0, { emissive: 0x7e4a35, emissiveIntensity: 0.12 }),
  art2: std(0x3d5269, 0.9, 0, { emissive: 0x3d5269, emissiveIntensity: 0.12 }),
  art3: std(0xd8c7a6, 0.9, 0, { emissive: 0xd8c7a6, emissiveIntensity: 0.1 }),
  glass: std(0xcfe3e8, 0.05, 0, { transparent: true, opacity: 0.18, depthWrite: false }),
  water: std(0x7fc4cf, 0.1, 0, { emissive: 0x2a6f7a, emissiveIntensity: 0.35 }),
  glow: glow(0xffd6a0, 2.6),          // bulbs, crystals, light strips
  shade: glow(0xffc98c, 1.1),         // lamp shades: softer
  outdoor: std(0x6f6a63, 0.85),       // weathered teak / outdoor fabric
  blob: new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55, depthWrite: false }),   // contact shadow (alpha per vertex)
};
// Real surfaces: each material gets a grain / weave / stone map (also used as its bump) and the interior reflection map.
const SURFACE = {   // material: [texture, bump, reflection strength, roughness]
  linen: ['linen', 1.2, 0.25], sand: ['boucle', 1.4, 0.25], taupe: ['boucle', 1.4, 0.25], charcoal: ['linen', 1.0, 0.25], outdoor: ['linen', 1.0, 0.2],
  oak: ['oak', 0.5, 0.45, 0.5], walnut: ['walnut', 0.5, 0.5, 0.42],
  stone: ['marble', 0, 0.9, 0.16], darkstone: ['dark', 0, 0.8, 0.22], travertine: ['travertine', 0.4, 0.5, 0.42],
  rugLight: ['rugA', 2.2, 0.12], rugDark: ['rugB', 2.2, 0.12],
  black: [null, 0, 0.7], brass: [null, 0, 1.0], glass: [null, 0, 0.9], water: [null, 0, 0.8], terracotta: ['plaster', 0.6, 0.2],
};
function dressMaterials(renderer) {
  const T = textures(), env = interiorEnv(renderer);
  for (const [name, [tex, bump, refl, rough]] of Object.entries(SURFACE)) {
    const m = MAT[name]; if (m.envMap) return;
    if (tex) { m.map = T[tex]; if (bump) { m.bumpMap = T[tex]; m.bumpScale = bump; } }
    m.envMap = env; m.envMapIntensity = refl; if (rough !== undefined) m.roughness = rough;
    m.needsUpdate = true;
  }
}
const SOFT = new Set(['linen', 'sand', 'taupe', 'charcoal', 'outdoor']);          // upholstery: rounded edges
const NO_SHADOW = new Set(['glass', 'glow', 'shade', 'water', 'rugLight', 'rugDark']);
const ONE = new THREE.Vector3(1, 1, 1);

// ---------- batch builder: collects transformed copies of shared geometry, merges per material ----------
class Batch {
  constructor() { this.pieces = []; this.pstack = []; this.lists = new Map(); this.listsR = new Map(); this.splits = null; this.stack = [new THREE.Matrix4()]; this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._e = new THREE.Euler(); }
  top() { return this.stack[this.stack.length - 1]; }
  // wrap one whole piece: bbox of every prim made inside, in the frame the piece starts in (so w/d are unrotated)
  piece(kind, fn) {
    const E = this.top().clone(), p = { kind, E, inv: E.clone().invert(), min: new THREE.Vector3(1e9, 1e9, 1e9), max: new THREE.Vector3(-1e9, -1e9, -1e9) };
    this.pieces.push(p); this.pstack.push(p); fn(); this.pstack.pop();
  }
  at(x, z, ry, fn, y = 0) { this.stack.push(this.top().clone().multiply(new THREE.Matrix4().makeRotationY(ry).setPosition(x, y, z))); fn(); this.stack.pop(); }
  // prims whose centre falls inside one of `splits` ({id, rect}: the rooms interior.js swaps for the Blender furniture) go to that room's own meshes
  prim(mat, key, sx, sy, sz, x, y, z, ry = 0, rx = 0, rz = 0) {
    if (!this.splits) return this._prim(mat, key, sx, sy, sz, x, y, z, ry, rx, rz);
    const saved = this.lists; _v.set(x, y, z).applyMatrix4(this.top());
    const sp = this.splits.find(({ rect: r }) => _v.x >= r.x0 && _v.x <= r.x1 && _v.z >= r.z0 && _v.z <= r.z1);
    if (sp) { if (!this.listsR.has(sp.id)) this.listsR.set(sp.id, new Map()); this.lists = this.listsR.get(sp.id); }
    try { this._prim(mat, key, sx, sy, sz, x, y, z, ry, rx, rz); } finally { this.lists = saved; }
  }
  _prim(mat, key, sx, sy, sz, x, y, z, ry = 0, rx = 0, rz = 0) {
    this._q.setFromEuler(this._e.set(rx, ry, rz));
    const thin = Math.min(sx, sy, sz), soft = key === 'box' && SOFT.has(mat) && thin >= 0.1;
    let g;
    if (soft) g = projectUV(new RoundedBoxGeometry(sx, sy, sz, 2, Math.min(0.06, thin * 0.3)));   // built at true size so the radius stays round
    else { g = GEO[key].clone(); if (key === 'box') projectUV(g, sx, sy, sz); }
    this._m.compose(new THREE.Vector3(x, y, z), this._q, soft ? ONE : new THREE.Vector3(sx, sy, sz));
    const M = this.top().clone().multiply(this._m);
    g.applyMatrix4(M);
    const pc = this.pstack[this.pstack.length - 1];
    if (pc) {
      if (!pc.mat && mat !== 'blob') pc.mat = mat;   // first material = the piece's main colour (rug / upholstery tone)
      const pos = g.attributes.position;
      for (let i = 0; i < pos.count; i++) { _v.fromBufferAttribute(pos, i).applyMatrix4(pc.inv); pc.min.min(_v); pc.max.max(_v); }
    }
    if (!this.lists.has(mat)) this.lists.set(mat, []);
    this.lists.get(mat).push(g);
    // anything that stands on the floor with a real footprint gets a soft contact shadow under it
    if (!NO_SHADOW.has(mat) && sy > 0.05 && sx * sz >= 0.09 && M.elements[13] - sy / 2 < 0.12) this.blob(sx, sz, x, z, ry);
  }
  // soft contact shadow on the floor, w x d footprint, local origin of the current frame
  // full strength under the piece, fading out over 0.3 m beyond its edge
  blob(w, d, x = 0, z = 0, ry = 0) {
    const m = 0.3, ring = (h) => [-(h + m), -(h + m * 0.35), -Math.max(0.02, h - 0.04), Math.max(0.02, h - 0.04), h + m * 0.35, h + m];
    const xs = ring(w / 2), zs = ring(d / 2), al = [0, 0.3, 1, 1, 0.3, 0];
    const g = new THREE.PlaneGeometry(1, 1, 5, 5), p = g.attributes.position, nr = g.attributes.normal, c = new Float32Array(36 * 4);
    for (let i = 0; i < 36; i++) { const ix = i % 6, iz = Math.floor(i / 6); p.setXYZ(i, xs[ix], 0, zs[iz]); nr.setXYZ(i, 0, 1, 0); c[i * 4 + 3] = al[ix] * al[iz]; }
    g.setAttribute('color', new THREE.BufferAttribute(c, 4));
    this._m.compose(new THREE.Vector3(x, 0.021 - this.top().elements[13], z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, ry, 0)), ONE);
    g.applyMatrix4(this.top().clone().multiply(this._m));
    if (!this.lists.has('blob')) this.lists.set('blob', []);
    this.lists.get('blob').push(g);
  }
  box(mat, w, h, d, x, y0, z, ry = 0) { this.prim(mat, 'box', w, h, d, x, y0 + h / 2, z, ry); }
  cyl(mat, r, h, x, y0, z, key = 'cyl') { this.prim(mat, key, r * 2, h, r * 2, x, y0 + h / 2, z); }
  build(parent, name) {
    const g = new THREE.Group(); g.name = name; const extra = [];
    for (const [id, lists] of this.listsR) { const gr = new THREE.Group(); gr.name = `${name}-${id}`; extra.push([lists, gr, gr.name]); }
    for (const [lists, grp, nm] of [[this.lists, g, name], ...extra]) for (const [mat, list] of lists) {
      const flat = list.map((x) => (x.index ? x.toNonIndexed() : x));   // rounded boxes are non-indexed: merge needs one kind
      const merged = mergeGeometries(flat, false); list.forEach((x) => x.dispose()); flat.forEach((x) => x.dispose());
      const mesh = new THREE.Mesh(merged, MAT[mat]); mesh.name = `${nm}:${mat}`;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      if (mat === 'glass') mesh.renderOrder = 2; else if (mat === 'blob') mesh.renderOrder = 1;
      grp.add(mesh);
    }
    parent.add(g); extra.forEach(([, gr]) => { if (gr.children.length) parent.add(gr); });
    for (const p of this.pieces) {
      if (p.min.x > p.max.x) continue;
      const c = _v.set((p.min.x + p.max.x) / 2, p.min.y, (p.min.z + p.max.z) / 2).applyMatrix4(p.E);
      const e = new THREE.Euler().setFromRotationMatrix(p.E, 'YXZ');
      const r = (n) => Math.round(n * 1000) / 1000;
      FURNITURE.push({ floor: name.replace('rooms-', ''), kind: p.kind, mat: p.mat, x: r(c.x), y: r(c.y), z: r(c.z), ry: r(e.y), w: r(p.max.x - p.min.x), h: r(p.max.y - p.min.y), d: r(p.max.z - p.min.z) });
    }
    return g;
  }
}

// ---------- furniture (local origin = centre of footprint on the floor, "front" faces +z) ----------
function bed(b, w, l) {
  b.box('black', w - 0.3, 0.1, l - 0.3, 0, 0, 0);                      // recessed shadow plinth
  b.box('walnut', w + 0.08, 0.26, l, 0, 0.1, 0);                       // frame
  b.box('linen', w, 0.24, l - 0.1, 0, 0.34, 0.03);                     // mattress
  b.box('sand', w + 0.06, 0.07, l * 0.62, 0, 0.56, l * 0.19);          // duvet
  b.box('taupe', w + 0.1, 0.05, 0.5, 0, 0.62, l * 0.3);                // folded throw
  const n = w > 1.9 ? 3 : 2;
  for (let i = 0; i < n; i++) {
    const x = (i - (n - 1) / 2) * (w / n);
    b.box('linen', w / n - 0.08, 0.16, 0.42, x, 0.58, -l / 2 + 0.32);
    b.box('sand', w / n - 0.2, 0.14, 0.3, x, 0.6, -l / 2 + 0.62);
  }
  b.box('sand', w + 0.5, 1.25, 0.14, 0, 0, -l / 2 - 0.07);            // upholstered headboard
}
function lamp(b, x, y0, z, h = 0.45) {
  b.cyl('brass', 0.07, 0.03, x, y0, z);
  b.cyl('brass', 0.012, h * 0.6, x, y0, z, 'cylLo');
  b.prim('shade', 'cone', 0.32, h * 0.45, 0.32, x, y0 + h * 0.6 + h * 0.22, z);
}
function sideTable(b, x, z, lit = true) {
  b.box('walnut', 0.52, 0.5, 0.45, x, 0, z);
  if (lit) lamp(b, x, 0.5, z);
}
function floorLamp(b, x, z) {
  b.cyl('black', 0.16, 0.03, x, 0, z);
  b.cyl('brass', 0.015, 1.35, x, 0.03, z, 'cylLo');
  b.prim('shade', 'cone', 0.42, 0.36, 0.42, x, 1.5, z);
}
function sofa(b, w, d = 0.95, mat = 'linen') {
  b.box('black', w - 0.2, 0.08, d - 0.2, 0, 0, 0);
  b.box(mat, w, 0.3, d, 0, 0.08, 0);                                   // base
  const n = Math.max(2, Math.round((w - 0.4) / 0.9));
  const cw = (w - 0.4) / n;
  for (let i = 0; i < n; i++) b.box(mat, cw - 0.03, 0.14, d - 0.3, -w / 2 + 0.2 + cw * (i + 0.5), 0.38, 0.12);
  b.box(mat, w, 0.42, 0.24, 0, 0.38, -d / 2 + 0.12);                   // back
  b.box(mat, 0.2, 0.26, d, -w / 2 + 0.1, 0.38, 0);                     // arms
  b.box(mat, 0.2, 0.26, d, w / 2 - 0.1, 0.38, 0);
  b.box('taupe', 0.42, 0.36, 0.12, -w / 2 + 0.55, 0.5, -d / 2 + 0.33, 0.15);  // cushions
  b.box('taupe', 0.42, 0.36, 0.12, w / 2 - 0.55, 0.5, -d / 2 + 0.33, -0.15);
}
function armchair(b, mat = 'sand') {
  b.box('black', 0.6, 0.1, 0.6, 0, 0, 0);
  b.box(mat, 0.82, 0.32, 0.82, 0, 0.1, 0);
  b.box(mat, 0.82, 0.42, 0.2, 0, 0.42, -0.31);
  b.box(mat, 0.16, 0.22, 0.82, -0.33, 0.42, 0);
  b.box(mat, 0.16, 0.22, 0.82, 0.33, 0.42, 0);
}
function coffeeTable(b, w, d, round = false) {
  if (round) { b.cyl('walnut', 0.2, 0.32, 0, 0, 0); b.cyl('stone', w / 2, 0.05, 0, 0.32, 0); return; }
  b.box('walnut', w - 0.3, 0.3, d - 0.3, 0, 0, 0);
  b.box('stone', w, 0.06, d, 0, 0.3, 0);
  b.box('charcoal', 0.3, 0.05, 0.22, w * 0.2, 0.36, 0);                 // books
  b.cyl('brass', 0.06, 0.16, -w * 0.25, 0.36, 0.05);
}
function rug(b, mat, w, d) { b.box(mat, w, 0.012, d, 0, 0.004, 0); }
function chair(b, mat = 'taupe') {
  b.blob(0.42, 0.42);
  for (const [x, z] of [[-0.2, -0.2], [0.2, -0.2], [-0.2, 0.2], [0.2, 0.2]]) b.box('walnut', 0.04, 0.45, 0.04, x, 0, z);
  b.box(mat, 0.48, 0.07, 0.48, 0, 0.45, 0);
  b.box(mat, 0.48, 0.45, 0.06, 0, 0.52, -0.22);
}
function diningTable(b, w, d, seats, mat = 'taupe') {
  b.blob(w - 0.3, d - 0.2);
  b.box('walnut', 0.12, 0.72, d - 0.3, -w / 2 + 0.4, 0, 0);
  b.box('walnut', 0.12, 0.72, d - 0.3, w / 2 - 0.4, 0, 0);
  b.box('oak', w, 0.05, d, 0, 0.72, 0);
  const per = Math.floor(seats / 2) - (seats >= 8 ? 1 : 0);
  for (let i = 0; i < per; i++) {
    const x = (i - (per - 1) / 2) * (w / per);
    b.at(x, -d / 2 - 0.35, 0, () => chair(b, mat));
    b.at(x, d / 2 + 0.35, PI, () => chair(b, mat));
  }
  if (seats >= 8) { b.at(-w / 2 - 0.45, 0, PI / 2, () => chair(b, mat)); b.at(w / 2 + 0.45, 0, -PI / 2, () => chair(b, mat)); }
  b.cyl('stone', 0.14, 0.12, 0, 0.77, 0); b.prim('leaf2', 'sphLo', 0.3, 0.18, 0.3, 0, 0.95, 0);   // centrepiece
}
function plant(b, x, z, s = 1) {
  b.prim('darkstone', 'cone', 0.46 * s, 0.5 * s, 0.46 * s, x, 0.25 * s, z);
  b.prim('leaf', 'sph', 0.62 * s, 0.75 * s, 0.62 * s, x, 0.9 * s, z);
  b.prim('leaf2', 'sph', 0.45 * s, 0.55 * s, 0.45 * s, x + 0.14 * s, 1.3 * s, z - 0.1 * s);
  b.prim('leaf', 'sph', 0.38 * s, 0.45 * s, 0.38 * s, x - 0.12 * s, 1.55 * s, z + 0.08 * s);
}
// art panel hung on a wall; local origin on the wall face, panel faces +z
function art(b, w, h, yc, mat) {
  b.box('black', w + 0.06, h + 0.06, 0.03, 0, yc - h / 2 - 0.03, 0.015);
  b.box(mat, w, h, 0.02, 0, yc - h / 2, 0.035);
}
function chandelier(b, x, z, r, yBottom, ceiling = 3.2) {
  b.cyl('brass', 0.015, ceiling - yBottom - 0.55, x, yBottom + 0.55, z, 'cylLo');
  b.cyl('brass', 0.12, 0.03, x, ceiling - 0.03, z);
  const tiers = [[r, yBottom + 0.5], [r * 0.72, yBottom + 0.28], [r * 0.42, yBottom + 0.06]];
  for (const [rr, y] of tiers) {
    b.prim('brass', 'torus', rr * 2, 1, rr * 2, x, y + 0.2, z);
    const n = Math.max(8, Math.round(rr * 40));
    for (let i = 0; i < n; i++) {
      const a = (i / n) * PI * 2;
      b.prim('glow', 'box', 0.035, 0.2, 0.035, x + Math.cos(a) * rr, y + 0.1, z + Math.sin(a) * rr, a);
    }
  }
  b.prim('glow', 'sph', 0.16, 0.16, 0.16, x, yBottom + 0.3, z);
}
function pendant(b, x, z, y = 2.1, s = 0.3, ceiling = 3.2) {
  b.cyl('black', 0.006, ceiling - y - s * 0.4, x, y + s * 0.4, z, 'cylLo');
  b.prim('glow', 'sph', s, s * 0.8, s, x, y, z);
}
function linearPendant(b, x, z, len, y = 2.25, ceiling = 3.2) {
  b.cyl('black', 0.005, ceiling - y, x - len / 2 + 0.1, y, z, 'cylLo');
  b.cyl('black', 0.005, ceiling - y, x + len / 2 - 0.1, y, z, 'cylLo');
  b.box('black', len, 0.07, 0.1, x, y, z);
  b.box('glow', len - 0.06, 0.015, 0.06, x, y - 0.012, z);
}
function wardrobe(b, w, h = 2.6, d = 0.62) {
  b.box('walnut', w, h, d, 0, 0, 0);
  const n = Math.max(1, Math.round(w / 0.6));
  for (let i = 1; i < n; i++) b.box('black', 0.012, h - 0.1, 0.01, -w / 2 + (w / n) * i, 0.05, d / 2 + 0.005);
  b.box('glow', w - 0.1, 0.02, 0.02, 0, h - 0.06, d / 2 + 0.01);
}
function dresser(b, w, d = 0.5) {
  b.box('walnut', w, 0.78, d, 0, 0.06, 0);
  b.box('black', w - 0.1, 0.06, d - 0.1, 0, 0, 0);
  for (let i = 1; i < 3; i++) b.box('black', w - 0.04, 0.01, 0.01, 0, 0.06 + 0.26 * i, d / 2 + 0.005);
  b.box('stone', 0.24, 0.3, 0.24, w * 0.3, 0.84, 0);                    // vase
  b.box('charcoal', 0.34, 0.06, 0.25, -w * 0.25, 0.84, 0);
}
function shelves(b, w, h = 2.4, d = 0.36) {
  b.box('walnut', w, 0.04, d, 0, 0, 0);
  for (const x of [-w / 2 + 0.02, w / 2 - 0.02]) b.box('walnut', 0.04, h, d, x, 0, 0);
  b.box('walnut', w, 0.04, 0.02, 0, 0, -d / 2 + 0.01);
  b.box('oak', w - 0.08, h, 0.02, 0, 0, -d / 2 + 0.02);                 // back panel
  const rows = 5, mats = ['charcoal', 'sand', 'taupe', 'terracotta', 'linen'];
  for (let r = 0; r <= rows; r++) {
    const y = (h - 0.04) * (r / rows);
    b.box('walnut', w - 0.04, 0.035, d, 0, y, 0);
    if (r === rows) continue;
    let x = -w / 2 + 0.08, k = r * 3;
    while (x < w / 2 - 0.25) {
      const run = ((k * 7) % 5) * 0.03 + 0.12;
      if ((k + r) % 4 === 3) { b.box('stone', 0.14, 0.18, 0.14, x + 0.1, y + 0.035, 0.02); x += 0.36; }
      else { b.box(mats[k % 5], run, 0.22 + (k % 3) * 0.03, d - 0.1, x + run / 2, y + 0.035, 0.03); x += run + 0.06; }
      k++;
    }
  }
}
function desk(b, w, d) {
  b.blob(w - 0.2, d - 0.15);
  b.box('walnut', w, 0.05, d, 0, 0.72, 0);
  b.box('black', 0.05, 0.72, d - 0.1, -w / 2 + 0.08, 0, 0);
  b.box('black', 0.05, 0.72, d - 0.1, w / 2 - 0.08, 0, 0);
  b.box('walnut', 0.45, 0.16, d - 0.1, w / 2 - 0.35, 0.56, 0);          // drawer
  lamp(b, -w / 2 + 0.25, 0.77, -d / 2 + 0.18, 0.4);
  b.box('charcoal', 0.5, 0.02, 0.35, 0.1, 0.77, 0.05);                  // closed laptop
  b.box('sand', 0.22, 0.12, 0.3, -0.35, 0.77, -0.1);
}
function officeChair(b) {
  b.blob(0.4, 0.4);
  b.cyl('black', 0.3, 0.04, 0, 0.03, 0);
  b.cyl('black', 0.03, 0.4, 0, 0.05, 0, 'cylLo');
  b.box('charcoal', 0.52, 0.09, 0.5, 0, 0.45, 0);
  b.box('charcoal', 0.5, 0.5, 0.07, 0, 0.56, -0.24);
}
function tub(b) {   // oval freestanding bath, long axis along local z
  b.prim('stone', 'cone', 0.9, 0.52, 1.8, 0, 0.26, 0, 0, PI);   // tapers toward the floor
  b.prim('stone', 'torus', 0.86, 1.4, 1.74, 0, 0.53, 0);
  b.prim('water', 'cyl', 0.76, 0.02, 1.64, 0, 0.47, 0);
  b.cyl('brass', 0.025, 0.95, 0.62, 0, -0.65, 'cylLo');                // floor-standing filler
  b.box('brass', 0.03, 0.03, 0.22, 0.62, 0.92, -0.55);
}
function vanity(b, w, d = 0.55) {
  b.box('walnut', w, 0.45, d, 0, 0.4, 0);
  b.box('stone', w + 0.04, 0.04, d + 0.02, 0, 0.85, 0.01);
  for (const x of [-w / 4, w / 4]) {
    b.cyl('stone', 0.21, 0.13, x, 0.89, 0.04);
    b.cyl('brass', 0.015, 0.25, x, 0.89, -d / 2 + 0.06, 'cylLo');
    b.box('black', 0.75, 0.95, 0.03, x, 1.2, -d / 2 + 0.03);          // mirror
    b.box('glow', 0.8, 0.02, 0.02, x, 2.18, -d / 2 + 0.02);            // backlight strip
  }
  b.box('linen', 0.3, 0.06, 0.25, 0, 0.89, 0.05);
}
function stool(b) {
  b.blob(0.2, 0.2);
  b.cyl('black', 0.02, 0.72, 0, 0, 0, 'cylLo');
  b.cyl('black', 0.18, 0.02, 0, 0, 0);
  b.cyl('taupe', 0.2, 0.07, 0, 0.72, 0);
}
function lounger(b) {   // long axis local z, head at -z
  b.box('outdoor', 0.75, 0.3, 2.0, 0, 0, 0);
  b.box('linen', 0.7, 0.1, 1.4, 0, 0.3, 0.28);
  b.box('linen', 0.7, 0.1, 0.62, 0, 0.42, -0.62);
  b.box('linen', 0.7, 0.62, 0.12, 0, 0.3, -0.96);
}
function outdoorChair(b) {
  b.box('outdoor', 0.55, 0.42, 0.55, 0, 0, 0);
  b.box('linen', 0.5, 0.06, 0.5, 0, 0.42, 0.02);
  b.box('outdoor', 0.55, 0.42, 0.06, 0, 0.42, -0.25);
}

// every helper above is one whole piece: record it (reassigning a function declaration keeps hoisting and nested calls recorded)
const P = (kind, fn) => (b, ...a) => b.piece(kind, () => fn(b, ...a));
bed = P('bed', bed); lamp = P('lamp', lamp); sideTable = P('sideTable', sideTable); floorLamp = P('floorLamp', floorLamp);
sofa = P('sofa', sofa); armchair = P('armchair', armchair); coffeeTable = P('coffeeTable', coffeeTable); rug = P('rug', rug);
chair = P('chair', chair); diningTable = P('diningTable', diningTable); plant = P('plant', plant); art = P('art', art);
chandelier = P('chandelier', chandelier); pendant = P('pendant', pendant); linearPendant = P('linearPendant', linearPendant);
wardrobe = P('wardrobe', wardrobe); dresser = P('dresser', dresser); shelves = P('shelves', shelves); desk = P('desk', desk);
officeChair = P('officeChair', officeChair); tub = P('tub', tub); vanity = P('vanity', vanity); stool = P('stool', stool);
lounger = P('lounger', lounger); outdoorChair = P('outdoorChair', outdoorChair);
const K = (b, kind, fn) => b.piece(kind, fn);

// ---------- the rooms (house-local x/z, y relative to that storey's floor) ----------
function furnishFirst(b, L) {
  // Primary suite: x 1..11, z -1..9. Glass S + E. Doors: study x=1 z=6, spa z=-1 x=7.5, hall corner x 1..4.
  K(b, 'headboardWall', () => { b.box('oak', 4.6, 1.15, 0.16, 6, 0, 1.92); b.box('glow', 4.4, 0.02, 0.02, 6, 1.15, 2.0); });
  b.at(6, 3.15, 0, () => bed(b, 2.0, 2.2));
  sideTable(b, 4.45, 2.35); sideTable(b, 7.55, 2.35);
  b.at(6, 3.65, 0, () => rug(b, 'rugLight', 3.8, 3.4));
  K(b, 'bench', () => b.box('taupe', 1.7, 0.44, 0.45, 6, 0, 4.72));                         // bench at the foot
  chandelier(b, 6, 3.3, 0.55, 2.1);
  b.at(9.0, 6.4, 0, () => rug(b, 'rugDark', 3.1, 2.8));
  b.at(9.95, 6.4, -PI / 2, () => sofa(b, 2.3, 0.92, 'linen'));
  b.at(8.75, 6.4, 0, () => coffeeTable(b, 0.8, 0.8, true));
  b.at(7.5, 6.1, PI / 2 - 0.25, () => armchair(b, 'sand'));
  floorLamp(b, 10.3, 8.0);
  b.at(4.35 + 1.3, -0.69, 0, () => wardrobe(b, 2.6));                  // wardrobes on the north wall, clear of the spa door
  b.at(9.65, -0.69, 0, () => wardrobe(b, 2.3));
  b.at(1.1, 4.2, PI / 2, () => art(b, 1.3, 0.9, 1.75, 'art1'));
  plant(b, 1.6, 8.4, 1.1); plant(b, 10.45, 1.1, 0.9);

  // Study: x -4..1, z 3..9. Glass S. Doors: bedroom2 x=-4 z=6, primary x=1 z=6, hall z=3 x=-1.5.
  b.at(-1.5, 6.6, 0, () => rug(b, 'rugDark', 2.8, 2.2));
  b.at(-1.5, 6.95, 0, () => desk(b, 1.9, 0.85));
  b.at(-1.5, 6.15, PI, () => officeChair(b));
  b.at(-3.05, 3.3, 0, () => shelves(b, 1.5));
  b.at(0.05, 3.3, 0, () => shelves(b, 1.5));
  b.at(-3.1, 8.15, 3 * PI / 4, () => armchair(b, 'taupe'));
  floorLamp(b, -3.6, 7.35);
  plant(b, 0.45, 8.45, 0.9);
  linearPendant(b, -1.5, 6.95, 1.4);

  // Bedroom two: x -11..-4, z 3..9. Glass S. Doors: study x=-4 z=6, hall z=3 x=-7.5.
  b.at(-9.6, 6.0, 0, () => rug(b, 'rugLight', 2.6, 3.0));
  b.at(-9.73, 6.0, PI / 2, () => bed(b, 1.8, 2.1));
  sideTable(b, -10.55, 4.55); sideTable(b, -10.55, 7.45);
  b.at(-6.0, 3.38, 0, () => dresser(b, 1.7));
  b.at(-5.45, 7.95, -3 * PI / 4, () => armchair(b, 'sand'));
  plant(b, -4.55, 3.6, 0.8);
  pendant(b, -10.55, 4.55, 1.7, 0.2); pendant(b, -10.55, 7.45, 1.7, 0.2);

  // Bedroom three: x -11..-4, z -9..-2. Canyon (north). Doors: hall x=-4 z=-5.5, hall z=-2 x=-7.5.
  b.at(-9.6, -5.5, 0, () => rug(b, 'rugDark', 2.6, 3.0));
  b.at(-9.73, -5.5, PI / 2, () => bed(b, 1.8, 2.1));
  sideTable(b, -10.55, -6.95); sideTable(b, -10.55, -4.05);
  b.at(-6.8, -8.6, 0, () => desk(b, 1.4, 0.6));
  b.at(-6.8, -7.95, PI, () => chair(b, 'charcoal'));
  b.at(-5.0, -8.15, -PI / 4, () => armchair(b, 'taupe'));
  plant(b, -4.55, -2.55, 0.85);
  pendant(b, -10.55, -6.95, 1.7, 0.2); pendant(b, -10.55, -4.05, 1.7, 0.2);

  // Spa bath: x 4..11, z -9..-1. Glass E (pool). Doors: primary z=-1 x=7.5, hall x=4 z=-5.
  K(b, 'floorInlay', () => b.box('travertine', 6.8, 0.01, 7.8, 7.5, 0.002, -5));                       // stone floor over the timber
  b.at(9.35, -5.0, 0, () => tub(b));
  b.at(6.5, -8.68, 0, () => vanity(b, 3.0));
  b.box('darkstone', 1.8, 0.04, 1.8, 5.0, 0, -2.0);                    // shower tray, SW corner
  b.box('glass', 1.8, 2.1, 0.02, 5.0, 0.04, -2.9);
  b.box('glass', 0.02, 2.1, 1.1, 5.9, 0.04, -2.35);
  b.box('black', 0.03, 0.03, 0.03, 5.0, 2.2, -2.0); b.box('black', 0.35, 0.02, 0.35, 5.0, 2.17, -2.0);
  K(b, 'bench', () => { b.box('oak', 1.1, 0.42, 0.4, 9.35, 0, -7.6); b.box('linen', 0.4, 0.08, 0.3, 9.1, 0.42, -7.6); });
  plant(b, 10.45, -8.45, 0.9);
  chandelier(b, 9.35, -5.0, 0.35, 2.3);
}

function furnishGround(b) {
  // Great room: x -4..11, z -1..9. Glass S + E. Doors: entrance z=-1 x=0, gallery z=-1 x=7, open to kitchen at x=-4.
  b.at(6.6, 5.3, 0, () => rug(b, 'rugLight', 5.2, 4.2));
  b.at(6.6, 3.75, 0, () => sofa(b, 3.3, 1.0, 'linen'));
  b.at(6.6, 5.4, 0, () => coffeeTable(b, 1.6, 0.9));
  b.at(4.3, 5.7, PI / 2, () => armchair(b, 'taupe'));
  b.at(8.9, 5.7, -PI / 2, () => armchair(b, 'taupe'));
  b.at(6.6, 2.9, 0, () => K(b, 'sideboard', () => { b.box('walnut', 2.6, 0.72, 0.38, 0, 0, 0); lamp(b, -1.0, 0.72, 0); lamp(b, 1.0, 0.72, 0); }));
  floorLamp(b, 9.4, 3.4);
  b.at(0.3, 5.0, 0, () => rug(b, 'rugDark', 4.6, 3.0));
  b.at(0.3, 5.0, 0, () => diningTable(b, 3.0, 1.1, 8, 'sand'));
  chandelier(b, 0.3, 5.0, 0.5, 2.15);
  b.at(3.6, -0.75, 0, () => dresser(b, 2.0, 0.42));
  b.at(1.75, -0.925, 0, () => art(b, 1.8, 1.0, 1.75, 'art1'));      // on the solid wall (x 0.5..3): the wall east of x = 3 is glass
  plant(b, 10.4, 8.4, 1.2); plant(b, 5.1, -0.45, 1.0);

  // Kitchen: x -11..-4, z 1..9. Glass S, open east to the great room.
  K(b, 'kitchenRun', () => { b.box('walnut', 0.65, 0.88, 4.7, -10.62, 0, 5.25); b.box('stone', 0.68, 0.04, 4.7, -10.6, 0.88, 5.25); b.box('black', 0.5, 0.01, 0.8, -10.6, 0.92, 4.2); });
  K(b, 'pantryTower', () => { b.box('walnut', 0.65, 2.7, 1.8, -10.62, 0, 1.0 + 0.9 + 0.05); b.box('black', 0.02, 0.6, 0.6, -10.28, 1.0, 1.95); });
  K(b, 'upperCabinets', () => { b.box('walnut', 0.4, 0.7, 3.2, -10.75, 1.65, 4.8); b.box('glow', 0.02, 0.02, 3.1, -10.56, 1.64, 4.8); });                    // under-cabinet strip
  b.at(-7.6, 5.0, 0, () => K(b, 'kitchenIsland', () => { b.box('walnut', 1.0, 0.86, 2.9, 0, 0, 0); b.box('stone', 1.12, 0.06, 3.1, 0, 0.86, 0); b.box('stone', 1.12, 0.92, 0.06, 0, 0, 1.52); b.box('stone', 1.12, 0.92, 0.06, 0, 0, -1.52); }));
  for (const z of [4.0, 5.0, 6.0]) b.at(-6.65, z, -PI / 2, () => stool(b));
  for (const z of [4.0, 5.0, 6.0]) pendant(b, -7.6, z, 2.05, 0.26);
  b.at(-8.4, 8.0, 0, () => K(b, 'bistroTable', () => { b.cyl('walnut', 0.12, 0.72, 0, 0, 0); b.cyl('stone', 0.5, 0.04, 0, 0.72, 0); }));
  b.at(-9.15, 8.0, PI / 2, () => chair(b, 'sand')); b.at(-7.65, 8.0, -PI / 2, () => chair(b, 'sand'));
  b.prim('stone', 'sph', 0.18, 0.18, 0.18, -10.6, 1.0, 5.8); b.prim('leaf2', 'sphLo', 0.25, 0.3, 0.25, -10.6, 1.2, 6.3);

  // Car gallery: x 3..11, z -9..-1. The house module places the cars; we add a plant (no art: the south wall is glass).
  plant(b, 3.5, -1.55, 1.1);

  // Entrance: x -3..3, z -9..-1 (stair x -1..3, z -9..-4). Console + art on the west wall, pendant, plant.
  b.at(-2.78, -6.6, PI / 2, () => K(b, 'console', () => { b.box('walnut', 1.6, 0.8, 0.38, 0, 0, 0); b.box('stone', 0.22, 0.35, 0.22, 0.45, 0.8, 0); lamp(b, -0.5, 0.8, 0, 0.5); }));
  b.at(-2.97, -6.6, PI / 2, () => art(b, 1.2, 1.4, 2.4, 'art1'));
  b.at(0, -2.6, 0, () => b.cyl('rugLight', 1.0, 0.012, 0, 0.004, 0));
  pendant(b, 0, -2.6, 2.55, 0.38);
  plant(b, 2.45, -8.4, 1.0);
}

function furnishRoof(b) {
  // Rooftop dining + loungers on the south-east of the terrace (house owns pavilion, fire pit, planters).
  b.at(4.8, 5.0, 0, () => {
    b.box('outdoor', 0.1, 0.72, 0.7, -0.9, 0, 0); b.box('outdoor', 0.1, 0.72, 0.7, 0.9, 0, 0);
    b.box('stone', 2.4, 0.05, 1.0, 0, 0.72, 0);
    for (const x of [-0.75, 0, 0.75]) { b.at(x, -0.85, 0, () => outdoorChair(b)); b.at(x, 0.85, PI, () => outdoorChair(b)); }
    b.cyl('glow', 0.05, 0.12, -0.3, 0.77, 0, 'cylLo'); b.cyl('glow', 0.05, 0.12, 0.3, 0.77, 0, 'cylLo');
  });
  b.at(8.7, 6.9, 0, () => lounger(b)); b.at(9.8, 6.9, 0, () => lounger(b));
  b.at(9.25, 5.6, 0, () => { b.cyl('outdoor', 0.2, 0.42, 0, 0, 0); });
}

// ---------- cameras (house-local x/z, eye height above the floor), 3 per photographed room ----------
const EYE = 1.5;
const C = (px, pz, tx, tz, ty = 0, fov = 68, py = EYE) => ({ p: [px, py, pz], t: [tx, ty, tz], fov });
const CAMS = {
  primary: [C(2.2, 3.4, 8.5, 9.0, 1.0, 70), C(10.1, 0.6, 4.2, 8.7, 0.9, 70), C(2.0, 8.0, 10.6, 2.0, 1.15, 66)],
  study: [C(-3.05, 4.35, -0.4, 9.0, 1.0, 66), C(0.05, 4.35, -3.7, 8.9, 1.05, 66), C(0.15, 8.25, -3.6, 4.0, 1.2, 70)],
  bedroom2: [C(-5.0, 4.45, -10.4, 8.6, 0.9, 68), C(-7.4, 8.25, -11, 4.0, 0.9, 70), C(-4.9, 6.75, -11, 5.4, 0.95, 66)],
  bedroom3: [C(-5.0, -2.9, -10.5, -8.3, 0.95, 68), C(-5.2, -6.9, -10.6, -2.6, 1.0, 68), C(-6.0, -2.9, -6.6, -9.0, 1.1, 66)],
  spa: [C(6.8, -1.9, 10.7, -8.1, 0.85, 70), C(5.0, -7.35, 10.8, -2.2, 1.0, 68), C(5.0, -3.6, 11.0, -6.0, 1.0, 68)],
  great: [C(-3.0, 0.05, 10.2, 8.4, 1.05, 70), C(10.1, 0.05, -2.6, 8.5, 1.05, 70), C(-3.1, 7.95, 10.6, 3.4, 1.2, 66)],
  kitchen: [C(-4.75, 1.85, -10.6, 8.4, 0.9, 68)],
  gallery: [C(7.0, -8.1, 7.0, -1.0, 1.0, 68), C(7.0, -1.7, 7.0, -9.0, 0.7, 70, 1.7), C(3.6, -8.35, 9.8, -2.0, 0.5, 70, 1.9)],
  entrance: [C(-2.15, -1.8, 1.2, -8.6, 1.2, 66)],
  court: [C(-3.0, -21.5, 0.5, -9, 3.0, 60, 1.7)],
  rooftop: [C(10.4, 1.0, -6.0, 6.5, 0.2, 66, 1.6)],
};

export async function create(ctx) {
  const { layout } = ctx;
  dressMaterials(ctx.renderer);
  const group = new THREE.Group(); group.name = 'rooms';
  ctx.scene.add(group);
  const houseFloors = ctx.house && ctx.house.floors;
  const floors = {};
  for (const f of ['ground', 'first', 'roof']) {
    let parent = houseFloors && houseFloors[f];
    if (!parent) {   // fallback: own storey group at FLOOR_Y (+ a timber floor so the rooms read on their own)
      parent = new THREE.Group(); parent.name = `rooms-floor-${f}`; parent.position.y = layout.FLOOR_Y[f]; group.add(parent);
      if (f !== 'roof') {
        const fb = new Batch();
        for (const r of layout.ROOMS) if (r.floor === f && !r.exterior) {
          const { x0, z0, x1, z1 } = r.rect; fb.box('oak', x1 - x0 - 0.2, 0.02, z1 - z0 - 0.2, (x0 + x1) / 2, -0.02, (z0 + z1) / 2);
        }
        fb.build(parent, `rooms-fallback-floor-${f}`);
      }
    }
    floors[f] = parent;
  }

  const builders = { first: furnishFirst, ground: furnishGround, roof: furnishRoof };
  const REAL = { ground: ['great', 'kitchen', 'gallery', 'entrance'], first: ['primary', 'bedroom2', 'bedroom3', 'study', 'spa'], roof: ['rooftop'] };   // rooms with Blender furniture (interior.js): their boxes get their own meshes
  for (const [f, fn] of Object.entries(builders)) {
    try { const b = new Batch(); if (ctx.params.get('real') !== '0') b.splits = layout.ROOMS.filter((r) => REAL[f].includes(r.id)).map((r) => ({ id: r.id, rect: r.rect })); fn(b, layout); b.build(floors[f], `rooms-${f}`); }
    catch (e) { console.warn(`[rooms] ${f} furniture failed`, e); }
  }

  // three real lights in total: primary chandelier, great-room dining chandelier, great-room living area
  const pl = (parent, x, y, z, k, dist) => { const l = new THREE.PointLight(0xffc68a, k, dist, 2); l.position.set(x, y, z); parent.add(l); return l; };
  const lights = [pl(floors.first, 6, 2.2, 3.3, 9, 9), pl(floors.ground, 0.3, 2.2, 5.0, 9, 9), pl(floors.ground, 6.6, 2.5, 5.0, 9, 10)];

  const rooms = layout.ROOMS.map((r) => {
    const fy = layout.FLOOR_Y[r.floor];
    const cx = (r.rect.x0 + r.rect.x1) / 2, cz = (r.rect.z0 + r.rect.z1) / 2;
    const want = Math.max(1, r.photos);
    let list = CAMS[r.id] || [C(cx, r.rect.z0 + 1, cx, r.rect.z1, 1.2, 66)];
    const cams = [];
    for (let k = 0; k < want; k++) {
      const c = list[k % list.length];
      cams.push({ pos: [c.p[0], c.p[1] + fy, c.p[2]], target: [c.t[0], c.t[1] + fy, c.t[2]], fov: c.fov });
    }
    return { id: r.id, anchor: new THREE.Vector3(cx, fy + 1.4, cz), cams };
  });

  return { group, rooms, lights, update() {} };
}
