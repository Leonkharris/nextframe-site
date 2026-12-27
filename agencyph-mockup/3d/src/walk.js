// walk: first-person walk-through of the closed-up house (WALK INSIDE). create(api) is called from main.js, which owns the
// camera state, the level switch and the photo overlay. Look = drag, move = W A S D / arrows / tap the floor, walls = horizontal ray
// tests against the shell. Yaw is degrees, 0 = facing +z, positive turns RIGHT; pitch positive looks up.
import { FURNITURE } from './rooms.js';
const EYE = 1.65, R = 0.3, CLR = 0.25, SPEED = 1.6, RUN = 1.9, PITCH = 60, DIRS = 12, HS = [0.3, 0.9, 1.5], HINT = matchMedia('(pointer: coarse)').matches ? 'Drag to look around · tap the floor to walk there' : 'Drag to look · tap the floor or use W A S D to move';
const MESH = /^house-(ground|first|roof)-(vc|glass|lit|rail)$/;
const STAIR = { ground: [-0.85, -8.9, 0.5, -4.15] };               // the floating stair is thin plates; walking under it is not a thing, so it blocks as a box
const GO = { ground: 'great', first: 'primary', roof: 'rooftop' }, HALL = { ground: 'Service area', first: 'Hall', roof: 'Roof terrace' };
const KEYS = { KeyW: 'f', ArrowUp: 'f', KeyS: 'b', ArrowDown: 'b', KeyA: 'l', ArrowLeft: 'l', KeyD: 'r', ArrowRight: 'r' };

