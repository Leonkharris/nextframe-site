// walk: first-person walking inside one storey, and the reachability flood fill the tests use.
// Collision is 2D: the shell's wall parts (door, opening and open-slider gaps left out), rails, fixture footprints and
// floor-standing furniture (not rugs). The walker is a circle of radius R; door leaves are not collision.
// In: storey record from shell.js (+ fixtures coll), pieces. Out: Collider, floodFill(), createWalk(env) -> hooks.
import * as G from './geom.js';

export const R = 0.25, EYE = 1.6, SPEED = 1.55, SPRINT = 2.45, PITCH = 1.15;

// segments of every obstacle polygon in 1 m buckets
export class Collider {
  constructor(polys) {
    this.polys = polys.filter((p) => p && p.length >= 3); this.b = new Map();
    for (const P of this.polys) for (let i = 0; i < P.length; i++) {
      const a = P[i], c = P[(i + 1) % P.length], bb = G.bbox([a, c]), s = [a, c];
      for (let x = Math.floor(bb.x0 - R); x <= Math.floor(bb.x1 + R); x++) for (let z = Math.floor(bb.z0 - R); z <= Math.floor(bb.z1 + R); z++) { const k = `${x},${z}`; if (!this.b.has(k)) this.b.set(k, []); this.b.get(k).push(s); }
    }
    this.boxes = this.polys.map((P) => ({ P, bb: G.bbox(P) }));
  }
  near(p) { return this.b.get(`${Math.floor(p[0])},${Math.floor(p[1])}`) || []; }
  inside(p) { return this.boxes.some(({ P, bb }) => p[0] > bb.x0 && p[0] < bb.x1 && p[1] > bb.z0 && p[1] < bb.z1 && G.pip(p, P)); }
  clear(p, r = R) { return !this.inside(p) && this.near(p).every(([a, b]) => G.distSeg(p, a, b).d >= r); }
  // push a circle out of every segment it touches (a few passes)
  resolve(p, r = R) {
    let q = p.slice();
    for (let it = 0; it < 4; it++) {
      let moved = false;
      for (const [a, b] of this.near(q)) {
        const { d, t } = G.distSeg(q, a, b); if (d >= r) continue;
        const c = G.lerp2(a, b, Math.max(0, Math.min(1, t))), n = d > 1e-6 ? G.norm(G.sub(q, c)) : G.rot90(G.norm(G.sub(b, a)));
        q = G.add(c, G.mul(n, r + 1e-4)); moved = true;
      }
      if (!moved) break;
    }
    return q;
  }
}
export const pieceBoxes = (pieces, sid) => pieces.filter((p) => p.storey === sid && p.layer === 'floor' && !p.fixture && p.h > 0.25).map((p) => G.rectCorners(p));

// where a walk on this storey starts: just inside the entry door (a door with outside on one side), else the hall / foyer / stair
export function startPoint(S) {
  for (const O of S.openings) {
    if (O.kind !== 'door' && O.kind !== 'opening') continue;
    if (O.op === 'rollup') continue;
    for (const sg of [1, -1]) {
      const here = sg > 0 ? O.rooms.p : O.rooms.m, other = sg > 0 ? O.rooms.m : O.rooms.p;
      const R0 = S.rooms.find((r) => r.id === here);
      if (here && !other && R0 && !R0.exterior) return { p: G.add(O.mid, G.mul(O.W.n, sg * (O.W.t / 2 + 0.5))), from: `entry door on ${O.wall}` };
    }
  }
  const R1 = S.rooms.find((r) => r.type === 'foyer') || S.rooms.find((r) => r.type === 'hall') || S.rooms.find((r) => S.fixtures.some((f) => f.kind === 'stair' && G.pip(f.centre, r.poly))) || S.rooms.slice().sort((a, b) => b.area - a.area)[0];
  return { p: R1.centre, from: `centre of ${R1.id} (no entry door on this storey)` };
}

