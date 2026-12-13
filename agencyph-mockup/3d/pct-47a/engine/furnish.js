// furnish: deterministic furniture, lights and cameras for any plan.json. No three.js (node runs it for tests).
// furnish(plan) -> { an, pieces, lights, cams, report }
//   piece  = { storey, room, kind, x, z, ry, w, d, h, y, layer: floor|rug|wall|ceiling, opts }  (x/z = footprint centre,
//            y = bottom above the storey floor, front = local +z, same frame as crest's FURNITURE)
//   lights = { storey, room, kind: downlight|cove|point|pendant|lamp, x, y, z, ... }   cams = { storey, room, cams: [{pos, target, fov}] }
//   report = per room: what was placed, what was dropped and why
// Rules (NOTES.md has the table): bed on the longest clear wall without a door that is not the main window wall, living set
// faces the TV wall, dining nearest the kitchen, everything through RoomCtx.put(), which never breaks a hard rule.
import * as G from './geom.js';
import { analyze, wallPoint } from './plancore.js';
import { RoomCtx, Z } from './room.js';
import { edt } from './grid.js';

const MAIN = new Set(['living', 'living_dining', 'dining', 'primary_bedroom', 'bedroom']);
const PI = Math.PI;
const front = (p) => [Math.sin(p.ry), Math.cos(p.ry)], side = (p) => [Math.cos(p.ry), -Math.sin(p.ry)];
const at = (p, a, b) => G.add(G.add([p.x, p.z], G.mul(side(p), a)), G.mul(front(p), b));   // a along the piece's width, b toward its front
const R_ = (c, w, d, ry) => ({ x: c[0], z: c[1], w, d, ry });

export function furnish(plan, an = analyze(plan)) {
  const pieces = [], lights = [], cams = [], report = [];
  for (const S of an.storeys) for (const R of S.rooms) {
    const c = new RoomCtx(S, R);
    try { (RULES[R.type] || (() => {}))(c); if (R.type !== 'kitchen') stools(c); } catch (e) { c.drop('*', `rule error: ${e.message}`); console.warn(e); }
    pieces.push(...c.pieces);
    lights.push(...roomLights(c));
    cams.push({ storey: S.id, room: R.id, cams: roomCams(c) });
    report.push({ storey: S.id, room: R.id, type: R.type, area: G.r3(R.area), placed: c.pieces.map((p) => p.kind), dropped: c.dropped, doorPairs: `${c.pairs.length}/${c.planPairs}` });
  }
  return { an, pieces, lights, cams, report };
}

// ======================= rules by room type =======================
// large rooms (round 1 of the sheet review): a big living room also gets the dining set, an eat-in kitchen with no counters
// drawn gets a table, big bedrooms get both extras and plants, big halls get plants
const big = (c, a) => c.R.area >= a;
const hasCounter = (c) => c.S.fixtures.some((F) => F.room === c.R.id && (F.kind === 'kitchen_counter' || F.kind === 'island'));
const RULES = {
  bedroom, primary_bedroom: bedroom,
  living: (c) => { if (big(c, 45)) dining(c); lounge(c); if (big(c, 45)) plants(c, 3); },
  living_dining: (c) => { dining(c); lounge(c); if (big(c, 60)) plants(c, 2); }, dining,
  kitchen: (c) => { if (!hasCounter(c) && big(c, 8)) dining(c); stools(c); },
  bathroom: bath, powder: bath, study, maid: maidRoom, utility: maidRoom, laundry,
  balcony: outdoor, terrace: outdoor, foyer: (c) => { entry(c); if (big(c, 20)) plants(c, 2); }, hall: (c) => { entry(c); if (big(c, 20)) plants(c, 2); },
};
// n plants at the ends of wall runs (corners first), never in front of a door
function plants(c, n) {
  const cands = c.runs.flatMap((r) => [r.u0 + 0.35, r.u1 - 0.35].filter((u) => u > r.u0 + 0.3 && u < r.u1 - 0.3).map((u) => c.against(r, u, 0.55, 0.55, 0.05)));
  let k = 0; for (let i = 0; i < n; i++) if (c.put({ kind: 'plant', h: 1.6, y: 0 }, cands, { glassOK: true })) k++;
  if (k < n) c.drop(`plant x${n - k}`, c.last || 'no corner free');
  return k;
}

