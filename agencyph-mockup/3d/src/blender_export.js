// Debug-only export for the Blender rebuild (blender/NOTES.md). Loaded on demand by __crest.exportForBlender();
// nothing here runs on a normal page load. Writes shell.glb, furniture.json and rooms.json through the
// existing POST /save-shot route (it writes any bytes as shots/<name>.png; the files are renamed into blender/in/ by hand).
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { FURNITURE } from './rooms.js';

const r3 = (n) => Math.round(n * 1000) / 1000;
async function send(name, bytes) {
  const b64 = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.readAsDataURL(new Blob([bytes])); });
  const j = await (await fetch(`save-shot?dir=shots&name=${name}`, { method: 'POST', body: b64 })).json();
  return j.file;
}
const meshName = (n, i) => {
  if (!n) return `site_unnamed_${i}`;
  let m = /^house-(ground|first|roof|site)-(.+)$/.exec(n); if (m) return `${m[1]}_${m[2]}`;
  m = /^house-pad-wall$/.exec(n); if (m) return 'site_pad_wall';
  return n.replace(/^house-/, '').replace(/-/g, '_');
};

export async function exportForBlender(crest) {
  const { ctx } = crest, { layout } = ctx;
  crest.level('closed'); crest.tick(3);                       // roof on, every storey opaque
  const house = ctx.house.group; house.updateMatrixWorld(true);

  // ---------- shell.glb ----------
  const root = new THREE.Group(); root.name = 'crest_shell';
  const stat = { exported: [], skipped: [] };
  let unnamed = 0;
  const isCar = (o) => { for (let p = o; p; p = p.parent) if (p.name && p.name.startsWith('car-')) return true; return false; };
  house.traverse((o) => {
    if (!o.isMesh) return;
    const n = o.name || '';
    if (n.startsWith('rooms-') || isCar(o)) { stat.skipped.push(`${n || '(unnamed)'} [furniture/car]`); return; }
    if (o.isInstancedMesh) { stat.skipped.push(`${n || '(instanced)'} [vegetation instances]`); return; }
    const mat = o.material;
    if (mat.isShaderMaterial && !/pool/.test(n)) { stat.skipped.push(`${n} [shader: ${mat.type}]`); return; }
    const m = new THREE.MeshStandardMaterial({ name: n ? n.split('-').pop() : 'mat', roughness: 0.8 });
    if (!mat.isShaderMaterial) {
      m.color.copy(mat.color || new THREE.Color(1, 1, 1)); m.vertexColors = !!mat.vertexColors; m.roughness = mat.roughness ?? 0.8; m.metalness = mat.metalness ?? 0;
      if (mat.transparent) { m.transparent = true; m.opacity = mat.opacity; }
      if (mat.isMeshBasicMaterial && mat.vertexColors) { m.emissive.set(1, 1, 1); m.color.set(0, 0, 0); }   // 'emit' / 'lit' batches: self-lit colour
      m.side = mat.side;
    } else { m.color.set(0x2a6f7a); }
    let geom = o.geometry;
    if (/emit$/.test(n) && geom.attributes.color) {   // the glTF importer in Blender clamps vertex colour at 1.0, so emissive colours (up to 3.4) go out divided by 4
      geom = geom.clone(); const col = geom.attributes.color; for (let i = 0; i < col.array.length; i++) col.array[i] *= 0.25;
    }
    const c = new THREE.Mesh(geom, m); c.name = meshName(n, unnamed++);
    o.matrixWorld.decompose(c.position, c.quaternion, c.scale); root.add(c);
    stat.exported.push(c.name);
  });
  const glb = await new GLTFExporter().parseAsync(root, { binary: true, onlyVisible: false });
  const fShell = await send('_export_shell_glb', glb);

  // ---------- furniture.json ----------
  const roomAt = (floor, x, z) => (layout.ROOMS.find((r) => r.floor === floor && x >= r.rect.x0 - 1e-3 && x <= r.rect.x1 + 1e-3 && z >= r.rect.z0 - 1e-3 && z <= r.rect.z1 + 1e-3) || { id: 'none' }).id;
  const furniture = FURNITURE.map((f) => ({ room: roomAt(f.floor, f.x, f.z), kind: f.kind, mat: f.mat, x: f.x, y: r3(layout.FLOOR_Y[f.floor] + f.y), z: f.z, ry: f.ry, w: f.w, h: f.h, d: f.d, floor: f.floor, y_local: f.y }));
  const fFurn = await send('_export_furniture_json', new TextEncoder().encode(JSON.stringify(furniture, null, 1)));

  // ---------- rooms.json ----------
  const lights = [];
  ctx.scene.traverse((o) => {
    if (!o.isLight) return;
    const p = o.getWorldPosition(new THREE.Vector3());
    const floor = Object.entries(layout.FLOOR_Y).filter(([, y]) => y <= p.y + 0.01).sort((a, b) => b[1] - a[1])[0]?.[0] || 'ground';
    lights.push({ type: o.type, x: r3(p.x), y: r3(p.y), z: r3(p.z), color: '#' + o.color.getHexString(), intensity: o.intensity, distance: o.distance ?? null, decay: o.decay ?? null, floor, room: o.isPointLight ? roomAt(floor, p.x, p.z) : null });
  });
  const rooms = layout.ROOMS.map((r) => {
    const live = crest.rooms.find((x) => x.id === r.id), fy = layout.FLOOR_Y[r.floor];
    return { id: r.id, name: r.name, floor: r.floor, exterior: r.exterior, bounds: r.rect, floor_y: fy, ceiling_y: r.exterior ? null : r3(fy + layout.CEILING_H), cams: live.cams.map((c) => ({ pos: c.pos.map(r3), target: c.target.map(r3), fov: c.fov })), photos: r.photos };
  });
  const emissives = { note: 'No real lights for these: they are emissive colours in house.js (linear RGB, values > 1 glow).', cove_ceiling_ring: [1.7, 1.15, 0.6], ceiling_panel: [0.42, 0.3, 0.18], downlight: [3.2, 2.4, 1.5], gallery_strips: [3.4, 3.1, 2.7], warm_window_strip: [0.8, 0.45, 0.18], cove: 'each ground/first room: 0.28 m wide ring 0.12 m inside the walls at y = ceiling - 0.02, facing down', chandelier_glow_hex: '0xffd6a0 x2.6', lamp_shade_glow_hex: '0xffc98c x1.1' };
  const fRooms = await send('_export_rooms_json', new TextEncoder().encode(JSON.stringify({ units: 'metres, three.js world axes (Y up, +z = city side)', floor_y: layout.FLOOR_Y, ceiling_h: layout.CEILING_H, footprint: layout.FOOTPRINT, rooms, lights, emissives }, null, 1)));

  return { files: [fShell, fFurn, fRooms], shellBytes: glb.byteLength, meshes: stat.exported, skipped: stat.skipped, furniturePieces: furniture.length, lights: lights.length };
}
