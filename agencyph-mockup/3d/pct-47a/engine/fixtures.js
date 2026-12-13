// fixtures: the plan's built-ins as geometry, one Batch per storey (furniture.js materials).
// In: S (a storey from plancore.analyze), an (for the stair below a well). Out: { groups: {main, ceiling, upper}, rows, coll }
//   rows = one furniture.json-style record per fixture (fixture: true, poly);  coll = footprints the walk cannot enter.
//   upper = wall cabinets over counters (hidden in the plan view). Stairs rise to the next storey, or stop at 1.1 m when the
//   sheet has no storey above; on the upper storey the stair is a well with a glass balustrade.
import * as G from './geom.js';
import { Batch } from './furniture.js';

const RISER = 0.175, CUT_STAIR = 1.1;
export function buildFixtures(S, an) {
  const b = new Batch(), rows = [], coll = [];
  const host = (F) => S.fixtures.find((H) => H !== F && (H.kind === 'kitchen_counter' || H.kind === 'island') && G.pip(F.centre, H.poly));
  const inR = (F) => (F.rect ? F : null);
  for (const F of S.fixtures) {
    const r = F.rect, h = F.h, inset = (k) => G.inset(F.poly, k);
    const local = (fn) => b.at(r.x, r.z, r.ry, fn);
    switch (F.kind) {
      case 'kitchen_counter': case 'island': {
        b.poly(F.kind === 'island' ? 'walnut' : 'lacquer', inset(0.03), 0.1, h - 0.04); b.poly('black', inset(0.08), 0, 0.1); b.poly('stone', F.poly, h - 0.04, h);
        if (F.kind === 'kitchen_counter') upper(b, S, F);
        break;
      }
      case 'sink': case 'hob': {
        const H = host(F), top = H ? H.h : h;
        if (!H) { b.poly('lacquer', inset(0.03), 0.1, top - 0.04); b.poly('black', inset(0.08), 0, 0.1); b.poly('stone', F.poly, top - 0.04, top); }
        if (F.kind === 'sink') { b.poly('steel', inset(0.06), top, top + 0.004); if (r) local(() => { b.cyl('steel', 0.011, 0.26, 0, top, -r.d / 2 + 0.05, 'cylLo'); b.box('steel', 0.016, 0.016, 0.16, 0, top + 0.245, -r.d / 2 + 0.12); }); }
        else b.poly('screen', inset(0.04), top, top + 0.004);
        break;
      }
      case 'fridge': local(() => { b.box('steel', r.w, h, r.d, 0, 0, 0); b.box('black', r.w - 0.02, 0.01, 0.01, 0, h * 0.62, r.d / 2); b.box('black', 0.02, 0.4, 0.02, -r.w / 2 + 0.06, h * 0.7, r.d / 2 + 0.01); }); break;
      case 'wc': local(() => {
        b.box('porcelain', r.w * 0.9, 0.42, 0.18, 0, 0.38, -r.d / 2 + 0.09);
        b.prim('porcelain', 'cyl', r.w * 0.85, 0.38, r.d * 0.62, 0, 0.19, 0.06); b.prim('porcelain', 'cyl', r.w * 0.9, 0.03, r.d * 0.66, 0, 0.395, 0.06);
      }); break;
      case 'basin': local(() => { b.box('walnut', r.w, 0.36, r.d, 0, 0.46, 0); b.box('stone', r.w, 0.04, r.d, 0, 0.82, 0); b.prim('porcelain', 'cyl', r.w * 0.6, 0.12, r.d * 0.55, 0, 0.92, 0.03); b.cyl('brass', 0.012, 0.22, 0, 0.86, -r.d / 2 + 0.05, 'cylLo'); }); break;
      case 'vanity': local(() => {
        b.box('walnut', r.w, h - 0.45, r.d, 0, 0.4, 0); b.box('stone', r.w, 0.04, r.d, 0, h - 0.04, 0);
        const n = r.w > 1.3 ? 2 : 1; for (let i = 0; i < n; i++) { const x = (i - (n - 1) / 2) * (r.w / n); b.prim('porcelain', 'cyl', 0.42, 0.12, 0.34, x, h + 0.06, 0.03); b.cyl('brass', 0.012, 0.22, x, h, -r.d / 2 + 0.05, 'cylLo'); }
      }); break;
      case 'tub': local(() => { b.box('porcelain', r.w, h, r.d, 0, 0, 0); b.box('water', r.w - 0.14, 0.01, r.d - 0.14, 0, h - 0.08, 0); b.cyl('brass', 0.015, 0.25, 0, h, -r.d / 2 + 0.05, 'cylLo'); }); break;
      case 'shower': {
        b.poly('stone', F.poly, 0, 0.04);
        F.poly.forEach((a, i) => {
          if (!F.open[i]) return; const q = F.poly[(i + 1) % F.poly.length], m = G.lerp2(a, q, 0.5), L = G.dist(a, q), ry = G.ryFacing(G.inwardNormal(F.poly, i));
          b.at(m[0], m[1], ry, () => { b.box('glass', L - 0.02, 1.95, 0.012, 0, 0.04, 0.02); b.box('steel', L - 0.02, 0.025, 0.03, 0, 1.99, 0.02); });
        });
        b.cyl('steel', 0.1, 0.015, F.centre[0], 2.05, F.centre[1]);
        break;
      }
      case 'closet': {
        if (!r) { b.poly('lacquer', F.poly, 0, h); break; }
        local(() => {
          b.box('lacquer', r.w, h, r.d, 0, 0, 0);
          const n = Math.max(1, Math.round(r.w / 0.5)); for (let i = 1; i < n; i++) b.box('black', 0.01, h - 0.06, 0.006, -r.w / 2 + (r.w / n) * i, 0.03, r.d / 2);
          for (let i = 0; i < n; i++) b.box('brass', 0.015, 0.35, 0.02, -r.w / 2 + (r.w / n) * (i + 0.5) + (i % 2 ? -1 : 1) * (r.w / n / 2 - 0.06), 0.95, r.d / 2 + 0.01);
        });
        break;
      }
      case 'stair': stair(b, S, an, F); break;
      case 'ac_ledge': {
        b.poly('travertine', F.poly, -0.1, 0);
        const ry = r ? r.ry : 0; b.at(F.centre[0], F.centre[1], ry, () => { b.box('porcelain', 0.8, 0.55, 0.28, 0, 0, 0); b.prim('black', 'cyl', 0.42, 0.01, 0.42, 0.12, 0.28, 0.141, 0, Math.PI / 2); });
        break;
      }
      default: b.poly('lacquer', F.poly, 0, h);
    }
    const bb = G.bbox(F.poly), rr = inR(F) ? r : { x: (bb.x0 + bb.x1) / 2, z: (bb.z0 + bb.z1) / 2, ry: 0, w: bb.x1 - bb.x0, d: bb.z1 - bb.z0 };
    rows.push({ kind: F.kind, storey: S.id, room: F.room, x: G.r3(rr.x), z: G.r3(rr.z), ry: G.r3(rr.ry), w: G.r3(rr.w), d: G.r3(rr.d), h: G.r3(F.kind === 'stair' ? (F.role === 'flight' ? (F.rise || CUT_STAIR) : 0) : h), y: F.kind === 'ac_ledge' ? -0.1 : 0, layer: 'floor', fixture: true, poly: F.poly.map((p) => p.map(G.r3)) });
    if (F.kind !== 'ac_ledge' && !(F.kind === 'stair' && F.role === 'flight')) coll.push(F.poly);   // a flight is walked on (walk.js follows its steps)
  }
  return { groups: b.build(`fix-${S.id}`), rows, coll };
}