function bedroom(c) {
  const R = c.R, A = R.area, prim = R.type === 'primary_bedroom', L = 2.1;
  const sizes = prim ? (A >= 16 ? [1.8, 1.5, 1.4] : A >= 12 ? [1.5, 1.4, 1.0] : [1.4, 1.0]) : A >= 14 ? [1.5, 1.4, 1.0] : A >= 9 ? [1.4, 1.0] : [1.0];
  let bed = null;
  for (const bw of sizes) {
    const W = bw + 0.1;
    const cands = c.along(c.runs, W, L).map((r) => ({ ...r, s: headScore(c, r, W, L) })).sort((a, b) => b.s - a.s);
    bed = c.put({ kind: 'bed', h: 1.1, y: 0, opts: { mattress: bw } }, cands);
    if (bed) { const sill = Math.min(9, ...bed.run.wins.filter((o) => bed.u + W / 2 > o.u0 && bed.u - W / 2 < o.u1).map((o) => o.sill)); if (sill < 1.15) { bed.opts.head = Math.max(0.75, sill - 0.05); bed.h = bed.opts.head; } }
    if (bed) break;
  }
  if (!bed) { c.drop('bed', c.last); return; }
  // nightstands with lamps on both sides, same wall
  for (const s of [-1, 1]) {
    let ok = null;
    for (const [w, d] of [[0.5, 0.42], [0.42, 0.38]]) {
      const u = bed.u + s * ((bed.w) / 2 + 0.04 + w / 2);
      if (u - w / 2 < bed.run.u0 - 1e-6 || u + w / 2 > bed.run.u1 + 1e-6) continue;
      if ((ok = c.put({ kind: 'nightstand', h: 0.98, y: 0 }, [c.against(bed.run, u, w, d)]))) break;
    }
    if (!ok) c.drop('nightstand', c.last || 'no wall beside the bed');
  }
  // rug under the lower two thirds of the bed
  let rug = null;
  for (const [ew, ex] of [[1.0, 0.6], [0.6, 0.4], [0.3, 0.3]]) {
    const dep = (2 * L) / 3 + ex, zc = -L / 2 + L / 3 + dep / 2;
    if ((rug = c.put({ kind: 'rug', h: 0.012, y: 0, layer: 'rug', opts: { tone: 'light' } }, [R_(at(bed, 0, zc), bed.w + ew, dep, bed.ry)]))) break;
  }
  if (!rug) c.drop('rug', c.last);
  // wardrobe unless the plan draws a closet in the room
  if (c.S.fixtures.some((F) => F.kind === 'closet' && F.room === R.id)) c.drop('wardrobe', 'closet drawn on the plan');
  else {
    const ws = prim ? [2.4, 2.2, 2.0, 1.8, 1.6, 1.4, 1.2] : A >= 10 ? [1.8, 1.6, 1.4, 1.2, 1.0] : [1.4, 1.2, 1.0];
    let wd = null;
    for (const w of ws) {
      const cands = c.along(c.runs, w, 0.6, { winBelow: 2.35 }).map((r) => ({ ...r, s: -Math.min(r.u - w / 2 - r.run.u0, r.run.u1 - r.u - w / 2) * 2 - (r.run.line === bed.run.line ? 8 : 0) })).sort((a, b) => b.s - a.s);
      if ((wd = c.put({ kind: 'wardrobe', h: 2.3, y: 0, front: 0.7 }, cands))) break;
    }
    if (!wd) c.drop('wardrobe', c.last);
  }
  // then an armchair (primary) or a desk (other bedrooms), whichever fits
  const extras = prim ? [armchairByWindow, deskSet] : [deskSet, armchairByWindow];
  if (A >= 30) { for (const f of extras) if (!f(c)) c.drop(f === deskSet ? 'desk' : 'armchair', c.last || 'no space left'); if (A >= 45) armchairByWindow(c); plants(c, 2); return; }
  for (const f of extras) if (f(c)) return;
  c.drop('armchair/desk', 'no space left');
}
// tiers from the rule: a wall with no door and no low window, then one with a window, then a door wall, then the main
// window wall; inside a tier the bed is centred on its run, longer runs first
function headScore(c, r, W, L) {
  const line = r.run.line, mid = (r.run.u0 + r.run.u1) / 2;
  const lowWin = r.run.wins.some((o) => o.sill < 1.0 && r.u + W / 2 + 0.3 > o.u0 && r.u - W / 2 - 0.3 < o.u1);
  const tier = line.main ? 0 : line.hasDoor ? 1 : lowWin || line.wins.size ? 2 : 3;
  let s = tier * 100 + r.run.len * 0.5 - Math.abs(r.u - mid) * 3;
  if (r.run.len >= W + 1.1) s += 3;                                       // room for both nightstands
  const foot = at(r, 0, L / 2 + 0.6), k = c.g.at(foot[0], foot[1]);       // 0.6 m to walk round the foot
  if (k < 0 || c.state[k] !== 1) s -= 40;
  return s;
}
function armchairByWindow(c) {
  const wins = c.runs.flatMap((r) => r.wins.map((o) => o.mid));
  const away = c.pieces.filter((p) => p.kind === 'bed');
  const cands = c.along(c.runs, 0.8, 0.8).map((r) => ({ ...r, s: (wins.length ? -Math.min(...wins.map((m) => G.dist(m, [r.x, r.z]))) : 0) + Math.min(3, ...away.map((b) => G.dist([b.x, b.z], [r.x, r.z]))) })).sort((a, b) => b.s - a.s);
  const a = c.put({ kind: 'armchair', h: 0.78, y: 0 }, cands);
  if (!a) return false;
  return true;
}
function deskSet(c) {
  for (const [w, d] of [[1.2, 0.6], [1.0, 0.55]]) {
    const cands = c.along(c.runs, w, d).map((r) => {
      const win = r.run.wins.filter((o) => o.sill >= 0.6).map((o) => (o.u0 + o.u1) / 2);
      return { ...r, s: win.length ? 20 - Math.min(...win.map((m) => Math.abs(m - r.u))) * 4 : r.run.line.len * 0.3 - (r.run.line.hasDoor ? 2 : 0) };
    }).sort((a, b) => b.s - a.s);
    for (const cd of cands.slice(0, 120)) {
      const desk = c.put({ kind: 'desk', h: 0.95, y: 0 }, [cd]); if (!desk) continue;
      const ch = c.put({ kind: 'officeChair', h: 0.95, y: 0 }, [R_(at(desk, 0, d / 2 + 0.3), 0.55, 0.55, desk.ry + PI)]);
      if (ch) return true;
      c.unput(desk);
    }
  }
  return false;
}

