// blender_export: writes plans/<id>/blender_in/{shell.glb, furniture.json, rooms.json} in crest's blender/in formats
// (crest-3d-replica/blender/NOTES.md), through POST /save-file. Loaded on demand by __l3d.exportForBlender().
// In: the viewer state (plan id, analysis, shell, fixtures, pieces, lights, cams). Out: { files, meshes, pieces, lights }.
// Differences from crest are listed in engine/NOTES.md ("Export").
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { MAIN_MAT } from './furniture.js';
import * as G from './geom.js';

const r3 = G.r3;
async function send(plan, name, bytes) {
  const b64 = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.readAsDataURL(new Blob([bytes])); });
  const j = await (await fetch(`/save-file?plan=${encodeURIComponent(plan)}&name=${name}`, { method: 'POST', body: b64 })).json();
  if (!j.file) throw new Error(`save-file ${name}: ${JSON.stringify(j)}`);
  return j.file;
}

export async function exportForBlender(V) {
  const { id, an, shell, fixtures, pieces, lights, cams } = V;
  // ---------- shell.glb: shell, ceilings and fixtures per storey, world space, plan cap left out ----------
  const root = new THREE.Group(); root.name = `${id}_shell`; const meshes = [];
  const add = (o, name) => {
    const mat = o.material, m = new THREE.MeshStandardMaterial({ name: name.split('_').slice(1).join('_'), roughness: mat.roughness ?? 0.8, metalness: mat.metalness ?? 0 });
    m.color.copy(mat.color || new THREE.Color(1, 1, 1)); m.vertexColors = !!mat.vertexColors;
    if (mat.transparent) { m.transparent = true; m.opacity = mat.opacity; }
    if (mat.emissive && mat.emissiveIntensity > 0.5) { m.emissive.copy(mat.emissive); m.emissiveIntensity = mat.emissiveIntensity; }
    let g = o.geometry;
    if (mat.isMeshBasicMaterial && mat.vertexColors) {                    // self-lit strips: emissive colour, divided by 4 like crest (Blender clamps vertex colour at 1)
      g = g.clone(); const c = g.attributes.color; for (let i = 0; i < c.array.length; i++) c.array[i] *= 0.25; m.emissive.set(1, 1, 1); m.color.set(0, 0, 0);
    }
    const c = new THREE.Mesh(g, m); c.name = name; o.updateMatrixWorld(true); o.matrixWorld.decompose(c.position, c.quaternion, c.scale); root.add(c); meshes.push(name);
  };
  for (const st of shell.storeys) {
    const sid = st.S.id;
    st.shell.children.forEach((o) => add(o, `${sid}_${o.userData.key}`));
    st.ceil.children.forEach((o) => add(o, `${sid}_${o.userData.key === 'ceil' ? 'ceiling' : o.userData.key}`));
    const fx = fixtures[sid];
    for (const [layer, g] of Object.entries(fx.groups)) g.children.forEach((o) => add(o, `${sid}_fix${layer === 'main' ? '' : '_' + layer}_${o.userData.mat}`));
  }
  const glb = await new GLTFExporter().parseAsync(root, { binary: true, onlyVisible: false });

  // ---------- furniture.json: loose pieces then fixtures, crest's fields + storey/layer (+ fixture, poly) ----------
  const level = Object.fromEntries(an.storeys.map((S) => [S.id, S.level]));
  const row = (p, mat) => ({ room: p.room || 'none', kind: p.kind, mat, x: r3(p.x), y: r3(level[p.storey] + (p.y || 0)), z: r3(p.z), ry: r3(p.ry || 0), w: r3(p.w), h: r3(p.h), d: r3(p.d),
    floor: p.storey, y_local: r3(p.y || 0), storey: p.storey, layer: p.layer || 'floor', ...(p.fixture ? { fixture: true, poly: p.poly } : {}) });
  const furniture = [...pieces.map((p) => row(p, (p.kind === 'rug' && p.opts && p.opts.tone === 'dark') ? 'rugDark' : MAIN_MAT[p.kind] || 'walnut')),
    ...Object.values(fixtures).flatMap((f) => f.rows.map((p) => row(p, FIX_MAT[p.kind] || 'lacquer')))];

  // ---------- rooms.json ----------
  const real = [], emissive = [];
  for (const L of lights) {
    const y = r3(level[L.storey] + (L.y || 0));
    if (L.kind === 'point') real.push({ type: 'PointLight', x: L.x, y, z: L.z, color: '#ffd9a8', intensity: L.intensity, distance: L.distance, decay: 2, floor: L.storey, room: L.room, source: 'room fill' });
    else if (L.kind === 'pendant' || L.kind === 'lamp') real.push({ type: 'PointLight', x: L.x, y, z: L.z, color: '#ffc98c', intensity: L.kind === 'pendant' ? 1.2 : 0.8, distance: 3, decay: 2, floor: L.storey, room: L.room, source: L.kind + (L.of ? ` (${L.of})` : '') });
    else if (L.kind === 'downlight') emissive.push({ kind: 'downlight', x: L.x, y, z: L.z, floor: L.storey, room: L.room });
    else if (L.kind === 'cove') emissive.push({ kind: 'cove', floor: L.storey, room: L.room, inset: L.inset, width: L.width, y });
  }
  const camOf = Object.fromEntries(cams.map((c) => [`${c.storey}/${c.room}`, c.cams]));
  const rooms = an.storeys.flatMap((S) => S.rooms.map((R) => ({ id: R.id, name: R.name, type: R.type, floor: S.id, exterior: R.exterior,
    bounds: { x0: r3(R.bbox.x0), z0: r3(R.bbox.z0), x1: r3(R.bbox.x1), z1: r3(R.bbox.z1) }, poly: R.poly.map((p) => p.map(r3)), floor_y: S.level, ceiling_y: R.exterior ? null : r3(S.level + S.ceil),
    cams: (camOf[`${S.id}/${R.id}`] || []).map((c) => ({ pos: c.pos, target: c.target, fov: c.fov })), photos: (camOf[`${S.id}/${R.id}`] || []).length })));
  const out = {
    units: 'metres, three.js world axes (Y up, x = plan x, z = plan z, i.e. down the plan)', plan: id,
    floor_y: Object.fromEntries(an.storeys.map((S) => [S.id, S.level])), ceiling_h: Object.fromEntries(an.storeys.map((S) => [S.id, S.ceil])),
    footprint: { x0: r3(an.bbox.x0), z0: r3(an.bbox.z0), x1: r3(an.bbox.x1), z1: r3(an.bbox.z1) }, rooms, lights: real,
    emissives: { note: 'No real lights for these: emissive geometry in shell.glb (<storey>_emit). Linear RGB, values > 1 glow; the glb carries them divided by 4.',
      cove_ceiling_ring: [1.7, 1.15, 0.6], downlight: [3.2, 2.4, 1.5], cove: 'main rooms: 0.28 m wide ring 0.2 m inside the room polygon (wall centreline) at y = ceiling - 0.004, facing down', list: emissive },
    notes: an.notes,
  };
  const enc = (o) => new TextEncoder().encode(JSON.stringify(o, null, 1));
  const files = [await send(id, 'shell.glb', glb), await send(id, 'furniture.json', enc(furniture)), await send(id, 'rooms.json', enc(out))];
  return { files, shellBytes: glb.byteLength, meshes, furniturePieces: furniture.length, fixtures: furniture.filter((f) => f.fixture).length, lights: real.length, emissives: emissive.length };
}
const FIX_MAT = { kitchen_counter: 'stone', island: 'stone', sink: 'steel', hob: 'screen', fridge: 'steel', wc: 'porcelain', basin: 'porcelain', vanity: 'walnut', tub: 'porcelain', shower: 'glass', closet: 'lacquer', stair: 'oak', ac_ledge: 'travertine' };
