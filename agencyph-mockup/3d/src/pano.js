// 360° viewer for the repainted great room (proof). Drag to look, wheel / pinch to zoom, slow turn until first touch.
// Angles: yaw 0 = the city glass (+z in the house), positive turns right. ?src= shows another equirectangular file (?src=panos/great_p1.jpg = the soft one), ?yaw= ?pitch= ?fov=.
import * as THREE from 'three';

const Q = new URLSearchParams(location.search);
const ROLL = 24.61;            // the picture was rolled so its join sits on the plain white wall: its centre column is yaw -24.61
const FOV = [45, 85], PITCH = 35;
const canvas = document.getElementById('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(70, 1, 0.1, 100);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const S = {
  yaw: Number(Q.get('yaw') || 0), pitch: Number(Q.get('pitch') || -3),
  fov: Number(Q.get('fov') || (innerWidth < innerHeight ? 80 : 68)), auto: true, ready: false,
};

// 8192 wide where the GPU takes it, else the 4096 copy
const file = Q.get('src') || (renderer.capabilities.maxTextureSize < 8192 ? 'panos/great_p1_sharp_4k.jpg' : 'panos/great_p1_sharp.jpg');
const tex = new THREE.TextureLoader().load(file, () => { S.ready = true; S.file = file; S.width = tex.image.width; });
tex.colorSpace = THREE.SRGBColorSpace;
tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
const geo = new THREE.SphereGeometry(10, 128, 64);
geo.scale(-1, 1, 1);           // seen from inside; the picture's centre column then lies toward -x
scene.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: tex })));

const touches = new Map();
let pinch = 0;
const degPerPx = () => S.fov / canvas.clientHeight;
canvas.addEventListener('pointerdown', (e) => { S.auto = false; canvas.setPointerCapture(e.pointerId); touches.set(e.pointerId, [e.clientX, e.clientY]); pinch = 0; });
canvas.addEventListener('pointermove', (e) => {
  const p = touches.get(e.pointerId); if (!p) return;
  const dx = e.clientX - p[0], dy = e.clientY - p[1];
  touches.set(e.pointerId, [e.clientX, e.clientY]);
  if (touches.size === 1) { S.yaw -= dx * degPerPx(); S.pitch = clamp(S.pitch + dy * degPerPx(), -PITCH, PITCH); return; }
  const [a, b] = [...touches.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
  if (pinch) S.fov = clamp(S.fov * pinch / d, ...FOV);
  pinch = d;
});
const lift = (e) => { touches.delete(e.pointerId); pinch = 0; };
canvas.addEventListener('pointerup', lift); canvas.addEventListener('pointercancel', lift);
canvas.addEventListener('wheel', (e) => { e.preventDefault(); S.auto = false; S.fov = clamp(S.fov + e.deltaY * 0.04, ...FOV); }, { passive: false });

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000); last = now;
  if (S.auto && S.ready) S.yaw += 2.5 * dt;
  draw();
  requestAnimationFrame(frame);
}
function draw() {
  const w = canvas.clientWidth, h = canvas.clientHeight, pr = renderer.getPixelRatio();
  if (canvas.width !== Math.floor(w * pr) || canvas.height !== Math.floor(h * pr)) renderer.setSize(w, h, false);
  camera.aspect = w / h; camera.fov = S.fov; camera.updateProjectionMatrix();
  const a = (S.yaw + ROLL) * Math.PI / 180, p = S.pitch * Math.PI / 180;
  camera.lookAt(-Math.cos(a) * Math.cos(p), Math.sin(p), -Math.sin(a) * Math.cos(p));
  renderer.render(scene, camera);
}
requestAnimationFrame(frame);
window.__pano = {
  state: S,
  set(yaw, pitch = 0, fov = S.fov) { Object.assign(S, { yaw, pitch: clamp(pitch, -PITCH, PITCH), fov: clamp(fov, ...FOV), auto: false }); draw(); },
};
