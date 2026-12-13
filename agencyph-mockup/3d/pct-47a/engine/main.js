// main: the viewer. ?plan=<id> loads ../plans/<id>/plan.json, then analyse -> furnish -> shell + fixtures + furniture.
// Views: plan (top-down, ceilings off, walls cut at 1.3 m, upper storeys lifted away), orbit (3D cutaway), walk (first person).
// Debug API (window.__l3d): plan, an, rooms, pieces, lights, view(v), storey(id), cam(px,py,pz,tx,ty,tz,fov), tick(s),
//   await shot(name[,w,h]) -> shots/<name>.png, await planShot(name, {clean}) (orthographic, plan scale), errors, checks,
//   flood(sid), walk.{enter, exit, state, key, goTo, look, sim}, perf(n), stats, await exportForBlender().
// Other params: ?view=plan|orbit|walk  ?storey=<id>  ?bare (no UI)  ?nobloom
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import * as G from './geom.js';
import { analyze } from './plancore.js';
import { furnish } from './furnish.js';
import { checkPieces } from './checks.js';
import { buildShell, makeMats, setCut } from './shell.js';
import { buildFixtures } from './fixtures.js';
import { buildPieces, dressMaterials } from './furniture.js';
import { Collider, pieceBoxes, floodFill, startPoint, createWalk } from './walk.js';

const errors = [];
addEventListener('error', (e) => errors.push(String(e.message || e)));
addEventListener('unhandledrejection', (e) => errors.push(String(e.reason && e.reason.stack || e.reason)));
const Q = new URLSearchParams(location.search), PLAN = Q.get('plan') || 'fixture-condo-b';
if (Q.has('bare')) document.body.dataset.bare = '1';
const $ = (id) => document.getElementById(id);
const LIFT = 16, FADE_S = 1.2;

// ---------- renderer ----------
const canvas = $('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.0; renderer.localClippingEnabled = true;
const scene = new THREE.Scene(); scene.background = new THREE.Color(0x1d2230);
const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 2000);
const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 }));
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(4, 4), 0.22, 0.4, 0.97); if (!Q.has('nobloom')) composer.addPass(bloom);
composer.addPass(new OutputPass());
const controls = new OrbitControls(camera, canvas); controls.enabled = false; controls.enableDamping = false;

// ---------- build ----------
const T = {}; const t = (k, f) => { const a = performance.now(); const r = f(); T[k] = Math.round(performance.now() - a); return r; };
const plan = await (await fetch(`../plans/${PLAN}/plan.json`, { cache: 'no-store' })).json();
const an = t('analyze', () => analyze(plan));
const F = t('furnish', () => furnish(plan, an));
const checks = t('checks', () => checkPieces(an, F.pieces));
const mats = makeMats(renderer); dressMaterials(renderer);
const shell = t('shell', () => buildShell(an, F.lights, mats));
scene.add(shell.root);
const fixtures = {}, furn = {};
t('fixtures', () => { for (const st of shell.storeys) { const fx = buildFixtures(st.S, an); fixtures[st.S.id] = fx; for (const g of Object.values(fx.groups)) st.group.add(g); } });
const REAL = Q.get('real') !== '0', furnRooms = {};   // real look (interior.js): box furniture per room, so a room can swap to its baked furniture on its own
t('furniture', () => { for (const st of shell.storeys) {
  const sp = F.pieces.filter((p) => p.storey === st.S.id);
  if (!REAL) { const g = buildPieces(sp, `furn-${st.S.id}`); furn[st.S.id] = g; for (const x of Object.values(g)) st.group.add(x); continue; }
  const agg = furn[st.S.id] = { main: new THREE.Group(), ceiling: new THREE.Group(), upper: new THREE.Group() }; furnRooms[st.S.id] = {};
  for (const [k, g] of Object.entries(agg)) { g.name = `furn-${st.S.id}-${k}`; st.group.add(g); }
  for (const room of [...new Set(sp.map((p) => p.room))]) { const g = buildPieces(sp.filter((p) => p.room === room), `furn-${st.S.id}-${room}`); furnRooms[st.S.id][room] = g; for (const [k, x] of Object.entries(g)) (agg[k] || agg.main).add(x); }
} });
const fixRows = Object.values(fixtures).flatMap((f) => f.rows);
let tris = 0; scene.traverse((o) => { if (o.isMesh && o.geometry.attributes.position) tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; });
const colliders = Object.fromEntries(shell.storeys.map((st) => [st.S.id, new Collider([...st.coll, ...fixtures[st.S.id].coll, ...pieceBoxes(F.pieces, st.S.id)])]));

