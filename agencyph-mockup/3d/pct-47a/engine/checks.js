// checks: re-tests a finished piece list against the hard furnishing rules, from scratch (not the placement order).
// In: analyze(plan) result + pieces (furnish.js, plus fixture pieces if wanted). Out: violation counts + a list.
//   outside  - any sample of a floor/rug piece outside its room polygon (wall pieces: their centre)
//   overlap  - floor pieces overlapping each other (1 cm tolerance), a wall body or a fixture; rugs overlapping rugs
//   door     - floor or rug piece inside a door swing or the 0.9 m in front of a door / sliding door / cased opening
//   path     - a room where two doors the empty room linked with a 0.8 m path are no longer linked
//   glass    - piece taller than 0.6 m within 0.5 m of floor-to-ceiling glass (plants allowed; reported, not a hard rule)
import * as G from './geom.js';
import { RoomCtx, DOOR_CLEAR } from './room.js';

export function checkPieces(an, pieces) {
  const list = [], add = (kind, p, why) => list.push({ kind, storey: p.storey, room: p.room, piece: p.kind, at: [G.r3(p.x), G.r3(p.z)], why });
  for (const S of an.storeys) {
    const mine = pieces.filter((p) => p.storey === S.id), floor = mine.filter((p) => p.layer === 'floor'), rugs = mine.filter((p) => p.layer === 'rug');
    const room = (id) => S.rooms.find((r) => r.id === id);
    for (const p of mine) {
      const R = room(p.room); if (!R) { add('outside', p, 'unknown room'); continue; }
      if (p.layer === 'floor' || p.layer === 'rug') { if (!G.polyInside(G.rectCorners(p, -0.005), R.poly)) add('outside', p, 'sticks out of its room'); }
      else if (!G.pip([p.x, p.z], R.poly)) add('outside', p, 'centre outside its room');
    }
    const P = (p) => G.rectCorners(p, -0.005);
    for (const set of [floor, rugs]) for (let i = 0; i < set.length; i++) for (let j = i + 1; j < set.length; j++) if (G.polysOverlap(P(set[i]), P(set[j]))) add('overlap', set[i], `overlaps ${set[j].kind}`);
    for (const p of floor) {
      const W = S.walls.find((w) => G.polysOverlap(P(p), w.quad)); if (W) add('overlap', p, `inside wall ${W.id}`);
      const F = S.fixtures.find((f) => G.polysOverlap(P(p), f.poly)); if (F) add('overlap', p, `overlaps fixture ${F.kind}`);
    }
    // door zones, rebuilt from the openings; each zone belongs to the room on its side of the wall
    const zones = [];
    for (const O of S.openings) {
      if (!['door', 'sliding', 'opening'].includes(O.kind)) continue;
      for (const sg of [1, -1]) {
        const n = G.mul(O.W.n, sg), c = G.add(O.mid, G.mul(n, O.W.t / 2 + DOOR_CLEAR / 2)), rid = sg > 0 ? O.rooms.p : O.rooms.m;
        zones.push({ rid, poly: G.rectCorners({ x: c[0], z: c[1], w: O.w, d: DOOR_CLEAR, ry: G.ryFacing(n) }), what: `within ${DOOR_CLEAR} m in front of the ${O.kind} on ${O.wall}` });
      }
      if (O.side) zones.push({ rid: O.swingRoom, poly: G.sector(O.hinge, O.closed, G.mul(O.W.n, O.side), O.w), what: `in the swing of the door on ${O.wall}` });
    }
    for (const p of [...floor, ...rugs]) { const z = zones.find((zz) => zz.rid === p.room && G.polysOverlap(P(p), zz.poly)); if (z) add('door', p, z.what); }
    // glass (soft)
    for (const O of S.openings) {
      if (!((O.kind === 'window' && O.sill <= 0.15) || O.kind === 'sliding')) continue;
      for (const sg of [1, -1]) {
        const n = G.mul(O.W.n, sg), c = G.add(O.mid, G.mul(n, O.W.t / 2 + 0.25)), zr = { x: c[0], z: c[1], w: O.w, d: 0.5, ry: G.ryFacing(n) };
        for (const p of floor) if (p.h > 0.6 && p.kind !== 'plant' && p.kind !== 'planter' && p.kind !== 'stool' && G.polysOverlap(P(p), G.rectCorners(zr))) add('glass', p, `in front of glass on ${O.wall}`);
      }
    }
    // paths: rebuild each room empty, then stamp the finished pieces and compare
    for (const R of S.rooms) {
      const ps = floor.filter((p) => p.room === R.id); if (!ps.length) continue;
      const c = new RoomCtx(S, R);
      for (const p of ps) for (const k of c.cover(p)) c.occ[k] = 0;
      if (!c.pathsOK()) add('path', { ...ps[0], kind: '(room)' }, `door-to-door path blocked in ${R.id}`);
    }
  }
  const counts = { outside: 0, overlap: 0, door: 0, path: 0, glass: 0 };
  for (const v of list) counts[v.kind]++;
  return { counts, list };
}
