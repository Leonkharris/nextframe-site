// plancore: reads a plan.json (PLAN_SCHEMA.md) into resolved geometry every other module shares. No three.js.
// analyze(plan) -> { storeys: [S], bbox, listing, notes }
//   S = { id, name, level, ceil, walls: [W], openings: [O], rooms: [R], fixtures: [F], stair, source }
//   W = wall with direction d, right-hand normal n (z-down plan), mitred side ends {p0, p1, m0, m1} (u along a->b), side rooms
//   O = opening with u0/u1 on its wall, hinge/swing side, the rooms on either side
//   R = room with simplified polygon, area, visual centre;   F = fixture footprint (poly, rect, front) + its room
// Defaults for missing values are listed in `notes` (they are interpretations, never silent).
import * as G from './geom.js';

const DEF = { ceil: 2.7, doorHead: 2.1, winSill: 0.9, winHead: 2.4, slideHead: 2.5, railH: 1.1 };
export const OUTDOOR = new Set(['balcony', 'terrace']);
export const WET = new Set(['kitchen', 'bathroom', 'powder', 'utility', 'laundry', 'maid']);

export function analyze(plan) {
  const notes = [];
  const note = (s) => { if (!notes.includes(s)) notes.push(s); };
  const storeys = plan.storeys.map((s, i) => storey(plan, s, i, note));
  // a stair fixture whose storey has another storey above it rises to it; the stair on the upper storey (same place) is its well
  for (const S of storeys) for (const f of S.fixtures.filter((f) => f.kind === 'stair')) {
    const up = storeys.filter((o) => o.level > S.level + 0.5).sort((a, b) => a.level - b.level)[0];
    const down = storeys.filter((o) => o.level < S.level - 0.5).sort((a, b) => b.level - a.level)[0];
    const over = (o) => o && o.fixtures.some((g) => g.kind === 'stair' && G.pip(f.centre, g.poly));
    f.role = over(down) ? 'well' : 'flight';
    f.rise = up ? up.level - S.level : null;      // null: no storey above on this sheet -> the flight is cut off
  }
  const all = storeys.flatMap((S) => S.walls.flatMap((w) => [w.a, w.b]));
  return { storeys, bbox: G.bbox(all), listing: plan.listing || {}, notes, source: plan.source || null };
}

