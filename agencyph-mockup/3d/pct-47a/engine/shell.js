// shell: the built shell of every storey of a plan, as three.js meshes, plus the 2D collision the walk uses.
// In: an = analyze(plan) (plancore.js), lights = furnish().lights (downlights and coves are drawn as emissive geometry).
// Out: { root, storeys: [{ S, group, shell, ceil, cap, mats, coll: [[x,z]...][] }], tris }
//   shell = walls (interior plaster 'vc', facade plaster 'ext'), floors by room type ('wood' 'tile' 'out' 'conc'), slab edges,
//           skirting, door frames ('trim'), leaves ('door'), window/slider/rail frames ('frame'), glass ('glass' / 'frost')
//   ceil  = ceilings, cove strips and downlights (hidden in the plan view);  cap = the plan-view section at CUT m (walls dark, glass blue, swings)
// Every mesh is named `<storey>-<key>`; geometry is storey-local (the storey group sits at level_m).
import * as THREE from 'three';
import * as G from './geom.js';
import { Acc, lin } from './mesh.js';
import { wallPoint } from './plancore.js';
import { textures, interiorEnv } from './surfaces.js';

export const CUT = 1.3;                         // plan-view section height above each storey floor
const SLAB = 0.22, OPEN_DEG = 80;
const C = { plaster: lin(0xf3efe8), ext: lin(0xcfc3ad), ceil: lin(0xf6f3ee), skirt: lin(0xf8f6f1), trim: lin(0xf1ede6), door: lin(0xd2b48e), frame: lin(0x3b3834),
  wood: lin(0xffffff), tile: lin(0xf2eee6), out: lin(0xa39b8f), conc: lin(0xb3b0aa), slab: lin(0xc2b9a9), glass: [1, 1, 1],
  capWall: lin(0x222222), capGlass: lin(0x8fc3e8), capRail: lin(0x666666), swing: lin(0x9a9a9a) };
const COVE = [1.7, 1.15, 0.6], DOWN = [3.2, 2.4, 1.5];
export const FLOOR_OF = (type) => (['kitchen', 'bathroom', 'powder', 'utility', 'laundry', 'maid'].includes(type) ? 'tile'
  : ['balcony', 'terrace'].includes(type) ? 'out' : type === 'garage' ? 'conc' : 'wood');
const CLIPPED = ['vc', 'ext', 'skirt', 'trim', 'door', 'frame', 'glass', 'frost'];

export function makeMats(renderer) {
  const T = textures(), env = renderer ? interiorEnv(renderer) : null;
  const floorMat = (map, rough, bump) => {
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: rough, emissive: 0xffffff, emissiveIntensity: 0.22, map, bumpMap: bump ? map : null, bumpScale: bump, envMap: env, envMapIntensity: 0.6 });
    m.onBeforeCompile = (s) => { s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance = emissive * diffuseColor.rgb;'); };
    m.customProgramCacheKey = () => 'l3d-floor-emissive-diffuse'; return m;
  };
  const std = (o) => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, ...o });
  return {
    vc: std({ map: T.plaster, bumpMap: T.plaster, bumpScale: 0.4 }), ext: std({ map: T.plaster, bumpMap: T.plaster, bumpScale: 1.6, roughness: 0.95 }),
    wood: floorMat(T.planks, 0.36, 0.35), tile: floorMat(T.tiles, 0.22, 0), out: floorMat(T.tiles, 0.6, 0.3), conc: floorMat(T.plaster, 0.8, 0.5),
    slab: std({}), skirt: std({ roughness: 0.38 }), trim: std({ roughness: 0.38 }), door: std({ map: T.oak, roughness: 0.42, envMap: env, envMapIntensity: 0.45 }), frame: std({ roughness: 0.28, metalness: 0.72, envMap: env, envMapIntensity: 1.1 }),
    glass: new THREE.MeshPhysicalMaterial({ color: 0x8aa0ad, roughness: 0.04, metalness: 0.08, transmission: 0.72, thickness: 0.02, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide, envMap: env, envMapIntensity: 1.35, reflectivity: 0.9 }),
    frost: new THREE.MeshStandardMaterial({ color: 0xdde4e8, roughness: 0.6, transparent: true, opacity: 0.8, side: THREE.DoubleSide }),
    ceil: std({ roughness: 0.92 }), emit: new THREE.MeshBasicMaterial({ vertexColors: true }),
    cap: new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }),
  };
}