// wall cabinets over the counter edges that back onto a wall with no window behind
function upper(b, S, F) {
  F.poly.forEach((a, i) => {
    if (F.open[i]) return;
    const q = F.poly[(i + 1) % F.poly.length], L = G.dist(a, q); if (L < 0.5) return;
    const m = G.lerp2(a, q, 0.5), nIn = G.inwardNormal(F.poly, i);
    const W = S.walls.filter((w) => w.kind === 'wall').map((w) => ({ w, r: G.distSeg(m, w.a, w.b) })).sort((x, y) => x.r.d - y.r.d)[0];
    if (!W || W.r.d > W.w.t / 2 + 0.15) return;
    const ua = G.dot(G.sub(a, W.w.a), W.w.d), ub = G.dot(G.sub(q, W.w.a), W.w.d), lo = Math.min(ua, ub), hi = Math.max(ua, ub);
    if (W.w.openings.some((o) => o.u1 > lo && o.u0 < hi && o.head > 1.5)) return;
    const c = G.add(m, G.mul(nIn, 0.18));
    b.on('upper', () => b.at(c[0], c[1], G.ryFacing(nIn), () => {
      // modular handle-less wall cabinets (about 0.6 m doors with 6 mm reveals, a slim finger-pull slot each) instead of one flat slab
      const y0 = Math.min(1.5, S.ceil - 0.9), n = Math.max(1, Math.round((L - 0.02) / 0.6)), mw = (L - 0.02) / n;
      b.box('black', L - 0.02, 0.66, 0.30, 0, y0 + 0.02, -0.01);
      for (let k = 0; k < n; k++) { const x = -(L - 0.02) / 2 + mw * (k + 0.5); b.box('lacquer', mw - 0.008, 0.64, 0.34, x, y0 + 0.03, 0); b.box('black', Math.min(0.3, mw * 0.5), 0.012, 0.01, x, y0 + 0.035, 0.171); }
      b.box('glow', L - 0.1, 0.01, 0.02, 0, y0 - 0.01, 0.12);
    }));
  });
}

