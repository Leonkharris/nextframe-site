// Shell: renderer, module loader, camera states, UI. Modules are built to PLAN.md and loaded in order.
//   ?pano=0 / ?stills=0   no repainted panoramas / outside stills (src/panowalk.js, panos/manifest.json)
//   ?only=sky,house   load a subset (terrain always loads)     ?bare   hide the UI     ?real=0   old box furniture + unbaked light (no src/interior.js)
// Debug API (works in a hidden tab, where requestAnimationFrame does not fire):
//   __crest.view('residence')  __crest.level('first')  __crest.cam(px,py,pz, tx,ty,tz, fov)
//   __crest.tick(seconds)      await __crest.shot('name')  -> shots/name.png (1280x720)
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import * as geo from './geo.js';
import * as layout from './layout.js';

const Q = new URLSearchParams(location.search);
// loading state (polish pass 2): the first load pulls ~60 MB (the baked ground storey); show what has arrived
const loadBytes = document.getElementById('loadbytes');
let loadedMB = 0;
try {
  const po = new PerformanceObserver((l) => {
    for (const e of l.getEntries()) loadedMB += (e.transferSize || e.encodedBodySize || 0) / 1048576;
    if (loadBytes) loadBytes.textContent = `${loadedMB.toFixed(0)} MB LOADED · THE HOUSE, ITS FURNITURE AND LIGHT`;
  });
  po.observe({ type: 'resource', buffered: true });
  setTimeout(() => po.disconnect(), 300000);
} catch {}
if (Q.has('bare')) document.body.dataset.bare = '1';
const canvas = document.getElementById('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
// phones (touch + small screen, or ?lowpower): lower pixel ratio, no MSAA on the post target, a half-size bloom, fewer plants; the desktop look is unchanged
const LOW = Q.has('lowpower') || (matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820);
renderer.setPixelRatio(Math.min(devicePixelRatio, LOW ? 1.5 : 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x070b14);
const camera = new THREE.PerspectiveCamera(40, 1, 0.5, 90000);
// Post: soft bloom so lit windows, the pool and the city points glow the way a night photograph does. ?nobloom turns it off.
const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: LOW ? 0 : 4 }));
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(4, 4), 0.42, 0.55, 0.92);
if (!Q.has('nobloom')) composer.addPass(bloom);
composer.addPass(new OutputPass());
// final grade (polish pass 2, toward the photos): a touch less orange, deeper contrast, slightly cooler shadows, neutral warm whites. ?nograde = off
const grade = new ShaderPass({
  uniforms: { tDiffuse: { value: null } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `uniform sampler2D tDiffuse; varying vec2 vUv;
    void main(){
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      float warm = clamp((c.r - c.b) * 2.0, 0.0, 1.0);
      c = mix(c, vec3(l), 0.1 * warm);                                  // tame the orange cast, keep the blues
      c = clamp((c - 0.42) * 1.08 + 0.42, 0.0, 1.0);                   // deeper contrast
      c += vec3(-0.005, -0.001, 0.008) * (1.0 - smoothstep(0.05, 0.45, l));   // cooler shadows (pass 3: halved, it pushed the night sky to a pure royal blue)
      gl_FragColor = vec4(c, 1.0);
    }`,
});
if (!Q.has('nograde')) composer.addPass(grade);
if (LOW) { const bs = bloom.setSize.bind(bloom); bloom.setSize = (w, h) => bs(Math.round(w / 2), Math.round(h / 2)); }
const ctx = { lowPower: LOW, THREE, composer, bloom, scene, camera, renderer, geo, layout, params: Q, terrain: null, sky: null, house: null, rooms: null, city: null, streets: null };

// ---------- modules ----------
const ORDER = ['terrain', 'sky', 'house', 'rooms', 'city', 'streets'];
const only = Q.get('only') ? new Set(['terrain', ...Q.get('only').split(',')]) : null;
const errors = {}, timing = {};
for (const name of ORDER) {
  if (only && !only.has(name)) continue;
  const t0 = performance.now();
  try { ctx[name] = await (await import(`./${name}.js`)).create(ctx); }
  catch (e) { errors[name] = String(e && e.stack || e); console.warn(`[crest] ${name} not loaded:`, e); }
  timing[name] = Math.round(performance.now() - t0);
}
if (Q.get('real') !== '0' && ctx.house && ctx.rooms) {   // Blender-baked great room + lightmapped ground shell; ?real=0 = the old look (src/interior.js)
  const t0 = performance.now();
  try { ctx.interior = await (await import('./interior.js')).create(ctx); } catch (e) { errors.interior = String(e && e.stack || e); }
  timing.interior = Math.round(performance.now() - t0);
}
if (!ctx.sky) {  // fallback light so a module can be looked at on its own
  scene.add(new THREE.HemisphereLight(0x8fa6d8, 0x1a1410, 1.1));
  const d = new THREE.DirectionalLight(0xffb27a, 0.7); d.position.set(-900, 200, 400); scene.add(d);
}

// ---------- rooms data (rooms.js adds anchor + cams; fall back to the plan) ----------
const rooms = layout.ROOMS.map((r) => {
  const live = ctx.rooms && ctx.rooms.rooms && ctx.rooms.rooms.find((x) => x.id === r.id);
  const cx = (r.rect.x0 + r.rect.x1) / 2, cz = (r.rect.z0 + r.rect.z1) / 2, fy = layout.FLOOR_Y[r.floor];
  return { ...r, anchor: new THREE.Vector3(cx, fy + 1.3, cz), cams: [{ pos: [cx, fy + 1.6, r.rect.z0 + 1], target: [cx, fy + 1.2, r.rect.z1], fov: 60 }], ...(live || {}) };
});
const roomById = (id) => rooms.find((r) => r.id === id);

// ---------- camera states ----------
const VIEWS = {
  hero:      { pos: [36, 19, -31],  target: [1, 4.5, 2],   fov: 40, level: 'closed', landRight: true },
  residence: { pos: [3.5, 66, 13],  target: [3.5, 0, 1.5], fov: 40, level: 'first' },
  rooftop:   { pos: [-25, 22, -21], target: [0, 7.5, 0],   fov: 40, level: 'closed' },
  arrival:   { pos: [-2, 1.7, -22.5], target: [0, 5.0, 0], fov: 58, level: 'closed', hfit: 0.62, lift: 0.12 },   // hfit: the half-width (tan) that must stay in a portrait frame
};
// polish pass 3: every preset view keeps its whole subject on a narrow (portrait) screen. The horizontal field each view was framed
// for at 16:9 is kept by widening the vertical FOV (up to 70 deg) and, past that, by pulling back along the view line; on portrait the
// subject is lifted into the upper middle (the hero text, stats and room bar sit low). Wide screens are unchanged.
const REF_ASPECT = 16 / 9, RAD = Math.PI / 360;
function fit(spec, lift = 0.3, inside = false) {
  if (spec.lift != null) lift = spec.lift;      // per-view: how far below the subject a portrait camera aims   // inside: a room camera, never pulled back through the walls (wider lens only)
  const a = innerWidth / Math.max(1, innerHeight);
  if (a >= REF_ASPECT * 0.98) return spec.landRight && innerHeight < 500 ? landscape(spec) : spec;
  const th = Math.min(spec.hfit || 9, Math.tan((spec.fov || 40) * RAD) * REF_ASPECT), maxTv = Math.tan((inside ? 80 : 70) * RAD);
  let tv = Math.max(th / a, Math.tan((spec.fov || 40) * RAD)), k = 1;
  if (tv > maxTv) { k = inside ? 1 : tv / maxTv; tv = maxTv; }
  const t = new THREE.Vector3(...spec.target), d = new THREE.Vector3(...spec.pos).sub(t), p = t.clone().addScaledVector(d, k);
  p.y = Math.max(p.y, spec.pos[1]);              // pulling back never sinks the camera (the arrival view looks up from eye height)
  const portrait = Math.min(1, Math.max(0, (1.1 - a) / 0.6)), drop = d.length() * k * tv * lift * portrait;
  t.y -= drop;                                   // aim a little below the subject: it rises on screen
  return { ...spec, pos: p.toArray(), target: t.toArray(), fov: Math.atan(tv) / RAD };
}
// a phone on its side: the hero text takes the left of the screen, so the subject is turned to the right half (and a little further off)
function landscape(spec) {
  const t = new THREE.Vector3(...spec.target), p = new THREE.Vector3(...spec.pos), f = t.clone().sub(p), d = f.length();
  const right = f.clone().normalize().cross(new THREE.Vector3(0, 1, 0)).normalize();
  const hw = d * Math.tan((spec.fov || 40) * RAD) * innerWidth / innerHeight;
  t.addScaledVector(right, -hw * 0.3); p.copy(t).addScaledVector(f.normalize(), -d * 1.12);
  return { ...spec, pos: p.toArray(), target: t.toArray() };
}
// the plan (roof lifted) is framed by the window's shape: close enough to read the rooms on a wide screen, far enough on a phone
function viewSpec(v) {
  const s = VIEWS[v]; if (v !== 'residence') return fit(s);
  const a = innerWidth / Math.max(1, innerHeight), h = innerHeight < 500 && a > 1 ? 62 : Math.max(42, Math.min(110, 46 / a));
  const up = a < 1 ? h * 0.1 * Math.min(1, (1.1 - a) / 0.6) : innerHeight < 500 ? h * 0.06 : 0;   // portrait / phone on its side: the plan sits above the room bar          // portrait: the plan sits above the room bar
  return { ...s, pos: [s.pos[0], h, s.target[2] + up + h * 0.17], target: [s.target[0], s.target[1], s.target[2] + up] };
}
const cur = { pos: new THREE.Vector3(...VIEWS.hero.pos), target: new THREE.Vector3(...VIEWS.hero.target), fov: 40 };
const PLAN_EXPOSURE = Number(Q.get('planexp') || 1.35);
let tween = null, view = 'hero', level = 'closed', clock = 0, walk = null, pano = null;
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
function flyTo(spec, seconds = 1.9, keepWalk = false) {   // keepWalk: a flight inside walk mode (anything else ends it)
  if (pano) pano.beforeFly();
  if (!keepWalk) endWalk();
  return (tween = { t: 0, dur: seconds, p0: cur.pos.clone(), t0: cur.target.clone(), f0: cur.fov, p1: new THREE.Vector3(...spec.pos), t1: new THREE.Vector3(...spec.target), f1: spec.fov || 40 });
}
const loadNote = document.getElementById('loadnote');
function storeyLoad(st) {          // the upper storey / roof download the first time they are shown: say so while they do
  if (!ctx.interior || !ctx.interior.ensure) return;
  if (ctx.interior.ready && ctx.interior.ready[st]) return ctx.interior.ensure(st);
  const name = { first: 'THE UPPER FLOOR', roof: 'THE ROOF TERRACE', ground: 'THE GROUND FLOOR' }[st];
  loadNote.textContent = `LOADING ${name}…`; loadNote.classList.add('on');
  return ctx.interior.ensure(st).finally(() => { if (loadNote.textContent.includes(name)) loadNote.classList.remove('on'); });
}
function setLevel(l) {
  level = l; if (pano) pano.dismiss();
  if (ctx.house && ctx.house.setLevel) ctx.house.setLevel(l);
  if (l === 'first') storeyLoad('first');   // the upper storey's Blender assets load when it is first shown
  document.querySelectorAll('#floors button').forEach((b) => b.classList.toggle('on', b.dataset.level === l));
  refreshPins();
}
function setView(v) {
  view = v; document.body.dataset.view = v; closeCard();
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
  flyTo(viewSpec(v)); setLevel(VIEWS[v].level);
  if (v === 'rooftop') storeyLoad('roof');
  if (v === 'residence') showInBar(rooms.find((r) => r.floor === 'first' && r.n === 1));
  if (pano) pano.reset();
}

// ---------- UI ----------
let units = 'sqft', barRoom = null, cardRoom = null;
const $ = (s) => document.querySelector(s);
const size = (r) => (units === 'sqft' ? `${r.sqft.toLocaleString()} sq ft` : `${r.sqm} m²`);
const floorName = { first: 'Upper', ground: 'Ground', roof: 'Roof' };
let photoIndex = { raw: [], final: [] };
try { photoIndex = await (await fetch('photos/index.json')).json(); } catch {}
const photo = (r, k) => (photoIndex.final.find((f) => f.startsWith(`${r.id}_${k}.`)) ? `photos/${photoIndex.final.find((f) => f.startsWith(`${r.id}_${k}.`))}`
  : photoIndex.raw.includes(`${r.id}_${k}.png`) ? `photos/raw/${r.id}_${k}.png` : '');

function showInBar(r) {
  if (!r) return; barRoom = r;
  $('#rb-res').textContent = `THE RIDGE HOUSE · ${layout.RESIDENCE.beds} BED · ${layout.RESIDENCE.price}`;
  $('#rb-n').textContent = String(r.n).padStart(2, '0'); $('#rb-name').textContent = r.name;
  $('#rb-meta').textContent = `${size(r)} · ${floorName[r.floor]} floor · ${r.faces}`;
}
function openCard(r) {
  cardRoom = r; document.body.dataset.card = r.id; showInBar(r);
  $('#rc-where').textContent = `THE RIDGE HOUSE · ${floorName[r.floor].toUpperCase()} FLOOR`;
  $('#rc-name').textContent = r.name; $('#rc-size').textContent = size(r); $('#rc-faces').textContent = r.faces;
  $('#rc-floor').textContent = floorName[r.floor]; $('#rc-res').textContent = `${layout.RESIDENCE.number} · ${layout.RESIDENCE.price}`;
  const th = $('#rc-thumbs'); th.innerHTML = '';
  const n = Math.max(1, r.photos);
  for (let k = 1; k <= n; k++) {
    const im = new Image(); im.src = photo(r, k); im.onclick = () => { $('#rc-photo').src = im.src; th.querySelectorAll('img').forEach((x) => x.classList.toggle('on', x === im)); };
    th.appendChild(im); if (k === 1) im.onclick();
  }
  refreshPins();
}
function closeCard() { cardRoom = null; delete document.body.dataset.card; refreshPins(); }
// Walk inside (src/walk.js) is a first-person walk of the closed-up house. SEE PHOTO flies to the camera the room's first photo
// was made from, then that photo fades in over the 3D. The photos are the 16:10 renders reframed to 16:9 (top and bottom
// trimmed), shown to fill the window, so the 3D field of view is narrowed to what the photo shows and the two line up.
const RAW_ASPECT = 1.6, PHOTO_ASPECT = 16 / 9, walkImg = $('#walkphoto img');
let photoTok = 0;
function hidePhoto() { photoTok++; $('#walkphoto').classList.remove('on'); }
function endWalk() { if (walk) walk.exit(); delete document.body.dataset.walk; hidePhoto(); }
function seePhoto(r) {
  const c = r.cams[0], src = photo(r, 1), rad = Math.PI / 360, tok = ++photoTok; if (!src) return false;
  const fov = Math.atan(Math.tan((c.fov || 60) * rad) * RAW_ASPECT / Math.max(innerWidth / innerHeight, PHOTO_ASPECT)) / rad;
  const tw = flyTo({ pos: c.pos, target: c.target, fov }, 2.2, true); walkImg.src = src;
  tw.done = () => walkImg.decode().then(() => { if (tok === photoTok && document.body.dataset.walk) $('#walkphoto').classList.add('on'); }, () => {});
  return true;
}
function walkBack() { if (VIEWS[view]) flyTo(viewSpec(view)); else endWalk(); if (pano) pano.reset(); }
function walkInside(r) { if (r && walk) { closeCard(); walk.enter(r); } }
const pinEls = new Map(), pinLayer = $('#pins'), hover = $('#hovercard');
for (const r of rooms) {
  const el = document.createElement('div'); el.className = 'pin off'; el.innerHTML = `<b>${r.n}</b>`;
  el.onmouseenter = () => { showInBar(r); hover.querySelector('img').src = photo(r, 1); hover.querySelector('h4').textContent = `${r.name} · The Ridge House`; hover.querySelector('span').textContent = `${size(r)} · ${r.faces}`; hover.classList.add('on'); hover.dataset.room = r.id; };
  el.onmouseleave = () => hover.classList.remove('on');
  el.onclick = () => openCard(r);
  pinLayer.appendChild(el); pinEls.set(r.id, el);
}
function pinVisible(r) {
  if (view === 'residence') return r.floor === level && !(r.exterior && r.floor === 'ground');
  if (view === 'arrival') return layout.ARRIVAL_STOPS.includes(r.id);
  return false;
}
function refreshPins() { for (const r of rooms) { const el = pinEls.get(r.id); el.classList.toggle('off', !pinVisible(r)); el.classList.toggle('on', cardRoom === r); } }
const v3 = new THREE.Vector3();
function placePins() {
  for (const r of rooms) {
    if (!pinVisible(r)) continue;
    const el = pinEls.get(r.id); v3.copy(r.anchor).project(camera);
    const x = (v3.x * 0.5 + 0.5) * innerWidth, y = (-v3.y * 0.5 + 0.5) * innerHeight;
    el.style.left = `${x}px`; el.style.top = `${y}px`; el.style.visibility = v3.z < 1 ? 'visible' : 'hidden';
    if (hover.classList.contains('on') && hover.dataset.room === r.id) { hover.style.left = `${Math.min(innerWidth - 200, x + 22)}px`; hover.style.top = `${Math.max(10, y - 150)}px`; }
  }
}
document.querySelectorAll('[data-view]').forEach((b) => b.tagName === 'BUTTON' && (b.onclick = () => setView(b.dataset.view)));
document.querySelectorAll('#floors button').forEach((b) => (b.onclick = () => { setLevel(b.dataset.level); showInBar(rooms.find((r) => r.floor === b.dataset.level && r.n === 1)); }));
$('#compass').onclick = () => setView('hero');
$('#roomcard .close').onclick = closeCard;
{ const rb = $('#roombar'), set = () => document.documentElement.style.setProperty('--rbh', rb.offsetHeight + 'px'); new ResizeObserver(set).observe(rb); set(); }   // the phone level pill sits above the room bar
$('#wb-back').onclick = walkBack;
$('#rb-walk').onclick = () => walkInside(barRoom); $('#rc-walk').onclick = () => walkInside(cardRoom);
$('#units').onclick = () => {
  units = units === 'sqft' ? 'sqm' : 'sqft';
  document.querySelectorAll('#units i').forEach((i) => i.classList.toggle('on', i.dataset.u === units));
  $('#stat-area').innerHTML = units === 'sqft' ? '13,190 <sup>sq ft</sup>' : '1,225 <sup>m²</sup>';
  if (barRoom) showInBar(barRoom); if (cardRoom) openCard(cardRoom);
};
// "Click the house and the roof comes off": a click that hits the house from the hero view opens the residence.
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
const overHouse = (e) => { if (!ctx.house || view !== 'hero') return false; ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1); ray.setFromCamera(ndc, camera); return ray.intersectObject(ctx.house.group, true).length > 0; };
canvas.addEventListener('click', (e) => { if (overHouse(e)) setView('residence'); });
canvas.addEventListener('mousemove', (e) => { canvas.style.cursor = overHouse(e) ? 'pointer' : ''; });
const chips = $('#arrival-chips');
for (const id of layout.ARRIVAL_STOPS) {
  const r = roomById(id), b = document.createElement('button');
  b.innerHTML = `${photo(r, 1) ? `<img src="${photo(r, 1)}">` : '<span class="ph"></span>'}<span>${r.name}<small>${r.sqft.toLocaleString()} sq ft</small></span>`;
  b.onclick = () => { chips.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); const c = r.cams[0]; flyTo(fit({ pos: c.pos, target: c.target, fov: c.fov || 50, hfit: r.exterior ? 0.75 : undefined, lift: r.exterior ? 0.1 : undefined }, 0.15, !r.exterior), 2.0); };
  chips.appendChild(b);
}