// a point on wall W at distance u from a, offset s along its normal
const P = (W, u, s) => G.add(G.add(W.a, G.mul(W.d, u)), G.mul(W.n, s));
const v3 = (p, y) => [p[0], y, p[1]];
// oriented box: centre c, axis ax (unit), length la along ax, depth lb across it, y0..y1
function obox(acc, key, col, c, ax, la, lb, y0, y1) {
  const u = G.mul(ax, la / 2), v = G.mul(G.rot90(ax), lb / 2);
  const ring = [G.sub(G.sub(c, u), v), G.sub(G.add(c, u), v), G.add(G.add(c, u), v), G.add(G.sub(c, u), v)];
  acc.prism(ring, y0, y1, { top: [key, col], bottom: [key, col], side: () => [key, col] });
}
const vquad = (acc, key, col, p, q, y0, y1, n) => { if (G.dist(p, q) > 1e-4 && y1 - y0 > 1e-4) acc.face(key, [v3(p, y0), v3(q, y0), v3(q, y1), v3(p, y1)], col, [n[0], 0, n[1]]); };

// arc-tagged wall pieces are replaced by short straight pieces on the true circle (no openings on them)
function expandArcs(S, note) {
  const out = [];
  for (const W of S.walls) {
    if (!W.arc) { out.push(W); continue; }
    if (W.openings.length) note(`wall ${W.id}: openings on an arc piece are not cut`);
    const { c, r } = W.arc, n = Math.max(2, Math.ceil(W.len / 0.08)), on = (t) => G.add(c, G.mul(G.norm(G.sub(G.lerp2(W.a, W.b, t), c)), r));
    for (let i = 0; i < n; i++) {
      const a = on(i / n), b = on((i + 1) / n), d = G.norm(G.sub(b, a)), L = G.dist(a, b);
      const w = { ...W, id: `${W.id}~${i}`, a, b, d, n: G.rot90(d), len: L, openings: [], ends: { p0: 0, m0: 0, p1: L, m1: L }, arcPart: i === 0 ? 'first' : i === n - 1 ? 'last' : 'mid' };
      w.quad = [wallPoint(w, 0, 1), wallPoint(w, L, 1), wallPoint(w, L, -1), wallPoint(w, 0, -1)]; out.push(w);
    }
  }
  return out;
}

// solid u-intervals of a wall face between [s0, s1], given holes [[u0, u1]...]
function solid(s0, s1, holes) {
  const out = []; let cur = s0;
  for (const [h0, h1] of holes.slice().sort((p, q) => p[0] - q[0])) { if (h0 > cur + 1e-4) out.push([cur, Math.min(h0, s1)]); cur = Math.max(cur, h1); }
  if (s1 > cur + 1e-4) out.push([cur, s1]);
  return out.filter(([a, b]) => b - a > 1e-4);
}
// footprint polygon of a wall between u = ua..ub, mitred where it reaches the wall's own ends
function wallPart(W, ua, ub) {
  const e = W.ends, at0 = ua <= 1e-4, at1 = ub >= W.len - 1e-4;
  return [wallPoint(W, at0 ? e.p0 : ua, 1), wallPoint(W, at1 ? e.p1 : ub, 1), wallPoint(W, at1 ? e.m1 : ub, -1), wallPoint(W, at0 ? e.m0 : ua, -1)];
}

