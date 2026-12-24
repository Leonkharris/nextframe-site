// furniture: three.js geometry for furnish() pieces and for the plan's fixtures (fixtures.js uses the same Batch).
// In: pieces [{kind, x, z, ry, w, d, h, y, layer, opts}] (storey-local metres, front = local +z).
// Out: Batch.build(name) -> { group, ceiling } with one merged mesh per material. Every builder stays inside its
// w x d footprint, so the furnishing checks hold for what is drawn. Batch, MAT and the builder look come from
// crest-3d-replica/src/rooms.js; sizes are parameters here instead of constants.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { textures, interiorEnv, projectUV } from './surfaces.js';

const PI = Math.PI;
const GEO = {
  box: new THREE.BoxGeometry(1, 1, 1), cyl: new THREE.CylinderGeometry(0.5, 0.5, 1, 24), cylLo: new THREE.CylinderGeometry(0.5, 0.5, 1, 10),
  cone: new THREE.CylinderGeometry(0.42, 0.5, 1, 20), sph: new THREE.SphereGeometry(0.5, 14, 10), sphLo: new THREE.SphereGeometry(0.5, 8, 6),
};
const std = (color, rough = 0.8, metal = 0, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, ...extra });
const glow = (color, k) => new THREE.MeshStandardMaterial({ color: 0x111111, emissive: color, emissiveIntensity: k, roughness: 1 });
export const MAT = {
  linen: std(0xe9e3d6, 0.95), sand: std(0xcdbfa6, 0.95), taupe: std(0x8b8070, 0.95), charcoal: std(0x2b2b30, 0.9),
  oak: std(0xb48a60, 0.52), walnut: std(0x4a3327, 0.48), lacquer: std(0xe8e4dc, 0.32), stone: std(0xeee9e1, 0.18), darkstone: std(0x3a3836, 0.28),
  travertine: std(0xa99d8c, 0.42), black: std(0x151518, 0.35, 0.55), steel: std(0xb9bcbf, 0.22, 0.95), brass: std(0xc4a15a, 0.22, 1),
  leather: std(0x6b4a38, 0.55), porcelain: std(0xf6f6f3, 0.12), rugLight: std(0xc4b69e, 1), rugDark: std(0x4e4943, 1), leaf: std(0x3e5d37, 0.85), leaf2: std(0x5d7b3f, 0.85),
  terracotta: std(0x9a5a3e, 0.9), mirror: std(0xcfd6da, 0.02, 1), screen: std(0x08090b, 0.12, 0.35),
  glass: std(0xcfe3e8, 0.04, 0, { transparent: true, opacity: 0.16, depthWrite: false }), water: std(0x7fc4cf, 0.08, 0, { emissive: 0x2a6f7a, emissiveIntensity: 0.35 }),
  glow: glow(0xffd6a0, 2.6), shade: glow(0xffc98c, 1.1), outdoor: std(0x6f6a63, 0.85),
  blob: new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55, depthWrite: false }),
};
const SURFACE = { linen: ['linen', 1.2, 0.25], sand: ['boucle', 1.4, 0.25], taupe: ['boucle', 1.4, 0.25], charcoal: ['linen', 1.0, 0.25], outdoor: ['linen', 1.0, 0.2],
  oak: ['oak', 0.5, 0.45, 0.5], walnut: ['walnut', 0.5, 0.5, 0.42], stone: ['marble', 0, 0.9, 0.16], darkstone: ['dark', 0, 0.8, 0.22], travertine: ['travertine', 0.4, 0.5, 0.42],
  rugLight: ['rugA', 2.2, 0.12], rugDark: ['rugB', 2.2, 0.12], black: [null, 0, 0.7], brass: [null, 0, 1.15], steel: [null, 0, 1.1], glass: [null, 0, 1.1], water: [null, 0, 0.8],
  leather: ['leather', 0.8, 0.35, 0.48],
  terracotta: ['plaster', 0.6, 0.2], lacquer: [null, 0, 0.5], porcelain: [null, 0, 0.8], mirror: [null, 0, 1.4], screen: [null, 0, 1.0] };
