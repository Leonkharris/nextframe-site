// cars: the car gallery's two cars and the arrival court's parked cars (cars pass, 2026-12-11).
// One model, assets/cars/car-concept.glb: Khronos glTF-Sample-Assets "Car Concept" by Eric Chadwick / Darmstadt Graphics Group, CC-BY 4.0
// (see assets/cars/LICENCES.md; trimmed, decimated, logos painted out, quantized by blender/_cars/). Every placement gets its own paint and angle.
// Swap the model: drop another GLB in assets/cars/, set MODEL (or ?carmodel=<file>), check the material names in PAINT / GLASS / RUBBER below.
// Called by interior.js once the ground storey is real (so ?real=0 never loads it). Walk collision: each car is pushed into rooms.js FURNITURE.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FURNITURE } from './rooms.js';

const MODEL = 'assets/cars/car-concept.glb';
const LEN = 4.55, WIDTH = 2.02;          // target body length and width, metres (the concept is wide: scaled to length, then narrowed in x only, which keeps the wheels round)
// placements: x, z, yaw (0 = nose to +z, the city side), paint, where. Gallery noses face the gallery camera (-z), angled out like the photo.
const CARS = [
  { id: 'gal-a', x: 9.1, z: -4.1, yaw: Math.PI - 0.17, paint: 'lime', wheel: 'dark', where: 'gallery' },
  { id: 'gal-b', x: 4.9, z: -3.6, yaw: Math.PI + 0.34, paint: 'silver', wheel: 'bright', where: 'gallery' },
  { id: 'court-a', x: 7.0, z: -12.5, yaw: 0.06, paint: 'graphite', wheel: 'bright', where: 'court' },
  // a second court car (pearl, dark wheels, x 10.4 z -19.2 yaw -0.62) was tried: with the two gallery cars visible through the glass it read as the same car again
];
const PAINTS = {       // linear colours; metalness / roughness of the base under a hard clearcoat
  lime:     { c: [0.12, 0.29, 0.008], m: 0.5, r: 0.3, accent: 'black' },
  silver:   { c: [0.40, 0.43, 0.47], m: 0.9, r: 0.34, accent: 'black' },
  pearl:    { c: [0.80, 0.79, 0.76], m: 0.25, r: 0.25, accent: 'black' },
  graphite: { c: [0.035, 0.04, 0.05], m: 0.7, r: 0.3, accent: 'black' },
};

function shadowTex() {      // soft contact shadow: a rounded rectangle, darkest under the body, with four wheel pads
  const W = 256, H = 512, cv = document.createElement('canvas'); cv.width = W; cv.height = H; const g = cv.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H);                       // alphaMap reads the green channel: white = shadow
  g.filter = 'blur(22px)'; g.fillStyle = 'rgb(190,190,190)'; g.beginPath(); g.roundRect(46, 56, W - 92, H - 112, 60); g.fill();
  g.filter = 'blur(8px)'; g.fillStyle = '#fff';
  for (const [x, y] of [[52, 120], [W - 52, 120], [52, H - 120], [W - 52, H - 120]]) { g.beginPath(); g.ellipse(x, y, 20, 46, 0, 0, Math.PI * 2); g.fill(); }
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.NoColorSpace; return t;
}
function duskEnv(renderer) { // outdoor reflections for the court cars: navy sky, a warm horizon, dark ground, the house's warm windows as soft cards
  const W = 512, H = 256, cv = document.createElement('canvas'); cv.width = W; cv.height = H; const g = cv.getContext('2d');
  const sky = g.createLinearGradient(0, 0, 0, H); sky.addColorStop(0, '#0a1024'); sky.addColorStop(0.42, '#283456'); sky.addColorStop(0.5, '#6a5a58'); sky.addColorStop(0.52, '#1a1a1c'); sky.addColorStop(1, '#0c0c0d');
  g.fillStyle = sky; g.fillRect(0, 0, W, H);
  g.fillStyle = 'rgba(255,190,120,0.9)'; for (let i = 0; i < 9; i++) g.fillRect(150 + i * 26, 96 + (i % 2) * 8, 18, 22);   // windows
  g.fillStyle = 'rgba(255,230,200,0.7)'; for (let i = 0; i < 40; i++) g.fillRect((i * 97) % W, 128 + (i % 5), 2, 1);       // city sparkle on the horizon
  const t = new THREE.CanvasTexture(cv); t.mapping = THREE.EquirectangularReflectionMapping; t.colorSpace = THREE.SRGBColorSpace;
  const pm = new THREE.PMREMGenerator(renderer), env = pm.fromEquirectangular(t).texture; pm.dispose(); t.dispose(); return env;
}