// ---------- surroundings: neutral dusk dome, plain ground and podium, soft light ----------
const bb = an.bbox, cx = (bb.x0 + bb.x1) / 2, cz = (bb.z0 + bb.z1) / 2, span = Math.max(bb.x1 - bb.x0, bb.z1 - bb.z0);
const dome = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 16), new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, uniforms: {},
  vertexShader: 'varying vec3 v; void main(){ v = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: 'varying vec3 v; void main(){ float h = v.y; vec3 zen = vec3(0.05,0.08,0.17), hor = vec3(0.55,0.47,0.43), low = vec3(0.16,0.16,0.17);'
    + ' vec3 c = h > 0.0 ? mix(hor, zen, pow(min(1.0, h * 1.6), 0.6)) : mix(hor, low, min(1.0, -h * 6.0)); gl_FragColor = vec4(c, 1.0); }' }));
dome.position.set(cx, 0, cz); scene.add(dome);
const ground = new THREE.Mesh(new THREE.CircleGeometry(400, 48).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x4a4844, roughness: 1 }));
ground.position.set(cx, -0.42, cz); scene.add(ground);
const pod = new THREE.Mesh(new THREE.BoxGeometry(bb.x1 - bb.x0 + 3, 0.2, bb.z1 - bb.z0 + 3), new THREE.MeshStandardMaterial({ color: 0x8b857c, roughness: 0.9 }));
pod.position.set(cx, -0.33, cz); scene.add(pod);
scene.add(new THREE.HemisphereLight(0xdfe4ee, 0x4a4036, 0.9), new THREE.AmbientLight(0xfff1e0, 0.2));
const sun = new THREE.DirectionalLight(0xffdcb8, 0.9); sun.position.set(cx - span, 2 * span, cz + span * 0.6); sun.target.position.set(cx, 0, cz); scene.add(sun, sun.target);
const pool = []; for (let i = 0; i < 6; i++) { const L = new THREE.PointLight(0xffd9a8, 0, 6, 2); L.visible = false; pool.push(L); scene.add(L); }