// 0.25 m flood fill from the start point; a cell is walkable when its centre is inside a room and the walker fits there
export function floodFill(S, col, start, res = 0.25) {
  const all = S.rooms.flatMap((r) => r.poly), bb = G.bbox(all), nx = Math.ceil((bb.x1 - bb.x0) / res) + 1, nz = Math.ceil((bb.z1 - bb.z0) / res) + 1;
  // a cell is walkable when the walker fits at one of 9 spots inside it (so a 0.7 m door is found wherever the grid falls)
  const cell = (i, j) => [bb.x0 + i * res, bb.z0 + j * res], ok = new Int8Array(nx * nz), roomOf = new Array(nx * nz).fill(null), spots = new Array(nx * nz);
  const off = [-0.4, 0, 0.4].map((k) => k * res);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const c = cell(i, j), r = S.roomAt(c); if (!r) continue;
    const sp = []; for (const a of off) for (const b of off) { const p = [c[0] + a, c[1] + b]; if (col.clear(p)) sp.push(p); }
    if (sp.length) { ok[j * nx + i] = 1; roomOf[j * nx + i] = r.id; spots[j * nx + i] = sp; }
  }
  let s = -1, bd = 1e9;
  for (let k = 0; k < ok.length; k++) if (ok[k]) { const d = G.dist(cell(k % nx, (k / nx) | 0), start); if (d < bd) { bd = d; s = k; } }
  const seen = new Uint8Array(nx * nz), q = s >= 0 ? [s] : []; if (s >= 0) seen[s] = 1;
  const step = (a, b) => spots[a].some((p) => spots[b].some((q) => G.dist(p, q) <= res * 1.5 && col.clear(G.lerp2(p, q, 0.5))));
  while (q.length) {
    const k = q.pop(), i = k % nx, j = (k / nx) | 0;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const a = i + di, b = j + dj; if (a < 0 || b < 0 || a >= nx || b >= nz) continue;
      const m = b * nx + a; if (!ok[m] || seen[m] || !step(k, m)) continue; seen[m] = 1; q.push(m);
    }
  }
  const rooms = {};
  for (const r of S.rooms) rooms[r.id] = { free: 0, reached: 0 };
  for (let k = 0; k < ok.length; k++) if (ok[k]) { rooms[roomOf[k]].free++; if (seen[k]) rooms[roomOf[k]].reached++; }
  const unreached = Object.entries(rooms).filter(([, v]) => v.free > 0 && v.reached === 0).map(([k]) => k);
  const noFree = Object.entries(rooms).filter(([, v]) => v.free === 0).map(([k]) => k);
  return { storey: S.id, startOffset: G.r3(bd), cells: ok.reduce((a, b) => a + b, 0), reached: seen.reduce((a, b) => a + b, 0), rooms, unreached, noFree, grid: { x0: bb.x0, z0: bb.z0, res, nx, nz, ok: Array.from(ok), seen: Array.from(seen) } };
}

// the closest spot (rings of 5 cm, up to 2 m) where the walker fits
export function nearestClear(col, p) {
  for (let r = 0.05; r <= 2; r += 0.05) for (let k = 0; k < 24; k++) { const a = (k / 24) * Math.PI * 2, q = [p[0] + Math.cos(a) * r, p[1] + Math.sin(a) * r]; if (col.clear(q)) return q; }
  return p;
}
const wrapPi = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const approach = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));

// A* on a 0.3 m grid so tap-to-walk can slip around furniture instead of grinding into it
function findPath(col, start, goal) {
  const res = 0.3, pad = 1.2;
  const g = nearestClear(col, goal), s = start;
  const x0 = Math.min(s[0], g[0]) - pad, z0 = Math.min(s[1], g[1]) - pad;
  const x1 = Math.max(s[0], g[0]) + pad, z1 = Math.max(s[1], g[1]) + pad;
  const nx = Math.max(2, Math.ceil((x1 - x0) / res) + 1), nz = Math.max(2, Math.ceil((z1 - z0) / res) + 1);
  if (nx * nz > 8000) return [g];
  const idx = (i, j) => j * nx + i, cell = (i, j) => [x0 + i * res, z0 + j * res];
  const walkable = (i, j) => i >= 0 && j >= 0 && i < nx && j < nz && col.clear(cell(i, j));
  const nearestCell = (p) => {
    let bi = 0, bj = 0, bd = 1e9;
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) if (walkable(i, j)) { const d = G.dist(cell(i, j), p); if (d < bd) { bd = d; bi = i; bj = j; } }
    return [bi, bj];
  };
  const [si, sj] = nearestCell(s), [gi, gj] = nearestCell(g);
  const keyS = idx(si, sj), keyG = idx(gi, gj);
  const open = [keyS], came = new Int32Array(nx * nz).fill(-1), gScore = new Float32Array(nx * nz).fill(1e9), seen = new Uint8Array(nx * nz);
  gScore[keyS] = 0;
  const neigh = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  while (open.length) {
    let best = 0, bestF = 1e9;
    for (let k = 0; k < open.length; k++) { const id = open[k], i = id % nx, j = (id / nx) | 0, f = gScore[id] + G.dist(cell(i, j), g); if (f < bestF) { bestF = f; best = k; } }
    const cur = open.splice(best, 1)[0]; if (seen[cur]) continue; seen[cur] = 1;
    if (cur === keyG) break;
    const ci = cur % nx, cj = (cur / nx) | 0;
    for (const [di, dj] of neigh) {
      const ni = ci + di, nj = cj + dj; if (!walkable(ni, nj)) continue;
      if (di && dj && (!walkable(ci + di, cj) || !walkable(ci, cj + dj))) continue;
      const nid = idx(ni, nj), step = (di && dj ? 1.414 : 1) * res, tent = gScore[cur] + step;
      if (tent < gScore[nid]) { gScore[nid] = tent; came[nid] = cur; open.push(nid); }
    }
  }
  if (came[keyG] < 0 && keyG !== keyS) return [g];
  const pts = []; let c = keyG;
  while (c >= 0) { pts.push(cell(c % nx, (c / nx) | 0)); if (c === keyS) break; c = came[c]; }
  pts.reverse();
  if (!pts.length) return [g];
  pts[pts.length - 1] = g;
  return pts;
}