// ---------- dining: table + chairs in the part of the room nearest the kitchen ----------
const TABLE = { 8: [2.2, 1.0], 6: [1.8, 0.9], 4: [1.3, 0.85], 2: [0.8, 0.8] };
function dining(c) {
  const R = c.R, A = R.area, ld = R.type === 'living_dining';
  const list = ld ? (A >= 40 ? [8, 6, 4] : A >= 26 ? [6, 4, 2] : A >= 16 ? [4, 2] : [2]) : A >= 16 ? [8, 6, 4] : A >= 11 ? [6, 4, 2] : [4, 2];
  const anchor = kitchenAnchor(c) || R.centre, dirs = axes(c);
  for (const seats of list) {
    const [tw, td] = TABLE[seats], per = seats >= 8 ? 3 : seats / 2;
    const cands = [];
    const b = R.bbox;
    for (let x = b.x0 + 0.5; x < b.x1 - 0.4; x += 0.1) for (let z = b.z0 + 0.5; z < b.z1 - 0.4; z += 0.1) {
      const k = c.g.at(x, z); if (k < 0 || c.state[k] !== 1) continue;
      for (const [di, dv] of dirs.entries()) cands.push({ x, z, w: tw, d: td, ry: G.ryFacing(dv), s: -G.dist([x, z], anchor) - di * 0.05 });
    }
    cands.sort((a, b2) => b2.s - a.s);
    let tries = 0;
    for (const t of cands) {
      if (tries > 400) break;
      if (c.why(t, { h: 0.77 })) continue;
      tries++;
      const seatsAt = [];
      for (let i = 0; i < per; i++) { const a = (i - (per - 1) / 2) * (tw / per); seatsAt.push([a, td / 2 + 0.25, PI], [a, -td / 2 - 0.25, 0]); }
      if (seats >= 8) seatsAt.push([tw / 2 + 0.25, 0, -PI / 2], [-tw / 2 - 0.25, 0, PI / 2]);
      const chairs = seatsAt.map(([a, bb, r]) => R_(at(t, a, bb), 0.5, 0.5, t.ry + r));
      if (chairs.some((ch) => c.why(ch, { h: 0.95 }))) continue;
      // pull-out space behind every chair: floor, not wall or fixture
      if (chairs.some((ch) => c.cover(R_(at(ch, 0, -0.42), 0.5, 0.35, ch.ry)).some((k) => c.state[k] !== 1))) continue;
      const tab = c.put({ kind: 'diningTable', h: 0.77, y: 0, opts: { seats } }, [t]); if (!tab) continue;
      const placed = [];
      for (const ch of chairs) { const p = c.put({ kind: 'chair', h: 0.95, y: 0 }, [ch]); if (!p) break; placed.push(p); }
      if (placed.length < chairs.length) { placed.reverse().forEach((p) => c.unput(p)); c.unput(tab); continue; }
      const ceil = c.S.ceil, y = Math.min(ceil - 0.55, 1.75);
      c.pieces.push({ kind: seats >= 6 ? 'linearPendant' : 'pendant', storey: c.S.id, room: R.id, x: tab.x, z: tab.z, ry: tab.ry, w: seats >= 6 ? tw - 0.5 : 0.36, d: 0.3, h: ceil - y, y, layer: 'ceiling' });
      return;
    }
  }
  c.drop('diningTable', c.last || 'no spot for table and chairs');
}
// where the kitchen meets this room: shared open edges and openings, else the nearest point to the kitchen, else an island
function kitchenAnchor(c) {
  const ks = c.S.rooms.filter((r) => r.type === 'kitchen' && r !== c.R), pts = [];
  for (const P of c.passages) {
    if (P.door && ks.some((k) => P.door.O.rooms.p === k.id || P.door.O.rooms.m === k.id)) pts.push(P.door.O.mid);
    if (P.open) { const m = G.lerp2(P.open.a, P.open.b, 0.5), out = G.add(m, G.sub(m, P.p)); if (ks.some((k) => G.pip(G.lerp2(m, out, 0.4), k.poly))) pts.push(m); }
  }
  if (pts.length) return [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
  if (ks.length) { let best = null; for (const k of ks) for (const p of c.R.poly) if (!best || G.dist(p, k.centre) < G.dist(best, k.centre)) best = p; return best; }
  const isl = c.S.fixtures.find((F) => F.kind === 'island' && F.room === c.R.id);
  return isl ? isl.centre : null;
}
// the room's two main directions (along its longest wall line, and across)
function axes(c) {
  const L = c.lines.slice().sort((a, b) => b.len - a.len)[0];
  const n = L ? L.nIn : [0, 1];
  return [G.rot90(n), n];
}

// ---------- living: TV wall, sofa facing it, coffee table, rug, armchairs, lamp, plant by the glass ----------
function lounge(c) {
  const R = c.R, main = c.lines.find((L) => L.main);
  const glassMids = main ? [...main.wins].map((o) => o.mid) : [];
  const din = c.pieces.find((p) => p.kind === 'diningTable');
  const maxLine = Math.max(...c.lines.map((L) => L.len), 2);
  const widths = [2.6, 2.4, 2.2, 2.0, 1.8, 1.6].filter((w) => w <= Math.max(1.6, maxLine * 0.75));
  const tvRuns = c.runs.filter((r) => !r.line.main && r.len >= 1.3);
  const configs = [];
  for (const run of tvRuns) {
    const mid = (run.u0 + run.u1) / 2;
    for (let u = run.u0 + 0.65; u <= run.u1 - 0.65 + 1e-6; u += 0.1) {
      if (run.wins.some((o) => o.sill < 1.35 && u + 0.8 > o.u0 && u - 0.8 < o.u1)) continue;
      for (const D of [2.6, 2.4, 2.8, 2.2, 3.0, 2.0, 3.3]) for (const sw of widths) {
        const f = G.add(wallPoint(run.W, u, run.sg), G.mul(run.nIn, D + 0.46 + 0.015));
        const sofa = R_(f, sw, 0.92, G.ryFacing(G.mul(run.nIn, -1)));
        let s = run.len * 0.5 - Math.abs(u - mid) * 1.5 - Math.abs(D - 2.6) * 3 + sw * 1.5;
        for (const g of glassMids) { const v = G.sub(g, f); if (G.dot(v, run.nIn) > 0.3 && G.len(v) < 4) s -= 15; }   // glass behind the sofa
        if (din) s += Math.min(3, G.dist(f, [din.x, din.z])) * 0.8;
        configs.push({ run, u, D, sw, sofa, s });
      }
    }
  }
  configs.sort((a, b) => b.s - a.s);
  let sofa = null, tries = 0;
  for (const cf of configs) {
    if (tries > 300) break;
    const cw = Math.min(1.8, Math.max(1.2, cf.sw - 0.4)), con = c.against(cf.run, cf.u, cw, 0.42);
    if (c.why(cf.sofa, { h: 0.8 }) || c.why(con, { h: 1.3 })) continue;
    const view = R_(G.lerp2([con.x, con.z], [cf.sofa.x, cf.sofa.z], 0.5), Math.min(cw, cf.sw) * 0.7, Math.max(0.2, cf.D - 0.42), con.ry);   // TV to sofa: nothing tall in between
    if (c.why(R_(at(cf.sofa, 0, 0.46 + 0.42 + 0.27), 0.7, 0.5, cf.sofa.ry), { h: 0.42 }) || c.pieces.some((p) => p.layer === 'floor' && G.polysOverlap(G.rectCorners(view), G.rectCorners(p)))) continue;
    tries++;
    const tv = c.put({ kind: 'tvConsole', h: 1.3, y: 0 }, [con]); if (!tv) continue;
    sofa = c.put({ kind: 'sofa', h: 0.8, y: 0 }, [cf.sofa]);
    if (sofa) break;
    c.unput(tv);
  }
  if (!sofa && glassMids.length) {                                        // no TV wall: face the main glass
    const o = [...main.wins].sort((a, b) => b.w - a.w)[0], run = main.runs.find((r) => r.full.u0 <= o.u0 + 1e-6 && r.full.u1 >= o.u1 - 1e-6) || main.runs[0];
    const cands = [];
    for (const D of [2.6, 2.2, 3.0, 2.0, 3.4]) for (const sw of widths) cands.push({ ...R_(G.add(wallPoint(o.W, (o.u0 + o.u1) / 2, run.sg), G.mul(run.nIn, D + 0.46)), sw, 0.92, G.ryFacing(G.mul(run.nIn, -1))) });
    sofa = c.put({ kind: 'sofa', h: 0.8, y: 0 }, cands);
    if (sofa) c.drop('tvConsole', 'no clear TV wall; sofa faces the glass');
  }
  if (!sofa) {
    for (const sw of widths) if ((sofa = c.put({ kind: 'sofa', h: 0.8, y: 0 }, c.along(c.runs.filter((r) => !r.line.main), sw, 0.92).sort((a, b) => b.run.len - a.run.len)))) break;
    if (sofa) c.drop('tvConsole', 'no TV wall opposite the sofa');
  }
  if (!sofa) { c.drop('sofa', c.last); return; }
  let ct = null;
  for (const [w, d] of [[1.1, 0.6], [0.9, 0.55], [0.7, 0.5]]) if ((ct = c.put({ kind: 'coffeeTable', h: 0.42, y: 0 }, [R_(at(sofa, 0, 0.46 + 0.42 + d / 2), w, d, sofa.ry)]))) break;
  if (!ct) c.drop('coffeeTable', c.last);
  const reach = ct ? 0.46 + 0.42 + ct.d + 0.45 : 1.3;
  let rug = null;
  for (const [ew, ex] of [[0.5, 0], [0.2, -0.2], [0, -0.4]]) {
    const dep = reach + ex, w = sofa.w + ew;
    if ((rug = c.put({ kind: 'rug', h: 0.012, y: 0, layer: 'rug', opts: { tone: 'dark' } }, [R_(at(sofa, 0, dep / 2), w, dep, sofa.ry)]))) break;
  }
  if (!rug) c.drop('rug', c.last);
  // armchairs either side of the coffee table, facing it
  const want = R.area - (din ? 9 : 0) >= 16 ? 2 : 1;
  let got = 0;
  const mid = ct ? [ct.x, ct.z] : at(sofa, 0, 1.2), ctw = ct ? ct.w : 0.8;
  for (const s of [1, -1]) {
    if (got >= want) break;
    for (const off of [ctw / 2 + 0.75, ctw / 2 + 0.95]) {
      const p = G.add(mid, G.mul(side(sofa), s * off));
      if (c.put({ kind: 'armchair', h: 0.78, y: 0 }, [R_(p, 0.8, 0.8, sofa.ry - s * PI / 2)])) { got++; break; }
    }
  }
  if (got < want) c.drop(want - got > 1 ? 'armchair x2' : 'armchair', c.last || 'no room beside the coffee table');
  // floor lamp by a sofa end
  if (![1, -1].some((s) => c.put({ kind: 'floorLamp', h: 1.7, y: 0 }, [R_(at(sofa, s * (sofa.w / 2 + 0.28), -0.15), 0.4, 0.4, sofa.ry)]))) c.drop('floorLamp', c.last);
  plantByGlass(c, main);
}
function plantByGlass(c, main) {
  const cands = [];
  if (main) for (const o of main.wins) for (const r of main.runs) for (const u of [o.u0 - 0.35, o.u1 + 0.35, o.u0 + 0.3, o.u1 - 0.3]) if (u > r.full.u0 + 0.3 && u < r.full.u1 - 0.3) cands.push(c.against(r, u, 0.55, 0.55, 0.05));
  for (const r of c.runs) for (const u of [r.u0 + 0.35, r.u1 - 0.35]) cands.push(c.against(r, u, 0.55, 0.55, 0.05));
  if (!c.put({ kind: 'plant', h: 1.6, y: 0 }, cands, { glassOK: true })) c.drop('plant', c.last);
}

// ---------- kitchen islands: stools on the side away from the counter, pendants over ----------
function stools(c) {
  for (const [k, F] of c.S.fixtures.entries()) {
    if (F.kind !== 'island' || F.room !== c.R.id || !F.rect) continue;
    const r = F.rect, counters = c.S.fixtures.filter((g) => g.kind === 'kitchen_counter');
    const sides = [[0, 1], [0, -1], [1, 0], [-1, 0]].map(([a, b]) => {
      const longSide = b !== 0 ? r.w >= r.d : r.d > r.w, n = b !== 0 ? G.mul(front(r), b) : G.mul(side(r), a);
      const run = b !== 0 ? r.w : r.d, m = G.add([r.x, r.z], G.mul(n, (b !== 0 ? r.d : r.w) / 2));
      const far = Math.min(9, ...counters.map((g) => G.distPoly(G.add(m, G.mul(n, 0.4)), g.poly)));
      return { n, run, m, s: far + (longSide ? 1 : 0) };
    }).sort((a, b) => b.s - a.s);
    let got = 0, cnt = 0;
    for (const sd of sides.filter((x) => x.s > 0.9)) {                     // a side at least 0.9 m from any counter
      cnt = Math.max(1, Math.min(4, Math.floor((sd.run - 0.1) / 0.55))); const t = G.rot90(sd.n);
      for (let i = 0; i < cnt; i++) {
        const p = G.add(G.add(sd.m, G.mul(sd.n, 0.32)), G.mul(t, (i - (cnt - 1) / 2) * (sd.run / cnt)));
        if (c.put({ kind: 'stool', h: 0.78, y: 0 }, [R_(p, 0.42, 0.42, G.ryFacing(G.mul(sd.n, -1)))], { fix: k, exempt: Z.GLASS })) got++;
      }
      if (got) break;
    }
    if (got < cnt || !cnt) c.drop(`stool x${Math.max(1, cnt - got)}`, c.last || 'no island side clear of the counter');
    const ceil = c.S.ceil, y = Math.min(ceil - 0.6, 1.85), np = r.w >= 1.6 || r.d >= 1.6 ? 3 : 2, lng = r.w >= r.d ? side(r) : front(r), L = Math.max(r.w, r.d);
    for (let i = 0; i < np; i++) { const p = G.add([r.x, r.z], G.mul(lng, (i - (np - 1) / 2) * (L / np))); c.pieces.push({ kind: 'pendant', storey: c.S.id, room: c.R.id, x: p[0], z: p[1], ry: 0, w: 0.26, d: 0.26, h: ceil - y, y, layer: 'ceiling' }); }
  }
}

// ---------- bathrooms: what the plan gives, plus a mirror over each basin and a towel rail ----------
function bath(c) {
  const R = c.R;
  for (const F of c.S.fixtures.filter((f) => (f.kind === 'basin' || f.kind === 'vanity') && f.room === R.id && f.rect)) {
    const r = F.rect, w = Math.min(r.w, F.kind === 'vanity' ? 1.0 : 0.55), back = G.add([r.x, r.z], G.mul(F.front, -r.d / 2 + 0.02));
    const m = { kind: 'mirror', storey: c.S.id, room: R.id, ...R_(back, w, 0.03, r.ry), h: 0.8, y: 1.05, layer: 'wall' };
    const W = nearestWall(c.S, back), hit = W ? W.openings.filter((o) => Math.abs(G.dot(G.sub(o.mid, back), W.d)) < o.w / 2 + w / 2) : [];
    const top = Math.min(m.y + m.h, ...hit.map((o) => (o.kind === 'window' ? o.sill - 0.05 : 0)));
    if (top - m.y >= 0.4) { m.h = G.r3(top - m.y); c.pieces.push(m); } else c.drop('mirror', 'window or door right behind the basin');
  }
  // towel rail: free wall (no opening, nothing standing in front), nearest the tub/shower
  const wet = c.S.fixtures.filter((f) => (f.kind === 'tub' || f.kind === 'shower') && f.room === R.id).map((f) => f.centre);
  const target = wet[0] || R.centre;
  const cands = c.along(c.runs, 0.6, 0.1, { winBelow: 1.7 }).filter((r) => c.cover(r, 0).every((k) => c.state[k] === 1 || c.state[k] === 2))
    .filter((r) => !c.pieces.some((p) => p.layer === 'wall' && G.dist([p.x, p.z], [r.x, r.z]) < (p.w + 0.6) / 2 + 0.1))
    .sort((a, b) => G.dist([a.x, a.z], target) - G.dist([b.x, b.z], target));
  if (cands.length) c.pieces.push({ kind: 'towelRail', storey: c.S.id, room: R.id, x: cands[0].x, z: cands[0].z, ry: cands[0].ry, w: 0.6, d: 0.1, h: 0.55, y: 0.95, layer: 'wall' });
  else c.drop('towelRail', 'no free wall');
}
function nearestWall(S, p) { let best = null; for (const W of S.walls) { const r = G.distSeg(p, W.a, W.b); if (!best || r.d < best.d) best = { d: r.d, W }; } return best && best.d < 0.4 ? best.W : null; }

function study(c) {
  if (!deskSet(c)) c.drop('desk', c.last || 'no wall for a desk');
  let sh = null;
  for (const w of [1.6, 1.2, 0.8]) if ((sh = c.put({ kind: 'shelves', h: 2.0, y: 0, front: 0.5 }, c.along(c.runs, w, 0.36, { winBelow: 2.05 }).sort((a, b) => b.run.len - a.run.len)))) break;
  if (!sh) c.drop('shelves', c.last);
}
function singleBed(c, w = 0.9, l = 1.95) {
  const cands = [];
  for (const r of c.along(c.runs, w + 0.06, l + 0.05)) cands.push({ ...r, s: r.run.len - (r.run.line.hasDoor ? 5 : 0) });           // headboard on the wall
  for (const run of c.runs) for (let u = run.u0 + l / 2; u <= run.u1 - l / 2; u += 0.05) {                                          // long side on the wall
    const f = G.add(wallPoint(run.W, u, run.sg), G.mul(run.nIn, (w + 0.06) / 2 + 0.015));
    for (const dir of [run.W.d, G.mul(run.W.d, -1)]) cands.push({ x: f[0], z: f[1], w: w + 0.06, d: l + 0.05, ry: G.ryFacing(dir), s: run.len - 1 });
  }
  cands.sort((a, b) => b.s - a.s);
  return c.put({ kind: 'bed', h: 0.9, y: 0, opts: { mattress: w, single: true } }, cands);
}
function smallShelf(c) {
  for (const w of [0.8, 0.6]) if (c.put({ kind: 'smallShelf', h: 1.2, y: 0 }, c.along(c.runs, w, 0.3, { winBelow: 1.25 }).sort((a, b) => b.run.len - a.run.len))) return true;
  c.drop('smallShelf', c.last); return false;
}
function maidRoom(c) { if (!singleBed(c) && !singleBed(c, 0.9, 1.85) && !singleBed(c, 0.8, 1.85)) c.drop('bed', c.last); smallShelf(c); }
function laundry(c) {
  if (!c.put({ kind: 'washer', h: 0.85, y: 0, front: 0.6 }, c.along(c.runs, 0.6, 0.6).sort((a, b) => b.run.len - a.run.len))) c.drop('washer', c.last);
  smallShelf(c);
}
function outdoor(c) {
  const R = c.R, depth = inscribed(c);
  if (depth >= 1.2) {
    const b = R.bbox, cands = [], dirs = axes(c);
    for (let x = b.x0 + 0.4; x < b.x1; x += 0.1) for (let z = b.z0 + 0.4; z < b.z1; z += 0.1) {
      const k = c.g.at(x, z); if (k < 0 || c.state[k] !== 1) continue;
      for (const dv of dirs) cands.push({ x, z, ry: G.ryFacing(dv), s: -G.dist([x, z], R.centre) });
    }
    cands.sort((a, b2) => b2.s - a.s);
    let ok = false;
    for (const t of cands.slice(0, 600)) {
      const tab = { ...t, w: 0.6, d: 0.6 }, chs = [-1, 1].map((s) => R_(at(tab, s * 0.75, 0), 0.6, 0.6, tab.ry - s * PI / 2));
      if (c.why(tab, { h: 0.5 }) || chs.some((ch) => c.why(ch, { h: 0.8 }))) continue;
      const tp = c.put({ kind: 'outdoorTable', h: 0.5, y: 0 }, [tab]); if (!tp) continue;
      const cp = chs.map((ch) => c.put({ kind: 'outdoorChair', h: 0.8, y: 0 }, [ch])).filter(Boolean);
      if (cp.length === 2) { ok = true; break; }
      cp.reverse().forEach((p) => c.unput(p)); c.unput(tp);
    }
    if (!ok) c.drop('outdoor table + 2 chairs', c.last || 'no spot');
  } else c.drop('outdoor table + 2 chairs', `depth ${depth.toFixed(2)} m < 1.2 m`);
  let n = 0;
  for (const w of [0.9, 0.6]) {
    const cands = c.along(c.runs, w, 0.32).sort((a, b) => Math.min(a.u - a.run.u0, a.run.u1 - a.u) - Math.min(b.u - b.run.u0, b.run.u1 - b.u));
    for (let k = n; k < 2; k++) if (c.put({ kind: 'planter', h: 0.9, y: 0 }, cands, { glassOK: true })) n++;
  }
  if (!n) c.drop('planter', c.last);
}
function inscribed(c) {                                                   // clear depth: twice the largest distance from free floor to an obstacle
  const n = c.g.n, ob = new Uint8Array(n); for (let k = 0; k < n; k++) ob[k] = c.state[k] !== 1 ? 1 : 0;
  let m = 0; const d = edt(ob, c.g.nx, c.g.nz); for (let k = 0; k < n; k++) if (!ob[k]) m = Math.max(m, d[k]);
  return 2 * m * c.g.res;
}
function entry(c) {
  for (const w of [1.2, 1.0]) {
    const con = c.put({ kind: 'console', h: 0.8, y: 0, front: 0.8 }, c.along(c.runs, w, 0.35, { winBelow: 1.9 }).sort((a, b) => b.run.len - a.run.len));
    if (con) { c.pieces.push({ kind: 'mirror', storey: c.S.id, room: c.R.id, ...R_(at(con, 0, -0.35 / 2 + 0.02), 0.8, 0.03, con.ry), h: 0.9, y: 1.15, layer: 'wall' }); return; }
  }
  c.drop('console + mirror', c.last);
}

// ======================= lights =======================
function roomLights(c) {
  const S = c.S, R = c.R, out = [], A = R.area, base = { storey: S.id, room: R.id };
  if (R.type === 'stair') return out;
  if (!R.exterior) {
    const [u, v] = axes(c), n = Math.max(1, Math.min(16, Math.round(A / 3.2))), s = Math.sqrt(A / n);
    const pu = R.poly.map((p) => G.dot(p, u)), pv = R.poly.map((p) => G.dot(p, v));
    const u0 = Math.min(...pu), u1 = Math.max(...pu), v0 = Math.min(...pv), v1 = Math.max(...pv), pts = [];
    const nu = Math.max(1, Math.round((u1 - u0) / s)), nv = Math.max(1, Math.round((v1 - v0) / s));
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
      const a = u0 + ((i + 0.5) * (u1 - u0)) / nu, b = v0 + ((j + 0.5) * (v1 - v0)) / nv, p = G.add(G.mul(u, a), G.mul(v, b));
      if (G.pip(p, R.poly) && G.distPoly(p, R.poly) >= 0.4 && !S.fixtures.some((F) => F.kind === 'closet' && G.pip(p, F.poly))) pts.push(p);
    }
    if (!pts.length) pts.push(R.centre);
    for (const p of pts) out.push({ ...base, kind: 'downlight', x: G.r3(p[0]), y: S.ceil - 0.01, z: G.r3(p[1]) });
    if (MAIN.has(R.type)) out.push({ ...base, kind: 'cove', inset: 0.12, width: 0.28, y: S.ceil - 0.02 });
    const parts = A >= 24 ? [-0.25, 0.25] : [0];
    for (const t of parts) {
      const p = G.add(R.centre, G.mul(u, t * (u1 - u0)));
      const q = G.pip(p, R.poly) ? p : R.centre;
      out.push({ ...base, kind: 'point', x: G.r3(q[0]), y: S.ceil - 0.35, z: G.r3(q[1]), intensity: G.r3(2.5 + (A / parts.length) * 0.45), distance: G.r3(Math.max(5, Math.sqrt(A / parts.length) * 2.6)) });
    }
  } else out.push({ ...base, kind: 'point', x: G.r3(R.centre[0]), y: 2.3, z: G.r3(R.centre[1]), intensity: 1.5, distance: 5 });
  for (const p of c.pieces) {
    if (p.kind === 'pendant' || p.kind === 'linearPendant') out.push({ ...base, kind: 'pendant', x: G.r3(p.x), y: p.y, z: G.r3(p.z) });
    if (p.kind === 'nightstand' || p.kind === 'floorLamp' || p.kind === 'console' || p.kind === 'desk') out.push({ ...base, kind: 'lamp', of: p.kind, x: G.r3(p.x), y: p.kind === 'floorLamp' ? 1.5 : p.kind === 'nightstand' ? 0.75 : 1.0, z: G.r3(p.z) });
  }
  return out;
}