function storey(plan, s, idx, note) {
  let ceil = s.ceiling_m;
  if (!(ceil > 1.8)) { ceil = DEF.ceil; note(`storey ${s.id}: ceiling_m missing, ${DEF.ceil} m used`); }
  const S = { id: String(s.id), name: s.name || s.id, level: s.level_m || 0, ceil, idx, source: s.source || plan.source || null, walls: [], openings: [], rooms: [], fixtures: [] };
  // ---------- rooms ----------
  for (const r of s.rooms || []) {
    const poly = G.simplify(r.poly);
    const R = { id: r.id, type: r.type || 'other', name: r.name || r.id, poly, raw: r.poly, area: Math.abs(G.area(poly)), bbox: G.bbox(poly), storey: S.id };
    R.exterior = OUTDOOR.has(R.type); R.centre = G.visualCentre(poly);
    S.rooms.push(R);
  }
  S.roomAt = (p) => S.rooms.find((r) => G.pip(p, r.poly)) || null;
  // ---------- walls ----------
  for (const w of s.walls || []) {
    const a = w.a, b = w.b, d = G.norm(G.sub(b, a)), L = G.dist(a, b);
    const rail = w.kind === 'rail';
    const W = { id: w.id, a, b, d, n: G.rot90(d), len: L, t: w.t || (rail ? 0.08 : 0.15), ext: !!w.ext, kind: rail ? 'rail' : 'wall', arc: w.arc || null, openings: [],
      h: rail ? (w.h || DEF.railH) : ceil, ends: { p0: 0, m0: 0, p1: L, m1: L } };
    if (rail && !w.h) note(`rail ${w.id}: h missing, ${DEF.railH} m used`);
    S.walls.push(W);
  }
  mitre(S.walls);
  for (const W of S.walls) W.quad = [wallPoint(W, W.ends.p0, 1), wallPoint(W, W.ends.p1, 1), wallPoint(W, W.ends.m1, -1), wallPoint(W, W.ends.m0, -1)];
  for (const W of S.walls) {                                         // which room lies on each side (+n / -n)
    const side = (sg) => { for (const t of [0.5, 0.25, 0.75, 0.1, 0.9]) { const r = S.roomAt(G.add(G.lerp2(W.a, W.b, t), G.mul(W.n, sg * (W.t / 2 + 0.06)))); if (r) return r.id; } return null; };
    W.room = { p: side(1), m: side(-1) };
  }
  // ---------- openings ----------
  for (const o of s.openings || []) {
    const W = S.walls.find((w) => w.id === o.wall);
    if (!W) { note(`opening on unknown wall ${o.wall} skipped`); continue; }
    const kind = o.kind;
    let sill = o.sill, head = o.head;
    if (kind === 'door' || kind === 'opening') { sill = 0; if (!(head > 0)) { head = o.op === 'rollup' ? 2.4 : DEF.doorHead; note(`${kind} on ${W.id}: head missing, ${head} m used`); } }
    else if (kind === 'sliding') { sill = sill ?? 0; if (!(head > 0)) { head = DEF.slideHead; note(`sliding on ${W.id}: head missing, ${DEF.slideHead} m used`); } }
    else { if (sill == null) { sill = DEF.winSill; note(`window on ${W.id}: sill missing, ${DEF.winSill} m used`); } if (!(head > 0)) { head = DEF.winHead; note(`window on ${W.id}: head missing, ${DEF.winHead} m used`); } }
    head = Math.min(head, W.h);
    let glass = o.glass || 'full';
    if (!['full', 'frosted', 'louvre'].includes(glass)) { note(`glass "${glass}" is not a schema value: drawn as clear glass`); glass = 'full'; }
    const u0 = Math.max(0, o.at), u1 = Math.min(W.len, o.at + o.w);
    const O = { wall: W.id, W, kind, u0, u1, w: u1 - u0, sill, head, glass, op: o.op || null, swing: o.swing || 'none' };
    O.p0 = G.add(W.a, G.mul(W.d, u0)); O.p1 = G.add(W.a, G.mul(W.d, u1)); O.mid = G.lerp2(O.p0, O.p1, 0.5);
    O.rooms = { p: W.room.p, m: W.room.m };
    const sideRoom = (sg) => S.roomAt(G.add(O.mid, G.mul(W.n, sg * (W.t / 2 + 0.06))));
    O.rooms = { p: sideRoom(1)?.id ?? W.room.p, m: sideRoom(-1)?.id ?? W.room.m };
    const m = /^(in|out)-(left|right)$/.exec(O.swing);
    if (kind === 'door' && m) {
      O.side = m[1] === 'in' ? 1 : -1;                                   // in = right-hand side of a->b = +n
      O.hingeU = m[2] === 'left' ? u0 : u1;
      O.closed = m[2] === 'left' ? W.d : G.mul(W.d, -1);                 // leaf direction when shut, from the hinge
      O.hinge = G.add(G.add(W.a, G.mul(W.d, O.hingeU)), G.mul(W.n, O.side * W.t / 2));
      O.swingRoom = O.side > 0 ? O.rooms.p : O.rooms.m;
    } else O.side = 0;
    W.openings.push(O); S.openings.push(O);
  }
  for (const W of S.walls) W.openings.sort((p, q) => p.u0 - q.u0);
  // ---------- fixtures ----------
  const inWall = (p, pad = 0) => S.walls.some((W) => { const r = G.distSeg(p, W.a, W.b); return r.d < W.t / 2 + pad && r.t > 0 && r.t < 1; });
  S.inWall = inWall;
  const free = (p) => !inWall(p, 0.01) && !!S.roomAt(p);
  for (const f of s.fixtures || []) S.fixtures.push(fixture(f, S, free, note));
  return S;
}

// ---------- mitred wall ends: each side line ends where it meets the facing side of the neighbouring wall ----------
function mitre(walls) {
  const near = (p, q) => G.dist(p, q) < 0.02;
  for (const W of walls) {
    if (W.arc) continue;
    for (const end of [0, 1]) {
      const P = end ? W.b : W.a, out = end ? G.mul(W.d, -1) : W.d;       // out = from P along W
      const rays = [];
      for (const O of walls) {
        if (O === W) continue;
        if (near(O.a, P)) rays.push({ e: O.d, t: O.t });
        else if (near(O.b, P)) rays.push({ e: G.mul(O.d, -1), t: O.t });
        else { const r = G.distSeg(P, O.a, O.b); if (r.d < 0.02 && r.t > 0.001 && r.t < 0.999) { rays.push({ e: O.d, t: O.t }); rays.push({ e: G.mul(O.d, -1), t: O.t }); } }
      }
      if (!rays.length) continue;
      if (rays.some((r) => G.dot(r.e, out) < -0.999)) continue;          // a straight continuation: butt joint, no mitre
      const th = (v) => Math.atan2(v[1], v[0]), base = th(out);
      const rel = (v) => { let a = th(v) - base; while (a <= 1e-6) a += Math.PI * 2; while (a > Math.PI * 2) a -= Math.PI * 2; return a; };
      rays.sort((p, q) => rel(p.e) - rel(q.e));
      const next = rays[0], prev = rays[rays.length - 1], r = G.rot90(out);
      const cut = (sg, nb, nsg) => {                                     // side sg of W meets side nsg of neighbour nb
        const M = G.lineX(G.add(P, G.mul(r, sg * W.t / 2)), out, G.add(P, G.mul(G.rot90(nb.e), nsg * nb.t / 2)), nb.e);
        if (!M) return null;
        const u = G.dot(G.sub(M, P), out);
        return Math.max(-Math.max(W.t, nb.t) * 1.5, Math.min(W.len / 2, u));
      };
      const uNext = cut(1, next, -1), uPrev = cut(-1, prev, 1);
      // side +r faces `next`; +r is +n at the a end, -n at the b end
      const setSide = (sgN, u) => { if (u == null) return; if (end === 0) W.ends[sgN > 0 ? 'p0' : 'm0'] = u; else W.ends[sgN > 0 ? 'p1' : 'm1'] = W.len - u; };
      setSide(end === 0 ? 1 : -1, uNext); setSide(end === 0 ? -1 : 1, uPrev);
    }
  }
}