export function buildShell(an, lights, mats) {
  const root = new THREE.Group(); root.name = 'shell';
  const storeys = []; let tris = 0;
  for (const S of an.storeys) {
    const note = (s) => { if (!an.notes.includes(s)) an.notes.push(s); };
    const acc = new Acc(), ceil = new Acc(), cap = new Acc(), coll = [];
    const room = (id) => S.rooms.find((r) => r.id === id) || null;
    const walls = expandArcs(S, note);
    const endFree = (W, P0) => !walls.some((O) => O !== W && O.id.split('~')[0] !== W.id.split('~')[0] && (G.dist(O.a, P0) < 0.03 || G.dist(O.b, P0) < 0.03 || G.distSeg(P0, O.a, O.b).d < 0.03));

    for (const W of walls) {
      if (W.kind === 'rail') { rail(acc, cap, W, coll); continue; }
      const side = (sg) => { const r = room(sg > 0 ? W.room.p : W.room.m); return (W.ext && !r) || (r && r.exterior) ? 'ext' : 'vc'; };
      const h = W.h, t = W.t;
      for (const sg of [1, -1]) {
        const key = side(sg), col = key === 'ext' ? C.ext : C.plaster, n = G.mul(W.n, sg);
        const s0 = sg > 0 ? W.ends.p0 : W.ends.m0, s1 = sg > 0 ? W.ends.p1 : W.ends.m1;
        const holes = W.openings.map((O) => [O.u0, O.u1]);
        for (const [a, b] of solid(s0, s1, holes)) vquad(acc, key, col, wallPoint(W, a, sg), wallPoint(W, b, sg), 0, h, n);
        for (const O of W.openings) {
          const a = Math.max(O.u0, s0), b = Math.min(O.u1, s1); if (b <= a) continue;
          if (O.sill > 0.001) vquad(acc, key, col, wallPoint(W, a, sg), wallPoint(W, b, sg), 0, O.sill, n);
          if (O.head < h - 0.001) vquad(acc, key, col, wallPoint(W, a, sg), wallPoint(W, b, sg), O.head, h, n);
        }
        // skirting on interior faces, broken at openings that reach the floor
        const R = room(sg > 0 ? W.room.p : W.room.m);
        if (key === 'vc' && R) for (const [a, b] of solid(s0, s1, W.openings.filter((O) => O.sill < 0.1).map((O) => [O.u0, O.u1]))) {
          const p = G.add(wallPoint(W, a, sg), G.mul(n, 0.012)), q = G.add(wallPoint(W, b, sg), G.mul(n, 0.012));
          vquad(acc, 'skirt', C.skirt, p, q, 0, 0.08, n);
          acc.face('skirt', [v3(wallPoint(W, a, sg), 0.08), v3(wallPoint(W, b, sg), 0.08), v3(q, 0.08), v3(p, 0.08)], C.skirt, [0, 1, 0]);
        }
      }
      acc.face('vc', W.quad.map((p) => v3(p, h)), C.plaster, [0, 1, 0]);
      if (endFree(W, W.a)) vquad(acc, side(1), C.plaster, wallPoint(W, W.ends.p0, 1), wallPoint(W, W.ends.m0, -1), 0, h, G.mul(W.d, -1));
      if (endFree(W, W.b)) vquad(acc, side(1), C.plaster, wallPoint(W, W.ends.p1, 1), wallPoint(W, W.ends.m1, -1), 0, h, W.d);
      for (const O of W.openings) opening(acc, cap, W, O, side);
      // plan-view section: wall solid at CUT dark, glass at CUT blue
      const cut = W.openings.filter((O) => O.sill <= CUT && O.head > CUT);
      for (const [a, b] of solid(0, W.len, cut.map((O) => [O.u0, O.u1]))) cap.face('cap', wallPart(W, a, b).map((p) => v3(p, CUT)), C.capWall, [0, 1, 0]);
      for (const O of cut) if (O.kind === 'window' || O.kind === 'sliding') cap.face('cap', [P(W, O.u0, -0.03), P(W, O.u1, -0.03), P(W, O.u1, 0.03), P(W, O.u0, 0.03)].map((p) => v3(p, CUT)), C.capGlass, [0, 1, 0]);
      // walk collision: everything except the passable part of doors, openings and the open half of sliders
      const pass = W.openings.filter((O) => O.sill < 0.3 && O.head > 1.8 && ['door', 'opening', 'sliding'].includes(O.kind)).map((O) => (O.kind === 'sliding' ? O.clear : [O.u0, O.u1]));
      for (const [a, b] of solid(0, W.len, pass)) coll.push(wallPart(W, a, b));
    }

    // ---------- floors, slab, ceilings ----------
    const wells = S.fixtures.filter((F) => F.kind === 'stair' && F.role === 'well'), flights = S.fixtures.filter((F) => F.kind === 'stair' && F.role === 'flight' && F.rise);
    const inRoom = (R) => (list) => list.filter((F) => G.polyInside(F.poly, R.poly)).map((F) => F.poly);
    for (const R of S.rooms) {
      const key = FLOOR_OF(R.type), holes = inRoom(R)(wells);
      acc.flat(key, R.poly, holes, 0, C[key], true);
      acc.flat('slab', R.poly, holes, -SLAB, C.slab, false);
      for (let i = 0; i < R.poly.length; i++) {
        const a = R.poly[i], b = R.poly[(i + 1) % R.poly.length], m = G.lerp2(a, b, 0.5), nIn = G.inwardNormal(R.poly, i);
        if (!S.roomAt(G.add(m, G.mul(nIn, -0.05)))) vquad(acc, 'slab', C.slab, a, b, -SLAB, 0, G.mul(nIn, -1));
      }
      if (R.exterior) continue;
      ceil.flat('ceil', R.poly, inRoom(R)(flights), S.ceil, C.ceil, false);
      if (lights.some((L) => L.storey === S.id && L.room === R.id && L.kind === 'cove')) cove(ceil, R, S.ceil);
    }
    for (const L of lights) if (L.storey === S.id && L.kind === 'downlight') {
      const ring = []; for (let k = 0; k < 8; k++) ring.push([L.x + Math.cos((k * Math.PI) / 4) * 0.07, L.z + Math.sin((k * Math.PI) / 4) * 0.07]);
      ceil.face('emit', ring.map((p) => v3(p, S.ceil - 0.004)), DOWN, [0, -1, 0]);
    }

    // ---------- meshes ----------
    const group = new THREE.Group(); group.name = `storey-${S.id}`; group.position.y = S.level;
    const sm = Object.fromEntries(Object.entries(mats).map(([k, m]) => { const c = m.clone(); c.onBeforeCompile = m.onBeforeCompile; c.customProgramCacheKey = m.customProgramCacheKey; return [k, c]; }));   // per storey: clipping and fading
    const mk = (A, parent, prefix) => { for (const k of A.keys()) { const g = A.geometry(k); if (!g) continue; tris += g.attributes.position.count / 3; const me = new THREE.Mesh(g, sm[k]); me.name = `${prefix}-${k}`; me.userData.key = k; if (k === 'glass' || k === 'frost') me.renderOrder = 2; parent.add(me); } };
    const shell = new THREE.Group(); shell.name = `${S.id}-shell`; mk(acc, shell, S.id);
    const cg = new THREE.Group(); cg.name = `${S.id}-ceiling`; mk(ceil, cg, `${S.id}-ceil`);
    const capG = new THREE.Group(); capG.name = `${S.id}-cap`; mk(cap, capG, `${S.id}-plancap`); capG.visible = false; capG.userData.noExport = true;
    group.add(shell, cg, capG); root.add(group);
    storeys.push({ S, group, shell, ceil: cg, cap: capG, mats: sm, coll, walls });
  }
  return { root, storeys, tris: Math.round(tris) };
}

