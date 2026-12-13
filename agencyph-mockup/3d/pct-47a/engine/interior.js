// interior: the baked, realistic look of a listing (blender/NOTES.md). Port of crest-3d-replica/src/interior.js to the plan-built viewer.
// When plans/<id>/interior/manifest.json exists (blender/make_listing.sh), per storey (current storey first, the others after it):
//   shell   the storey's shell / ceiling / fixture meshes get the lightmapped geometry of the same name from shell_<storey>.glb (UV0 = tiling coords,
//           UV1 = the shared lightmap atlas lm_shell_<storey>.png) and the real Poly Haven PBR set of their Blender material (manifest.materials).
//           Fixture materials are shared with the box furniture (furniture.js MAT): they are cloned, never patched in place. Shell materials keep their
//           clipping (plan cut) and storey fade because they are patched in place.
//   rooms   each room's baked furniture (furniture_<room>.glb + lm_furn_<room>.png) is added under the storey group; that room's box furniture is
//           hidden ONLY once its baked furniture is in. A room that fails keeps its boxes (console warning, no throw).
//   light   on baked (alpha 1) texels the baked light replaces ambient, hemisphere, IBL-diffuse and the walk view's pooled point lights; elsewhere
//           (facades, wall tops) the live lights stay. Reflections: one 360 degree render per storey (env_<storey>.hdr, PMREM).
// ?real=0 never loads this module (main.js). URL trims: ?lmgain= (0.85) ?envgain= (1) ?nmshade= (0.5) ?pbr=0 (baked light on the old colours).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';

const DECODE = 'uniform float lmK; uniform float lmL; uniform float lmG; uniform float lmN;\n';   // log8: V = k * (2^(rgb*L) - 1)
function patchStandard(s) {
  s.fragmentShader = DECODE + s.fragmentShader
    .replace('#include <normal_fragment_maps>', `vec3 nGeo = normal;
    #include <normal_fragment_maps>`)
    .replace('#include <lights_fragment_maps>', `#if defined( RE_IndirectDiffuse ) && defined( USE_LIGHTMAP )
      vec4 lmT = texture2D( lightMap, vLightMapUv ); float lmA = lmT.a;
      vec3 upV = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );
      float nmShade = clamp( ( 1.0 + dot( normal, upV ) ) / max( 1.0 + dot( nGeo, upV ), 0.25 ), 0.55, 1.45 );
      irradiance = irradiance * ( 1.0 - lmA ) + mix( 1.0, nmShade, lmN ) * lmG * lmK * ( exp2( lmT.rgb * lmL ) - 1.0 ) * 3.14159265 * lmA;
    #endif
    #include <lights_fragment_maps>
    #if defined( RE_IndirectDiffuse ) && defined( USE_LIGHTMAP )
      iblIrradiance *= ( 1.0 - lmA );
    #endif`)
    .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
    #if defined( RE_IndirectDiffuse ) && defined( USE_LIGHTMAP )
      reflectedLight.directDiffuse *= ( 1.0 - lmA ); reflectedLight.directSpecular *= ( 1.0 - lmA );
    #endif`);
}
let nmShadeAmt = 0.5;
function useLightmap(mat, tex, e, gain) {
  const prevCompile = mat.onBeforeCompile, prevKey = mat.customProgramCacheKey;
  mat.lightMap = tex; mat.lightMapIntensity = 0;
  mat.onBeforeCompile = (s, r) => { if (prevCompile) prevCompile.call(mat, s, r); s.uniforms.lmK = { value: e.k }; s.uniforms.lmL = { value: e.L }; s.uniforms.lmG = { value: gain }; s.uniforms.lmN = { value: nmShadeAmt }; patchStandard(s); };
  mat.customProgramCacheKey = () => `${prevKey ? prevKey.call(mat) : ''}|lm1`;
  mat.needsUpdate = true;
}
const ENLARGE = [['terlenka', 2.2], ['hessian', 1.6]];   // fine weaves alias to speckle at viewer distance: show them larger than the Cycles tiling
const cloneMat = (m) => { const c = m.clone(); c.onBeforeCompile = m.onBeforeCompile; c.customProgramCacheKey = m.customProgramCacheKey; return c; };