// the edge a flight starts from: the shorter pair of edges, first the one with a door or opening at it, then an open one
function bottomEdge(F, S) {
  const n = F.poly.length, door = (i) => { const m = G.lerp2(F.poly[i], F.poly[(i + 1) % n], 0.5); return !!S && S.openings.some((O) => ['door', 'opening', 'sliding'].includes(O.kind) && G.distSeg(m, O.p0, O.p1).d < O.W.t / 2 + 0.25); };
  const E = F.poly.map((a, i) => ({ i, L: G.dist(a, F.poly[(i + 1) % n]), open: door(i) ? 2 : F.open[i] ? 1 : 0 }));
  if (n !== 4) return E.sort((x, y) => y.L - x.L)[0].i;
  const short = [E[0], E[2]].reduce((s, e) => s + e.L, 0) <= [E[1], E[3]].reduce((s, e) => s + e.L, 0) ? [E[0], E[2]] : [E[1], E[3]];
  return short.slice().sort((x, y) => y.open - x.open)[0].i;
}
function stair(b, S, an, F) {
  const n4 = F.poly.length === 4;
  if (F.role === 'flight') {
    const i = bottomEdge(F, S), a = F.poly[i], q = F.poly[(i + 1) % F.poly.length], nIn = G.inwardNormal(F.poly, i);
    const far = n4 ? G.dist(G.lerp2(a, q, 0.5), G.lerp2(F.poly[(i + 2) % 4], F.poly[(i + 3) % 4], 0.5)) : 3;
    const total = F.rise ? Math.max(1, Math.round(F.rise / RISER)) : Math.round(3 / RISER), riser = F.rise ? F.rise / total : RISER;
    const going = far / total, shown = F.rise ? total : Math.floor(CUT_STAIR / riser);
    for (let k = 0; k < shown; k++) {
      const o0 = G.mul(nIn, k * going), o1 = G.mul(nIn, (k + 1) * going);
      b.poly('oak', [G.add(a, o0), G.add(q, o0), G.add(q, o1), G.add(a, o1)], 0, (k + 1) * riser);
    }
    F.bottom = i; F.steps = { a, q, nIn, going, riser, shown };
    return;
  }
  // well: balustrade on open edges except the arrival edge (opposite the flight's bottom)
  const below = an.storeys.filter((o) => o.level < S.level - 0.5).flatMap((o) => o.fixtures).find((g) => g.kind === 'stair' && g.role === 'flight' && G.pip(F.centre, g.poly));
  let arrive = -1;
  if (below && n4) { const i = below.bottom ?? bottomEdge(below, null), m = G.lerp2(below.poly[i], below.poly[(i + 1) % 4], 0.5); let best = -1; F.poly.forEach((p, k) => { const d = G.dist(G.lerp2(p, F.poly[(k + 1) % 4], 0.5), m); if (d > best) { best = d; arrive = k; } }); }
  F.poly.forEach((a, k) => {
    if (k === arrive) return;
    const q = F.poly[(k + 1) % F.poly.length], m = G.lerp2(a, q, 0.5), L = G.dist(a, q), ry = G.ryFacing(G.inwardNormal(F.poly, k));
    if (S.inWall(G.add(m, G.mul(G.inwardNormal(F.poly, k), -0.1)), 0.02)) return;
    b.at(m[0], m[1], ry, () => { b.box('glass', L, 0.95, 0.012, 0, 0.02, 0.03); b.box('steel', L, 0.04, 0.05, 0, 0.97, 0.03); });
  });
}