let dressed = false;
export function dressMaterials(renderer) {
  if (dressed) return; dressed = true;
  const T = textures(), env = interiorEnv(renderer);
  for (const [name, [tex, bump, refl, rough]] of Object.entries(SURFACE)) {
    const m = MAT[name]; if (tex) { m.map = T[tex]; if (bump) { m.bumpMap = T[tex]; m.bumpScale = bump; } }
    m.envMap = env; m.envMapIntensity = refl; if (rough !== undefined) m.roughness = rough; m.needsUpdate = true;
  }
}
const SOFT = new Set(['linen', 'sand', 'taupe', 'charcoal', 'outdoor', 'leather']);
const NO_SHADOW = new Set(['glass', 'glow', 'shade', 'water', 'rugLight', 'rugDark', 'mirror']);
const ONE = new THREE.Vector3(1, 1, 1);

// ---------- batch: transformed copies of shared geometry, merged per material (two layers: 'main' and 'ceiling') ----------
export class Batch {
  constructor() { this.lists = { main: new Map(), ceiling: new Map(), upper: new Map() }; this.layer = 'main'; this.stack = [new THREE.Matrix4()]; this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._e = new THREE.Euler(); }
  top() { return this.stack[this.stack.length - 1]; }
  at(x, z, ry, fn, y = 0) { this.stack.push(this.top().clone().multiply(new THREE.Matrix4().makeRotationY(ry).setPosition(x, y, z))); fn(); this.stack.pop(); }
  on(layer, fn) { const s = this.layer; this.layer = layer; fn(); this.layer = s; }
  push(mat, g) { const L = this.lists[this.layer]; if (!L.has(mat)) L.set(mat, []); L.get(mat).push(g); }
  prim(mat, key, sx, sy, sz, x, y, z, ry = 0, rx = 0, rz = 0) {
    this._q.setFromEuler(this._e.set(rx, ry, rz));
    const thin = Math.min(sx, sy, sz), soft = key === 'box' && SOFT.has(mat) && thin >= 0.1;
    let g;
    if (soft) g = projectUV(new RoundedBoxGeometry(sx, sy, sz, 2, Math.min(0.06, thin * 0.3)));
    else { g = GEO[key].clone(); if (key === 'box') projectUV(g, sx, sy, sz); }
    this._m.compose(new THREE.Vector3(x, y, z), this._q, soft ? ONE : new THREE.Vector3(sx, sy, sz));
    const M = this.top().clone().multiply(this._m); g.applyMatrix4(M); this.push(mat, g);
    if (!NO_SHADOW.has(mat) && this.layer === 'main' && sy > 0.05 && sx * sz >= 0.09 && M.elements[13] - sy / 2 < 0.12) this.blob(sx, sz, x, z, ry);
  }
  // a vertical prism over a plan polygon [[x, z]...] (frame-local), y0..y1
  poly(mat, ring, y0, y1) {
    const sh = new THREE.Shape(ring.map(([x, z]) => new THREE.Vector2(x, -z)));
    const g = new THREE.ExtrudeGeometry(sh, { depth: Math.max(0.002, y1 - y0), bevelEnabled: false, curveSegments: 1 });
    g.rotateX(-PI / 2); g.translate(0, y0, 0); g.applyMatrix4(this.top()); projectUV(g); this.push(mat, g.index ? g.toNonIndexed() : g);
  }
  blob(w, d, x = 0, z = 0, ry = 0) {
    const m = 0.25, ring = (h) => [-(h + m), -(h + m * 0.35), -Math.max(0.02, h - 0.04), Math.max(0.02, h - 0.04), h + m * 0.35, h + m];
    const xs = ring(w / 2), zs = ring(d / 2), al = [0, 0.3, 1, 1, 0.3, 0];
    const g = new THREE.PlaneGeometry(1, 1, 5, 5), p = g.attributes.position, nr = g.attributes.normal, c = new Float32Array(36 * 4);
    for (let i = 0; i < 36; i++) { const ix = i % 6, iz = Math.floor(i / 6); p.setXYZ(i, xs[ix], 0, zs[iz]); nr.setXYZ(i, 0, 1, 0); c[i * 4 + 3] = al[ix] * al[iz]; }
    g.setAttribute('color', new THREE.BufferAttribute(c, 4));
    this._m.compose(new THREE.Vector3(x, 0.006 - this.top().elements[13], z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, ry, 0)), ONE);
    g.applyMatrix4(this.top().clone().multiply(this._m)); this.push('blob', g);
  }
  box(mat, w, h, d, x, y0, z, ry = 0) { this.prim(mat, 'box', w, h, d, x, y0 + h / 2, z, ry); }
  cyl(mat, r, h, x, y0, z, key = 'cyl') { this.prim(mat, key, r * 2, h, r * 2, x, y0 + h / 2, z); }
  build(name) {
    const out = {};
    for (const [layer, lists] of Object.entries(this.lists)) {
      const g = new THREE.Group(); g.name = `${name}-${layer}`; out[layer] = g;
      for (const [mat, list] of lists) {
        const flat = list.map((x) => (x.index ? x.toNonIndexed() : x)).map((x) => { for (const k of Object.keys(x.attributes)) if (!['position', 'normal', 'uv', 'color'].includes(k)) x.deleteAttribute(k); return x; });
        const withC = flat.some((x) => x.attributes.color), same = flat.filter((x) => !!x.attributes.color === withC);
        const merged = mergeGeometries(same, false); list.forEach((x) => x.dispose());
        if (!merged) continue;
        const mesh = new THREE.Mesh(merged, MAT[mat]); mesh.name = `${name}-${layer}-${mat}`; mesh.userData.mat = mat;
        mesh.matrixAutoUpdate = false; mesh.updateMatrix();
        if (mat === 'glass') mesh.renderOrder = 2; else if (mat === 'blob') mesh.renderOrder = 1;
        g.add(mesh);
      }
    }
    return out;
  }
}