// ctx: { renderer, plan, params, storeys (shell.storeys), fixtures ({sid: {groups}}), furnRooms ({sid: {room: {main, ceiling, upper}}}) }
export async function loadInterior(ctx) {
  const { renderer, plan, params } = ctx;
  const BASE = (params.get('intdir') || `../plans/${plan}/interior`).replace(/\/?$/, '/');
  const off = (why, e) => { if (why !== 'none') console.warn(`[interior] off: ${why}`, e || ''); return { enabled: false, why, ready: {}, rooms: {} }; };
  let mf;
  try { const r = await fetch(BASE + 'manifest.json', { cache: 'no-store' }); if (!r.ok) return off('none'); mf = await r.json(); } catch (e) { return off('manifest failed to load', e); }
  if ((mf.version || 0) < 3 || !mf.storeys) return off('manifest is not version 3');
  const loader = new GLTFLoader(), texLoader = new THREE.TextureLoader(), aniso = renderer.capabilities.getMaxAnisotropy();
  const tex = (file, srgb = false) => new Promise((res, rej) => texLoader.load(BASE + file, (t) => {
    t.flipY = false; t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.anisotropy = aniso; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; res(t);
  }, undefined, () => rej(new Error('texture ' + file))));
  const usePbr = params.get('pbr') !== '0', gain = Number(params.get('lmgain') || mf.gain || 0.85), envGain = Number(params.get('envgain') || mf.envgain || 1);
  nmShadeAmt = Number(params.get('nmshade') || 0.5);
  const pbrTex = new Map();
  const pbr = (file, srgb) => {
    if (!file) return null;
    if (!pbrTex.has(file)) pbrTex.set(file, tex(file, srgb).then((t) => { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.channel = 0;
      const en = ENLARGE.find(([k]) => file.includes(k)); if (en) t.repeat.set(1 / en[1], 1 / en[1]); return t; }, () => null));
    return pbrTex.get(file);
  };
  async function applyPbr(mat, sp) {
    const [map, nor, rough] = await Promise.all([pbr(sp.color, true), pbr(sp.normal, false), pbr(sp.rough_map, false)]);
    mat.map = map; mat.normalMap = nor; mat.roughnessMap = rough; mat.metalnessMap = null; mat.bumpMap = null; mat.vertexColors = false;
    if (nor) mat.normalScale.set(sp.nscale, sp.nscale);
    mat.color.setRGB(sp.tint[0], sp.tint[1], sp.tint[2], THREE.LinearSRGBColorSpace);
    mat.roughness = sp.rough; mat.metalness = sp.metal; mat.emissive && mat.emissive.set(0, 0, 0);
    if (sp.alpha) { mat.alphaTest = 0.5; mat.side = THREE.DoubleSide; }
    if (sp.double) mat.side = THREE.DoubleSide;
    mat.needsUpdate = true; stats.pbrMaterials++;
  }
  const settled = async (list) => (await Promise.allSettled(list)).map((r) => (r.status === 'fulfilled' ? r.value : null));
  const tri = (g) => (g.index ? g.index.count : g.attributes.position.count) / 3;
  const stats = { shellMeshes: 0, furnitureTriangles: 0, shellTriangles: 0, pbrMaterials: 0, roomsBaked: 0, roomsBoxed: [] };
  const ready = {}, timing = {}, rooms = {}, t0 = performance.now();
  const envs = {};
  async function envFor(sid) {
    const e = mf.env && mf.env[sid];
    if (!usePbr || !e || !e.file) return null;
    if (!envs[sid]) envs[sid] = new RGBELoader().loadAsync(BASE + e.file).then((hdr) => { const pm = new THREE.PMREMGenerator(renderer); const t = pm.fromEquirectangular(hdr).texture; hdr.dispose(); pm.dispose(); return t; }, (err) => { console.warn('[interior] env failed', err); return null; });
    return envs[sid];
  }
  // viewer meshes by their Blender export name (blender_export.js): <sid>_<key>, <sid>_ceiling / _emit, <sid>_fix[_layer]_<mat>
  function viewerMeshes(st) {
    const sid = st.S.id, m = new Map();
    st.shell.children.forEach((o) => m.set(`${sid}_${o.userData.key}`, { o, fixture: false }));
    st.ceil.children.forEach((o) => m.set(`${sid}_${o.userData.key === 'ceil' ? 'ceiling' : o.userData.key}`, { o, fixture: false }));
    for (const [layer, g] of Object.entries(ctx.fixtures[sid].groups)) g.children.forEach((o) => m.set(`${sid}_fix${layer === 'main' ? '' : '_' + layer}_${o.userData.mat}`, { o, fixture: true }));
    return m;
  }

  async function loadStorey(st) {
    const T0 = performance.now(), sid = st.S.id, S = mf.storeys[sid];
    if (!S) return false;
    const shellEntries = Object.entries(mf.shell || {}).filter(([, e]) => e.storey === sid);
    const roomIds = (S.rooms || []).filter((r) => mf.furniture && mf.furniture[r] && mf.furniture[r].file);
    const env = await envFor(sid);
    const skyFile = mf.env && mf.env[sid] && mf.env[sid].sky;   // the dusk sky + far city lights the windows show (world only, same pano camera as the env)
    if (skyFile && ctx.onSky && !ctx._sky) { ctx._sky = true; tex(skyFile, true).then((t) => { t.mapping = THREE.EquirectangularReflectionMapping; t.wrapS = THREE.RepeatWrapping; ctx.onSky(t); }, (e) => console.warn('[interior] sky failed', e)); }
    // ---- shell: all or nothing (one atlas)
    const swapped = [], patched = new Map();
    try {
      const [gl, lm] = await Promise.all([loader.loadAsync(BASE + S.shell), tex(S.lightmap)]);
      lm.channel = 1; gl.scene.updateMatrixWorld(true);
      const vm = viewerMeshes(st), jobs = [];
      const y0 = st.group.position.y; st.group.position.y = st.S.level; st.group.updateWorldMatrix(true, true);
      for (const [name, e] of shellEntries) {
        const src = gl.scene.getObjectByName(name), v = vm.get(name);
        if (!src || !src.isMesh || !v) { console.warn('[interior] shell mesh skipped', name); continue; }
        if (!src.geometry.attributes.uv1) { console.warn('[interior] no lightmap UVs', name); continue; }
        const g = src.geometry.clone().applyMatrix4(src.matrixWorld).applyMatrix4(v.o.matrixWorld.clone().invert());
        const bname = (e.materials || [])[0], sp = usePbr && mf.materials && mf.materials[bname];
        let mat = v.o.material;
        if (v.fixture || (patched.has(mat) && patched.get(mat) !== bname)) mat = cloneMat(mat);
        swapped.push({ o: v.o, geo: v.o.geometry, mat: v.o.material, vc: v.o.material.vertexColors });
        v.o.geometry = g; v.o.material = mat; stats.shellMeshes++; stats.shellTriangles += tri(g);
        if (!patched.has(mat)) {
          patched.set(mat, bname); mat.vertexColors = false;
          if (sp) jobs.push(applyPbr(mat, sp));
          if (env && sp && (sp.coat || sp.metal > 0.5 || sp.rough < 0.45 || /oak_floor|tile/.test(bname))) { mat.envMap = env; mat.envMapIntensity = envGain * (sp.metal > 0.5 ? 1 : 0.6); }
          useLightmap(mat, lm, e, gain);
        }
      }
      st.group.position.y = y0;
      await Promise.all(jobs);
      // the box look's fake contact shadows under fixtures: the bake has real ones
      for (const g of Object.values(ctx.fixtures[sid].groups)) g.children.forEach((o) => { if (o.userData.mat === 'blob') o.visible = false; });
    } catch (e) {
      swapped.forEach((s) => { s.o.geometry = s.geo; s.o.material = s.mat; s.mat.vertexColors = s.vc; });
      console.warn(`[interior] ${sid}: shell swap failed, box look kept`, e); return false;
    }
    // ---- furniture, room by room
    const furnGl = await settled(roomIds.map((r) => loader.loadAsync(BASE + mf.furniture[r].file)));
    const furnLm = await settled(roomIds.map((r) => (mf.furniture[r].lightmap ? tex(mf.furniture[r].lightmap) : Promise.resolve(null))));
    const matCache = new Map();
    roomIds.forEach((room, i) => {
      const gl = furnGl[i], lm = furnLm[i], fe = mf.furniture[room];
      if (!gl || (fe.lightmap && !lm)) { stats.roomsBoxed.push(room); return console.warn('[interior] furniture skipped:', room); }
      try {
        if (lm) lm.channel = 1;
        const grp = new THREE.Group(); grp.name = `interior-${sid}-${room}`; grp.position.y = -st.S.level;
        gl.scene.traverse((m) => {
          if (!m.isMesh) return;
          const src = m.material, gs = mf.glowmats && mf.glowmats[src.name];
          if (m.name.includes('_glow_') && gs) {
            const k = 'glow|' + src.name;
            if (!matCache.has(k)) matCache.set(k, new THREE.MeshStandardMaterial({ name: src.name, color: new THREE.Color().setRGB(...gs.color, THREE.LinearSRGBColorSpace), roughness: 0.6, emissive: new THREE.Color().setRGB(...gs.emissive, THREE.LinearSRGBColorSpace), emissiveIntensity: gs.intensity }));
            m.material = matCache.get(k); stats.furnitureTriangles += tri(m.geometry); return;
          }
          const k = room + '|' + src.name;
          if (!matCache.has(k)) {
            const sp = usePbr && mf.materials && mf.materials[src.name];
            const nm = new THREE.MeshStandardMaterial({ name: src.name, color: src.color, roughness: src.roughness, metalness: src.metalness });
            if (env && sp && (sp.metal > 0.5 || sp.coat || (!sp.rough_map && sp.rough < 0.45))) { nm.envMap = env; nm.envMapIntensity = envGain * (sp.metal > 0.5 ? 1 : 0.6); }   // rough fabrics / leaves: no env sheen
            if (sp && m.geometry.attributes.uv) applyPbr(nm, sp);
            else if (sp && sp.double) nm.side = THREE.DoubleSide;
            if (lm) useLightmap(nm, lm, fe, gain);
            matCache.set(k, nm);
          }
          m.material = matCache.get(k);
          stats.furnitureTriangles += tri(m.geometry);
        });
        grp.add(...gl.scene.children);
        st.group.add(grp);
        const boxes = ((ctx.furnRooms[sid] || {})[room]) || {};
        for (const b of Object.values(boxes)) b.visible = false;
        rooms[room] = { group: grp, boxes }; stats.roomsBaked++;
      } catch (e) { stats.roomsBoxed.push(room); console.warn('[interior] furniture failed:', room, e); }
    });
    ready[sid] = true; timing[sid] = Math.round(performance.now() - T0); timing[sid + 'At'] = Math.round(performance.now() - t0);
    return true;
  }
  const order = [...ctx.storeys].sort((a, b) => (a.S.id === ctx.current ? -1 : b.S.id === ctx.current ? 1 : 0));
  for (const st of order) {
    try { await loadStorey(st); } catch (e) { console.warn(`[interior] ${st.S.id} failed`, e); }
  }
  return { enabled: true, manifest: mf, stats, ready, timing, rooms, gain };
}