// plan-view section on/off for one storey (clips its walls, glass and frames at CUT)
export function setCut(st, on) {
  const plane = new THREE.Plane(new THREE.Vector3(0, -1, 0), st.S.level + CUT);
  for (const k of CLIPPED) if (st.mats[k]) { st.mats[k].clippingPlanes = on ? [plane] : null; st.mats[k].needsUpdate = true; }
  st.cap.visible = on;
}

// ---------- openings ----------
function opening(acc, cap, W, O, side) {
  const t = W.t, mid = (O.u0 + O.u1) / 2, ax = W.d, nIn = side(1) === 'vc' || side(-1) === 'vc' ? 'vc' : 'ext';
  const col = nIn === 'ext' ? C.ext : C.plaster;
  // reveals: jambs, soffit, sill
  vquad(acc, nIn, col, P(W, O.u0, t / 2), P(W, O.u0, -t / 2), O.sill, O.head, W.d);
  vquad(acc, nIn, col, P(W, O.u1, t / 2), P(W, O.u1, -t / 2), O.sill, O.head, G.mul(W.d, -1));
  const span = [P(W, O.u0, t / 2), P(W, O.u1, t / 2), P(W, O.u1, -t / 2), P(W, O.u0, -t / 2)];
  if (O.head < W.h - 0.001) acc.face(nIn, span.map((p) => v3(p, O.head)), col, [0, -1, 0]);
  if (O.sill > 0.001) acc.face(nIn, span.map((p) => v3(p, O.sill)), col, [0, 1, 0]);
  if (O.kind === 'door') {
    const lin2 = (u, w, y0, y1) => obox(acc, 'trim', C.trim, P(W, u, 0), ax, w, t + 0.02, y0, y1);
    lin2(O.u0 + 0.02, 0.04, 0, O.head); lin2(O.u1 - 0.02, 0.04, 0, O.head); lin2(mid, O.w, O.head - 0.04, O.head);
    for (const sg of [1, -1]) {
      const s = sg * (t / 2 + 0.008), arch = (u, w, y0, y1) => obox(acc, 'trim', C.trim, P(W, u, s), ax, w, 0.016, y0, y1);
      arch(O.u0 - 0.035, 0.07, 0, O.head + 0.07); arch(O.u1 + 0.035, 0.07, 0, O.head + 0.07); arch(mid, O.w + 0.14, O.head, O.head + 0.07);
    }
    if (O.side) {                                                   // the leaf, open OPEN_DEG on its swing side, plus its swing arc in the plan cap
      const Lf = O.w - 0.08, a = (OPEN_DEG * Math.PI) / 180, sn = G.mul(W.n, O.side);
      const hp = G.add(G.add(O.hinge, G.mul(O.closed, 0.04)), G.mul(sn, -0.02));
      const dir = G.add(G.mul(O.closed, Math.cos(a)), G.mul(sn, Math.sin(a)));
      obox(acc, 'door', C.door, G.add(hp, G.mul(dir, Lf / 2)), dir, Lf, 0.04, 0.01, O.head - 0.05);
      obox(acc, 'frame', C.frame, G.add(hp, G.mul(dir, Lf - 0.07)), dir, 0.12, 0.08, 0.98, 1.0);
      const arc = []; for (let k = 0; k <= 16; k++) { const b = (a * k) / 16; arc.push(G.add(G.mul(O.closed, Math.cos(b)), G.mul(sn, Math.sin(b)))); }
      for (let k = 0; k < 16; k++) cap.face('cap', [G.add(hp, G.mul(arc[k], Lf - 0.012)), G.add(hp, G.mul(arc[k + 1], Lf - 0.012)), G.add(hp, G.mul(arc[k + 1], Lf + 0.012)), G.add(hp, G.mul(arc[k], Lf + 0.012))].map((p) => v3(p, 0.03)), C.swing, [0, 1, 0]);
    } else if (O.op === 'rollup') {                                // roll-up: the drum above the head, on the garage side
      const sg = W.room.p && !W.room.m ? 1 : W.room.m && !W.room.p ? -1 : 1;
      obox(acc, 'frame', C.frame, P(W, mid, sg * (t / 2 + 0.2)), ax, O.w + 0.1, 0.36, O.head, Math.min(W.h, O.head + 0.36));
    }
    return;
  }
  if (O.kind === 'opening') return;
  // windows and sliders: an outer frame on the wall centre, then glass
  const fr = (u, w, y0, y1, s = 0, dep = 0.07) => obox(acc, 'frame', C.frame, P(W, u, s), ax, w, dep, y0, y1);
  fr(O.u0 + 0.025, 0.05, O.sill, O.head); fr(O.u1 - 0.025, 0.05, O.sill, O.head); fr(mid, O.w, O.head - 0.05, O.head); fr(mid, O.w, O.sill, O.sill + 0.05);
  const gkey = O.glass === 'frosted' ? 'frost' : 'glass';
  if (O.kind === 'window') {
    const n = Math.max(1, Math.ceil((O.w - 0.1) / 1.25)), pw = (O.w - 0.1) / n;
    for (let i = 1; i < n; i++) fr(O.u0 + 0.05 + pw * i, 0.04, O.sill, O.head, 0, 0.06);
    if (O.glass === 'louvre') for (let y = O.sill + 0.07; y < O.head - 0.1; y += 0.11) obox(acc, 'frost', C.glass, P(W, mid, 0), ax, O.w - 0.1, 0.09, y, y + 0.06);
    else obox(acc, gkey, C.glass, P(W, mid, 0), ax, O.w - 0.1, 0.012, O.sill + 0.05, O.head - 0.05);
    return;
  }
  // sliding: two panels on two tracks, the second slid open over the first
  const pw = (O.w - 0.1) / 2 + 0.04, a0 = O.u0 + 0.05, slide = 0.12;
  const panel = (u0, s) => {
    const um = u0 + pw / 2; fr(u0 + 0.025, 0.05, O.sill + 0.05, O.head - 0.05, s, 0.04); fr(u0 + pw - 0.025, 0.05, O.sill + 0.05, O.head - 0.05, s, 0.04);
    fr(um, pw, O.sill + 0.05, O.sill + 0.1, s, 0.04); fr(um, pw, O.head - 0.1, O.head - 0.05, s, 0.04);
    obox(acc, gkey, C.glass, P(W, um, s), ax, pw - 0.1, 0.01, O.sill + 0.1, O.head - 0.1);
  };
  panel(a0, -0.03); panel(a0 + slide, 0.03);
  O.clear = [a0 + slide + pw, O.u1 - 0.05];
}