// ---------- builders: local origin = centre of the footprint on the floor, front = +z, everything inside w x d ----------
function lampOn(b, x, y0, z, h = 0.45) { b.cyl('brass', 0.07, 0.03, x, y0, z); b.cyl('brass', 0.012, h * 0.6, x, y0, z, 'cylLo'); b.prim('shade', 'cone', 0.3, h * 0.45, 0.3, x, y0 + h * 0.82, z); }
const B = {
  bed(b, { w, d, opts = {} }) {
    const head = Math.min(1.2, opts.head || 1.1), hb = 0.08, L = d - hb;
    b.box('black', w - 0.3, 0.1, L - 0.3, 0, 0, hb / 2);
    b.box('walnut', w, 0.26, L, 0, 0.1, hb / 2);
    b.box('linen', w - 0.08, 0.24, L - 0.08, 0, 0.34, hb / 2);
    b.box('sand', w - 0.02, 0.07, L * 0.62, 0, 0.56, hb / 2 + L * 0.19);
    b.box('taupe', w, 0.05, 0.45, 0, 0.62, hb / 2 + L * 0.3);
    const n = w > 1.9 ? 3 : w > 1.2 ? 2 : 1;
    for (let i = 0; i < n; i++) { const x = (i - (n - 1) / 2) * (w / n); b.box('linen', w / n - 0.1, 0.16, 0.4, x, 0.58, -d / 2 + hb + 0.25); }
    b.box('sand', w, head, hb, 0, 0, -d / 2 + hb / 2);
  },
  nightstand(b, { w, d }) { b.box('walnut', w, 0.5, d, 0, 0, 0); lampOn(b, 0, 0.5, 0); },
  wardrobe(b, { w, d, h = 2.4 }) {
    b.box('walnut', w, h, d, 0, 0, 0);
    const n = Math.max(1, Math.round(w / 0.55)); for (let i = 1; i < n; i++) b.box('black', 0.012, h - 0.1, 0.01, -w / 2 + (w / n) * i, 0.05, d / 2 - 0.004);
    for (let i = 0; i < n; i++) b.box('brass', 0.02, 0.3, 0.02, -w / 2 + (w / n) * (i + 0.5) + (i % 2 ? -1 : 1) * 0.06, 1.0, d / 2 - 0.01);
  },
  desk(b, { w, d }) {
    b.box('walnut', w, 0.04, d, 0, 0.72, 0); b.box('black', 0.04, 0.72, d - 0.06, -w / 2 + 0.06, 0, 0); b.box('black', 0.04, 0.72, d - 0.06, w / 2 - 0.06, 0, 0);
    lampOn(b, -w / 2 + 0.2, 0.76, -d / 2 + 0.16, 0.4); b.box('charcoal', 0.34, 0.02, 0.24, 0.05, 0.76, 0.03); b.box('sand', 0.2, 0.1, 0.26, w / 2 - 0.2, 0.76, -0.05);
  },
  officeChair(b, { w, d }) { b.cyl('black', Math.min(w, d) / 2 - 0.02, 0.04, 0, 0.03, 0); b.cyl('black', 0.03, 0.4, 0, 0.05, 0, 'cylLo'); b.box('charcoal', w - 0.06, 0.09, d - 0.08, 0, 0.45, 0.02); b.box('charcoal', w - 0.08, 0.5, 0.07, 0, 0.54, -d / 2 + 0.05); },
  shelves(b, { w, d, h = 2.2 }) {
    for (const x of [-w / 2 + 0.02, w / 2 - 0.02]) b.box('walnut', 0.04, h, d, x, 0, 0);
    b.box('oak', w - 0.08, h, 0.02, 0, 0, -d / 2 + 0.01);
    const rows = Math.max(2, Math.round(h / 0.4)), mats = ['charcoal', 'sand', 'taupe', 'terracotta', 'linen'];
    for (let r = 0; r <= rows; r++) {
      const y = (h - 0.04) * (r / rows); b.box('walnut', w - 0.04, 0.035, d, 0, y, 0); if (r === rows) continue;
      let x = -w / 2 + 0.08, k = r * 3;
      while (x < w / 2 - 0.25) { const run = ((k * 7) % 5) * 0.03 + 0.12; if ((k + r) % 4 === 3) { b.box('stone', 0.12, 0.16, 0.12, x + 0.08, y + 0.035, 0); x += 0.32; } else { b.box(mats[k % 5], run, 0.22, d - 0.1, x + run / 2, y + 0.035, 0.02); x += run + 0.06; } k++; }
    }
  },
  sofa(b, { w, d }) {
    b.box('black', w - 0.2, 0.08, d - 0.2, 0, 0, 0); b.box('linen', w, 0.3, d, 0, 0.08, 0);
    const n = Math.max(2, Math.round((w - 0.4) / 0.9)), cw = (w - 0.4) / n;
    for (let i = 0; i < n; i++) b.box('linen', cw - 0.03, 0.14, d - 0.3, -w / 2 + 0.2 + cw * (i + 0.5), 0.38, 0.12);
    b.box('linen', w, 0.42, 0.24, 0, 0.38, -d / 2 + 0.12); b.box('linen', 0.2, 0.26, d, -w / 2 + 0.1, 0.38, 0); b.box('linen', 0.2, 0.26, d, w / 2 - 0.1, 0.38, 0);
    b.box('taupe', 0.42, 0.36, 0.12, -w / 2 + 0.55, 0.5, -d / 2 + 0.33, 0.15); b.box('leather', 0.42, 0.36, 0.12, w / 2 - 0.55, 0.5, -d / 2 + 0.33, -0.15);
    b.box('brass', w - 0.08, 0.015, 0.015, 0, 0.08, d / 2 - 0.02);
  },
  armchair(b, { w, d }) {
    b.box('black', w - 0.22, 0.1, d - 0.22, 0, 0, 0); b.box('leather', w, 0.32, d, 0, 0.1, 0); b.box('leather', w, 0.42, 0.2, 0, 0.42, -d / 2 + 0.1);
    b.box('leather', 0.16, 0.22, d, -w / 2 + 0.08, 0.42, 0); b.box('leather', 0.16, 0.22, d, w / 2 - 0.08, 0.42, 0);
    b.box('brass', 0.03, 0.12, 0.03, -w / 2 + 0.08, 0, d / 2 - 0.08); b.box('brass', 0.03, 0.12, 0.03, w / 2 - 0.08, 0, d / 2 - 0.08);
  },
  coffeeTable(b, { w, d }) { b.box('walnut', w - 0.3, 0.3, d - 0.3, 0, 0, 0); b.box('stone', w, 0.06, d, 0, 0.3, 0); b.box('charcoal', 0.3, 0.05, 0.22, w * 0.2, 0.36, 0); b.cyl('brass', 0.06, 0.16, -w * 0.25, 0.36, 0.05); },
  rug(b, { w, d, opts = {} }) { b.box(opts.tone === 'dark' ? 'rugDark' : 'rugLight', w, 0.012, d, 0, 0.002, 0); },
  tvConsole(b, { w, d }) { b.box('walnut', w, 0.42, d, 0, 0.08, 0); b.box('black', w - 0.1, 0.08, d - 0.1, 0, 0, 0); const tw = Math.min(w * 0.85, 1.65); b.box('screen', tw, tw * 0.5625, 0.04, 0, 0.62, -d / 2 + 0.06); b.box('black', 0.3, 0.12, 0.12, 0, 0.5, -d / 2 + 0.1); },
  diningTable(b, { w, d }) { b.box('walnut', 0.1, 0.72, d - 0.3, -w / 2 + 0.3, 0, 0); b.box('walnut', 0.1, 0.72, d - 0.3, w / 2 - 0.3, 0, 0); b.box('oak', w, 0.05, d, 0, 0.72, 0); b.cyl('stone', 0.12, 0.1, 0, 0.77, 0); b.prim('leaf2', 'sphLo', 0.28, 0.16, 0.28, 0, 0.94, 0); },
  chair(b, { w, d }) { for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) b.box('walnut', 0.04, 0.45, 0.04, x * (w / 2 - 0.04), 0, z * (d / 2 - 0.04)); b.box('taupe', w, 0.07, d, 0, 0.45, 0); b.box('taupe', w, 0.45, 0.06, 0, 0.52, -d / 2 + 0.03); },
  stool(b, { w }) { b.cyl('black', 0.02, 0.72, 0, 0, 0, 'cylLo'); b.cyl('black', w / 2 - 0.04, 0.02, 0, 0, 0); b.cyl('taupe', w / 2 - 0.02, 0.06, 0, 0.72, 0); },
  plant(b, { w }) { const s = w / 0.5; b.prim('darkstone', 'cone', 0.46 * s, 0.5 * s, 0.46 * s, 0, 0.25 * s, 0); b.prim('leaf', 'sph', 0.5 * s, 0.75 * s, 0.5 * s, 0, 0.9 * s, 0); b.prim('leaf2', 'sph', 0.4 * s, 0.55 * s, 0.4 * s, 0.06 * s, 1.3 * s, -0.05 * s); },
  planter(b, { w, d }) { b.box('terracotta', w, 0.5, d, 0, 0, 0); for (let i = 0; i < Math.max(1, Math.round(w / 0.35)); i++) b.prim(i % 2 ? 'leaf' : 'leaf2', 'sph', Math.min(0.4, d), 0.55, Math.min(0.4, d) * 0.8, -w / 2 + (w / Math.max(1, Math.round(w / 0.35))) * (i + 0.5), 0.72, 0); },
  floorLamp(b, { w }) { b.cyl('black', w / 2 - 0.04, 0.03, 0, 0, 0); b.cyl('brass', 0.015, 1.35, 0, 0.03, 0, 'cylLo'); b.prim('shade', 'cone', w - 0.04, 0.36, w - 0.04, 0, 1.5, 0); },
  console(b, { w, d }) { b.box('walnut', w, 0.05, d, 0, 0.76, 0); b.box('black', 0.04, 0.76, d - 0.04, -w / 2 + 0.04, 0, 0); b.box('black', 0.04, 0.76, d - 0.04, w / 2 - 0.04, 0, 0); b.box('walnut', w - 0.1, 0.03, d - 0.06, 0, 0.2, 0); lampOn(b, -w / 2 + 0.2, 0.81, 0, 0.5); b.box('stone', 0.16, 0.22, 0.16, w / 2 - 0.25, 0.81, 0); },
  mirror(b, { w, h, d }) { b.box('brass', w, h, Math.max(0.02, d - 0.01), 0, 0, 0); b.box('mirror', w - 0.04, h - 0.04, 0.012, 0, 0.02, d / 2 - 0.006); },
  towelRail(b, { w, h }) { for (const x of [-w / 2 + 0.02, w / 2 - 0.02]) b.box('steel', 0.025, h, 0.05, x, 0, 0); for (let i = 0; i < 4; i++) b.box('steel', w, 0.02, 0.02, 0, 0.08 + i * (h - 0.16) / 3, 0.02); b.box('linen', w * 0.7, h * 0.45, 0.03, 0, h * 0.35, 0.05); },
  washer(b, { w, d, h = 0.85 }) { b.box('porcelain', w, h, d, 0, 0, 0); b.prim('black', 'cyl', 0.42, 0.02, 0.42, 0, h * 0.5, d / 2 + 0.005, 0, PI / 2); b.box('steel', w - 0.06, 0.08, 0.01, 0, h - 0.12, d / 2); },
  smallShelf(b, p) { B.shelves(b, { ...p, h: p.h || 1.6 }); },
  outdoorTable(b, { w, d }) { b.cyl('outdoor', 0.05, 0.7, 0, 0, 0, 'cylLo'); b.cyl('outdoor', Math.min(w, d) / 4, 0.02, 0, 0, 0); b.prim('outdoor', 'cyl', w, 0.04, d, 0, 0.72, 0); },
  outdoorChair(b, { w, d }) { b.box('outdoor', w, 0.42, d, 0, 0, 0); b.box('linen', w - 0.05, 0.06, d - 0.05, 0, 0.42, 0.02); b.box('outdoor', w, 0.42, 0.06, 0, 0.42, -d / 2 + 0.03); },
  pendant(b, { w, h }) { const s = Math.min(0.32, w); b.cyl('black', 0.006, Math.max(0.01, h - s * 0.4), 0, s * 0.4, 0, 'cylLo'); b.prim('glow', 'sph', s, s * 0.8, s, 0, 0, 0); },
  linearPendant(b, { w, d, h }) { for (const x of [-w / 2 + 0.1, w / 2 - 0.1]) b.cyl('black', 0.005, h, x, 0, 0, 'cylLo'); b.box('black', w, 0.07, Math.min(0.1, d), 0, 0, 0); b.box('glow', w - 0.06, 0.015, Math.min(0.06, d), 0, -0.012, 0); },
};
export const BUILDERS = B;

// pieces -> meshes; returns { main, ceiling } groups (storey-local) and the export rows
export function buildPieces(pieces, name) {
  const b = new Batch();
  for (const p of pieces) {
    const fn = B[p.kind]; if (!fn) continue;
    b.on(p.layer === 'ceiling' ? 'ceiling' : 'main', () => b.at(p.x, p.z, p.ry, () => fn(b, p), p.y || 0));
  }
  return b.build(name);
}
// main colour of a piece kind, for furniture.json `mat`
export const MAIN_MAT = { bed: 'linen', nightstand: 'walnut', wardrobe: 'walnut', desk: 'walnut', officeChair: 'charcoal', shelves: 'walnut', smallShelf: 'walnut', sofa: 'linen', armchair: 'sand', coffeeTable: 'stone',
  rug: 'rugLight', tvConsole: 'walnut', diningTable: 'oak', chair: 'taupe', stool: 'taupe', plant: 'leaf', planter: 'terracotta', floorLamp: 'brass', console: 'walnut', mirror: 'mirror', towelRail: 'steel',
  washer: 'porcelain', outdoorTable: 'outdoor', outdoorChair: 'outdoor', pendant: 'glow', linearPendant: 'black' };