// ---------- state, camera tween ----------
const ST = Object.fromEntries(shell.storeys.map((st) => [st.S.id, st]));
let view = 'plan', cur = { pos: new THREE.Vector3(), target: new THREE.Vector3(), fov: 40 }, tween = null, clock = 0;
let sid = Q.get('storey') && ST[Q.get('storey')] ? Q.get('storey') : shell.storeys[0].S.id, sel = null;
const lift = Object.fromEntries(shell.storeys.map((st) => [st.S.id, 0]));
const ease = (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
function flyTo(pos, target, fov, dur = 1.0) { tween = { t: 0, dur, p0: cur.pos.clone(), p1: new THREE.Vector3(...pos), t0: cur.target.clone(), t1: new THREE.Vector3(...target), f0: cur.fov, f1: fov }; if (dur <= 0) { cur.pos.copy(tween.p1); cur.target.copy(tween.t1); cur.fov = fov; tween = null; } }
const level = (id) => ST[id].S.level;
function planPose() {
  const S = ST[sid].S, rb = G.bbox(S.rooms.flatMap((r) => r.poly)), w = rb.x1 - rb.x0 + 2, d = rb.z1 - rb.z0 + 2, a = camera.aspect || 16 / 9;
  const H = (Math.max(w / a, d) / 2) / Math.tan((20 * Math.PI) / 180) * 1.12, c = [(rb.x0 + rb.x1) / 2, (rb.z0 + rb.z1) / 2];
  return { pos: [c[0], S.level + H, c[1] + H * 0.002], target: [c[0], S.level, c[1]], fov: 40 };
}
function orbitPose() { const S = ST[sid].S, D = span * 1.05; return { pos: [cx + D * 0.42, S.level + D * 1.0, cz + D * 0.78], target: [cx, S.level, cz], fov: 40 }; }

// visibility per view: ceilings only in walk; plan cuts the current storey; upper cabinets and pendants hidden in plan
function applyView() {
  document.body.dataset.view = view === 'free' ? 'orbit' : view;
  const walkV = view === 'walk', planV = view === 'plan';
  for (const st of shell.storeys) {
    const id = st.S.id; st.ceil.visible = walkV; setCut(st, planV && id === sid);
    furn[id].ceiling.visible = walkV; fixtures[id].groups.upper.visible = !planV; furn[id].upper.visible = !planV; fixtures[id].groups.ceiling.visible = walkV;
  }
  controls.enabled = view === 'orbit'; pins.style.display = walkV ? 'none' : '';
  for (const b of document.querySelectorAll('#views button')) b.classList.toggle('on', b.dataset.v === view);
  lights();
}
function setView(v, instant = false) {
  if (v !== 'walk' && walk.active) walk.exit();
  view = v;
  if (v === 'plan') { const p = planPose(); flyTo(p.pos, p.target, p.fov, instant ? 0 : 1); }
  if (v === 'orbit') { const p = orbitPose(); flyTo(p.pos, p.target, p.fov, instant ? 0 : 1); controls.target.set(...p.target); }
  if (v === 'walk' && !walk.active) { const s = startPoint(ST[sid].S), R0 = ST[sid].S.roomAt(s.p) || ST[sid].S.rooms[0]; const into = R0.centre; walk.enter(R0.id, { pos: [s.p[0], 0, s.p[1]], target: [into[0], 0, into[1]] }); }
  applyView(); return v;
}
function setStorey(id) { if (!ST[id]) return sid; sid = id; for (const b of document.querySelectorAll('#storeys button')) b.classList.toggle('on', b.dataset.s === id); if (walk.active) walk.exit(); if (view === 'walk') view = 'plan'; setView(view); buildList(); return sid; }
// the 6 real point lights follow the camera's room in walk view
function lights() {
  pool.forEach((L) => { L.visible = false; });
  if (view !== 'walk') return;
  const st = walk.state(), S = ST[st.storey || sid].S, R0 = S.roomAt([st.x, st.z]);
  const near = F.lights.filter((L) => L.storey === S.id && (L.kind === 'point' || L.kind === 'pendant' || L.kind === 'lamp')).map((L) => ({ L, d: G.dist([L.x, L.z], [st.x, st.z]) + (R0 && L.room === R0.id ? 0 : 6) })).sort((a, b) => a.d - b.d).slice(0, pool.length);
  near.forEach(({ L }, i) => { const P = pool[i]; P.visible = true; P.position.set(L.x, S.level + L.y, L.z); P.intensity = L.kind === 'point' ? L.intensity * 0.7 : 1.5; P.distance = L.kind === 'point' ? L.distance : 3.5; });
}

// ---------- walk ----------
const walk = createWalk({
  camera(p, yaw, pitch) { if (view !== 'walk') { view = 'walk'; applyView(); } tween = null; cur.pos.set(...p); cur.target.set(p[0] + Math.sin(yaw) * Math.cos(pitch), p[1] + Math.sin(pitch), p[2] + Math.cos(yaw) * Math.cos(pitch)); cur.fov = 62; },
  collider: (id) => colliders[id], storeyLevel: level,
  floorAt(id, p) {   // height of the stair step under p (flights are walkable)
    for (const Fx of ST[id].S.fixtures) { const k = Fx.steps; if (!k || !G.pip(p, Fx.poly)) continue; const n = Math.floor(G.dot(G.sub(p, k.a), k.nIn) / k.going) + 1; return Math.max(0, Math.min(k.shown, n)) * k.riser; }
    return 0;
  }, onExit: () => { view = 'plan'; setView('plan'); },
  room: (id) => {   // room ids can repeat across storeys (crest has a hall on both): the current storey wins
    for (const st of [ST[sid], ...shell.storeys.filter((x) => x.S.id !== sid)]) { const R0 = st.S.rooms.find((r) => r.id === id); if (R0) return { ...R0, cams: (F.cams.find((c) => c.storey === st.S.id && c.room === id) || {}).cams }; }
    return null;
  },
});
addEventListener('keydown', (e) => { if (!walk.active) return; if (e.code === 'Escape') { walk.exit(); return; } walk.down(e.code); });
addEventListener('keyup', (e) => walk.up(e.code));
let drag = null;
canvas.addEventListener('pointerdown', (e) => { if (view === 'walk') drag = { x: e.clientX, y: e.clientY, moved: false }; });
addEventListener('pointerup', (e) => {
  if (view === 'walk' && drag && !drag.moved) {   // click the floor -> walk there
    const ray = new THREE.Raycaster(), m = new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1); ray.setFromCamera(m, camera);
    const hit = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -level(walk.state().storey)), new THREE.Vector3()); if (hit) walk.goTo(hit.x, hit.z);
  }
  drag = null;
});
addEventListener('pointermove', (e) => { if (!drag) return; const dx = e.clientX - drag.x, dy = e.clientY - drag.y; if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true; drag.x = e.clientX; drag.y = e.clientY; walk.look(-dx * 0.004, -dy * 0.004); });
$('exit').onclick = () => walk.exit();

