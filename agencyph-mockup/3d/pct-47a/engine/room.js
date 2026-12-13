// room: one room's furnishing workspace. In: a resolved storey S and room R (plancore.js). Out: a 5 cm grid of the room
// (free / wall / fixture / outside), keep-clear zones (door fronts + swings, fixture fronts, full-height glass, fronts of
// placed wardrobes), the wall runs pieces can stand against, and place() that refuses anything breaking a hard rule:
// outside the room, overlapping, in a zone, or cutting the 0.8 m path between two doors that the empty room had.
import * as G from './geom.js';
import { wallPoint } from './plancore.js';
import { Grid, edt, label } from './grid.js';

export const RES = 0.05, PATH_R = 0.4, DOOR_CLEAR = 0.9;
export const Z = { DOOR: 1, FIX: 2, GLASS: 4, PIECE: 8 };
const PASSAGE = new Set(['door', 'sliding', 'opening']);
const FIX_FRONT = { closet: 0.7, vanity: 0.6, basin: 0.6, wc: 0.6, tub: 0.6, shower: 0.6, fridge: 0.9, kitchen_counter: 0.9, island: 0.6, stair: 0.9 };

export class RoomCtx {
  constructor(S, R) {
    this.S = S; this.R = R; this.pieces = []; this.dropped = [];
    const g = (this.g = new Grid(R.bbox, RES, 0.15)), n = g.n;
    this.state = new Uint8Array(n); this.zone = new Uint8Array(n); this.fixId = new Int16Array(n).fill(-1);
    this.occ = new Int16Array(n).fill(-1); this.rug = new Int16Array(n).fill(-1); this.zl = [];
    this.walls = S.walls.filter((W) => { const b = G.bbox(W.quad); return b.x1 > R.bbox.x0 - 0.3 && b.x0 < R.bbox.x1 + 0.3 && b.z1 > R.bbox.z0 - 0.3 && b.z0 < R.bbox.z1 + 0.3; });
    const fx = S.fixtures.map((F) => ({ F, b: G.bbox(F.poly) }));
    for (let c = 0; c < n; c++) {
      const i = c % g.nx, j = (c - i) / g.nx, p = [g.cx(i), g.cz(j)];
      if (!G.pip(p, R.poly)) continue;
      if (S.inWall(p, 0.005)) { this.state[c] = 2; continue; }
      this.state[c] = fx.some(({ F, b }) => p[0] >= b.x0 && p[0] <= b.x1 && p[1] >= b.z0 && p[1] <= b.z1 && G.pip(p, F.poly)) ? 3 : 1;
    }
    // ---------- doors / sliding / cased openings into this room ----------
    this.doors = S.openings.filter((O) => PASSAGE.has(O.kind) && (O.rooms.p === R.id || O.rooms.m === R.id)).map((O) => {
      const sg = O.rooms.p === R.id ? 1 : -1, nIn = G.mul(O.W.n, sg), zc = G.add(O.mid, G.mul(nIn, O.W.t / 2 + DOOR_CLEAR / 2));
      return { O, sg, nIn, point: G.add(O.mid, G.mul(nIn, O.W.t / 2 + 0.6)), zone: { x: zc[0], z: zc[1], w: O.w, d: DOOR_CLEAR, ry: G.ryFacing(nIn) } };
    });
    for (const D of this.doors) {
      this.mark(D.zone, Z.DOOR);
      const O = D.O;
      if (O.side && O.swingRoom === R.id) this.markPoly(G.sector(O.hinge, O.closed, G.mul(O.W.n, O.side), O.w), Z.DOOR);
    }
    // windows down to the floor and sliding doors: only low pieces in front of them
    this.glass = [];
    for (const O of S.openings) {
      if (!((O.kind === 'window' && O.sill <= 0.15) || O.kind === 'sliding')) continue;
      if (O.rooms.p !== R.id && O.rooms.m !== R.id) continue;
      const sg = O.rooms.p === R.id ? 1 : -1, nIn = G.mul(O.W.n, sg), c = G.add(O.mid, G.mul(nIn, O.W.t / 2 + 0.25));
      const zr = { x: c[0], z: c[1], w: O.w, d: 0.5, ry: G.ryFacing(nIn) }; this.mark(zr, Z.GLASS); this.glass.push({ O, nIn, zr });
    }
    // fixture fronts (the side a closet / counter / WC is used from)
    S.fixtures.forEach((F, k) => {
      const dep = FIX_FRONT[F.kind]; if (!dep) return;
      if (F.room !== R.id && !F.poly.some((p) => G.pip(p, R.poly))) return;
      if (F.front && F.rect) { const c = G.add([F.rect.x, F.rect.z], G.mul(F.front, F.rect.d / 2 + dep / 2)); this.mark({ x: c[0], z: c[1], w: F.rect.w, d: dep, ry: G.ryFacing(F.front) }, Z.FIX, k); }
      else if (F.open) F.poly.forEach((a, i) => {
        if (!F.open[i]) return; const b = F.poly[(i + 1) % F.poly.length], o = G.mul(G.inwardNormal(F.poly, i), -1), c = G.add(G.lerp2(a, b, 0.5), G.mul(o, dep / 2));
        this.mark({ x: c[0], z: c[1], w: G.dist(a, b), d: dep, ry: G.ryFacing(o) }, Z.FIX, k);
      });
    });
    this.runs = runs(S, R, this.doors);
    this.lines = lines(this.runs);
    // ---------- passages: door points + open-plan edges; which pairs the empty room connects ----------
    this.passages = this.doors.map((D) => ({ p: D.point, door: D }));
    for (const e of openEdges(S, R)) this.passages.push({ p: e.p, open: e });
    const base = this.passMap(false), lab = label(base, g.nx, g.nz);
    for (const P of this.passages) P.cells = g.cells(P.p[0] - 0.35, P.p[1] - 0.35, P.p[0] + 0.35, P.p[1] + 0.35, (x, z) => G.dist([x, z], P.p) <= 0.35).filter((c) => base[c]);
    this.pairs = [];
    for (let a = 0; a < this.passages.length; a++) for (let b = a + 1; b < this.passages.length; b++) {
      const la = new Set(this.passages[a].cells.map((c) => lab[c])); if (this.passages[b].cells.some((c) => la.has(lab[c]))) this.pairs.push([a, b]);
    }
    this.planPairs = this.passages.length * (this.passages.length - 1) / 2;
    // fixture fronts the empty room reaches from a door/passage must stay reachable (a bed must not wall off the closet)
    const L0 = new Set(this.passages.flatMap((P) => P.cells.map((c) => lab[c])));
    this.fronts = this.zl.filter((z) => z.bit === Z.FIX).map((z) => { const b = G.bbox(z.poly); return this.g.cells(b.x0, b.z0, b.x1, b.z1, (x, zz) => G.pip([x, zz], z.poly)).filter((c) => base[c]); })
      .filter((cs) => cs.some((c) => L0.has(lab[c])));
  }
  mark(rect, bit, fix = -1) { return this.markPoly(G.rectCorners(rect), bit, fix); }
  markPoly(poly, bit, fix = -1) {
    const z = { poly, bit, fix }, b = G.bbox(poly); this.zl.push(z);
    for (const c of this.g.cells(b.x0, b.z0, b.x1, b.z1, (x, zz) => G.pip([x, zz], poly))) if (this.state[c]) { this.zone[c] |= bit; if (fix >= 0) this.fixId[c] = fix; }
    return z;
  }
  // exact test with the real shapes (the grid above only pre-filters): walls, fixtures, room outline, zones, other pieces
  exact(rect, o) {
    const P = G.rectCorners(rect, -0.002), layer = o.layer || 'floor';
    if (!G.polyInside(P, this.R.poly)) return 'outside room';
    for (const W of this.walls) if (G.polysOverlap(P, W.quad)) return 'wall';
    for (const F of this.S.fixtures) if (G.polysOverlap(P, F.poly)) return 'fixture';
    for (const z of this.zl) {
      if (!G.polysOverlap(P, z.poly)) continue;
      if (z.bit === Z.DOOR) return 'door zone';
      if (layer === 'rug') continue;
      if (z.bit === Z.FIX && z.fix !== o.fix && !((o.exempt || 0) & Z.FIX)) return 'fixture front';
      if (z.bit === Z.PIECE) return 'front of a piece';
      if (z.bit === Z.GLASS && (o.h || 1) > 0.6 && !o.glassOK && !((o.exempt || 0) & Z.GLASS)) return 'blocks glass';
    }
    for (const p of this.pieces) if (p.layer === layer && (layer === 'floor' || layer === 'rug') && G.polysOverlap(P, G.rectCorners(p))) return 'overlap';
    return null;
  }
  cover(rect, inset = 0.01) { const b = G.bbox(G.rectCorners(rect)); return this.g.cells(b.x0, b.z0, b.x1, b.z1, (x, z) => G.inRect([x, z], rect, -inset)); }
  passMap(withPieces) {
    const n = this.g.n, obst = new Uint8Array(n);
    for (let c = 0; c < n; c++) obst[c] = this.state[c] !== 1 || (withPieces && this.occ[c] >= 0) ? 1 : 0;
    const d = edt(obst, this.g.nx, this.g.nz), ok = new Uint8Array(n);
    for (let c = 0; c < n; c++) ok[c] = d[c] * RES >= PATH_R ? 1 : 0;
    return ok;
  }
  pathsOK() {
    if (!this.pairs.length && !this.fronts.length) return true;
    const ok = this.passMap(true), lab = label(ok, this.g.nx, this.g.nz);
    const L0 = new Set(this.passages.flatMap((P) => P.cells.filter((c) => ok[c]).map((c) => lab[c])));
    if (!this.fronts.every((cs) => cs.some((c) => ok[c] && L0.has(lab[c])))) return false;
    return this.pairs.every(([a, b]) => { const la = new Set(this.passages[a].cells.filter((c) => ok[c]).map((c) => lab[c])); return this.passages[b].cells.some((c) => ok[c] && la.has(lab[c])); });
  }
  // why a rect cannot go here (null = it can). o: {layer, h, exempt: zone bits ignored, fix: fixture index whose front is ok, glassOK}
  why(rect, o = {}) {
    const layer = o.layer || 'floor';
    for (const c of this.cover(rect)) {
      const st = this.state[c];
      if (st !== 1) return st === 2 ? 'wall' : st === 3 ? 'fixture' : 'outside room';
      if (layer === 'rug') { if (this.zone[c] & Z.DOOR) return 'door zone'; if (this.rug[c] >= 0) return 'overlap'; continue; }
      if (this.occ[c] >= 0) return 'overlap';
      const z = this.zone[c] & ~(o.exempt || 0);
      if (z & Z.DOOR) return 'door zone';
      if (z & Z.FIX && this.fixId[c] !== o.fix) return 'fixture front';
      if (z & Z.PIECE) return 'front of a piece';
      if (z & Z.GLASS && (o.h || 1) > 0.6 && !o.glassOK) return 'blocks glass';
    }
    return this.exact(rect, o);
  }
  // try candidates in order; first that fits (and keeps the paths) is placed. Returns the piece or null (reason in this.last)
  put(spec, cands, o = {}) {
    const tally = {};
    for (const r of cands) {
      const p = { ...spec, ...r, storey: this.S.id, room: this.R.id, layer: spec.layer || 'floor' };
      for (const k of ['run', 'u', 's']) if (k in p) { const v = p[k]; delete p[k]; Object.defineProperty(p, k, { value: v, enumerable: false }); }
      const why = this.why(p, { ...o, layer: p.layer, h: p.h });
      if (why) { tally[why] = (tally[why] || 0) + 1; continue; }
      if (p.front && !this.frontOK(p)) { tally['its front is blocked'] = (tally['its front is blocked'] || 0) + 1; continue; }
      const w2 = this.commit(p);
      if (w2) { tally[w2] = (tally[w2] || 0) + 1; continue; }
      return p;
    }
    this.last = Object.entries(tally).sort((a, b) => b[1] - a[1])[0]?.[0] || 'no candidate spot';
    return null;
  }
  frontOK(p) {
    const fr = frontRect(p), P = G.rectCorners(fr, -0.002);
    if (this.cover(fr).some((c) => this.state[c] !== 1 || this.occ[c] >= 0)) return false;
    return !this.walls.some((W) => G.polysOverlap(P, W.quad)) && !this.S.fixtures.some((F) => G.polysOverlap(P, F.poly)) && !this.pieces.some((q) => q.layer === 'floor' && G.polysOverlap(P, G.rectCorners(q)));
  }
  commit(p) {
    const undo = [], idx = this.pieces.length, arr = p.layer === 'rug' ? this.rug : p.layer === 'floor' ? this.occ : null;
    if (arr) for (const c of this.cover(p)) { undo.push([arr, c, arr[c]]); arr[c] = idx; }
    let z = null;
    if (p.front) {
      const poly = G.rectCorners(frontRect(p)), b = G.bbox(poly); z = { poly, bit: Z.PIECE, fix: -1 }; this.zl.push(z);
      for (const c of this.g.cells(b.x0, b.z0, b.x1, b.z1, (x, zz) => G.pip([x, zz], poly))) if (this.state[c] === 1) { undo.push([this.zone, c, this.zone[c]]); this.zone[c] |= Z.PIECE; }
    }
    const back = () => { for (const [a, c, v] of undo.slice().reverse()) a[c] = v; if (z) this.zl.splice(this.zl.indexOf(z), 1); };
    if (p.layer === 'floor' && !this.pathsOK()) { back(); return 'blocks a path (door to door or to a fixture front)'; }
    Object.defineProperty(p, '_back', { value: back, enumerable: false }); this.pieces.push(p); return null;
  }
  unput(p) { const k = this.pieces.lastIndexOf(p); if (k < 0) return; p._back(); this.pieces.splice(k, 1); }
  // a piece standing with its back on a wall run, centred at u; returns the rect
  against(run, u, w, d, gap = 0.015) {
    const f = G.add(wallPoint(run.W, u, run.sg), G.mul(run.nIn, d / 2 + gap));
    return { x: f[0], z: f[1], w, d, ry: G.ryFacing(run.nIn) };
  }
  // candidate rects along every run (or the given ones), step 5 cm, optionally keeping clear of windows lower than h
  along(rs, w, d, { winBelow = 0, step = 0.05 } = {}) {
    const out = [];
    for (const run of rs) {
      for (let u = run.u0 + w / 2; u <= run.u1 - w / 2 + 1e-6; u += step) {
        if (winBelow && run.wins.some((o) => o.sill < winBelow && u + w / 2 > o.u0 && u - w / 2 < o.u1)) continue;
        out.push({ ...this.against(run, u, w, d), run, u });
      }
    }
    return out;
  }
  drop(kind, why) { this.dropped.push({ kind, why }); }
}
export function frontRect(p) { const f = [Math.sin(p.ry), Math.cos(p.ry)], dep = p.front, c = G.add([p.x, p.z], G.mul(f, p.d / 2 + dep / 2)); return { x: c[0], z: c[1], w: p.w, d: dep, ry: p.ry }; }