if (Q.get('pano') !== '0' || Q.get('stills') !== '0') {
  try {
    pano = (await import('./panowalk.js')).create({ THREE, renderer, camera, cur, canvas, params: Q, low: LOW, viewSpec, clock: () => clock,
      state: () => ({ view, level, viewLevel: VIEWS[view] && VIEWS[view].level, settled: !tween && !(walk && walk.active) }) });
  } catch (e) { errors.pano = String(e && e.stack || e); console.warn('[crest] panowalk not loaded:', e); }
}
try {
  walk = (await import('./walk.js')).create({ THREE, ctx, layout, rooms, cur, camera, canvas, fly: (s, secs) => flyTo(s, secs, true), getLevel: () => level, setLevel, closeCard,
    photoSrc: (r) => photo(r, 1), seePhoto, storeyLoad, hidePhoto, back: walkBack, tick: (s) => window.__crest.tick(s), render: () => step(0), pano });
} catch (e) { errors.walk = String(e && e.stack || e); console.warn('[crest] walk not loaded:', e); }

// ---------- loop ----------
function resize(w = innerWidth, h = innerHeight) { renderer.setSize(w, h, false); composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); }
addEventListener('resize', () => { resize(); if (VIEWS[view] && !(walk && walk.active)) { flyTo(viewSpec(view), 0.6); if (pano) pano.reset(); } });   // a phone turned on its side re-frames the view
function step(dt) {
  clock += dt;
  if (tween) {
    tween.t = Math.min(1, tween.t + dt / tween.dur); const k = ease(tween.t);
    cur.pos.lerpVectors(tween.p0, tween.p1, k); cur.target.lerpVectors(tween.t0, tween.t1, k); cur.fov = tween.f0 + (tween.f1 - tween.f0) * k;
    if (tween.t >= 1) { const done = tween.done; tween = null; if (done) done(); }
  }
  if (walk && walk.active && !tween) walk.update(dt);
  if (pano) pano.update(dt);
  // plan view (roof lifted): a brighter exposure so the rooms read clean from above; eased so a level change never pops
  const plan = level === 'first' || level === 'ground', expo = plan ? PLAN_EXPOSURE : 1.0;
  if (ctx.interior && ctx.interior.setPlan) ctx.interior.setPlan(plan);
  renderer.toneMappingExposure += (expo - renderer.toneMappingExposure) * Math.min(1, dt * 3 || (dt === 0 ? 1 : 0));
  // inside the house the bloom is gentler (chandeliers and coves washed the ceilings); outside it keeps the city glow
  const F = layout.FOOTPRINT, inside = cur.pos.x > F.x0 && cur.pos.x < F.x1 && cur.pos.z > F.z0 && cur.pos.z < F.z1 && cur.pos.y < 11;
  const bs = inside ? 0.24 : 0.42; bloom.strength += (bs - bloom.strength) * (dt ? Math.min(1, dt * 4) : 1);
  camera.position.copy(cur.pos);
  if (view === 'hero' && !tween && !(walk && walk.active)) { const sc = clock + (pano ? pano.swayShift : 0), a = Math.sin(sc * 0.12) * 0.09; camera.position.set(cur.pos.x * Math.cos(a) - cur.pos.z * Math.sin(a), cur.pos.y + Math.sin(sc * 0.2) * 0.6, cur.pos.x * Math.sin(a) + cur.pos.z * Math.cos(a)); }
  camera.fov = cur.fov; camera.updateProjectionMatrix(); camera.lookAt(pano ? pano.blend() : cur.target);
  for (const n of ORDER) if (ctx[n] && ctx[n].update) ctx[n].update(clock, dt);
  if (!pano || !pano.covered) composer.render();      // a full panorama hides the 3D: do not draw it
  if (pano) pano.render();
  placePins();
}
let last = performance.now();
function frame(now) { const dt = Math.min(0.05, (now - last) / 1000); last = now; step(dt); requestAnimationFrame(frame); }
resize(); setView(Q.get('view') || 'hero'); tween = null; { const v0 = viewSpec(view); cur.pos.set(...v0.pos); cur.target.set(...v0.target); cur.fov = v0.fov || 40; }
if (Q.get('level')) setLevel(Q.get('level'));
step(0); requestAnimationFrame(frame);
document.getElementById('loading').classList.add('done');
if (pano) pano.start();