// ---------- UI: listing, storeys, room list, pins ----------
const L = an.listing || {};
$('l-name').textContent = L.name || L.building || PLAN;
$('l-facts').textContent = [L.kind, L.area, L.unit_floor != null ? `floor ${L.unit_floor}` : null, L.beds != null ? `${L.beds} bed` : null, L.baths != null ? `${L.baths} bath` : null, L.floor_area_sqm ? `${L.floor_area_sqm} m²` : null, L.price].filter(Boolean).join(' · ');
$('l-notes').textContent = L.notes || '';
document.title = `${$('l-name').textContent} · 3D`;
if (shell.storeys.length > 1) for (const st of shell.storeys) { const b = document.createElement('button'); b.textContent = st.S.name; b.dataset.s = st.S.id; b.onclick = () => setStorey(st.S.id); $('storeys').append(b); }
for (const b of document.querySelectorAll('#views button')) b.onclick = () => setView(b.dataset.v);
const pins = $('pins'); let pinEls = [];
function select(id) { sel = id; for (const li of document.querySelectorAll('#roomlist li')) li.classList.toggle('sel', li.dataset.r === id); for (const p of pinEls) p.el.classList.toggle('sel', p.R.id === id); }
function buildList() {
  const S = ST[sid].S; $('roomlist').innerHTML = ''; pins.innerHTML = ''; pinEls = [];
  for (const R0 of S.rooms) {
    const li = document.createElement('li'); li.dataset.r = R0.id; li.innerHTML = `<b></b><span>${R0.area.toFixed(1)} m²</span>`; li.firstChild.textContent = R0.name;
    li.onclick = () => { select(R0.id); walk.enter(R0.id); applyView(); }; $('roomlist').append(li);
    const el = document.createElement('div'); el.className = 'pin'; el.textContent = R0.name; el.onclick = li.onclick; pins.append(el); pinEls.push({ el, R: R0 });
  }
  document.querySelectorAll('#storeys button').forEach((b) => b.classList.toggle('on', b.dataset.s === sid));
}
const _v = new THREE.Vector3();
function placePins() {
  if (view === 'walk') return;
  for (const { el, R } of pinEls) {
    _v.set(R.centre[0], level(sid) + 0.4, R.centre[1]).project(camera);
    const on = _v.z < 1 && Math.abs(_v.x) < 1.05 && Math.abs(_v.y) < 1.05;
    el.style.display = on ? '' : 'none'; if (on) { el.style.left = `${((_v.x + 1) / 2) * innerWidth}px`; el.style.top = `${((1 - _v.y) / 2) * innerHeight}px`; }
  }
}

