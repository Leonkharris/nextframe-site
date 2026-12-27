// The Ridge House (PLAN.md "house"): shell, slabs, facades, interior walls from layout.ROOMS, the roof
// terrace, pool, motor court, site walls with wash lights, planting, driveway stub, gallery cars.
// create(ctx) -> { group, floors: { ground, first, roof }, setLevel(level), update(time, dt) }
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { textures, interiorEnv, projectUV } from './surfaces.js';

const LIFT = 16, FADE_S = 1.2, H = 3.2, T_EXT = 0.3, T_INT = 0.14;
const lin = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
const K = {
  trav: lin(0xcdbfa6), conc: lin(0x8e8a84), char: lin(0x2b2d31), steel: lin(0x15171a), cream: lin(0xf3ede3),
  plaster: lin(0xe2dbcf), oak: lin(0xd2a675), stone: lin(0xc9b396), deck: lin(0x8a857e), pale: lin(0xc4beb3),
  gfloor: lin(0x4a4b4f), leaf: lin(0x24331f), cushion: lin(0xc2b9aa), paving: lin(0xa29d94),
};
const CAP = [0.62, 0.57, 0.5];
const CEIL = [0.42, 0.3, 0.18], COVE = [1.7, 1.15, 0.6], DOWN = [3.2, 2.4, 1.5];
const easeIO = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export async function create(ctx) {
  const { scene, layout } = ctx;
  const { FOOTPRINT: F, FLOOR_Y, POOL, MOTOR_COURT: MC, ROOMS } = layout;
  const hAt = (x, z) => { try { return ctx.terrain && ctx.terrain.heightAt ? ctx.terrain.heightAt(x, z) : 0; } catch { return 0; } };

  const group = new THREE.Group(); group.name = 'house';
  const site = new THREE.Group(); site.name = 'house-site'; group.add(site);
  const floors = {};
  for (const k of ['ground', 'first', 'roof']) { const g = new THREE.Group(); g.name = `floor-${k}`; g.position.y = FLOOR_Y[k]; floors[k] = g; group.add(g); }
  const parentOf = (fl) => (fl === 'site' ? site : floors[fl]);

  // ---------- materials (one set per floor so a floor can fade on its own) ----------
  const scallopShader = {
    uniforms: { uCol: { value: new THREE.Color(1.0, 0.72, 0.42).multiplyScalar(1.5) }, uOpacity: { value: 1 } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `uniform vec3 uCol; uniform float uOpacity; varying vec2 vUv;
      void main(){
        float x = vUv.x * 2.0 - 1.0, y = vUv.y;
        float w = 0.16 + 0.8 * y;
        float xr = x / w; float a = exp(-xr * xr * 2.2) * pow(clamp(1.0 - y, 0.0, 1.0), 1.3) * smoothstep(0.0, 0.03, y);
        a *= smoothstep(1.0, 0.82, abs(x) / max(w * 1.25, 0.001)) * 0.85 + 0.15;
        float xb = x / 0.1; a += exp(-xb * xb) * exp(-y * 22.0) * 1.2;
        a = max(a, 0.0);
        gl_FragColor = vec4(uCol * a * uOpacity, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  };
  const TEX = textures(), ENV = interiorEnv(ctx.renderer);
  // polish pass 2: the light outer faces of the house walls get large-format limestone cladding (1.2 x 0.6 m slabs, running bond,
  // per-slab tone, fine mottling, thin dark joints), drawn in the shader from world position; only outward faces on the footprint
  // outline, so interiors, slabs and the dark metal stay as they were (and the baked interior copy of the material keeps it outside only)
  function stoneFacade(s) {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vSW;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvSW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
varying vec3 vSW;
float sHash(vec2 p){ return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
float sNoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(sHash(i), sHash(i + vec2(1, 0)), f.x), mix(sHash(i + vec2(0, 1)), sHash(i + vec2(1, 1)), f.x), f.y); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
  {
    vec3 fdn = normalize(cross(dFdx(vSW), dFdy(vSW)));
    bool onX = abs(fdn.x) > 0.9 && abs(abs(vSW.x) - 11.15) < 0.05 && vSW.x * fdn.x > 0.0 && abs(vSW.z) < 9.2;
    bool onZ = abs(fdn.z) > 0.9 && abs(abs(vSW.z) - 9.15) < 0.05 && vSW.z * fdn.z > 0.0 && abs(vSW.x) < 11.2;
    float lum = dot(diffuseColor.rgb, vec3(0.3, 0.5, 0.2));
    if ((onX || onZ) && lum > 0.06) {   // above the charcoal corner posts (~0.026), below the plaster texture's dark spots
      float u = onX ? vSW.z : vSW.x;
      vec2 st = vec2(u / 1.2, vSW.y / 0.6); st.x += mod(floor(st.y), 2.0) * 0.5;
      vec2 cell = floor(st), f = fract(st);
      float jm = min(min(f.x, 1.0 - f.x) * 1.2, min(f.y, 1.0 - f.y) * 0.6);
      float j = smoothstep(0.003, 0.01, jm);
      float tone = 0.86 + 0.22 * sHash(cell);
      float m = 0.9 + 0.12 * sNoise(vec2(u, vSW.y) * 6.0) + 0.06 * sNoise(vec2(u, vSW.y) * 23.0);
      diffuseColor.rgb = vec3(0.96, 0.84, 0.68) * mix(0.5, tone * m, j);
    }
  }`);
  }
  // floors glow a little in their own colour (stands in for bounced light); the glow follows the surface pattern too
  function floorMat(map, rough, bump, inside) {
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: rough, emissive: 0xffffff, emissiveIntensity: 0.3, map, bumpMap: bump ? map : null, bumpScale: bump });
    if (inside) { m.envMap = ENV; m.envMapIntensity = 0.75; }
    m.onBeforeCompile = (s) => { s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance = emissive * diffuseColor.rgb;'); };
    m.customProgramCacheKey = () => 'house-floor-emissive-diffuse';
    return m;
  }
  function makeMats(inside) {
    const vc = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, map: TEX.plaster, bumpMap: TEX.plaster, bumpScale: 0.5 });
    vc.onBeforeCompile = stoneFacade; vc.customProgramCacheKey = () => 'house-vc-stone';
    const floor = floorMat(TEX.tiles, 0.24, 0, inside), wood = floorMat(TEX.planks, 0.36, 0.35, inside);
    const emit = new THREE.MeshBasicMaterial({ vertexColors: true });
    // glass (polish pass 2): nearly clear like the photos; no point-light highlights (they bloomed into big white squares hanging in the panes);
    // a faint reflection of the room comes from the interior env map (interior.js sets glass envMap when the storey is real)
    const glass = new THREE.MeshStandardMaterial({ color: 0x1a2430, roughness: 0.05, metalness: 0.2, transparent: true, opacity: 0.16, depthWrite: false, emissive: 0x3a2208, emissiveIntensity: 0.25, envMapIntensity: 0.35 });
    glass.onBeforeCompile = (s) => { s.fragmentShader = s.fragmentShader.replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n reflectedLight.directSpecular *= 0.0;'); };
    glass.customProgramCacheKey = () => 'house-glass-nospec';
    const lit = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.92, depthWrite: false });
    const rail = new THREE.MeshStandardMaterial({ color: 0x9bb8c8, roughness: 0.05, metalness: 0.2, transparent: true, opacity: 0.1, depthWrite: false });
    rail.onBeforeCompile = glass.onBeforeCompile; rail.customProgramCacheKey = glass.customProgramCacheKey;
    const scallop = new THREE.ShaderMaterial({ ...scallopShader, uniforms: THREE.UniformsUtils.clone(scallopShader.uniforms), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    return { vc, floor, wood, emit, glass, lit, rail, scallop };
  }
  const MATS = { ground: makeMats(true), first: makeMats(true), roof: makeMats(false), site: makeMats(false) };

  // ---------- batching: everything static is merged into one mesh per floor per material ----------
  const batches = {};
  function put(fl, key, geo, col = [1, 1, 1], top = null) {
    const n = geo.attributes.position.count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { const c = top && i >= 8 && i < 12 ? top : col; a[i * 3] = c[0]; a[i * 3 + 1] = c[1]; a[i * 3 + 2] = c[2]; }
    geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
    if (key === 'vc' || key === 'floor' || key === 'wood') projectUV(geo);   // textures tile in metres
    ((batches[fl] ??= {})[key] ??= []).push(geo);
  }
  function box(fl, key, x0, y0, z0, x1, y1, z1, col, top) {
    const g = new THREE.BoxGeometry(Math.max(0.001, Math.abs(x1 - x0)), Math.max(0.001, Math.abs(y1 - y0)), Math.max(0.001, Math.abs(z1 - z0)));
    g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2); put(fl, key, g, col, top || null);
  }
  function quad(fl, key, cx, cy, cz, w, h, facing, col, flip = false) {
    const g = new THREE.PlaneGeometry(w, h);
    if (flip) g.rotateZ(Math.PI);
    if (facing === 'up') g.rotateX(-Math.PI / 2); else if (facing === 'down') g.rotateX(Math.PI / 2);
    else if (facing === '-z') g.rotateY(Math.PI); else if (facing === '+x') g.rotateY(Math.PI / 2); else if (facing === '-x') g.rotateY(-Math.PI / 2);
    g.translate(cx, cy, cz); put(fl, key, g, col);
  }
  // wall-like box along a line: axis 'x' runs along x at z=c, axis 'z' runs along z at x=c
  function lineBox(fl, key, axis, c, a0, a1, y0, y1, t, col, top) {
    if (axis === 'x') box(fl, key, a0, y0, c - t / 2, a1, y1, c + t / 2, col, top);
    else box(fl, key, c - t / 2, y0, a0, c + t / 2, y1, a1, col, top);
    if (top === K.cream && fl !== 'site') {                                    // light wall caps so the plan reads from above
      const m = (a0 + a1) / 2, L = a1 - a0;
      if (axis === 'x') quad(fl, 'emit', m, y1 + 0.003, c, L, t, 'up', CAP); else quad(fl, 'emit', c, y1 + 0.003, m, t, L, 'up', CAP);
    }
  }
  // lit ribbon windows (polish pass 3): no flat warm panel any more. Each pane is real glass with a picture of its own room behind it
  // (assets/windows/<storey>_<i>.jpg, captured from the baked rooms; blender/NOTES.md "Polish pass 3"), framed by the mullions.
  // Once a storey's baked rooms are loaded (interior.js) the pictures are hidden and the real room shows through the glass.
  const PANES = [];
  function glazing(fl, axis, c, a0, a1, y0, y1, key, out = Math.sign(c)) {
    if (key === 'lit') { PANES.push({ fl, axis, c, a0, a1, y0, y1, out }); key = 'glass'; }
    lineBox(fl, key, axis, c, a0, a1, y0, y1, 0.04, [1, 1, 1]);
    const n = Math.max(1, Math.round((a1 - a0) / 1.9));
    for (let i = 0; i <= n; i++) { const a = a0 + ((a1 - a0) * i) / n; lineBox(fl, 'vc', axis, c, a - 0.035, a + 0.035, y0, y1, 0.12, K.steel); }
    lineBox(fl, 'vc', axis, c, a0, a1, y0, y0 + 0.06, 0.14, K.steel); lineBox(fl, 'vc', axis, c, a0, a1, y1 - 0.06, y1, 0.14, K.steel);
  }
  // exterior facade: segments [a0, a1, 'solid'|'glass'|'ribbon', {col, sill, head}]
  function facade(fl, axis, c, segs) {
    const lim = axis === 'x' ? F.x1 : F.z1;
    for (const [s0, s1, type, o = {}] of segs) {
      const a0 = axis === 'x' && s0 <= -lim ? s0 - T_EXT / 2 : s0, a1 = axis === 'x' && s1 >= lim ? s1 + T_EXT / 2 : s1;
      const col = o.col || K.trav;
      if (type === 'solid') lineBox(fl, 'vc', axis, c, a0, a1, 0, H, T_EXT, col, K.cream);
      else if (type === 'glass') glazing(fl, axis, c, s0, s1, 0, H, 'glass');
      else { lineBox(fl, 'vc', axis, c, a0, a1, 0, o.sill, T_EXT, col, K.cream); lineBox(fl, 'vc', axis, c, a0, a1, o.head, H, T_EXT, col, K.cream); glazing(fl, axis, c, s0, s1, o.sill, o.head, 'lit'); }
    }
  }
  function corners(fl) {
    for (const x of [F.x0, F.x1]) for (const z of [F.z0, F.z1]) box(fl, 'vc', x - 0.17, 0, z - 0.17, x + 0.17, H, z + 0.17, K.char, K.cream);
  }

  // interior walls on every room edge that is not on the footprint, 1 m door gaps centred per sub-segment
  function interiorWalls(fl) {
    const rooms = ROOMS.filter((r) => r.floor === fl && !r.exterior);
    const lines = new Map();
    const addEdge = (axis, c, a0, a1, id) => {
      if (axis === 'x' && (c === F.z0 || c === F.z1)) return;
      if (axis === 'z' && (c === F.x0 || c === F.x1)) return;
      const k = `${axis}:${c}`; if (!lines.has(k)) lines.set(k, { axis, c, segs: [] }); lines.get(k).segs.push([a0, a1, id]);
    };
    for (const r of rooms) {
      const { x0, z0, x1, z1 } = r.rect;
      addEdge('x', z0, x0, x1, r.id); addEdge('x', z1, x0, x1, r.id); addEdge('z', x0, z0, z1, r.id); addEdge('z', x1, z0, z1, r.id);
    }
    for (const { axis, c, segs } of lines.values()) {
      const pts = [...new Set(segs.flatMap((s) => [s[0], s[1]]))].sort((a, b) => a - b);
      for (let i = 0; i < pts.length - 1; i++) {
        const p = pts[i], q = pts[i + 1], m = (p + q) / 2;
        const ids = segs.filter((s) => s[0] <= m && s[1] >= m).map((s) => s[2]);
        if (!ids.length) continue;
        const has = (a) => ids.includes(a);
        if (has('great') && has('kitchen')) continue;                          // open plan
        const wall = (b0, b1) => b1 - b0 > 0.01 && lineBox(fl, 'vc', axis, c, b0, b1, 0, H, T_INT, K.plaster, K.cream);
        if (has('great') && has('gallery')) {                                  // glass partition onto the cars
          glazing(fl, axis, c, p, m - 0.5, 0, H, 'glass'); glazing(fl, axis, c, m + 0.5, q, 0, H, 'glass'); continue;
        }
        if (q - p < 2.2) { wall(p, q); continue; }
        wall(p, m - 0.5); wall(m + 0.5, q);
      }
    }
  }
  function roomFloorsAndCeilings(fl) {
    for (const r of ROOMS.filter((x) => x.floor === fl && !x.exterior)) {
      const { x0, z0, x1, z1 } = r.rect, w = x1 - x0, d = z1 - z0, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
      const col = r.id === 'gallery' ? K.gfloor : r.id === 'entrance' || r.id === 'spa' ? K.stone : K.oak;
      quad(fl, col === K.oak ? 'wood' : 'floor', cx, 0.008, cz, w - 0.05, d - 0.05, 'up', col);
      quad(fl, 'emit', cx, H - 0.012, cz, w, d, 'down', CEIL);
      const b = 0.28, y = H - 0.02;                                            // cove ring
      quad(fl, 'emit', cx, y, z0 + 0.12 + b / 2, w - 0.24, b, 'down', COVE); quad(fl, 'emit', cx, y, z1 - 0.12 - b / 2, w - 0.24, b, 'down', COVE);
      quad(fl, 'emit', x0 + 0.12 + b / 2, y, cz, b, d - 0.24, 'down', COVE); quad(fl, 'emit', x1 - 0.12 - b / 2, y, cz, b, d - 0.24, 'down', COVE);
    }
  }
  const lights = [];
  function pointLight(fl, color, intensity, x, y, z, dist = 18) {
    const l = new THREE.PointLight(color, intensity, dist, 2); l.position.set(x, y, z); l.userData.base = intensity;
    parentOf(fl).add(l); lights.push(l); return l;
  }

  // ======================= GROUND FLOOR (local y 0 = 0.15) =======================
  box('ground', 'vc', F.x0, -0.15, F.z0, F.x1, 0, F.z1, K.pale, K.stone);
  quad('ground', 'floor', 0, 0.004, 0, 21.8, 17.8, 'up', K.stone);
  roomFloorsAndCeilings('ground');
  // service/powder zone west of the entrance (not a room in the plan): soft ceiling glow
  quad('ground', 'emit', -7.5, H - 0.012, -4, 7, 10, 'down', CEIL);
  facade('ground', 'x', F.z0, [[-11, -3, 'solid'], [-3, 3, 'glass'], [3, 11, 'glass']]);
  facade('ground', 'x', F.z1, [[-11, 11, 'glass']]);
  facade('ground', 'z', F.x1, [[-9, -1, 'solid', { col: K.conc }], [-1, 9, 'glass']]);
  facade('ground', 'z', F.x0, [[-9, 1, 'solid', { col: K.conc }], [1, 9, 'ribbon', { col: K.conc, sill: 1.0, head: 2.3 }]]);
  corners('ground');
  interiorWalls('ground');
  // gallery: bright ceiling light lines
  for (const z of [-8, -6.3, -4.6, -2.9]) quad('ground', 'emit', 7, H - 0.03, z, 7.4, 0.14, 'down', [3.4, 3.1, 2.7]);
  // stair: floating treads x -0.8..0.4 rising south from z -8.8 to the first floor at z -4.2
  for (let i = 0; i < 17; i++) { const z = -8.8 + i * 0.27; box('ground', 'vc', -0.8, (i + 1) * 0.2 - 0.06, z, 0.4, (i + 1) * 0.2, z + 0.29, K.oak, K.oak); }
  box('ground', 'vc', 0.4, 0, -8.8, 0.46, 3.45, -4.2, K.steel);
  // entrance canopy with downlights
  box('ground', 'vc', -4, H - 0.2, -11.8, 4, H, F.z0 - 0.15, K.steel, K.char);
  for (const x of [-3, -1, 1, 3]) quad('ground', 'emit', x, H - 0.205, -10.6, 0.2, 0.2, 'down', DOWN);
  // north-facade wall washers
  for (const x of [-10, -8, -6, -4]) quad('ground', 'scallop', x, 1.55, F.z0 - T_EXT / 2 - 0.02, 1.9, 3.1, '-z');
  for (const z of [-7.5, -5, -2.5]) quad('ground', 'scallop', F.x1 + T_EXT / 2 + 0.02, 1.55, z, 1.9, 3.1, '+x');
  pointLight('ground', 0xffc890, 42, 3.5, 2.7, 4);
  pointLight('ground', 0xffc890, 26, -7.5, 2.7, 5);
  pointLight('ground', 0xfff1e0, 40, 7, 2.8, -5);
  pointLight('ground', 0xffc890, 16, 0, 2.7, -5.5);

  // (polish pass 2) the box cars in the gallery and the court are gone: they read as toys; the gallery reads as an art gallery with its pedestals

  // ======================= FIRST FLOOR (local y 0 = 3.75) =======================
  // slab with the stair hole (x -0.9..0.5, z -9..-4.2), cantilevered 0.8 m round and 1.8 m to the south
  const SX0 = -11.8, SX1 = 11.8, SZ0 = -9.8, SZ1 = 10.8, HX0 = -0.9, HX1 = 0.5, HZ1 = -4.2;
  box('first', 'vc', SX0, -0.4, SZ0, HX0, 0, SZ1, K.pale, K.stone);
  box('first', 'vc', HX1, -0.4, SZ0, SX1, 0, SZ1, K.pale, K.stone);
  box('first', 'vc', HX0, -0.4, HZ1, HX1, 0, SZ1, K.pale, K.stone);
  box('first', 'vc', HX0, -0.4, SZ0, HX1, 0, F.z0, K.pale, K.stone);
  quad('first', 'floor', (F.x0 + HX0) / 2, 0.004, 0, HX0 - F.x0, 18, 'up', K.stone);
  quad('first', 'floor', (HX1 + F.x1) / 2, 0.004, 0, F.x1 - HX1, 18, 'up', K.stone);
  quad('first', 'floor', (HX0 + HX1) / 2, 0.004, (HZ1 + F.z1) / 2, HX1 - HX0, F.z1 - HZ1, 'up', K.stone);
  roomFloorsAndCeilings('first');
  quad('first', 'emit', -4, H - 0.012, 0.5, 9, 5, 'down', CEIL);                 // hall
  quad('first', 'emit', 1.5, H - 0.012, -6, 5, 6, 'down', CEIL);
  facade('first', 'x', F.z0, [[-11, -9.5, 'solid'], [-9.5, -5, 'ribbon', { sill: 0.9, head: 2.5 }], [-5, -1.6, 'solid'],
    [-1.6, 1.2, 'ribbon', { sill: 0.3, head: 2.9 }], [1.2, 4.8, 'solid'], [4.8, 10, 'ribbon', { sill: 1.4, head: 2.6 }], [10, 11, 'solid']]);
  facade('first', 'x', F.z1, [[-11, 11, 'glass']]);
  facade('first', 'z', F.x1, [[-9, -7, 'solid'], [-7, -2, 'glass'], [-2, -1, 'solid'], [-1, 9, 'glass']]);
  facade('first', 'z', F.x0, [[-9, -8, 'solid'], [-8, -3, 'ribbon', { sill: 0.9, head: 2.5 }], [-3, 4, 'solid'], [4, 8, 'ribbon', { sill: 0.9, head: 2.5 }], [8, 9, 'solid']]);
  corners('first');
  interiorWalls('first');
  // down-washers from the roof soffit onto the travertine between the north windows
  for (const x of [-10.25, -3.3, 3, 10.5]) quad('first', 'scallop', x, H - 1.3, F.z0 - T_EXT / 2 - 0.02, 1.6, 2.6, '-z', undefined, true);
  // stair-hole rails, south balcony balustrade, soffit downlights under the cantilever
  lineBox('first', 'rail', 'z', HX0, F.z0, HZ1, 0, 1.05, 0.03); lineBox('first', 'rail', 'z', HX1, F.z0, HZ1, 0, 1.05, 0.03);
  lineBox('first', 'rail', 'x', SZ1 - 0.05, SX0, SX1, 0, 1.05, 0.03);
  lineBox('first', 'vc', 'x', SZ1 - 0.05, SX0, SX1, 1.03, 1.08, 0.06, K.steel);
  for (let x = -10.5; x <= 10.5; x += 2.1) { quad('first', 'emit', x, -0.405, 10.0, 0.18, 0.18, 'down', DOWN); quad('first', 'emit', x, -0.405, -9.45, 0.18, 0.18, 'down', DOWN); }
  pointLight('first', 0xffc890, 36, 6, 2.7, 4);
  pointLight('first', 0xffc890, 22, -7.5, 2.7, 6);
  pointLight('first', 0xffc890, 18, -1.5, 2.7, 6);
  pointLight('first', 0xffc890, 22, -7.5, 2.7, -5.5);
  pointLight('first', 0xffd9b0, 22, 7.5, 2.7, -5);

  // ======================= ROOF (local y 0 = 7.35) =======================
  const RX0 = -12, RX1 = 12, RZ0 = -10, RZ1 = 10.5;
  box('roof', 'vc', RX0, -0.4, RZ0, RX1, 0, RZ1, K.pale, K.deck);
  for (let x = -10.5; x <= 10.5; x += 2.1) { quad('roof', 'emit', x, -0.405, 10.15, 0.18, 0.18, 'down', DOWN); quad('roof', 'emit', x, -0.405, -9.6, 0.18, 0.18, 'down', DOWN); }
  // glass balustrade with steel cap
  const edge = [['x', RZ0 + 0.05, RX0, RX1], ['x', RZ1 - 0.05, RX0, RX1], ['z', RX0 + 0.05, RZ0, RZ1], ['z', RX1 - 0.05, RZ0, RZ1]];
  for (const [ax, c, a0, a1] of edge) { lineBox('roof', 'rail', ax, c, a0, a1, 0, 1.05, 0.03); lineBox('roof', 'vc', ax, c, a0, a1, 1.03, 1.08, 0.06, K.steel); }
  for (let x = -10.5; x <= 10.5; x += 3) { quad('roof', 'emit', x, 0.01, RZ1 - 0.25, 0.3, 0.08, 'up', [1.6, 1.1, 0.6]); quad('roof', 'emit', x, 0.01, RZ0 + 0.25, 0.3, 0.08, 'up', [1.6, 1.1, 0.6]); }
  // pavilion x -6..3.5, z -8.5..-2.5: dark walls, lit glass south + east, thin overhanging roof
  const PX0 = -6, PX1 = 3.5, PZ0 = -8.5, PZ1 = -2.5, PH = 3;
  lineBox('roof', 'vc', 'x', PZ0, PX0 - 0.15, PX1 + 0.15, 0, PH, 0.3, K.char, K.char);
  lineBox('roof', 'vc', 'z', PX0, PZ0, PZ1, 0, PH, 0.3, K.char, K.char);
  glazing('roof', 'x', PZ1, PX0, PX1, 0, PH, 'lit', 1); glazing('roof', 'z', PX1, PZ0, PZ1, 0, PH, 'glass');
  quad('roof', 'wood', (PX0 + PX1) / 2, 0.006, (PZ0 + PZ1) / 2, PX1 - PX0, PZ1 - PZ0, 'up', K.oak);
  quad('roof', 'emit', (PX0 + PX1) / 2, PH - 0.01, (PZ0 + PZ1) / 2, PX1 - PX0, PZ1 - PZ0, 'down', COVE);
  box('roof', 'vc', PX0 - 0.6, PH, PZ0 - 0.6, PX1 + 0.6, PH + 0.25, PZ1 + 0.9, K.pale, K.conc);   // light grey roofing (was black: a hole in the plan)
  // fire pit at (-4.5, 4) with U seating
  box('roof', 'vc', -6, 0, 3.5, -3, 0.42, 4.5, K.char, K.char);
  box('roof', 'emit', -5.8, 0.42, 3.85, -3.2, 0.47, 4.15, [3.2, 1.3, 0.3]);
  box('roof', 'emit', -5.7, 0.47, 3.95, -3.3, 0.62, 4.05, [2.6, 0.9, 0.18]);
  const sofa = (x0, z0, x1, z1, backAxis, backC) => {
    box('roof', 'vc', x0, 0, z0, x1, 0.42, z1, K.cushion, K.cushion);
    if (backAxis === 'x') box('roof', 'vc', x0, 0.42, backC - 0.1, x1, 0.75, backC + 0.1, K.cushion); else box('roof', 'vc', backC - 0.1, 0.42, z0, backC + 0.1, 0.75, z1, K.cushion);
  };
  sofa(-7.2, 1.6, -1.8, 2.5, 'x', 1.7); sofa(-7.2, 5.5, -1.8, 6.4, 'x', 6.3); sofa(-8.1, 2.5, -7.2, 5.5, 'z', -8.0);
  // planters
  box('roof', 'vc', -11.6, 0, -8, -10.8, 0.6, 8, K.char, [0.05, 0.04, 0.03]);
  box('roof', 'vc', 5, 0, -9.6, 11, 0.6, -8.8, K.char, [0.05, 0.04, 0.03]);
  const shrub = (fl, x, y, z, r) => { const g = new THREE.SphereGeometry(r, 7, 5); g.scale(1, 0.75, 1); g.translate(x, y, z); put(fl, 'vc', g, K.leaf); };
  for (let z = -7.5; z <= 7.5; z += 1.1) shrub('roof', -11.2, 0.75, z, 0.42);
  for (let x = 5.5; x <= 10.6; x += 1.1) shrub('roof', x, 0.75, -9.2, 0.42);
  pointLight('roof', 0xff8a3a, 9, -4.5, 1.0, 4, 12);

  // ======================= SITE (world y) =======================
  const TOP = FLOOR_Y.ground;
  // terraces: south (house width) and the pool terrace, cut round the pool
  box('site', 'vc', -12, 0, F.z1, 11, TOP, 13, K.pale, K.paving);
  box('site', 'vc', 11, 0, -10, POOL.x0, TOP, 13, K.pale, K.paving);
  box('site', 'vc', POOL.x1, 0, -10, 20.5, TOP, 13, K.pale, K.paving);
  box('site', 'vc', POOL.x0, 0, -10, POOL.x1, TOP, POOL.z0, K.pale, K.paving);
  box('site', 'vc', POOL.x0, 0, POOL.z1, POOL.x1, TOP, 13, K.pale, K.paving);
  box('site', 'vc', POOL.x0, -1.4, POOL.z0, POOL.x1, -1.3, POOL.z1, K.char);
  for (const [ax, c, a0, a1] of [['x', 13 - 0.05, -12, 20.5], ['z', 20.5 - 0.05, -10, 13]]) {
    lineBox('site', 'rail', ax, c, a0, a1, TOP, TOP + 1.05, 0.03); lineBox('site', 'vc', ax, c, a0, a1, TOP + 1.03, TOP + 1.08, 0.06, K.steel);
  }
  for (let x = -10.5; x <= 19.5; x += 3) quad('site', 'emit', x, TOP + 0.005, 12.7, 0.35, 0.1, 'up', [1.8, 1.25, 0.7]);
  for (let z = -8; z <= 11; z += 3) quad('site', 'emit', 20.2, TOP + 0.005, z, 0.1, 0.35, 'up', [1.8, 1.25, 0.7]);
  // entrance landing + steps down to the court
  box('site', 'vc', -3.5, 0, -10.6, 3.5, TOP, F.z0, K.pale, K.stone);
  box('site', 'vc', -3.5, 0, -11.1, 3.5, 0.1, -10.6, K.pale, K.stone);
  // low site walls round the motor court
  const SW = 1.1, Wc = K.trav;
  box('site', 'vc', MC.x0 - 0.4, 0, MC.z0 - 0.4, MC.x0, SW, MC.z1, Wc, K.cream);
  box('site', 'vc', MC.x1, 0, MC.z0 - 0.4, MC.x1 + 0.4, SW, MC.z1, Wc, K.cream);
  box('site', 'vc', MC.x0, 0, MC.z0 - 0.4, -4.5, SW, MC.z0, Wc, K.cream);
  box('site', 'vc', 4.5, 0, MC.z0 - 0.4, MC.x1, SW, MC.z0, Wc, K.cream);
  for (let z = MC.z0 + 1.5; z <= MC.z1 - 1; z += 2.4) {
    quad('site', 'scallop', MC.x0 + 0.02, SW / 2, z, 1.3, SW, '+x');
    quad('site', 'scallop', MC.x1 - 0.02, SW / 2, z, 1.3, SW, '-x');
  }
  for (const x of [-11.5, -9.1, -6.7, 6.7, 9.1, 11.5]) quad('site', 'scallop', x, SW / 2, MC.z0 + 0.02, 1.3, SW, '+z');
  // court inset lights
  for (let z = MC.z0 + 2; z <= MC.z1 - 2; z += 3) for (let x = -10; x <= 10; x += 4) quad('site', 'emit', x, 0.057, z, 0.55, 0.12, 'up', [2.6, 2.0, 1.25]);
  // driveway bollards
  const drivePts = [[0, MC.z0], [0, -32], [-2.5, -41], [-8, -50], [-15, -56]].map(([x, z]) => new THREE.Vector3(x, 0, z));
  const curve = new THREE.CatmullRomCurve3(drivePts);
  const dLen = curve.getLength();
  for (let s = 4; s < dLen - 2; s += 8) {
    const p = curve.getPointAt(s / dLen), t = curve.getTangentAt(s / dLen), nx = -t.z, nz = t.x;
    for (const side of [-1, 1]) {
      const x = p.x + nx * side * 3.7, z = p.z + nz * side * 3.7, y = hAt(x, z);
      box('site', 'vc', x - 0.08, y, z - 0.08, x + 0.08, y + 0.55, z + 0.08, K.steel);
      box('site', 'emit', x - 0.085, y + 0.42, z - 0.085, x + 0.085, y + 0.5, z + 0.085, [2.2, 1.6, 0.9]);
    }
  }

  // ---------- merge batches ----------
  for (const fl of Object.keys(batches)) for (const key of Object.keys(batches[fl])) {
    const geo = mergeGeometries(batches[fl][key], false);
    batches[fl][key].forEach((g) => g.dispose());
    const mesh = new THREE.Mesh(geo, MATS[fl][key]); mesh.name = `house-${fl}-${key}`;
    if (key === 'scallop') mesh.renderOrder = 2;
    parentOf(fl).add(mesh);
  }

  // ---------- window pictures (see glazing) ----------
  {
    const tl = new THREE.TextureLoader(), cnt = {};
    PANES.forEach((p) => {
      const i = (cnt[p.fl] = (cnt[p.fl] || 0) + 1) - 1, w = p.a1 - p.a0, h = p.y1 - p.y0, m = (p.a0 + p.a1) / 2, y = (p.y0 + p.y1) / 2;
      const g = new THREE.PlaneGeometry(w, h);
      if (p.axis === 'x') { if (p.out < 0) g.rotateY(Math.PI); g.translate(m, y, p.c); } else { g.rotateY(p.out < 0 ? -Math.PI / 2 : Math.PI / 2); g.translate(p.c, y, m); }
      const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.16, 0.11, 0.07), toneMapped: false });
      const mesh = new THREE.Mesh(g, mat); mesh.name = `house-${p.fl}-pane-${i}`; mesh.userData.pane = { ...p, i, w, h };
      parentOf(p.fl).add(mesh);
      tl.load(`assets/windows/${p.fl}_${i}.jpg`, (t) => { t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; mat.map = t; mat.color.setRGB(1, 1, 1); mat.needsUpdate = true; }, undefined, () => {});
    });
  }
  // ---------- motor court paving (canvas texture: large-format slabs) ----------
  {
    const cv = document.createElement('canvas'); cv.width = cv.height = 256; const g = cv.getContext('2d');
    g.fillStyle = '#8f8b84'; g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 8; i++) for (let j = 0; j < 2; j++) { const v = 128 + ((i * 7 + j * 13) % 5) * 4; g.fillStyle = `rgb(${v + 10},${v + 6},${v})`; g.fillRect(j * 128 + 2, i * 32 + 2, 124, 28); }
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set((MC.x1 - MC.x0) / 2.4, (MC.z1 - MC.z0) / 4.8); tex.anisotropy = 8;
    const court = new THREE.Mesh(new THREE.PlaneGeometry(MC.x1 - MC.x0, MC.z1 - MC.z0), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.8, color: 0xb0aca4 }));
    court.rotation.x = -Math.PI / 2; court.position.set((MC.x0 + MC.x1) / 2, 0.05, (MC.z0 + MC.z1) / 2); court.name = 'house-site-court'; site.add(court);
  }
  // ---------- driveway ribbon draped on the terrain ----------
  {
    const n = Math.ceil(dLen / 2), pos = [], idx = [], uv = [];
    for (let i = 0; i <= n; i++) {
      const u = i / n, p = curve.getPointAt(u), t = curve.getTangentAt(u), nx = -t.z, nz = t.x;
      for (const side of [-1, 1]) { const x = p.x + nx * side * 3.2, z = p.z + nz * side * 3.2; pos.push(x, hAt(x, z) + 0.07, z); uv.push(side < 0 ? 0 : 1, u * dLen / 6); }
      if (i < n) { const a = i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x2c2e32, roughness: 0.9, side: THREE.DoubleSide })); m.name = 'house-site-driveway'; site.add(m);
  }
  // ---------- pool ----------
  // pool (polish pass 2): dark teal water lit by soft underwater lamps on the long walls, a fresnel reflection of the blue-hour sky
  // (orange near the horizon) broken by slow small ripples, faint caustics only where the lamps reach
  const water = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uBox: { value: new THREE.Vector4(POOL.x0, POOL.z0, POOL.x1, POOL.z1) } },
    vertexShader: 'varying vec2 vUv; varying vec3 vW; void main(){ vUv = uv; vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
    fragmentShader: `uniform float uTime; uniform vec4 uBox; varying vec2 vUv; varying vec3 vW;
      void main(){
        vec2 p = vW.xz;
        vec3 n = normalize(vec3(0.018 * sin(p.x * 3.1 + uTime * 1.1) + 0.012 * sin((p.x + p.y) * 5.3 - uTime * 0.8),
                                1.0, 0.018 * sin(p.y * 2.6 - uTime * 0.9) + 0.012 * sin((p.x - p.y) * 4.7 + uTime * 1.3)));
        vec3 V = normalize(cameraPosition - vW);
        float fr = 0.02 + 0.98 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
        vec3 R = reflect(-V, n); float h = clamp(R.y, 0.0, 1.0);
        vec3 sky = mix(vec3(0.55, 0.26, 0.11), vec3(0.08, 0.15, 0.36), smoothstep(0.0, 0.16, h));
        sky = mix(sky, vec3(0.01, 0.03, 0.12), smoothstep(0.25, 0.9, h));
        float g = 0.0;                                     // underwater lamps: 3 per long wall, aimed across the pool
        for (int i = 0; i < 3; i++) {
          float z = mix(uBox.y, uBox.w, (float(i) + 0.5) / 3.0);
          vec2 a = vec2(uBox.x, z), b = vec2(uBox.z, z);
          g += exp(-dot(p - a, p - a) * 0.35) + exp(-dot(p - b, p - b) * 0.35) * 0.7;
        }
        vec2 e = min(p - uBox.xy, uBox.zw - p);
        float edge = 1.0 - smoothstep(0.0, 0.6, min(e.x, e.y));
        float c = sin(p.x * 4.0 + uTime * 0.7) + sin(p.y * 3.3 - uTime * 0.6) + sin((p.x + p.y) * 5.1 + uTime * 0.5);
        c = pow(max(0.5 + 0.5 * sin(c * 1.7), 0.0), 9.0);
        vec3 deep = vec3(0.004, 0.03, 0.04);
        vec3 lamp = vec3(0.06, 0.42, 0.46);
        vec3 col = deep + lamp * (g * 0.38 + 0.04) * (1.0 + c * 0.35) + lamp * edge * 0.05;
        col = mix(col, sky, fr * 0.85);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const pool = new THREE.Mesh(new THREE.PlaneGeometry(POOL.x1 - POOL.x0, POOL.z1 - POOL.z0), water);
  pool.rotation.x = -Math.PI / 2; pool.position.set((POOL.x0 + POOL.x1) / 2, POOL.y, (POOL.z0 + POOL.z1) / 2); pool.name = 'house-site-pool'; site.add(pool);
  pointLight('site', 0x3fc8c0, 14, (POOL.x0 + POOL.x1) / 2, 1.4, (POOL.z0 + POOL.z1) / 2, 26);

  // ---------- planting: palms and agaves, instanced ----------
  {
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), v = new THREE.Vector3(), e3 = new THREE.Euler();
    let seed = 7;
    const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    // Polish pass 2: every plant is lit from "up" only (normals forced to +y), so crossed cards and fronds never show a bright and a dark side;
    // silhouettes come from canvas-drawn alpha (leaflets, leaf clusters) with alpha-to-coverage for soft edges under the MSAA target.
    const upNormals = (g) => { const n = g.attributes.normal; for (let i = 0; i < n.count; i++) n.setXYZ(i, 0, 1, 0); return g; };
    const foliage = (map, hex, extra = {}) => new THREE.MeshStandardMaterial({ color: hex, map, roughness: 0.9, side: THREE.DoubleSide, alphaTest: 0.5, alphaToCoverage: true, ...extra });
    // --- palms (Mexican fan / date-palm silhouette): slim tall trunk with a slight bow, 26 drooping pinnate fronds, a skirt of dead fronds ---
    const BOW = 0.35;
    const trunk = new THREE.CylinderGeometry(0.13, 0.22, 1, 8, 14); trunk.translate(0, 0.5, 0);
    { const p = trunk.attributes.position; for (let i = 0; i < p.count; i++) { const y = p.getY(i); p.setX(i, p.getX(i) + BOW * y * y); } trunk.computeVertexNormals(); }
    const lc = document.createElement('canvas'); lc.width = 512; lc.height = 128; const lg = lc.getContext('2d');
    lg.clearRect(0, 0, 512, 128); lg.lineCap = 'round';
    // polish pass 3: at a distance the thin leaflets mip-mapped down to scratchy lines against the sky. Under the leaflets lies the frond's
    // silhouette at alpha 0.42: cut by the 0.5 alpha test up close (the leaflets read), it averages into a solid frond in the smaller mips
    lg.fillStyle = 'rgba(92,104,60,0.42)'; lg.beginPath(); lg.moveTo(0, 64);
    for (let x = 0; x <= 500; x += 10) { const t = x / 500; lg.lineTo(x - 8, 64 - 58 * Math.pow(Math.sin(Math.PI * Math.min(1, 0.08 + t * 0.95)), 0.5)); }
    for (let x = 500; x >= 0; x -= 10) { const t = x / 500; lg.lineTo(x - 8, 64 + 58 * Math.pow(Math.sin(Math.PI * Math.min(1, 0.08 + t * 0.95)), 0.5)); }
    lg.closePath(); lg.fill();
    for (let x = 4; x < 500; x += 3.4) {            // leaflets: tapered blades, hanging back toward the base, a little irregular (pass 3: wider)
      const t = x / 500, w = 60 * Math.pow(Math.sin(Math.PI * Math.min(1, 0.08 + t * 0.95)), 0.5) * (0.8 + rnd() * 0.3);
      const g = Math.round(100 + rnd() * 50);
      lg.fillStyle = `rgb(${g - 14},${g + 8},${g - 42})`;
      for (const sd of [-1, 1]) {
        const ex = x - 10 - rnd() * 8, ey = 64 + sd * w, bw = 4.4 - 1.6 * t;
        lg.beginPath(); lg.moveTo(x - bw, 64); lg.quadraticCurveTo(x + 6, 64 + sd * w * 0.55, ex, ey); lg.quadraticCurveTo(x + 2 + bw, 64 + sd * w * 0.45, x + bw, 64); lg.fill();
      }
    }
    lg.strokeStyle = 'rgb(70,64,48)'; lg.lineWidth = 3; lg.beginPath(); lg.moveTo(0, 64); lg.lineTo(505, 64); lg.stroke();
    const frondTex = new THREE.CanvasTexture(lc); frondTex.colorSpace = THREE.SRGBColorSpace; frondTex.anisotropy = 4;
    const fronds = [];
    for (let i = 0; i < 26; i++) {
      const up = i < 7, L = (up ? 2.8 : 3.6) + rnd() * 1.0, W = 2.1, rise = up ? 1.6 + rnd() * 0.6 : 0.5 + rnd() * 0.6, droop = up ? 1.2 + rnd() : 2.6 + rnd() * 1.6;
      const f = new THREE.PlaneGeometry(1, 1, 16, 2), p = f.attributes.position;
      for (let k = 0; k < p.count; k++) {
        const t = p.getX(k) + 0.5, sv = p.getY(k) * 2;
        p.setXYZ(k, L * t, rise * t - droop * t * t - Math.abs(sv) * 0.35 * t, sv * (W / 2) * (1 - 0.3 * t));
      }
      f.rotateY((i / 26) * Math.PI * 2 * 3.7 + rnd() * 0.3);
      f.translate(0, up ? 0.15 : 0, 0);
      fronds.push(upNormals(f));
    }
    const crown = mergeGeometries(fronds); fronds.forEach((g) => g.dispose());
    const skirt = new THREE.CylinderGeometry(0.42, 0.24, 1.3, 10, 1, true); skirt.translate(0, -0.55, 0);
    // a few round the pad (off the hero / arrival sight lines) and a row along the south edge, so the photos' palms stand outside the city-view glass
    const palms = [[-21, 6, 11.5], [-26, -4, 9.5], [-22, -14, 10.5], [24, 17, 8], [27, 5, 8.5], [-24, 21, 7.5],
      [-15.5, 14.5, 10.5], [-7.5, 15.6, 12], [3.5, 16.2, 9.5], [10.5, 15.2, 11.5], [21.5, 13.5, 10]];
    const barkMat = new THREE.MeshStandardMaterial({ color: 0x8a7c6c, roughness: 0.95 });
    const tm = new THREE.InstancedMesh(trunk, barkMat, palms.length);
    const cm = new THREE.InstancedMesh(crown, foliage(frondTex, 0xa8b090), palms.length);
    const km = new THREE.InstancedMesh(skirt, new THREE.MeshStandardMaterial({ color: 0x4a3e30, roughness: 1, side: THREE.DoubleSide }), palms.length);
    palms.forEach(([x, z, h], i) => {
      const y = hAt(x, z), yaw = rnd() * Math.PI * 2, lean = 0.03 + rnd() * 0.06;
      q.setFromEuler(e3.set(0, yaw, lean, 'YXZ'));
      m4.compose(v.set(x, y, z), q, s.set(1, h, 1)); tm.setMatrixAt(i, m4);
      const top = new THREE.Vector3(BOW, 1, 0).applyMatrix4(m4);
      q.setFromEuler(e3.set(0, rnd() * Math.PI * 2, 0)); m4.compose(top, q, s.setScalar(0.95 + rnd() * 0.25)); cm.setMatrixAt(i, m4); km.setMatrixAt(i, m4);
    });
    site.add(tm, cm, km);
    const blades = [];
    for (let i = 0; i < 8; i++) { const c = new THREE.ConeGeometry(0.07, 0.85, 4); c.translate(0, 0.42, 0); c.rotateZ(0.6 + (i % 2) * 0.25); c.rotateY((i / 8) * Math.PI * 2); blades.push(c); }
    const mid = new THREE.ConeGeometry(0.07, 0.8, 4); mid.translate(0, 0.4, 0); blades.push(mid);
    const agave = mergeGeometries(blades); blades.forEach((g) => g.dispose());
    const spots = [];
    for (let z = MC.z0 + 2.7; z <= MC.z1 - 1; z += 2.4) { spots.push([MC.x0 + 0.6, z, 0.06], [MC.x1 - 0.6, z, 0.06]); }
    for (let x = -10; x <= 10; x += 2.5) spots.push([x, 12.4, TOP]);
    for (let z = -9; z <= 12; z += 2.6) spots.push([19.9, z, TOP]);
    const am = new THREE.InstancedMesh(agave, new THREE.MeshStandardMaterial({ color: 0x5f8574, roughness: 0.8 }), spots.length);
    spots.forEach(([x, z, y], i) => { q.setFromAxisAngle(v.set(0, 1, 0), i * 2.1); m4.compose(v.set(x, y, z), q, s.setScalar(0.9 + (i % 3) * 0.2)); am.setMatrixAt(i, m4); });
    site.add(am);

    // --- hillside trees and shrubs: 4 size classes, clustered blob canopies, per-instance tint ---
    // canopy = 3 crossed cards carrying a drawn tree (trunk, branches, a few thousand leaf dabs in lumpy clusters, lighter on top)
    function treeTexture(kind) {
      const cv = document.createElement('canvas'); cv.width = 256; cv.height = 256; const g = cv.getContext('2d');
      const narrow = kind === 2;                       // 2 = columnar (cypress / Italian stone pine stand-in)
      g.strokeStyle = 'rgb(52,42,32)'; g.lineCap = 'round';
      if (!narrow) {
        g.lineWidth = 9; g.beginPath(); g.moveTo(128, 256); g.lineTo(126, 150); g.stroke();
        for (let i = 0; i < 6; i++) { g.lineWidth = 4 - i * 0.4; g.beginPath(); g.moveTo(127, 200 - i * 12); g.quadraticCurveTo(128 + (i % 2 ? 1 : -1) * 30, 150 - i * 10, 128 + (i % 2 ? 1 : -1) * (40 + rnd() * 30), 110 - i * 8); g.stroke(); }
      } else { g.lineWidth = 6; g.beginPath(); g.moveTo(128, 256); g.lineTo(128, 225); g.stroke(); }
      const blobs = [];
      if (narrow) for (let i = 0; i < 9; i++) { const t = i / 8; blobs.push([128 + (rnd() - 0.5) * 14, 228 - t * 215, 34 * Math.sin(Math.PI * (0.12 + t * 0.8)) + 8]); }
      else for (let i = 0; i < 9; i++) { const a = rnd() * Math.PI * 2, r = rnd() * 62; blobs.push([128 + Math.cos(a) * r * 1.1, 108 + Math.sin(a) * r * 0.62, 36 + rnd() * 22]); }
      for (const [bx, by, br] of blobs) for (let k = 0; k < 260; k++) {
        const a = rnd() * Math.PI * 2, r = br * Math.sqrt(rnd()), x = bx + Math.cos(a) * r, y = by + Math.sin(a) * r;
        const lit = Math.max(0, Math.min(1, 0.5 - (y - by) / (2 * br) + (rnd() - 0.5) * 0.5));
        const v = 38 + lit * 66;
        g.fillStyle = `rgb(${Math.round(v * 0.82)},${Math.round(v * 1.05)},${Math.round(v * 0.62)})`;
        g.beginPath(); g.ellipse(x, y, 2.2 + rnd() * 2.6, 1.4 + rnd() * 1.6, rnd() * 3, 0, Math.PI * 2); g.fill();
      }
      const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
    }
    function cards(n = 3) {
      const parts = []; for (let i = 0; i < n; i++) { const p = new THREE.PlaneGeometry(1, 1); p.translate(0, 0.5, 0); p.rotateY((i / n) * Math.PI); parts.push(upNormals(p)); }
      const m = mergeGeometries(parts); parts.forEach((g) => g.dispose()); return m;
    }
    const treeTex = [treeTexture(0), treeTexture(1), treeTexture(2)];
    const canopies = [cards(3), cards(3)];
    const drive = []; for (let k = 0; k <= 40; k++) drive.push(curve.getPointAt(k / 40));
    const segDist = (px, pz, ax, az, bx, bz) => { const dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz))); return Math.hypot(px - ax - t * dx, pz - az - t * dz); };
    const okTree = (x, z) => {
      const r = Math.hypot(x, z);
      if (r < 32 || r > 110) return false;
      if (z > 8 && Math.abs(x) < z * 1.1 + 10 && rnd() > 0.08) return false;            // keep the city view open
      if (drive.some((p) => Math.hypot(p.x - x, p.z - z) < 7)) return false;
      if (segDist(x, z, 36, -31, 1, 2) < 13 || Math.hypot(x - 36, z + 31) < 30) return false;   // hero sight line
      if (segDist(x, z, -25, -21, 0, 0) < 12 || Math.hypot(x + 25, z + 21) < 16) return false;  // rooftop sight line
      return true;
    };
    const trees = [];
    const TREES = ctx.lowPower ? 140 : 300, SHRUBS = ctx.lowPower ? 110 : 260;
    for (let k = 0; k < 12000 && trees.length < TREES; k++) {
      const a = rnd() * Math.PI * 2, r = 32 + 150 * Math.pow(rnd(), 1.4), x = Math.sin(a) * r, z = -Math.cos(a) * r;
      if (z > 8 && Math.abs(x) < z * 1.1 + 10 && hAt(x, z) > -10) continue;          // the city view: only trees well below the pad
      if (okTree(x, z) || (z > 8 && hAt(x, z) <= -10 && rnd() < 0.6 && !drive.some((p) => Math.hypot(p.x - x, p.z - z) < 7))) trees.push([x, z]);
    }
    for (let k = 0, n = 0; k < 6000 && n < SHRUBS; k++) {                              // shrubs on the slope just below the pad edge
      const a = rnd() * Math.PI * 2, r = 31.5 + 40 * Math.pow(rnd(), 1.3), x = Math.sin(a) * r, z = -Math.cos(a) * r;
      if (drive.some((p) => Math.hypot(p.x - x, p.z - z) < 6)) continue;
      trees.push([x, z, 1.1 + rnd() * 1.8]); n++;
    }
    const counts = [0, 0];
    const tree = trees.map(([x, z, sz]) => { const c = sz || 3.5 + Math.pow(rnd(), 1.6) * 7, vi = rnd() < 0.5 ? 0 : 1; counts[vi]++; return { x, z, c, vi }; });
    const cms = canopies.map((g, i) => new THREE.InstancedMesh(g, foliage(treeTex[i], 0xffffff), Math.max(1, counts[i])));
    const fill = [0, 0], col = new THREE.Color();
    tree.forEach(({ x, z, c, vi }) => {
      const y = hAt(x, z) - 0.3;
      q.setFromAxisAngle(v.set(0, 1, 0), rnd() * 6.28);
      m4.compose(v.set(x, y, z), q, s.set(c * (1.0 + rnd() * 0.35), c, c * (1.0 + rnd() * 0.35)));
      const j = fill[vi]++; cms[vi].setMatrixAt(j, m4);
      col.setHSL(0.2 + rnd() * 0.1, 0.25 + rnd() * 0.2, 0.42 + rnd() * 0.2); cms[vi].setColorAt(j, col);
    });
    cms.forEach((m, i) => { m.count = counts[i]; if (m.instanceColor) m.instanceColor.needsUpdate = true; site.add(m); });

    // --- cypress along the west and north court walls (outside): columnar drawn cards, clipped hedge behind the east wall ---
    const cspots = [];
    for (let z = -22.5; z <= -11; z += 2.8) cspots.push([MC.x0 - 1.4, z]);
    for (let x = -12; x <= -6; x += 2.6) cspots.push([x, MC.z0 - 1.5]);
    const cy = new THREE.InstancedMesh(cards(3), foliage(treeTex[2], 0xb8c4a8), cspots.length);
    cspots.forEach(([x, z], i) => { const k = 0.9 + rnd() * 0.25; q.setFromAxisAngle(v.set(0, 1, 0), rnd() * 3); m4.compose(v.set(x, hAt(x, z) - 0.1, z), q, s.set(2.2 * k, 6.2 * k, 2.2 * k)); cy.setMatrixAt(i, m4); });
    site.add(cy);

    // --- the canyon side (polish pass 3): bedroom three and the spa looked onto a black hillside where the photos show lit houses and a
    // glow. Scattered hillside houses (a few lit windows each, facing the ridge) and street lights along contour roads, north / east / west only.
    {
      const win = [], road = [], R0 = 60, R1 = 900, NH = ctx.lowPower ? 220 : 420;
      for (let k = 0; k < 8000 && win.length < NH * 4; k++) {
        const a = (rnd() * 2 - 1) * 2.15, r = R0 + (R1 - R0) * Math.pow(rnd(), 1.6), x = Math.sin(a) * r, z = -Math.cos(a) * r;
        if (drive.some((p) => Math.hypot(p.x - x, p.z - z) < 12) || segDist(x, z, 36, -31, 1, 2) < 16) continue;
        const y = hAt(x, z), yaw = Math.atan2(-x, -z), n = 2 + Math.floor(rnd() * 4), floors2 = rnd() < 0.4;
        for (let j = 0; j < n; j++) {
          if (rnd() < 0.25) continue;                                  // a dark room
          const off = (j - (n - 1) / 2) * 2.6, lvl = floors2 && rnd() < 0.5 ? 3.1 : 0;
          win.push([x + Math.cos(yaw) * off, y + 1.4 + lvl, z - Math.sin(yaw) * off, yaw, 0.7 + rnd() * 0.6]);
        }
      }
      for (const [rr, a0, a1] of [[140, -1.9, -0.2], [260, -2.1, 1.2], [420, 0.3, 2.1], [610, -2.0, 2.0], [780, -1.2, 1.6]]) {
        for (let a = a0; a < a1; a += 28 / rr) { const r = rr + Math.sin(a * 5.0 + rr) * 18, x = Math.sin(a) * r, z = -Math.cos(a) * r; if (z > 0 && Math.abs(x) < z * 1.1) continue; road.push([x, hAt(x, z) + 4, z, Math.atan2(-x, -z), 0.8]); }
      }
      const mkq = (list, w, h, c0, c1) => {
        const m = new THREE.InstancedMesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: 0xffffff }), list.length), col = new THREE.Color();
        list.forEach(([x, y, z, yaw, b], i) => { q.setFromAxisAngle(v.set(0, 1, 0), yaw); m4.compose(v.set(x, y, z), q, s.setScalar(1)); m.setMatrixAt(i, m4); col.copy(c0).lerp(c1, rnd()).multiplyScalar(b); m.setColorAt(i, col); });
        m.instanceColor.needsUpdate = true; m.frustumCulled = false; site.add(m); return m;
      };
      mkq(win, 1.8, 1.3, new THREE.Color(2.4, 1.55, 0.75), new THREE.Color(1.9, 1.7, 1.35));
      mkq(road, 1.6, 1.6, new THREE.Color(2.6, 1.6, 0.6), new THREE.Color(2.2, 1.4, 0.55));
    }
    const hedgeG = new THREE.BoxGeometry(1, 1, 1); hedgeG.translate(0, 0.5, 0);
    const hedge = new THREE.Mesh(hedgeG, new THREE.MeshStandardMaterial({ color: 0x2f4029, roughness: 0.95 }));
    hedge.scale.set(1.0, 1.0, MC.z1 - MC.z0 - 2); hedge.position.set(MC.x1 + 1.0, 0, (MC.z0 + MC.z1) / 2 - 0.5); site.add(hedge);

    // --- pad edge: low retaining wall + parapet where the flat pad meets the falling slope ---
    const wallParts = [], RW = 30.6, NSEG = 96, wallMat = MATS.site.vc;
    for (let k = 0; k < NSEG; k++) {
      const a0 = (k / NSEG) * Math.PI * 2, a1 = ((k + 1) / NSEG) * Math.PI * 2, am_ = (a0 + a1) / 2;
      const mx = Math.sin(am_) * RW, mz = -Math.cos(am_) * RW;
      if (drive.some((p) => Math.hypot(p.x - mx, p.z - mz) < 5)) continue;
      const lowest = Math.min(hAt(Math.sin(am_) * (RW + 0.6), -Math.cos(am_) * (RW + 0.6)), hAt(Math.sin(a0) * (RW + 0.6), -Math.cos(a0) * (RW + 0.6)), hAt(Math.sin(a1) * (RW + 0.6), -Math.cos(a1) * (RW + 0.6)));
      const y0 = Math.min(-0.3, lowest - 0.6), y1 = 0.4, len = 2 * RW * Math.sin(Math.PI / NSEG) + 0.05;
      const g = new THREE.BoxGeometry(len, y1 - y0, 0.4); g.translate(0, (y0 + y1) / 2, 0); g.rotateY(-am_); g.translate(mx, 0, mz);
      const n = g.attributes.position.count, c = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { const cc = i >= 8 && i < 12 ? K.pale : K.conc; c[i * 3] = cc[0]; c[i * 3 + 1] = cc[1]; c[i * 3 + 2] = cc[2]; }
      g.setAttribute('color', new THREE.BufferAttribute(c, 3)); wallParts.push(g);
    }
    const rw = new THREE.Mesh(mergeGeometries(wallParts), wallMat); wallParts.forEach((g) => g.dispose()); rw.name = 'house-pad-wall'; site.add(rw);
  }

  scene.add(group);

  // ---------- levels: lift + fade ----------
  const anim = { first: { p: 0, target: 0 }, roof: { p: 0, target: 0 } };
  let animating = true;
  function setLevel(level) {
    anim.roof.target = level === 'first' || level === 'ground' ? 1 : 0;
    anim.first.target = level === 'ground' ? 1 : 0;
    animating = true;
  }
  function fadeMaterial(m, o) {
    const u = m.userData;
    if (u._fadeO === undefined) { u._fadeO = m.opacity; u._fadeT = m.transparent; u._fadeDW = m.depthWrite; }
    const wantT = u._fadeT || o < 0.999;
    if (m.transparent !== wantT) { m.transparent = wantT; m.needsUpdate = true; }
    m.opacity = u._fadeO * o; m.depthWrite = o >= 0.999 ? u._fadeDW : false;
    if (m.uniforms && m.uniforms.uOpacity) m.uniforms.uOpacity.value = o;
  }
  function applyFloor(fl, e) {
    const g = floors[fl];
    g.position.y = FLOOR_Y[fl] + LIFT * e;
    const keep = new Set();                                                   // materials also used on a floor that stays
    for (const k of ['ground', 'first', 'roof']) if (k !== fl && !(anim[k] && anim[k].e > 0)) floors[k].traverse((o) => { if (o.material) [].concat(o.material).forEach((m) => keep.add(m)); });
    const o = 1 - e;
    g.traverse((obj) => {
      if (obj.isLight) { if (obj.userData.base === undefined) obj.userData.base = obj.intensity; obj.intensity = obj.userData.base * o; return; }
      if (!obj.material) return;
      for (const m of [].concat(obj.material)) if (!keep.has(m)) fadeMaterial(m, o);
      if (e >= 0.999) { if (obj.visible) { obj.visible = false; obj.userData._fadeHid = true; } }
      else if (obj.userData._fadeHid) { obj.visible = true; obj.userData._fadeHid = false; }
    });
  }
  function update(time, dt) {
    water.uniforms.uTime.value = time;
    if (fire) fire.intensity = fire.userData.base * (1 - anim.roof.e) * (0.85 + 0.15 * Math.sin(time * 9.0) * Math.sin(time * 5.3 + 1));
    if (!animating) return;
    let moving = false;
    for (const fl of ['first', 'roof']) {
      const a = anim[fl], step = (dt || 0) / FADE_S;
      const prev = a.e;
      a.p = a.target > a.p ? Math.min(a.target, a.p + step) : Math.max(a.target, a.p - step);
      a.e = easeIO(a.p);
      if (a.p !== a.target) moving = true;
      if (prev !== a.e) applyFloor(fl, a.e);
    }
    animating = moving;
  }
  anim.first.e = 0; anim.roof.e = 0;
  const fire = lights.find((l) => l.parent === floors.roof) || null;

  return { group, floors, setLevel, update, lights };
}