window.__crest = {
  ctx, rooms, errors, timing, VIEWS, viewSpec, fit,
  get interiorReady() { return ctx.interior && ctx.interior.ready ? { ...ctx.interior.ready } : { ground: false, first: false, roof: false }; },   // per storey: true once its real assets are swapped in
  view: setView, level: (l) => { if (walk && walk.inPano) walkBack(); setLevel(l); }, open: (id) => openCard(roomById(id)),
  cam(px, py, pz, tx, ty, tz, fov = 40) { if (pano) { const l = level; if (walk && walk.inPano) { endWalk(); setLevel(l); } pano.clear(); } view = 'free'; tween = null; cur.pos.set(px, py, pz); cur.target.set(tx, ty, tz); cur.fov = fov; step(0); },
  tick(seconds = 1) { for (let t = 0; t < seconds; t += 1 / 30) step(1 / 30); },
  async shot(name = 'shot', dir = 'shots', w = 1280, h = 720) {
    const pr = renderer.getPixelRatio(); renderer.setPixelRatio(1); resize(w, h); step(0);
    const url = canvas.toDataURL('image/png'); renderer.setPixelRatio(pr); resize();
    return (await fetch(`save-shot?dir=${dir}&name=${name}`, { method: 'POST', body: url })).json();
  },
  // every room shot in 3D: one PNG per camera into photos/raw/<room>_<k>.png (the input for the photoreal pass).
  // Bloom is off for these: it hazes interiors, and the image model wants clean edges. One room per call keeps
  // each call short (a PNG encode + save takes about 4 s on this disk).
  async shootRoom(id) {
    const r = roomById(id), out = []; setLevel('closed'); this.tick(3); bloom.enabled = false;
    for (let k = 1; k <= r.photos; k++) {
      const c = r.cams[k - 1] || r.cams[0];
      this.cam(...c.pos, ...c.target, c.fov || 60); out.push((await this.shot(`${r.id}_${k}`, 'photos/raw', 1600, 1000)).file);
    }
    bloom.enabled = true; return out;
  },
  // debug: write shell.glb / furniture.json / rooms.json for the Blender rebuild (module loads only when called)
  async exportForBlender() { return (await import('./blender_export.js')).exportForBlender(this); },
  photoRooms: rooms.filter((r) => r.photos > 0).map((r) => r.id),
  // repainted pictures (src/panowalk.js): enter(roomId, pointId), exit(), look(yawDeg, pitchDeg, fovDeg), state, manifest
  pano: pano && {
    async enter(roomId, pointId) { walk.hooks.enterPano(roomId, pointId); await pano.loaded(); window.__crest.tick(0.7); return pano.state; },
    exit() { walk.hooks.exit(); },
    look(yaw, pitch, fov) { pano.setLook(yaw, pitch, fov); step(0); return pano.state; },
    get state() { return pano.state; }, get manifest() { return pano.manifest; },
  },
  get still() { return pano ? pano.still : { shown: false, view: null }; },
  walk: walk && walk.hooks,   // enter(id) exit() state() key(code, s) goTo(x, z) look(dYaw, dPitch) sim(s); see src/walk.js
};