// ---------- loop ----------
function resize(w = innerWidth, h = innerHeight) { renderer.setSize(w, h, false); composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); }
addEventListener('resize', () => resize());
function step(dt) {
  clock += dt;
  if (tween) { tween.t = Math.min(1, tween.t + dt / tween.dur); const k = ease(tween.t); cur.pos.lerpVectors(tween.p0, tween.p1, k); cur.target.lerpVectors(tween.t0, tween.t1, k); cur.fov = tween.f0 + (tween.f1 - tween.f0) * k; if (tween.t >= 1) tween = null; }
  // upper storeys lift and fade out; the current one and those below come back
  for (const st of shell.storeys) {
    const id = st.S.id, up = st.S.level > level(sid) + 0.5, k0 = lift[id], k = up ? Math.min(1, k0 + dt / FADE_S) : Math.max(0, k0 - dt / FADE_S);
    lift[id] = k; st.group.position.y = st.S.level + LIFT * ease(k); st.group.visible = k < 1;
    if (k !== k0) for (const m of new Set(st.group.children.flatMap((g) => g.children.map((o) => o.material)).filter((m) => m && Object.values(st.mats).includes(m)))) {
      if (m.userData.o0 === undefined) { m.userData.o0 = m.opacity; m.userData.t0 = m.transparent; }
      m.opacity = m.userData.o0 * (1 - k); const tr = m.userData.t0 || k > 0; if (tr !== m.transparent) { m.transparent = tr; m.needsUpdate = true; }
    }
    furn[id].main.visible = fixtures[id].groups.main.visible = !(up && k > 0);
  }
  if (walk.active && !tween) { walk.update(dt); if (Math.floor(clock * 2) !== Math.floor((clock - dt) * 2)) lights(); }
  if (view === 'orbit' && !tween) { controls.update(); cur.pos.copy(camera.position); cur.target.copy(controls.target); }
  camera.position.copy(cur.pos); camera.fov = cur.fov; camera.updateProjectionMatrix(); camera.lookAt(cur.target);
  composer.render(); placePins();
}
let last = performance.now();
function frame(now) { const dt = Math.min(0.05, (now - last) / 1000); last = now; step(dt); requestAnimationFrame(frame); }
resize(); buildList(); applyView(); setView(Q.get('view') || 'plan', true);
for (let i = 0; i < 60; i++) step(1 / 30);
requestAnimationFrame(frame);
$('loading').classList.add('done');
// the baked realistic look (plans/<id>/interior/, blender/make_listing.sh): swapped in after the box look is up; ?real=0 = box look only
const realReady = REAL ? import('./interior.js').then((m) => m.loadInterior({ renderer, plan: PLAN, params: Q, storeys: shell.storeys, fixtures, furnRooms, current: sid, onSky: (t) => { dome.visible = false; ground.visible = false; scene.background = t; } }))
  .then((api) => { window.__l3d.real = api; if (api.enabled) lights(); return api; }, (e) => { console.warn('[interior] failed', e); return { enabled: false, why: String(e) }; }) : Promise.resolve({ enabled: false, why: 'real=0' });