// ---------- rails: curb, glass, handrail, posts ----------
function rail(acc, cap, W, coll) {
  const mid = G.lerp2(W.a, W.b, 0.5), h = W.h;
  obox(acc, 'ext', C.ext, mid, W.d, W.len, W.t, 0, 0.06);
  obox(acc, 'glass', C.glass, mid, W.d, W.len, 0.016, 0.06, h - 0.05);
  obox(acc, 'frame', C.frame, mid, W.d, W.len + (W.arcPart ? 0.004 : 0), 0.06, h - 0.05, h);
  if (!W.arcPart || W.arcPart === 'first') obox(acc, 'frame', C.frame, W.a, W.d, 0.05, 0.05, 0, h);
  if (!W.arcPart || W.arcPart === 'last') obox(acc, 'frame', C.frame, W.b, W.d, 0.05, 0.05, 0, h);
  cap.face('cap', W.quad.map((p) => v3(p, h + 0.004)), C.capRail, [0, 1, 0]);
  coll.push(W.quad);
}

// ---------- cove: an emissive ring just inside the walls, with a short fascia ----------
function cove(ceil, R, y) {
  const A = G.inset(R.poly, 0.2), B = G.inset(R.poly, 0.48);
  if (Math.sign(G.area(B)) !== Math.sign(G.area(R.poly)) || Math.abs(G.area(B)) < 2) return;
  for (let i = 0; i < A.length; i++) {
    const j = (i + 1) % A.length;
    ceil.face('emit', [A[i], A[j], B[j], B[i]].map((p) => v3(p, y - 0.004)), COVE, [0, -1, 0]);
    const nIn = G.inwardNormal(B, i);
    vquad(ceil, 'ceil', C.ceil, B[i], B[j], y - 0.16, y - 0.004, nIn);
  }
}