// wall runs: the stretches of wall face inside the room, split at doors/openings; windows listed per run
function runs(S, R) {
  const out = [];
  for (const W of S.walls) for (const sg of [1, -1]) {
    let cur = null; const close = () => { if (cur && cur.u1 - cur.u0 > 0.2) out.push(cur); cur = null; };
    for (let u = 0.025; u < W.len; u += 0.05) {
      const p = G.add(wallPoint(W, u, sg), G.mul(W.n, sg * 0.06));
      const ok = G.pip(p, R.poly) && !S.inWall(p, 0.0);
      if (ok) { if (!cur) cur = { W, sg, u0: Math.max(0, u - 0.025), u1: u + 0.025 }; else cur.u1 = Math.min(W.len, u + 0.025); } else close();
    }
    close();
  }
  const res = [];
  for (const r of out) {
    const nIn = G.mul(r.W.n, r.sg), wins = r.W.openings.filter((o) => o.kind === 'window' && o.u1 > r.u0 && o.u0 < r.u1);
    let segs = [[r.u0, r.u1]];
    for (const o of r.W.openings) if (PASSAGE.has(o.kind)) segs = segs.flatMap(([a, b]) => (o.u1 <= a || o.u0 >= b ? [[a, b]] : [[a, o.u0], [o.u1, b]].filter(([x, y]) => y - x > 0.2)));
    const doors = r.W.openings.filter((o) => PASSAGE.has(o.kind) && o.u1 > r.u0 && o.u0 < r.u1);
    for (const [a, b] of segs) res.push({ W: r.W, sg: r.sg, nIn, u0: a, u1: b, len: b - a, wins: wins.filter((o) => o.u1 > a && o.u0 < b), full: r, doors });
  }
  return res;
}
// wall lines: runs on one straight face (same normal, same offset) grouped, with door/glass facts for rules
function lines(rs) {
  const map = new Map();
  for (const r of rs) {
    const off = G.dot(wallPoint(r.W, 0, r.sg), r.nIn), key = `${Math.round(Math.atan2(r.nIn[1], r.nIn[0]) * 100)}:${Math.round(off * 20)}`;
    if (!map.has(key)) map.set(key, { key, runs: [], doors: new Set(), wins: new Set(), nIn: r.nIn });
    const L = map.get(key); L.runs.push(r); r.line = L; r.doors.forEach((o) => L.doors.add(o)); r.full.W.openings.filter((o) => (o.kind === 'window' || o.kind === 'sliding') && o.u1 > r.full.u0 && o.u0 < r.full.u1).forEach((o) => L.wins.add(o));
  }
  for (const L of map.values()) {
    L.len = L.runs.reduce((s, r) => s + r.len, 0); L.hasDoor = L.doors.size > 0;
    L.glass = [...L.wins].reduce((s, o) => s + o.w * (o.head - o.sill), 0);
  }
  const all = [...map.values()], main = all.filter((L) => L.glass > 0).sort((a, b) => b.glass - a.glass)[0];
  for (const L of all) L.main = L === main;
  return all;
}
// room edges with no wall on them (open plan): a passage point 0.6 m inside, at the middle of each open stretch
function openEdges(S, R) {
  const out = [], P = R.poly;
  for (let i = 0; i < P.length; i++) {
    const a = P[i], b = P[(i + 1) % P.length], L = G.dist(a, b), n = G.inwardNormal(P, i);
    let s0 = null;
    const flush = (s1) => { if (s0 != null && s1 - s0 >= 0.6) { const m = G.lerp2(a, b, (s0 + s1) / 2 / L); out.push({ p: G.add(m, G.mul(n, 0.6)), a: G.lerp2(a, b, s0 / L), b: G.lerp2(a, b, s1 / L) }); } s0 = null; };
    for (let s = 0.05; s < L; s += 0.1) { const walled = S.inWall(G.lerp2(a, b, s / L), 0.02); if (!walled && s0 == null) s0 = s - 0.05; if (walled) flush(s - 0.05); }
    flush(L);
  }
  return out;
}