export async function create(ctx, { envTex, lowPower }) {
  const { layout } = ctx, list = CARS.filter((c) => !(lowPower && c.full));
  // walk collision first (the walk module reads FURNITURE lazily): one rotated box per car on the ground storey
  for (const c of list) FURNITURE.push({ floor: 'ground', kind: 'car', mat: 'car', x: c.x, z: c.z, y: 0, ry: c.yaw, w: WIDTH, d: LEN, h: 1.3 });
  const url = ctx.params.get('carmodel') ? 'assets/cars/' + ctx.params.get('carmodel') : MODEL;
  const gltf = await new GLTFLoader().loadAsync(url);
  const src = gltf.scene; src.updateMatrixWorld(true);
  // normalise: nose to +z (the headlights' end), centred, wheels on y = 0, real size
  const box = new THREE.Box3().setFromObject(src), hl = new THREE.Box3();
  src.traverse((o) => { if (o.isMesh && /Headlight/.test(o.material.name)) hl.expandByObject(o); });
  const ctr = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
  const lenAxis = size.z >= size.x ? 'z' : 'x', front = Math.sign(hl.getCenter(new THREE.Vector3())[lenAxis] - ctr[lenAxis]) || 1;
  const yaw0 = lenAxis === 'z' ? (front > 0 ? 0 : Math.PI) : (front > 0 ? -Math.PI / 2 : Math.PI / 2);
  const L = lenAxis === 'z' ? size.z : size.x, Wd = lenAxis === 'z' ? size.x : size.z, k = LEN / L;
  const core = new THREE.Group(); core.add(src); src.position.set(-ctr.x, -box.min.y, -ctr.z);
  const turn = new THREE.Group(); turn.rotation.y = yaw0; turn.add(core);
  const norm = new THREE.Group(); norm.scale.set(k * Math.min(1, WIDTH / (Wd * k)), k, k); norm.add(turn);   // narrow in the car's own width axis after the turn
  // shared materials (everything but the paint)
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x07090c, metalness: 0, roughness: 0.04, transparent: true, opacity: 0.86, envMapIntensity: 1.4, clearcoat: 1, side: THREE.DoubleSide });
  const shared = new Map();
  const fix = (m, env) => {
    if (/^Glass/.test(m.name)) return glass;
    if (/^Paint/.test(m.name)) return m;           // per car below
    if (shared.has(m.name)) return shared.get(m.name);
    const n = m.clone();
    if (/Tire/.test(n.name)) { n.roughness = 0.85; n.color.setRGB(0.018, 0.018, 0.019); }
    if (n.name === 'Rim2') { n.roughness = 0.22; n.metalness = 1; n.color.setRGB(0.62, 0.63, 0.65); }
    if (/Headlight/.test(n.name)) n.emissiveIntensity = 0.025;     // parked: lamps off, a faint DRL glint
    if (/Brakelight|Signallight|Dashboard/.test(n.name)) n.emissiveIntensity = 0.0;
    shared.set(m.name, n); return n;
  };
  const paintMat = (p, accent, env, envI) => {
    const P = PAINTS[p];
    const body = new THREE.MeshPhysicalMaterial({ color: new THREE.Color().setRGB(...P.c, THREE.LinearSRGBColorSpace), metalness: P.m, roughness: P.r, clearcoat: 1, clearcoatRoughness: 0.04, envMap: env, envMapIntensity: envI, side: THREE.DoubleSide });
    const acc = new THREE.MeshPhysicalMaterial({ color: new THREE.Color().setRGB(0.012, 0.012, 0.013, THREE.LinearSRGBColorSpace), metalness: 0.3, roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.05, envMap: env, envMapIntensity: envI, side: THREE.DoubleSide });
    return { body, acc };
  };
  const outEnv = duskEnv(ctx.renderer), sh = new THREE.MeshBasicMaterial({ color: 0x000000, alphaMap: shadowTex(), transparent: true, depthWrite: false, opacity: 0.85 });
  const out = [];
  for (const c of list) {
    const inside = c.where === 'gallery', env = inside && envTex ? envTex : outEnv, envI = inside ? 0.95 : 1.0;
    const { body, acc } = paintMat(c.paint, null, env, envI);
    const rim = c.wheel === 'dark'   // wheel finish per car: bright machined alloy or dark gunmetal
      ? new THREE.MeshPhysicalMaterial({ color: new THREE.Color().setRGB(0.035, 0.036, 0.04, THREE.LinearSRGBColorSpace), metalness: 0.85, roughness: 0.38, clearcoat: 0.6, envMap: env, envMapIntensity: envI })
      : new THREE.MeshPhysicalMaterial({ color: new THREE.Color().setRGB(0.66, 0.67, 0.69, THREE.LinearSRGBColorSpace), metalness: 1, roughness: 0.2, envMap: env, envMapIntensity: envI });
    const car = norm.clone(true); car.name = 'car-' + c.id;
    car.traverse((o) => {
      if (!o.isMesh) return;
      o.material = /^Paint 1/.test(o.material.name) ? body : /^Paint 2/.test(o.material.name) ? acc : o.material.name === 'Rim2' ? rim : fix(o.material, env);
      if (!/^Paint/.test(o.material.name || '') && o.material !== body && o.material !== acc) { o.material.envMap = o.material.envMap || env; o.material.envMapIntensity = envI; }
    });
    const g = new THREE.Group(); g.name = 'car-' + c.id; g.add(car);
    const s = new THREE.Mesh(new THREE.PlaneGeometry(WIDTH * 1.32, LEN * 1.16), sh); s.rotation.x = -Math.PI / 2; s.position.y = 0.006; s.renderOrder = 1; g.add(s);
    g.rotation.y = c.yaw;
    if (inside) { g.position.set(c.x, 0.01, c.z); ctx.house.floors.ground.add(g); }       // +1 cm: the baked gallery floor sits 8 mm above the storey origin and hid the shadow          // the ground storey group sits at FLOOR_Y.ground
    else { g.position.set(c.x, 0.05, c.z); ctx.scene.add(g); }   // the court paving is at y = 0.05
    out.push(g);
  }
  // the same geometry everywhere: the glass is shared, so the gallery cars' glass uses the room reflections only when nearer; good enough at night
  glass.envMap = envTex || outEnv;
  let tris = 0; norm.traverse((o) => { if (o.isMesh) tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; });
  return { cars: out, stats: { model: url, triangles: Math.round(tris), count: out.length, scale: k, rawSize: size.toArray().map((v) => +v.toFixed(3)) } };
}