// env: { camera(pos, yaw, pitch), collider(sid), storeyLevel(sid), room(id), onExit }
export function createWalk(env) {
  const st = {
    active: false, sid: null, p: [0, 0], yaw: 0, pitch: 0, keys: new Set(), col: null,
    goal: null, path: null, analog: [0, 0], vel: [0, 0], lookVel: [0, 0],
    home: null, stuck: 0, lastP: [0, 0],
  };
  const pose = () => env.camera([st.p[0], env.storeyLevel(st.sid) + EYE + (env.floorAt ? env.floorAt(st.sid, st.p) : 0), st.p[1]], st.yaw, st.pitch);   // eye rises on stair steps
  function enter(roomId, at = null) {
    const R0 = env.room(roomId); if (!R0) return false;
    st.sid = R0.storey; st.col = env.collider(st.sid);
    const cam = at || (R0.cams && R0.cams[0]);
    st.p = cam ? [cam.pos[0], cam.pos[2]] : R0.centre.slice();
    st.yaw = cam ? Math.atan2(cam.target[0] - cam.pos[0], cam.target[2] - cam.pos[2]) : 0; st.pitch = 0;
    if (!(at && at.exact) && !st.col.clear(st.p)) st.p = nearestClear(st.col, st.p);   // exact: keep the pose (matched shots against Blender renders)
    st.active = true; st.goal = null; st.path = null; st.vel = [0, 0]; st.lookVel = [0, 0]; st.stuck = 0;
    st.home = { roomId, at: at ? { pos: at.pos ? at.pos.slice() : null, target: at.target ? at.target.slice() : null, exact: at.exact } : null, p: st.p.slice(), yaw: st.yaw, pitch: 0 };
    pose(); return true;
  }
  function tryStep(dx, dz) {
    const q = st.col.resolve([st.p[0] + dx, st.p[1] + dz]);
    if (!st.col.inside(q)) { st.p = q; return true; }
    return false;
  }
  function move(dx, dz) {
    const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 0.05));
    for (let i = 0; i < n; i++) {
      const sx = dx / n, sz = dz / n;
      if (tryStep(sx, sz)) continue;
      if (tryStep(sx, 0) || tryStep(0, sz)) continue;   // slide along walls instead of sticking
    }
  }
  function wishDir() {
    const f = [Math.sin(st.yaw), Math.cos(st.yaw)], r = [-f[1], f[0]];
    let v = [0, 0];
    if (st.keys.has('KeyW') || st.keys.has('ArrowUp')) v = G.add(v, f);
    if (st.keys.has('KeyS') || st.keys.has('ArrowDown')) v = G.sub(v, f);
    if (st.keys.has('KeyA') || st.keys.has('KeyQ')) v = G.sub(v, r);
    if (st.keys.has('KeyD')) v = G.add(v, r);
    if (st.analog[0] || st.analog[1]) { v = G.add(v, G.add(G.mul(r, st.analog[0]), G.mul(f, st.analog[1]))); }
    const L = G.len(v); return L > 1e-4 ? G.mul(v, 1 / Math.max(1, L)) : [0, 0];
  }
  function followPath(dt) {
    if (!st.path || !st.path.length) { st.goal = null; st.path = null; return [0, 0]; }
    while (st.path.length && G.dist(st.path[0], st.p) < 0.12) st.path.shift();
    if (!st.path.length) { st.goal = null; return [0, 0]; }
    const d = G.sub(st.path[0], st.p), L = G.len(d) || 1, dir = G.mul(d, 1 / L);
    const want = Math.atan2(dir[0], dir[1]);
    st.yaw += wrapPi(want - st.yaw) * Math.min(1, dt * 5.5);
    return dir;
  }
  function update(dt) {
    if (!st.active) return;
    if (st.keys.has('ArrowLeft')) st.yaw += dt * 1.7;
    if (st.keys.has('ArrowRight')) st.yaw -= dt * 1.7;
    if (st.lookVel[0] || st.lookVel[1]) {
      st.yaw += st.lookVel[0] * dt; st.pitch = Math.max(-PITCH, Math.min(PITCH, st.pitch + st.lookVel[1] * dt));
      const damp = Math.exp(-7.5 * dt); st.lookVel[0] *= damp; st.lookVel[1] *= damp;
      if (Math.hypot(st.lookVel[0], st.lookVel[1]) < 0.01) st.lookVel = [0, 0];
    }
    let wish = wishDir();
    if (G.len(wish) > 0.05) { st.goal = null; st.path = null; }
    else if (st.goal) wish = followPath(dt);
    const sprint = st.keys.has('ShiftLeft') || st.keys.has('ShiftRight');
    const maxSp = sprint ? SPRINT : SPEED;
    const target = G.mul(wish, maxSp);
    st.vel[0] = approach(st.vel[0], target[0], G.len(wish) > 0.05 ? 9 : 12, dt);
    st.vel[1] = approach(st.vel[1], target[1], G.len(wish) > 0.05 ? 9 : 12, dt);
    if (G.len(st.vel) > 0.02) move(st.vel[0] * dt, st.vel[1] * dt);
    if (st.goal) {
      if (G.dist(st.p, st.lastP) < 0.004) st.stuck += dt; else st.stuck = 0;
      st.lastP = st.p.slice();
      if (st.stuck > 0.7) { st.goal = null; st.path = null; st.stuck = 0; st.vel = [0, 0]; }
    }
    pose();
  }
  const hooks = {
    enter, update, get active() { return st.active },
    exit() { st.active = false; st.keys.clear(); st.analog = [0, 0]; st.vel = [0, 0]; st.lookVel = [0, 0]; st.goal = null; st.path = null; if (env.onExit) env.onExit(); },
    state: () => ({ active: st.active, storey: st.sid, x: G.r3(st.p[0]), z: G.r3(st.p[1]), yaw: G.r3(st.yaw), pitch: G.r3(st.pitch) }),
    key(code, s = 0.5) { st.keys.add(code); for (let t = 0; t < s; t += 1 / 30) update(1 / 30); st.keys.delete(code); return hooks.state(); },
    down: (code) => st.keys.add(code), up: (code) => st.keys.delete(code),
    goTo(x, z) {
      if (!st.col) return;
      const dest = nearestClear(st.col, [x, z]);
      st.goal = dest; st.path = findPath(st.col, st.p, dest); st.stuck = 0; st.lastP = st.p.slice();
    },
    look(dYaw, dPitch = 0) { st.yaw += dYaw; st.pitch = Math.max(-PITCH, Math.min(PITCH, st.pitch + dPitch)); pose(); },
    lookInertia(yawVel, pitchVel) { st.lookVel = [yawVel, pitchVel]; },
    setAnalog(x, z) { st.analog = [Math.max(-1, Math.min(1, x)), Math.max(-1, Math.min(1, z))]; if (x || z) { st.goal = null; st.path = null; } },
    dolly(metres) {
      if (!st.active) return;
      const f = [Math.sin(st.yaw), Math.cos(st.yaw)];
      move(f[0] * metres, f[1] * metres); pose();
    },
    reset() {
      if (!st.home) return false;
      const h = st.home; st.p = h.p.slice(); st.yaw = h.yaw; st.pitch = h.pitch; st.goal = null; st.path = null; st.vel = [0, 0]; st.lookVel = [0, 0];
      if (!st.col.clear(st.p)) st.p = nearestClear(st.col, st.p); pose(); return true;
    },
    sim(s = 1) { for (let t = 0; t < s; t += 1 / 30) update(1 / 30); return hooks.state(); },
  };
  return hooks;
}