export function create(A) {
  const { THREE, layout, rooms, cur, camera, canvas } = A, { FLOOR_Y, FOOTPRINT: F } = layout;
  const $ = (s) => document.querySelector(s), rad = Math.PI / 180;
  const S = { active: false, ready: false, photo: false, floor: 'ground', x: 0, z: 0, yaw: 0, pitch: 0, base: 66, goal: null, stall: 0, prevLevel: null, pose: null, moved: false, room: null, pano: null };      // pano: the standing point whose panorama this room is shown with (src/panowalk.js)
  const keys = new Set(), BOUNDS = { ground: [F.x0 + R, F.z0 + R, F.x1 - R, F.z1 - R], first: [F.x0 + R, F.z0 + R, F.x1 - R, F.z1 - R], roof: [-11.7, -9.7, 11.7, 10.2] };
  const rc = new THREE.Raycaster(), o3 = new THREE.Vector3(), d3 = new THREE.Vector3(), ndc = new THREE.Vector2();
  const byId = (id) => rooms.find((r) => r.id === id);

  // ---------- collision: per storey, one triangle soup of the upright faces between knee and head (floor-local coordinates) ----------
  const soups = {};
  function soup(fl) {
    if (soups[fl]) return soups[fl];
    const pos = [], a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
    for (const o of A.ctx.house.floors[fl].children) {
      if (!o.isMesh || !MESH.test(o.name) || o.name.split('-')[1] !== fl) continue;
      const g = o.geometry, p = g.attributes.position, ix = g.index, cnt = ix ? ix.count : p.count;
      for (let i = 0; i < cnt; i += 3) {
        const [i0, i1, i2] = ix ? [ix.getX(i), ix.getX(i + 1), ix.getX(i + 2)] : [i, i + 1, i + 2];
        a.fromBufferAttribute(p, i0).applyMatrix4(o.matrix); b.fromBufferAttribute(p, i1).applyMatrix4(o.matrix); c.fromBufferAttribute(p, i2).applyMatrix4(o.matrix);
        n.subVectors(b, a).cross(c.clone().sub(a)).normalize();
        if (Math.abs(n.y) > 0.5 || Math.max(a.y, b.y, c.y) < 0.25 || Math.min(a.y, b.y, c.y) > 1.9) continue;
        pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
      }
    }
    if (STAIR[fl]) {
      const [x0, z0, x1, z1] = STAIR[fl], y0 = 0, y1 = 2, v = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
      for (let k = 0; k < 4; k++) { const [ax, az] = v[k], [bx, bz] = v[(k + 1) % 4]; pos.push(ax, y0, az, bx, y0, bz, bx, y1, bz, ax, y0, az, bx, y1, bz, ax, y1, az); }
    }
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    return (soups[fl] = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })));
  }
  // push (S.x, S.z) out of any wall closer than R, along that wall's own normal, so a wall slides you instead of stopping you
  // furniture: every whole piece from rooms.js that stands on the floor (rugs / flat things excluded), or hangs low and juts out, becomes a rotated rectangle
  const obs = {};
  function obstacles(fl) {
    if (hooks.noObs) return [];
    return obs[fl] || (obs[fl] = FURNITURE.filter((f) => f.floor === fl && (f.y < 0.3 ? f.y + f.h > 0.35 : f.y < 1.8 && Math.min(f.w, f.d) > 0.3))
      .map((f) => ({ f, x: f.x, z: f.z, c: Math.cos(f.ry), s: Math.sin(f.ry), hx: f.w / 2, hz: f.d / 2, r: Math.hypot(f.w, f.d) / 2 + CLR })));
  }
  // push (S.x, S.z) out of every piece closer than CLR; returns how far it moved (local frame: x' = dx c - dz s, z' = dx s + dz c)
  function pushOut(x, z, apply) {
    let moved = 0;
    for (const o of obstacles(S.floor)) {
      const dx = x - o.x, dz = z - o.z; if (dx * dx + dz * dz > o.r * o.r) continue;
      const lx = dx * o.c - dz * o.s, lz = dx * o.s + dz * o.c, qx = Math.max(-o.hx, Math.min(o.hx, lx)), qz = Math.max(-o.hz, Math.min(o.hz, lz));
      let ex = lx - qx, ez = lz - qz, d = Math.hypot(ex, ez), px, pz;
      if (d >= CLR) continue;
      if (d > 1e-6) { px = ex / d * (CLR - d); pz = ez / d * (CLR - d); }
      else { const a = o.hx - Math.abs(lx), b = o.hz - Math.abs(lz); if (a < b) { px = Math.sign(lx || 1) * (a + CLR); pz = 0; } else { px = 0; pz = Math.sign(lz || 1) * (b + CLR); } }
      const wx = px * o.c + pz * o.s, wz = -px * o.s + pz * o.c; x += wx; z += wz; moved = Math.max(moved, Math.hypot(wx, wz));
    }
    if (apply) { S.x = x; S.z = z; }
    return moved;
  }
  function resolve() {
    const m = soup(S.floor);
    for (let it = 0; it < 4; it++) {
      let bp = 0, bx = 0, bz = 0;
      for (const h of HS) for (let k = 0; k < DIRS; k++) {
        const t = (k / DIRS) * Math.PI * 2; d3.set(Math.sin(t), 0, Math.cos(t)); o3.set(S.x, h, S.z);
        rc.set(o3, d3); rc.near = 0; rc.far = R;
        const hit = rc.intersectObject(m, false)[0]; if (!hit) continue;
        let nx = hit.face.normal.x, nz = hit.face.normal.z; const len = Math.hypot(nx, nz);
        if (len < 0.2) { nx = -d3.x; nz = -d3.z; } else { nx /= len; nz /= len; }
        if (nx * d3.x + nz * d3.z > 0) { nx = -nx; nz = -nz; }
        const pen = R + ((hit.point.x - S.x) * nx + (hit.point.z - S.z) * nz);
        if (pen > bp) { bp = pen; bx = nx; bz = nz; }
      }
      const po = pushOut(S.x, S.z, true);
      if (bp < 0.002 && po < 0.002) break;
      S.x += bx * bp; S.z += bz * bp;
    }
    pushOut(S.x, S.z, true);
    const [x0, z0, x1, z1] = BOUNDS[S.floor]; S.x = Math.min(x1, Math.max(x0, S.x)); S.z = Math.min(z1, Math.max(z0, S.z));
  }
  // landing spot blocked (inside a piece, or pushed into a wall by one)? take the nearest free point on a 0.1 m spiral
  function nudge() {
    const x0 = S.x, z0 = S.z, free = () => { const x = S.x, z = S.z; resolve(); const ok = Math.hypot(S.x - x, S.z - z) < 0.01 && pushOut(S.x, S.z, false) < 0.002; return ok; };
    if (free()) return;
    for (let r = 0.1; r < 4; r += 0.1) for (let k = 0, n = Math.ceil(r * 63); k < n; k++) { S.x = x0 + r * Math.cos(k / n * 6.2832); S.z = z0 + r * Math.sin(k / n * 6.2832); if (free()) return; }
    S.x = x0; S.z = z0;
  }
  function move(dx, dz) { const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 0.08)); for (let i = 0; i < n; i++) { S.x += dx / n; S.z += dz / n; resolve(); } }

  // ---------- rooms ----------
  const roomAt = (x, z, fl = S.floor) => rooms.find((r) => r.floor === fl && !r.exterior && x >= r.rect.x0 && x <= r.rect.x1 && z >= r.rect.z0 && z <= r.rect.z1) || (fl === 'roof' ? byId('rooftop') : null);
  const hasPhoto = (r) => !!(r && A.photoSrc(r));
  const bar = { name: $('#wb-name'), rooms: $('#wb-rooms'), floors: $('#wb-floors'), photo: $('#wb-photo'), hint: $('#walkhint') };
  const here = () => (S.pano ? byId(S.pano.room) : roomAt(S.x, S.z));
  function syncBar() {
    const r = here(), id = r ? r.id : 'hall';
    if (S.room !== id) { S.room = id; bar.name.textContent = r ? r.name : HALL[S.floor]; document.body.dataset.walk = id; bar.rooms.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.room === id)); }
    bar.photo.style.display = hasPhoto(r) ? '' : 'none'; bar.photo.textContent = S.photo ? 'BACK TO 3D' : 'SEE PHOTO';
    bar.floors.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.floor === S.floor));
  }
  function buildRooms() {
    bar.rooms.innerHTML = '';
    for (const r of rooms.filter((x) => x.floor === S.floor && (!x.exterior || S.floor === 'roof'))) {
      const b = document.createElement('button'); b.className = 'chip'; b.dataset.room = r.id; b.textContent = r.name; b.onclick = () => goRoom(r); bar.rooms.appendChild(b);
    }
  }
  for (const [fl, name] of [['ground', 'GROUND'], ['first', 'UPPER'], ['roof', 'ROOF']]) {
    const b = document.createElement('button'); b.className = 'chip'; b.dataset.floor = fl; b.textContent = name; b.onclick = () => goRoom(byId(GO[fl])); bar.floors.appendChild(b);
  }
  bar.hint.textContent = HINT; addEventListener('blur', () => keys.clear());

  // ---------- view ----------
  const fovNow = () => (innerWidth / innerHeight < 1 && !S.pano ? Math.max(S.base, 80) : S.base);
  const eye = () => (S.pano ? [...S.pano.pos] : [S.x, FLOOR_Y[S.floor] + EYE, S.z]);
  const dirOf = (yaw, pitch) => [-Math.sin(yaw * rad) * Math.cos(pitch * rad), Math.sin(pitch * rad), Math.cos(yaw * rad) * Math.cos(pitch * rad)];
  function pose() {
    const e = eye(), d = dirOf(S.yaw, S.pitch); cur.pos.set(e[0], e[1], e[2]); cur.target.set(e[0] + d[0] * 10, e[1] + d[1] * 10, e[2] + d[2] * 10); cur.fov = fovNow();
  }
  const spec = () => { const e = eye(), d = dirOf(S.yaw, S.pitch); return { pos: e, target: [e[0] + d[0] * 10, e[1] + d[1] * 10, e[2] + d[2] * 10], fov: fovNow() }; };
  function handOver(tw) { S.ready = false; tw.done = () => { S.ready = true; pose(); syncBar(); if (S.pano) arrive(); }; }
  const hint = () => { bar.hint.textContent = S.pano ? 'Drag to look around' : HINT; };
  function sees(a, b) {                                   // a clear line between two spots of this storey, 1 m up
    o3.set(a[0], 1, a[1]); d3.set(b[0] - a[0], 0, b[1] - a[1]); const d = d3.length(); rc.set(o3, d3.normalize()); rc.near = 0; rc.far = d;
    return !rc.intersectObject(soup(S.floor), false).length;
  }
  function arrive() {
    A.pano.engage(S.pano, { yaw: S.yaw, pitch: S.pitch, fov: S.base }, {
      look(yaw, pitch, fov) { S.yaw = yaw; S.pitch = pitch; S.base = fov; heard(); },
      fail() { S.pano = null; hint(); resolve(); nudge(); pose(); syncBar(); },     // no picture: the live walk
      go: (room, id) => goRoom(byId(room), false, id),
      nameOf: (room) => byId(room).name,
      floorOf(to) { const r = byId(to.room), a = [S.pano.pos[0], S.pano.pos[2]], b = [to.pos[0], to.pos[2]]; return r && r.floor === S.floor && sees(a, b) ? [b[0], FLOOR_Y[r.floor] + 0.03, b[1]] : null; },
    });
  }

  // enter (or jump to) a room: fly to its first camera spot at eye height; control passes to the user when the flight ends
  function goRoom(r, instant, pointId) {
    if (!r) return;
    if (S.active && A.pano && A.pano.busy()) { S.ready = false; S.photo = false; A.hidePhoto(); return A.pano.leave(() => goRoom(r, instant, pointId)); }   // back to the live 3D first, then move
    let pt = A.pano && A.pano.point(r.id, pointId);
    if (!pt && r.exterior && r.floor === 'ground') { r = byId('entrance'); pt = A.pano && A.pano.point(r.id); }
    if (!S.active) {
      S.active = true; S.prevLevel = A.getLevel(); A.setLevel('closed'); A.closeCard();
      addEventListener('keydown', onKey); addEventListener('keyup', onKey);
      bar.hint.classList.add('on'); S.moved = false;
    }
    if (S.photo) { S.photo = false; A.hidePhoto(); }
    const c = r.cams[0], d = [c.target[0] - c.pos[0], c.target[1] - c.pos[1], c.target[2] - c.pos[2]];
    if (A.storeyLoad) A.storeyLoad(r.floor); else if (A.ctx.interior && A.ctx.interior.ensure) A.ctx.interior.ensure(r.floor);     // real assets of the room's storey (old boxes stay until they are ready)
    const fromFloor = S.floor; S.floor = r.floor; if (fromFloor !== S.floor || !bar.rooms.children.length) buildRooms();
    S.x = c.pos[0]; S.z = c.pos[2]; S.yaw = Math.atan2(-d[0], d[2]) / rad; S.pitch = Math.max(-PITCH, Math.min(PITCH, Math.atan2(d[1], Math.hypot(d[0], d[2])) / rad));
    S.base = c.fov || 66; S.goal = null; S.room = null; ring.visible = false; S.pano = pt || null; hint();
    if (pt) { S.x = pt.pos[0]; S.z = pt.pos[2]; S.yaw = pt.startYaw || 0; S.pitch = -3; S.base = A.pano.defaultFov(); A.pano.load(pt); }
    else { resolve(); nudge(); }
    document.body.dataset.walk = r.id; syncBar();
    handOver(A.fly(spec(), instant ? 0.001 : fromFloor !== S.floor ? 1.8 : 2.0));
    if (instant) A.tick(1.3);          // test hook: also lets the roof / upper floor finish dropping back
  }
  function exit() {   // called by main's endWalk() (every flyTo that is not a walk flight)
    if (!S.active) return;
    S.active = false; S.ready = false; S.photo = false; S.goal = null; keys.clear(); ring.visible = false; drag = null;
    S.pano = null; if (A.pano) A.pano.leave();
    removeEventListener('keydown', onKey); removeEventListener('keyup', onKey); bar.hint.classList.remove('on');
    if (S.prevLevel !== null) A.setLevel(S.prevLevel); S.prevLevel = null; S.room = null;
  }
  function togglePhoto() {
    const r = here(); if (!S.active || !S.ready && !S.photo) return;
    if (!S.photo) {
      if (!hasPhoto(r) || (!S.pano && !A.seePhoto(r))) return; S.photo = true; S.pose = { x: S.x, z: S.z, yaw: S.yaw, pitch: S.pitch }; S.goal = null; keys.clear(); ring.visible = false;
      if (S.pano) A.pano.leave(() => A.seePhoto(r));      // panorama -> live 3D -> the photo's camera
    } else {
      S.photo = false; A.hidePhoto(); Object.assign(S, S.pose); if (S.pano) { A.pano.leave(); A.pano.load(S.pano); }
      handOver(A.fly(spec(), 1.4));
    }
    syncBar();
  }
  bar.photo.onclick = togglePhoto;

  // ---------- movement ----------
  function goTo(x, z) {
    if (!S.active || !S.ready || S.photo || S.pano) return false;
    const [x0, z0, x1, z1] = BOUNDS[S.floor]; S.goal = { x: Math.min(x1, Math.max(x0, x)), z: Math.min(z1, Math.max(z0, z)) }; S.stall = 0; heard();
    ring.position.set(S.goal.x, FLOOR_Y[S.floor] + 0.03, S.goal.z); ring.visible = true; return true;
  }
  function heard() { if (!S.moved) { S.moved = true; bar.hint.classList.remove('on'); } }
  function update(dt) {
    if (!S.active) return;
    if (S.ready && !S.photo && !S.pano) {
      const f = (keys.has('f') ? 1 : 0) - (keys.has('b') ? 1 : 0), s = (keys.has('r') ? 1 : 0) - (keys.has('l') ? 1 : 0), run = keys.has('shift') ? RUN : 1;
      if (f || s) {
        S.goal = null; ring.visible = false; heard();
        const fx = -Math.sin(S.yaw * rad), fz = Math.cos(S.yaw * rad), rx = -Math.cos(S.yaw * rad), rz = -Math.sin(S.yaw * rad), l = Math.hypot(f, s), sp = SPEED * run * dt / l;
        move((fx * f + rx * s) * sp, (fz * f + rz * s) * sp);
      } else if (S.goal) {
        const dx = S.goal.x - S.x, dz = S.goal.z - S.z, d = Math.hypot(dx, dz);
        if (d < 0.05) { S.goal = null; ring.visible = false; }
        else {
          const st = Math.min(d, SPEED * dt), ux = dx / d, uz = dz / d, x0 = S.x, z0 = S.z; move(ux * st, uz * st);
          S.stall = (S.x - x0) * ux + (S.z - z0) * uz < st * 0.35 ? S.stall + 1 : 0;
          if (S.stall > 3) { S.goal = null; ring.visible = false; }       // blocked: stop where the wall stopped us
        }
      }
      pose(); syncBar();
    }
    if (ring.visible) { const k = 1 + 0.12 * Math.sin(performance.now() / 160); ring.scale.set(k, 1, k); }
  }

  // ---------- input ----------
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.17, 0.23, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffe6bf, transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide }));
  ring.visible = false; ring.renderOrder = 6; ring.name = 'walk-ring'; A.ctx.scene.add(ring);
  function onKey(e) {
    if (!S.active) return;
    if (e.type === 'keydown' && e.code === 'Escape') { A.back(); return; }
    const k = KEYS[e.code] || (e.key === 'Shift' ? 'shift' : null); if (!k) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target && e.target.tagName)) return;
    e.preventDefault(); if (e.type === 'keydown') keys.add(k); else keys.delete(k);
  }
  const live = () => S.active && S.ready && !S.photo && !S.pano;
  function floorPoint(cx, cy) {                       // where a ray through the pointer meets the floor; null if a wall is in the way or it is off the plan
    ndc.set((cx / innerWidth) * 2 - 1, -(cy / innerHeight) * 2 + 1); rc.setFromCamera(ndc, camera); rc.near = 0; rc.far = 1000;
    const ry = FLOOR_Y[S.floor], o = rc.ray.origin, d = rc.ray.direction; if (d.y > -0.02) return null;
    const t = (ry - o.y) / d.y, x = o.x + d.x * t, z = o.z + d.z * t, [x0, z0, x1, z1] = BOUNDS[S.floor];
    if (x < x0 - 0.3 || x > x1 + 0.3 || z < z0 - 0.3 || z > z1 + 0.3) return null;
    if (pushOut(x, z, false) > 0) return null;
    o3.set(o.x, o.y - ry, o.z); rc.set(o3, d); rc.far = t - 0.05;
    return rc.intersectObject(soup(S.floor), false).length ? null : { x, z };
  }
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (!live() || drag) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, moved: false }; ring.visible = !!S.goal;
    try { canvas.setPointerCapture(e.pointerId); } catch {}
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!live()) return;
    if (drag) {
      if (e.pointerId !== drag.id) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 6) drag.moved = true;
      if (drag.moved) { const k = (cur.fov * rad) / innerHeight; look(-(e.clientX - drag.lx) * k / rad, (e.clientY - drag.ly) * k / rad); }
      drag.lx = e.clientX; drag.ly = e.clientY;
    } else if (e.pointerType === 'mouse') {
      const p = floorPoint(e.clientX, e.clientY); if (p) { ring.position.set(p.x, FLOOR_Y[S.floor] + 0.03, p.z); ring.visible = true; } else ring.visible = !!S.goal;
    }
  });
  canvas.addEventListener('pointerup', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const tap = !drag.moved; drag = null;
    if (tap && live()) { const p = floorPoint(e.clientX, e.clientY); if (p) goTo(p.x, p.z); }
  });
  canvas.addEventListener('pointercancel', () => { drag = null; });
  canvas.addEventListener('pointerleave', () => { if (!S.goal) ring.visible = false; });
  function look(dYaw, dPitch) { S.yaw += dYaw; S.pitch = Math.max(-PITCH, Math.min(PITCH, S.pitch + dPitch)); S.yaw = ((S.yaw + 540) % 360) - 180; pose(); }

  // ---------- test hooks (a hidden tab fires no animation frames or real input) ----------
  const settle = () => { if (S.active && !S.ready && !S.photo) A.tick(2.2); };
  const sim = (seconds) => { for (let t = 0; t < seconds - 1e-6; t += 1 / 30) update(1 / 30); A.render(); };
  const hooks = {
    get active() { return S.active; },
    enter(id, o = {}) { if (A.pano) A.pano.clear(); goRoom(byId(id), o.instant); if (!o.instant) settle(); },
    enterPano(id, pointId) { if (A.pano) A.pano.clear(); goRoom(byId(id), true, pointId); },
    exit() { A.back(); },
    state() { const e = eye(); return { active: S.active, room: S.active ? S.room : null, floor: S.floor, pos: S.active ? e : null, yaw: S.yaw, pitch: S.pitch, ready: S.ready, photo: S.photo, goal: S.goal && [S.goal.x, S.goal.z] }; },
    key(code, seconds = 1) { settle(); for (const part of String(code).split('+')) { const kk = part === 'Shift' ? 'shift' : KEYS[part]; if (kk) keys.add(kk); } sim(seconds); keys.clear(); },
    goTo(x, z) { settle(); return goTo(x, z); },
    look(dYaw, dPitch = 0) { if (S.pano && A.pano.busy()) A.pano.setLook(S.yaw + dYaw, S.pitch + dPitch); else look(dYaw, dPitch); A.render(); },
    noObs: false, probe(fl, x, z) { const f = S.floor, a = S.x, b = S.z; S.floor = fl; S.x = x; S.z = z; resolve(); const d = Math.hypot(S.x - x, S.z - z); S.floor = f; S.x = a; S.z = b; return d; },
    sim, roomAt, soup: (fl = S.floor) => soup(fl), floorPoint, togglePhoto, goRoom: (id) => { if (A.pano) A.pano.clear(); goRoom(byId(id)); },
  };
  return { get active() { return S.active; }, get inPano() { return S.active && !!S.pano; }, enter: goRoom, exit, update, hooks };
}