// ---------- orthographic plan render at the plan's own scale (for overlays) ----------
async function post(name, ext, body) { return (await fetch(`/save-shot?name=${encodeURIComponent(name)}&ext=${ext}`, { method: 'POST', body })).json(); }
async function planShot(name, { clean = false, storey = sid, margin = 1, ppm = null } = {}) {
  const S = ST[storey].S, src = (plan.storeys.find((s) => String(s.id) === S.id) || {}).source || plan.source || {};
  const k = ppm || Math.min(src.px_per_m || 60, 2048 / (bb.x1 - bb.x0 + 2 * margin));
  const x0 = bb.x0 - margin, z0 = bb.z0 - margin, x1 = bb.x1 + margin, z1 = bb.z1 + margin, W = Math.round((x1 - x0) * k), H = Math.round((z1 - z0) * k);
  const oc = new THREE.OrthographicCamera(0, x1 - x0, 0, -(z1 - z0), 0.1, 200); oc.position.set(x0, S.level + 60, z0); oc.up.set(0, 0, -1); oc.lookAt(x0, S.level, z0);
  oc.left = 0; oc.right = x1 - x0; oc.top = 0; oc.bottom = -(z1 - z0); oc.updateProjectionMatrix();
  const keepSid = sid, keepView = view; if (storey !== sid) setStorey(storey); view = 'plan'; applyView(); for (let i = 0; i < 60; i++) step(1 / 30);
  const hidden = [];
  const hide = (o) => { if (o.visible) { o.visible = false; hidden.push(o); } };
  if (clean) { hide(dome); hide(ground); hide(pod); for (const st of shell.storeys) { if (st.S.id !== storey) hide(st.group); hide(st.shell); for (const g of [...Object.values(furn[st.S.id]), ...Object.values(fixtures[st.S.id].groups)]) hide(g); } }
  const bg = scene.background; if (clean) scene.background = new THREE.Color(0xffffff);
  const pr = renderer.getPixelRatio(); renderer.setPixelRatio(1); renderer.setSize(W, H, false);
  const tm = renderer.toneMapping; if (clean) renderer.toneMapping = THREE.NoToneMapping;
  renderer.render(scene, oc); const url = canvas.toDataURL('image/png');
  renderer.toneMapping = tm; scene.background = bg; hidden.forEach((o) => { o.visible = true; }); renderer.setPixelRatio(pr); resize();
  if (storey !== keepSid) setStorey(keepSid); view = keepView; applyView(); step(0);
  const meta = { file: `shots/${name}.png`, storey, px_per_m: k, x0, z0, W, H, level: S.level };
  await post(name, 'png', url); await post(name, 'json', JSON.stringify(meta)); return meta;
}

window.__l3d = {
  id: PLAN, plan, an, errors, checks, stats: { ms: T, tris: Math.round(tris), shellTris: shell.tris, pieces: F.pieces.length, fixtures: fixRows.length, lights: F.lights.length },
  get rooms() { return an.storeys.flatMap((S) => S.rooms.map((R) => ({ id: R.id, storey: S.id, type: R.type, area: G.r3(R.area), cams: (F.cams.find((c) => c.storey === S.id && c.room === R.id) || {}).cams || [] }))); },
  pieces: F.pieces, fixtures: fixRows, lights: F.lights, cams: F.cams, report: F.report, notes: an.notes,
  view: (v) => (v ? setView(v) : view), storey: (id) => (id ? setStorey(id) : sid), select,
  cam(px, py, pz, tx, ty, tz, fov = 40) { if (walk.active) walk.exit(); view = 'free'; tween = null; cur.pos.set(px, py, pz); cur.target.set(tx, ty, tz); cur.fov = fov; applyView(); step(0); },
  tick(seconds = 1) { for (let s = 0; s < seconds; s += 1 / 30) step(1 / 30); return view; },
  async shot(name = 'shot', w = 1280, h = 720, ext = 'png') {
    const pr = renderer.getPixelRatio(); renderer.setPixelRatio(1); resize(w, h); step(0);
    const url = canvas.toDataURL(ext === 'jpg' ? 'image/jpeg' : 'image/png', 0.9); renderer.setPixelRatio(pr); resize();
    return post(name, ext, url);
  },
  planShot, flood(id = sid) { const S = ST[id].S; const s = startPoint(S); const r = floodFill(S, colliders[id], s.p); r.from = s.from; return r; },
  perf(n = 60) { const gl = renderer.getContext(), px = new Uint8Array(4), a = performance.now(); for (let i = 0; i < n; i++) { step(0); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); } return G.r3((performance.now() - a) / n); },
  walk, set bloom(on) { bloom.enabled = !!on; }, realReady, real: null,
  async exportForBlender() { return (await import('./blender_export.js')).exportForBlender({ id: PLAN, an, shell, fixtures, pieces: F.pieces, lights: F.lights, cams: F.cams }); },
};