// ======================= cameras: 2-3 per room from the spots that see most of it, toward the main window =======================
const EYE = 1.5, FOV = 62, HFOV = 2 * Math.atan(Math.tan((FOV * PI) / 360) * 16 / 9);
function roomCams(c) {
  const S = c.S, R = c.R, want = R.area >= 12 ? 3 : 2;
  const spots = [];
  for (const p of G.inset(R.poly, 0.45)) spots.push(p);
  for (const D of c.doors) spots.push(G.add(D.O.mid, G.mul(D.nIn, D.O.W.t / 2 + 0.9)));   // clear of the open leaf
  // open door leaves in this room (drawn at 80 degrees by the shell): a camera keeps 0.6 m from them and they block its view
  const leaves = c.doors.filter((D) => D.O.side && D.O.swingRoom === R.id).map(({ O }) => { const a = (80 * PI) / 180, sn = G.mul(O.W.n, O.side); return [O.hinge, G.add(O.hinge, G.mul(G.add(G.mul(O.closed, Math.cos(a)), G.mul(sn, Math.sin(a))), O.w))]; });
  const ok = (p) => { const k = c.g.at(p[0], p[1]); return k >= 0 && c.state[k] === 1 && c.occ[k] < 0 && G.pip(p, R.poly) && !c.pieces.some((q) => q.layer === 'floor' && G.inRect(p, q, 0.35)) && leaves.every(([a, b]) => G.distSeg(p, a, b).d > 0.6); };
  const samples = [], step = Math.max(5, Math.round(Math.sqrt(R.area / 250) / c.g.res));       // about 250 floor samples per room
  for (let k = 0; k < c.g.n; k++) { const i = k % c.g.nx, j = (k - i) / c.g.nx; if (i % step || j % step || c.state[k] !== 1) continue; samples.push([c.g.cx(i), c.g.cz(j)]); }
  const main = c.lines.find((L) => L.main), win = main ? [...main.wins].sort((a, b) => b.w - a.w)[0] : null;
  const seen = (p, q) => { const L = G.dist(p, q), n = Math.ceil(L / 0.3); for (let i = 1; i < n; i++) if (!G.pip(G.lerp2(p, q, i / n), R.poly)) return false; return true; };
  const tall = c.pieces.filter((p) => p.layer === 'floor' && p.h > 1.6);
  const blocked = (p, q) => leaves.some(([a, b]) => G.segsCross(p, q, a, b)) || tall.some((t) => { for (let i = 1; i < 10; i++) if (G.inRect(G.lerp2(p, q, i / 10), t)) return true; return false; });
  const score = (p, dir) => {
    let v = 0; for (const q of samples) { const d = G.sub(q, p), L = G.len(d); if (L < 0.5) continue; const a = Math.acos(Math.max(-1, Math.min(1, G.dot(d, dir) / L))); if (a < HFOV / 2 && seen(p, q) && !blocked(p, q)) v++; }
    return v / Math.max(1, samples.length);
  };
  const opts = [];
  for (const p of spots) {
    if (!ok(p)) continue;
    const dirs = [G.norm(G.sub(R.centre, p))];
    if (win) dirs.push(G.norm(G.sub(win.mid, p)), G.norm(G.add(G.norm(G.sub(win.mid, p)), G.norm(G.sub(R.centre, p)))));
    for (const d of dirs) { if (!Number.isFinite(d[0]) || G.len(d) < 0.5) continue; let s = score(p, d); if (win) { const a = Math.acos(Math.max(-1, Math.min(1, G.dot(G.norm(G.sub(win.mid, p)), d)))); if (a < HFOV / 2 - 0.1 && seen(p, G.add(win.mid, G.mul(G.sub(p, win.mid), 0.05)))) s += 0.25; } opts.push({ p, d, s }); }
  }
  opts.sort((a, b) => b.s - a.s);
  const pick = [];
  for (const o of opts) { if (pick.length >= want) break; if (pick.every((q) => G.dist(q.p, o.p) > 1.0 || G.dot(q.d, o.d) < 0.5)) pick.push(o); }
  if (!pick.length) pick.push({ p: R.centre, d: [0, 1] });
  return pick.map(({ p, d }) => {
    let far = 1.0; for (let t = 0.5; t < 30; t += 0.25) { const q = G.add(p, G.mul(d, t)); if (!G.pip(q, R.poly)) break; far = t; }
    const tq = G.add(p, G.mul(d, far)), ty = EYE - Math.min(0.5, far * 0.08);
    return { pos: [G.r3(p[0]), G.r3(S.level + EYE), G.r3(p[1])], target: [G.r3(tq[0]), G.r3(S.level + ty), G.r3(tq[1])], fov: FOV };
  });
}