// ---------- fixtures: a footprint polygon, an oriented rect when it is one, and the side it is used from ----------
const AT_SIZE = { wc: [0.4, 0.7], basin: [0.5, 0.42], fridge: [0.72, 0.7], sink: [0.8, 0.5], hob: [0.6, 0.5], vanity: [0.8, 0.55], tub: [0.75, 1.7], shower: [0.9, 0.9], closet: [1.2, 0.6] };
const DEF_H = { kitchen_counter: 0.9, island: 0.9, sink: 0.9, hob: 0.9, fridge: 1.85, wc: 0.78, basin: 0.86, vanity: 0.86, tub: 0.55, shower: 2.0, closet: 2.4, stair: 0, ac_ledge: 0.1 };
function fixture(f, S, free, note) {
  const F = { kind: f.kind, raw: f, h: f.h ?? DEF_H[f.kind] ?? 0.9 };
  if (f.poly) {
    F.poly = G.simplify(f.poly);
    F.centre = G.centroid(F.poly);
    F.rect = asRect(F.poly);
    // open edges: a point just outside the edge is free floor (not wall, inside a room)
    F.open = F.poly.map((a, i) => { const b = F.poly[(i + 1) % F.poly.length], n = G.inwardNormal(F.poly, i); return free(G.add(G.lerp2(a, b, 0.5), G.mul(n, -0.12))); });
  } else if (f.at) {
    const [w, d] = AT_SIZE[f.kind] || [0.5, 0.5];
    let front;
    if (f.rot != null) { const a = (f.rot * Math.PI) / 180; front = [-Math.cos(a), -Math.sin(a)]; }       // rot = bowl -> tank, front = away from the tank
    else {                                                                 // back to the nearest wall face
      let best = null;
      for (const W of S.walls) { const r = G.distSeg(f.at, W.a, W.b); if (r.t > 0 && r.t < 1 && (!best || r.d < best.d)) best = { d: r.d, W }; }
      front = best ? G.mul(best.W.n, Math.sign(G.dot(G.sub(f.at, best.W.a), best.W.n)) || 1) : [0, 1];
      if (f.kind !== 'basin' || !best) note(`${f.kind} at ${f.at}: no rot, faced away from the nearest wall`);
    }
    F.rect = { x: f.at[0], z: f.at[1], w, d, ry: G.ryFacing(front) };
    F.poly = G.rectCorners(F.rect); F.centre = f.at.slice(); F.front = front;
  }
  const room = S.roomAt(F.centre) || S.rooms.find((r) => F.poly.some((p) => G.pip(p, r.poly)));
  F.room = room ? room.id : null;
  if (F.rect && !F.front) {                                               // front = the longest open edge (closets, vanities, tubs)
    const c = G.rectCorners(F.rect); let best = -1;
    for (let i = 0; i < 4; i++) {
      const a = c[i], b = c[(i + 1) % 4], m = G.lerp2(a, b, 0.5), n = G.norm(G.sub(m, [F.rect.x, F.rect.z])), L = G.dist(a, b);
      const ok = free(G.add(m, G.mul(n, 0.12)));
      const score = (ok ? 10 : 0) + L;
      if (score > best) { best = score; F.front = n; }
    }
    // re-express the rect with its front as local +z
    const L1 = G.dist(c[0], c[1]), L2 = G.dist(c[1], c[2]), along = Math.abs(G.dot(G.rectAxes(F.rect).u, F.front)) > 0.7;
    F.rect = { x: F.rect.x, z: F.rect.z, w: along ? L2 : L1, d: along ? L1 : L2, ry: G.ryFacing(F.front) };
  }
  return F;
}
// a 4-corner right-angled polygon -> oriented rect {x, z, w, d, ry} (w along its first edge), else null
function asRect(poly) {
  if (poly.length !== 4) return null;
  for (let i = 0; i < 4; i++) { const a = G.sub(poly[(i + 1) % 4], poly[i]), b = G.sub(poly[(i + 2) % 4], poly[(i + 1) % 4]); if (Math.abs(G.dot(G.norm(a), G.norm(b))) > 0.02) return null; }
  const c = G.lerp2(poly[0], poly[2], 0.5), e = G.sub(poly[1], poly[0]);
  return { x: c[0], z: c[1], w: G.len(e), d: G.dist(poly[1], poly[2]), ry: -Math.atan2(e[1], e[0]) };
}
// u -> point on a wall side (sg = +1 / -1 for the +n / -n face)
export const wallPoint = (W, u, sg = 0) => G.add(G.add(W.a, G.mul(W.d, u)), G.mul(W.n, sg * W.t / 2));
