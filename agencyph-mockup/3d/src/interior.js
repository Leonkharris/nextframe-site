// interior: the Blender-built house in the live site (blender/NOTES.md, "Stage B", "Textures pass", "Stage C2").
// Per storey (ground at start, first / roof on demand: ensure('first')) loads assets/interior/{shell_<storey>.glb, furniture_<room>.glb, lm_*.png, tex/*.jpg} (+ env_great.hdr once),
// swaps the geometry of that storey's shell meshes for the lightmapped (UV1) versions, hides the box furniture of each room and adds the real furniture.
// Baked light replaces the site's fake fills ON THE LIGHTMAPPED TEXELS ONLY (see patchStandard); everything else keeps its old look.
// The shell and the furniture use the real Poly Haven PBR sets (map / normalMap / roughnessMap, tiled in metres on UV2 for the shell and on UV0 for the furniture),
// and the floors + furniture reflect one 360 degree render of the great room (PMREM; reused for every room: reflections here are only satin floors and metal).
// Shell meshes with two material slots (interior vs facade plaster, concrete / spa stone floors) get one cloned house material per slot (same fade / lift behaviour).
// ?real=0 skips this module entirely. Any failure leaves that part's old look untouched (a console warning, no throw): a storey, a room or a mesh at a time.
// URL params: ?lmgain= (baked light, 0.8)  ?plgain= (extra gain on the warm interior plaster, 0.8)  ?emgain= (ceiling/cove glow, 1)  ?emcap= (soft shoulder, 1.6)  ?envgain= (reflections, 1)
//             ?outgain= (roof terrace + deck, 1.8)  ?nmshade= (0.5)  ?pbr=0 (baked light only, old surfaces)  ?intdir=<folder>/ (assets from another folder)
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Reflector } from 'three/addons/objects/Reflector.js';

let BASE = 'assets/interior/';
const DECODE = 'uniform float lmK; uniform float lmL; uniform float lmG; uniform float lmC; uniform float lmN;\n';       // log8 lightmap: V = k * (2^(rgb*L) - 1)
// MeshStandardMaterial: on lightmapped (alpha 1) texels the ambient, IBL-diffuse, point-light and floor "self-glow" terms are replaced by the baked light.
function patchStandard(s, cut) {
  s.fragmentShader = (cut ? '#define LM_CUT\n' : '') + (cut === 2 ? '#define LM_CUT0\n' : '') + DECODE + s.fragmentShader
    .replace('#include <normal_fragment_maps>', `vec3 nGeo = normal;
    #include <normal_fragment_maps>`)
    .replace('#include <lights_fragment_maps>', `#if defined( RE_IndirectDiffuse ) && defined( USE_LIGHTMAP )
      vec4 lmT = texture2D( lightMap, vLightMapUv ); float lmA = lmT.a;
      #ifdef LM_CUT
        if ( lmA < 0.5 ) discard;      // shell: unbaked texels show the old mesh underneath
      #endif
      #ifdef LM_CUT0
        if ( max( lmT.r, max( lmT.g, lmT.b ) ) < 0.012 ) discard;   // roof: texels the bake left black (the pavilion's top) keep the old look too
      #endif
      // the lightmap has no normal-map detail: shade the weave / grain / plaster relief against "up" (the coves and windows light from above)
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
    #endif`)
    .replace('totalEmissiveRadiance = emissive * diffuseColor.rgb;', `totalEmissiveRadiance = emissive * diffuseColor.rgb;
    #ifdef USE_LIGHTMAP
      totalEmissiveRadiance *= 1.0 - texture2D( lightMap, vLightMapUv ).a;
    #endif`);
}
// MeshBasicMaterial (the emissive ceiling / cove batch): the lightmap IS the finished colour (lighting x ceiling colour + cove emission).
function patchBasic(s) {
  s.fragmentShader = DECODE + s.fragmentShader.replace('reflectedLight.indirectDiffuse += lightMapTexel.rgb * lightMapIntensity * RECIPROCAL_PI;', 'vec3 lmV = lmG * lmK * ( exp2( lightMapTexel.rgb * lmL ) - 1.0 ); vec3 lmS = lmV / ( 1.0 + lmV / lmC ); float lmY = dot( lmS, vec3( 0.3, 0.5, 0.2 ) ); lmS *= mix( vec3( 1.0 ), vec3( 1.0, 0.76, 0.5 ), smoothstep( 0.35, 1.0, lmY ) ); reflectedLight.indirectDiffuse += lmS;');
}
// fine weaves are sub-pixel at 1 m on a 1280 px view: show them this much larger than the Cycles tiling (file name part -> factor)
const ENLARGE = [['terlenka', 2.2], ['hessian', 1.6]];
const GLOW_TRIM = { f_crystal: 0.2, f_glow: 0.35 };   // polish pass 2/3: chandeliers washed the ceiling with bloom; pass 3: the crystal tiers must read, not glow
let nmShadeAmt = 0.0;   // how much normal-map relief shades the baked diffuse light (?nmshade=)
let emCap = 1.3;   // soft shoulder for the emissive ceiling/cove batch: V / (1 + V/cap), so coves glow without a 20x blow-out (?emcap=)
function useLightmap(mat, tex, e, gain, basic, cut = false) {
  const prevCompile = mat.onBeforeCompile, prevKey = mat.customProgramCacheKey;
  mat.lightMap = tex; mat.lightMapIntensity = 0;
  const uG = (mat.userData.lmG = { value: gain }); mat.userData.lmG0 = gain;      // shared uniform: plan view trims the pale floors at run time (setPlan)
  mat.onBeforeCompile = (s, r) => { if (prevCompile) prevCompile.call(mat, s, r); s.uniforms.lmK = { value: e.k }; s.uniforms.lmL = { value: e.L }; s.uniforms.lmG = uG; s.uniforms.lmC = { value: emCap }; s.uniforms.lmN = { value: nmShadeAmt }; (basic ? patchBasic(s) : patchStandard(s, cut)); };
  mat.customProgramCacheKey = () => `${prevKey ? prevKey.call(mat) : ''}|lm${basic ? 'b' : 's'}${cut ? 'c' + cut : ''}2`;
  mat.needsUpdate = true;
}

export async function create(ctx) {
  const { renderer, layout } = ctx;
  if (ctx.params.get('intdir')) BASE = ctx.params.get('intdir').replace(/\/?$/, '/');   // staging / test folder
  const off = (why, e) => { console.warn(`[interior] off: ${why}`, e || ''); return { enabled: false, why, ready: { ground: false, first: false, roof: false }, ensure: async () => false }; };
  if (!ctx.house || !ctx.house.floors || !ctx.rooms) return off('house/rooms not loaded');
  const loader = new GLTFLoader(), texLoader = new THREE.TextureLoader(), aniso = renderer.capabilities.getMaxAnisotropy();
  const tex = (file, srgb = false) => new Promise((res, rej) => texLoader.load(BASE + file, (t) => {
    t.flipY = false; t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.anisotropy = aniso; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; res(t);
  }, undefined, () => rej(new Error('texture ' + file))));
  const usePbr = ctx.params.get('pbr') !== '0';
  const pbrTex = new Map();     // exported PBR texture file -> THREE.Texture (shared between materials; tiling, mipmapped)
  const pbr = (file, srgb, channel) => {
    if (!file) return null;
    const key = file + '|' + channel;
    if (!pbrTex.has(key)) pbrTex.set(key, tex(file, srgb).then((t) => { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.channel = channel;
      const en = ENLARGE.find(([k]) => file.includes(k)); if (en) t.repeat.set(1 / en[1], 1 / en[1]);    // textures shared by every material that uses the file
      return t; }, () => null));
    return pbrTex.get(key);
  };
  let mf;
  try { mf = await (await fetch(BASE + 'manifest.json')).json(); } catch (e) { return off('manifest failed to load', e); }
  if (!mf.storeys || !mf.furniture || (mf.version || 0) < 3) return off('manifest is not the per-storey version');

  const gain = Number(ctx.params.get('lmgain') || mf.gain || 0.8), emGain = Number(ctx.params.get('emgain') || mf.emgain || 0.9), envGain = Number(ctx.params.get('envgain') || mf.envgain || 1);
  const plGain = Number(ctx.params.get('plgain') || 0.8);      // the warm interior plaster read too bright / cream next to the photos
  const OUTDOOR = ['shell_terrace', 'shell_deck'], outGain = Number(ctx.params.get('outgain') || 1.8);   // roof paving + deck: the dusk-sky bake read darker than the old site and the Cycles render
  nmShadeAmt = Number(ctx.params.get('nmshade') || 0.5);
  emCap = Number(ctx.params.get('emcap') || mf.emcap || 1.3);   // brightness trims (?lmgain= ?emgain= ?emcap= ?envgain=)
  const stats = { shellMeshes: 0, triangles: { ground: 0, first: 0, roof: 0 }, pbrMaterials: 0, hiddenBoxMeshes: 0, bytes: 0 };
  const ready = { ground: false, first: false, roof: false }, t0 = performance.now(), timing = {}, loads = {}, rooms = {};
  const tri = (g) => (g.index ? g.index.count : g.attributes.position.count) / 3;
  // plan view (roof lifted, brighter exposure): the pale stone floors of the halls blew out to a white shape next to the wood rooms; trim them there only
  const planMats = [], PLAN_FLOOR = Number(ctx.params.get('planfloor') || 0.42);
  let planOn = false;
  const planExt = [];     // the halls and landings are not baked: there the old floor (under the baked one) shows, lit by the sky fill: dim it too
  function setPlan(on) {
    if (on === planOn) return; planOn = on;
    planMats.forEach((m) => { m.userData.lmG.value = m.userData.lmG0 * (on ? PLAN_FLOOR : 1); });
    planExt.forEach((m) => { m.color.copy(m.userData.col0).multiplyScalar(on ? PLAN_FLOOR : 1); m.emissiveIntensity = m.userData.em0 * (on ? PLAN_FLOOR : 1); });
  }
  const api = { enabled: true, stats, manifest: mf, ready, timing, rooms, envTex: null, gain, ensure, setPlan, get furn() { return Object.values(rooms).map((r) => r.group); } };

  // reflections: one 360 degree render of the great room from its centre at eye height, prefiltered for rough / satin reflections (shared by every storey)
  let envTex = null;
  if (usePbr && mf.env) {
    try {
      const hdr = await new RGBELoader().loadAsync(BASE + mf.env.file);
      const pm = new THREE.PMREMGenerator(renderer); envTex = pm.fromEquirectangular(hdr).texture; hdr.dispose(); pm.dispose(); api.envTex = envTex;
    } catch (e) { console.warn('[interior] env image failed, generic reflections kept', e); }
  }
  if (envTex) ctx.house.group.traverse((o) => { if (o.isMesh && /-(glass)$/.test(o.name) && !o.material.envMap) { o.material.envMap = envTex; o.material.needsUpdate = true; } });   // faint room reflection in the panes
  // the real surface of a Blender material: colour / normal / roughness / metalness maps + factors from manifest.materials
  async function applyPbr(mat, sp, channel) {
    const [map, nor, rough, metal] = await Promise.all([pbr(sp.color, true, channel), pbr(sp.normal, false, channel), pbr(sp.rough_map, false, channel), pbr(sp.metal_map, false, channel)]);
    mat.map = map; mat.normalMap = nor; mat.roughnessMap = rough; mat.metalnessMap = metal; mat.bumpMap = null;
    if (nor) { const b = (sp.color && sp.color.includes('terlenka')) ? 5 : 1; mat.normalScale.set(sp.nscale * b, sp.nscale * b); }   // the sofa twill is almost flat: push its relief
    mat.color.setRGB(sp.tint[0], sp.tint[1], sp.tint[2], THREE.LinearSRGBColorSpace);
    mat.roughness = sp.rough; mat.metalness = sp.metal;
    if (sp.alpha) { mat.alphaTest = 0.5; mat.side = THREE.DoubleSide; }
    if (sp.double) mat.side = THREE.DoubleSide;      // blinds, duvets, throws, pillows: single sheets that must show from both sides
    mat.needsUpdate = true; stats.pbrMaterials++;
  }
  // polish pass 2: per-material finishing the bake cannot give
  function finish(m, name) {
    if (name === 'f_blind') { m.transparent = true; m.opacity = 0.86; m.depthWrite = false; m.emissive = new THREE.Color(0.3, 0.23, 0.16); }                 // sheer linen, the view glows through
    if (name === 'f_mirror_dim') {                                                                          // soft lit mirror: a blurred warm room, not a dark window
      m.metalness = 1; m.roughness = 0.32; m.color.setRGB(0.8, 0.76, 0.7); m.envMapIntensity = 0.9;
      m.emissive = new THREE.Color(0.16, 0.13, 0.1); m.emissiveIntensity = 1;
      const pc = m.onBeforeCompile; m.onBeforeCompile = (sh, r) => { pc(sh, r); sh.fragmentShader = sh.fragmentShader.replace('totalEmissiveRadiance *= 1.0 - texture2D( lightMap, vLightMapUv ).a;', ''); };
      const pk = m.customProgramCacheKey; m.customProgramCacheKey = () => pk() + '|mirror';
    }
  }
  const settled = async (list) => (await Promise.allSettled(list)).map((r) => (r.status === 'fulfilled' ? r.value : null));

  // nothing hangs on glass (the baked meshes still have it): the gallery's pictures on the glass partition and the great room's TV are
  // hidden; the great room's artwork (canvas + frame, x 2.7..4.5) moves onto the solid wall west of x = 3, as in rooms.js
  function rehang(room, top) {
    if (room !== 'gallery' && room !== 'great') return;
    top.updateMatrixWorld(true);
    top.traverse((m) => {
      if (!m.isMesh) return;
      const name = m.material.name;
      m.geometry.computeBoundingBox(); const bb = m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld);
      if (room === 'gallery') { if (bb.min.z > -1.15 && bb.max.z < -1.05) m.visible = false; return; }
      if (name.startsWith('f_tv_')) { m.visible = false; return; }
      if (name === 'f_canvas') { m.visible = false; return; }        // baked inside the wall, so its lightmap is black (read as a second TV): greatDress() hangs a new one
      if (name !== 'f_black') return;
      const p = m.geometry.attributes.position, inv = m.matrixWorld.clone().invert(), v = new THREE.Vector3();
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld);
        if (v.x < 2.6 || v.x > 4.6 || v.y < 1.75 || v.y > 2.95 || v.z > -0.9) continue;
        v.x -= 1.85; v.y -= 0.45; v.z += 0.045; v.applyMatrix4(inv); p.setXYZ(i, v.x, v.y, v.z);
      }
      p.needsUpdate = true; m.geometry.computeBoundingBox(); m.geometry.computeBoundingSphere();
    });
  }

  // ------------------------------------------------------------------ one storey: shell + every room's furniture, swapped in together (old look until all of it is there)
  async function loadStorey(st) {
    const T0 = performance.now(), fl = ctx.house.floors[st], S = mf.storeys[st];
    if (!fl || !S) return false;
    const shellEntries = Object.entries(mf.shell || {}).filter(([, e]) => e.storey === st);
    const roomIds = S.rooms.filter((r) => mf.furniture[r]);
    // fetch everything first (parallel); a failed room / mesh is dropped, not fatal
    const [shellGltf, ...rest] = await settled([loader.loadAsync(BASE + S.shell), ...roomIds.map((r) => loader.loadAsync(BASE + mf.furniture[r].file))]);
    const furnGltf = rest;
    const shellTex = await settled(shellEntries.map(([, e]) => tex(e.lightmap)));
    const furnLm = await settled(roomIds.map((r) => tex(mf.furniture[r].lightmap)));
    const swapped = [], newGroups = [], hidden = [];
    try {
      // ---- shell: same-named mesh, new geometry (adds uv1 lightmap + uv2 tiling coords), the house's own material (+ clones for the extra slots) gets the lightmap + the real textures
      const jobs = [];
      if (shellGltf) shellEntries.forEach(([name, e], i) => {
        const site = fl.getObjectByName('house-' + name.replace('_', '-')), src = shellGltf.scene.getObjectByName(name);
        if (!site || !src || !shellTex[i]) return console.warn('[interior] shell mesh skipped', name);
        const prims = []; src.isMesh ? prims.push(src) : src.traverse((o) => o.isMesh && prims.push(o));
        const slotOf = (p) => { const k = (e.materials || []).indexOf(p.material.name); return k < 0 ? 0 : k; };
        prims.sort((a, b) => slotOf(a) - slotOf(b));
        if (!prims.length || !prims.every((p) => p.geometry.attributes.uv1)) return console.warn('[interior] shell mesh has no lightmap UVs, skipped', name);
        const g = prims.length === 1 ? prims[0].geometry : mergeGeometries(prims.map((p) => p.geometry), true);
        if (!g) return console.warn('[interior] shell mesh merge failed, skipped', name);
        g.computeBoundingBox(); site.geometry.computeBoundingBox();
        if (g.boundingBox.min.distanceTo(site.geometry.boundingBox.min) > 0.05 || g.boundingBox.max.distanceTo(site.geometry.boundingBox.max) > 0.05) return console.warn('[interior] shell mesh bbox differs, skipped', name);
        const base = site.material, basic = base.isMeshBasicMaterial, slots = prims.map(slotOf);
        if (!basic) {   // the old mesh + an untouched copy of its material stays under the new one: unbaked (alpha 0) texels are discarded from the new mesh, so facades / terraces keep exactly the old look
          const pm = base.clone(); pm.onBeforeCompile = base.onBeforeCompile; pm.customProgramCacheKey = base.customProgramCacheKey;
          pm.polygonOffset = true; pm.polygonOffsetFactor = 1; pm.polygonOffsetUnits = 1;   // the old copy loses the depth test against the coplanar new mesh (pulling the new one forward instead hid 1 cm inlays and rugs)
          const ext = new THREE.Mesh(site.geometry, pm); ext.name = 'interior-ext-' + name; ext.position.copy(site.position); ext.quaternion.copy(site.quaternion); ext.scale.copy(site.scale);
          site.parent.add(ext); newGroups.push(ext);
          if (e.kind === 'floor' && st !== 'roof') { pm.userData.col0 = pm.color.clone(); pm.userData.em0 = pm.emissiveIntensity; planExt.push(pm); if (planOn) { planOn = false; setPlan(true); } }
        }
        const mats = slots.map((k, j) => {            // slot 0 = the house's own material; the other slots get a clone (compile hooks kept)
          if (k === 0 && slots.indexOf(0) === j) return base;
          const c = base.clone(); c.onBeforeCompile = base.onBeforeCompile; c.customProgramCacheKey = base.customProgramCacheKey; return c;
        });
        swapped.push({ site, old: site.geometry, oldMat: base, vcol: base.vertexColors });
        site.geometry = g; site.material = mats.length === 1 ? mats[0] : mats; stats.shellMeshes++; stats.triangles[st] += tri(g) - tri(swapped[swapped.length - 1].old);
        shellTex[i].channel = 1;
        if (basic) base.vertexColors = false;     // the baked emit batch carries its own colour
        mats.forEach((mat, j) => {
          const mname = (e.materials || [])[slots[j]], sp = usePbr && mname && mf.materials && mf.materials[mname];
          if (sp && g.attributes.uv2 && !basic) jobs.push(applyPbr(mat, sp, 2).then(() => { if (envTex && (e.kind === 'wood' || e.kind === 'floor')) { mat.envMap = envTex; mat.envMapIntensity = envGain; } }));
          else if (name === 'ground_wood') mat.color.setRGB(0.74, 0.62, 0.55);   // fallback: the Cycles boards are a deeper brown than the site's planks
          useLightmap(mat, shellTex[i], e, basic ? emGain : gain * (mname === 'shell_plaster_in' ? plGain : OUTDOOR.includes(mname) ? outGain : 1), basic, basic ? 0 : st === 'roof' ? 2 : 1);
          if (e.kind === 'floor' && !basic && st !== 'roof') { planMats.push(mat); if (planOn) mat.userData.lmG.value = mat.userData.lmG0 * PLAN_FLOOR; }
        });
      });
      await Promise.all(jobs);
      // ---- ribbon windows ('lit' warm panes, the night glow seen from outside): drop their inward faces so a room shows the view, not a cream panel (outside look unchanged)
      const lit = st !== 'roof' && fl.getObjectByName(`house-${st}-lit`), vcM = fl.getObjectByName(`house-${st}-vc`);
      if (lit && vcM) {
        const g = lit.geometry, p = g.attributes.position, C = vcM.geometry.boundingBox.getCenter(new THREE.Vector3()), a = new THREE.Vector3(), b = new THREE.Vector3(), d = new THREE.Vector3(), keep = [];
        const n = g.index ? g.index.count : p.count, ix = (i) => (g.index ? g.index.getX(i) : i);
        for (let i = 0; i < n; i += 3) {
          a.fromBufferAttribute(p, ix(i)); b.fromBufferAttribute(p, ix(i + 1)).sub(a); d.fromBufferAttribute(p, ix(i + 2)).sub(a);
          const nr = b.clone().cross(d), cx = a.x + (b.x + d.x) / 3 - C.x, cz = a.z + (b.z + d.z) / 3 - C.z;
          if (nr.x * cx + nr.z * cz >= 0) keep.push(ix(i), ix(i + 1), ix(i + 2));
        }
        const ng = g.clone(); ng.setIndex(keep); swapped.push({ site: lit, old: g, oldMat: lit.material, vcol: lit.material.vertexColors }); lit.geometry = ng;
      }
      // ---- furniture per room: hide the room's boxes, add the Blender pieces under the storey group (world transforms in site coordinates)
      const fjobs = [];
      roomIds.forEach((room, i) => {
        const gl = furnGltf[i], lm = furnLm[i], fe = mf.furniture[room];
        if (!gl || !lm) return console.warn('[interior] furniture skipped:', room);
        lm.channel = 1;
        const furn = new THREE.Group(); furn.name = 'interior-' + room; furn.position.y = -layout.FLOOR_Y[st];
        const matCache = new Map();
        for (const top of [...gl.scene.children]) {
          top.traverse((m) => {
            if (!m.isMesh) return;
            const src = m.material, gs = mf.glowmats && mf.glowmats[src.name];
            if (m.name.includes('_glow_') && gs) {         // shades, crystals, globes, strips: emissive only (bloom would blow the Blender strengths out)
              if (!matCache.has(src.name)) matCache.set(src.name, new THREE.MeshStandardMaterial({ name: src.name, color: new THREE.Color().setRGB(...gs.color, THREE.LinearSRGBColorSpace), roughness: 0.6, emissive: new THREE.Color().setRGB(...gs.emissive, THREE.LinearSRGBColorSpace), emissiveIntensity: gs.intensity * (GLOW_TRIM[src.name] || 1) }));
              m.material = matCache.get(src.name); stats.triangles[st] += tri(m.geometry); return;
            }
            const sp = usePbr && mf.materials && mf.materials[src.name];
            if (!matCache.has(src.name)) {
              const nm = new THREE.MeshStandardMaterial({ name: src.name, color: src.color, roughness: src.roughness, metalness: src.metalness });
              if (envTex) { nm.envMap = envTex; nm.envMapIntensity = envGain * 0.8; }
              if (sp && m.geometry.attributes.uv) fjobs.push(applyPbr(nm, sp, 0));
              else if (mf.materials && mf.materials[src.name] && mf.materials[src.name].double) nm.side = THREE.DoubleSide;
              useLightmap(nm, lm, fe, gain, false);
              finish(nm, src.name);
              matCache.set(src.name, nm);
            }
            m.material = matCache.get(src.name);
            stats.triangles[st] += tri(m.geometry);
          });
          rehang(room, top);
          furn.add(top);
        }
        fl.add(furn); newGroups.push(furn);
        const boxes = fl.children.filter((o) => o.name === `rooms-${st}-${room}`);
        boxes.forEach((b) => { if (b.visible) { b.visible = false; hidden.push(b); } stats.hiddenBoxMeshes += b.children.length; });
        rooms[room] = { group: furn, boxes };
      });
      await Promise.all(fjobs);
      ctx.rooms.lights.filter((l) => l.parent === fl).forEach((l) => { l.intensity = 0; l.userData.base = 0; });      // the storey's fill lights: the bake replaces them
      fl.traverse((o) => { if (o.userData.pane && !ctx.params.has('panes')) o.visible = false; });   // window pictures (house.js): the real room now shows through the glass (?panes keeps them, for comparison)
      ready[st] = true; timing[st] = Math.round(performance.now() - T0); timing[st + 'At'] = Math.round(performance.now() - t0);
      return true;
    } catch (e) {
      swapped.forEach((s) => { s.site.geometry = s.old; s.site.material = s.oldMat; s.oldMat.vertexColors = s.vcol; });
      newGroups.forEach((g) => g.parent && g.parent.remove(g)); hidden.forEach((b) => { b.visible = true; });
      console.warn(`[interior] ${st}: swap failed, old look kept`, e); return false;
    }
  }
  function ensure(st) { return loads[st] || (loads[st] = loadStorey(st).then((ok) => { if (ok) dress(st); return ok; }).catch((e) => { console.warn(`[interior] ${st} failed`, e); return false; })); }

  // ------------------------------------------------------------------ polish pass 3: dressing the bake has not got (not baked: self-lit, no direct light)
  const selfLit = (m, key) => { m.onBeforeCompile = (sh) => { sh.fragmentShader = sh.fragmentShader.replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n reflectedLight.directDiffuse *= 0.0; reflectedLight.directSpecular *= 0.0;'); }; m.customProgramCacheKey = () => key; return m; };
  const glowMat = (col, k) => new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uC: { value: col } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `uniform vec3 uC; varying vec2 vUv; void main(){ vec2 q = vUv * 2.0 - 1.0; float a = exp(-dot(q, q) * ${k.toFixed(1)}) * (1.0 - smoothstep(0.85, 1.0, max(abs(q.x), abs(q.y)))); gl_FragColor = vec4(uC * a, 1.0); }` });
  function abstractCanvas() {         // a crisp, hard-edged abstract in the house palette (cream, walnut, navy, ochre, charcoal), drawn large so it stays sharp
    const W = 2048, H = 1300, cv = document.createElement('canvas'); cv.width = W; cv.height = H; const g = cv.getContext('2d');
    g.fillStyle = '#ddd3c3'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#1d2638'; g.fillRect(0, 0, 820, H);                                   // navy field, left
    g.fillStyle = '#6b4128'; g.fillRect(820, 760, 760, 540);                             // walnut block, low centre
    g.fillStyle = '#c98f3e'; g.beginPath(); g.arc(820, 520, 330, -Math.PI / 2, Math.PI / 2); g.closePath(); g.fill();   // ochre half disc on the seam
    g.fillStyle = '#ddd3c3'; g.beginPath(); g.arc(820, 520, 330, Math.PI / 2, Math.PI * 1.5); g.closePath(); g.fill();  // its cream mirror on the navy
    g.fillStyle = '#2a2724'; g.fillRect(1580, 0, 26, H); g.fillRect(1606, 300, 442, 18);  // charcoal rules
    g.fillStyle = '#b9ab95'; g.fillRect(1606, 318, 442, 982);                            // a warm grey panel, right
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 16; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; return t;
  }
  function galleryDress() {          // the car gallery: the cars (cars.js) are the subject; one large framed abstract at eye level on the east wall, a soft wash behind it
    const fl = ctx.house.floors.ground, FY = layout.FLOOR_Y.ground, grp = new THREE.Group(); grp.name = 'interior-gallery-dress'; grp.position.y = -FY; fl.add(grp);
    const wash = glowMat(new THREE.Color(0.16, 0.12, 0.075), 2.2);
    const tex = abstractCanvas(), AW = 2.4, AH = AW * 1300 / 2048, CY = FY + 1.75;
    const cm = selfLit(new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: new THREE.Color(0.34, 0.32, 0.3), roughness: 0.85 }), 'gal-canvas');
    const frame = new THREE.MeshStandardMaterial({ color: 0x0b0a09, roughness: 0.5 });
    const fr = new THREE.Mesh(new THREE.BoxGeometry(0.05, AH + 0.05, AW + 0.05), frame); fr.position.set(10.82, CY, -4.7); grp.add(fr);   // thin dark frame, 25 mm reveal
    const art = new THREE.Mesh(new THREE.PlaneGeometry(AW, AH), cm); art.rotation.y = -Math.PI / 2; art.position.set(10.792, CY, -4.7); grp.add(art);   // the face looks into the room (-x)
    const w = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 2.4), wash); w.rotation.y = -Math.PI / 2; w.position.set(10.835, CY + 0.2, -4.7); grp.add(w);
  }
  function greatDress() {            // the great room's artwork in its new frame on the solid wall: the gallery's abstract, self-lit (no bake there)
    const fl = ctx.house.floors.ground, tex = abstractCanvas();
    const art = new THREE.Mesh(new THREE.PlaneGeometry(1.8, 1.0), selfLit(new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: new THREE.Color(0.34, 0.32, 0.3), roughness: 0.85 }), 'gal-canvas'));
    art.name = 'interior-great-art'; art.position.set(1.75, 1.75, -0.892); fl.add(art);
  }
  function spaMirror() {             // the vanity mirror: a real planar reflection of the spa, rendered only while the camera is in the spa
    const fl = ctx.house.floors.first, FY = layout.FLOOR_Y.first, S = layout.roomById('spa').rect;
    const w = 2.92, h = 0.98, res = ctx.lowPower ? 384 : 768;
    const R = new Reflector(new THREE.PlaneGeometry(w, h), { textureWidth: res, textureHeight: Math.round(res * h / w), color: 0xb9b4ac, clipBias: 0.003, multisample: 0 });
    R.name = 'interior-spa-mirror'; R.position.set(6.5, 5.44 - FY, -8.912); fl.add(R);
    // the reflection pass draws the upper storey and the sky only (city, streets, terrain, the site and the other storeys cost ~25 ms a frame here)
    const far = [...['city', 'streets', 'terrain'].map((k) => ctx[k] && ctx[k].group), ctx.house.floors.ground, ctx.house.floors.roof, ctx.house.group.getObjectByName('house-site')].filter(Boolean), was = [];
    const prev = ctx.scene.onBeforeRender, prevA = ctx.scene.onAfterRender, p = new THREE.Vector3();
    ctx.scene.onBeforeRender = function (r, sc, cam, rt) {
      prev.call(this, r, sc, cam, rt);
      if (cam !== ctx.camera) { if (R.visible === false && !was.length) far.forEach((g) => { was.push(g.visible); g.visible = false; }); return; }   // inside the mirror's own render
      p.copy(cam.position);
      R.visible = fl.visible && fl.position.y < FY + 0.5 && p.x > S.x0 && p.x < S.x1 && p.z > S.z0 && p.z < S.z1 && p.y > FY && p.y < FY + 3.4;
    };
    ctx.scene.onAfterRender = function (r, sc, cam) { prevA.call(this, r, sc, cam); if (cam !== ctx.camera && was.length) { far.forEach((g, i) => { g.visible = was[i]; }); was.length = 0; } };
  }
  function dress(st) {
    try { if (st === 'ground' && rooms.gallery) galleryDress(); } catch (e) { console.warn('[interior] gallery dressing skipped', e); }
    try { if (st === 'ground' && rooms.great) greatDress(); } catch (e) { console.warn('[interior] great room dressing skipped', e); }
    try { if (st === 'first' && rooms.spa) spaMirror(); } catch (e) { console.warn('[interior] spa mirror skipped', e); }
  }

  const ok = await ensure('ground');
  if (!ok) return off('ground storey failed to load');
  // the cars (gallery + arrival court): loaded after the ground storey, never blocking it (cars.js; ?cars=0 skips them)
  if (ctx.params.get('cars') !== '0') api.carsReady = import('./cars.js').then((m) => m.create(ctx, { envTex, lowPower: ctx.lowPower })).then((r) => { api.cars = r; return r; }).catch((e) => { console.warn('[interior] cars skipped', e); return null; });
  // polish pass 2: the stair's steel stringer read as a huge flat black slab beside the stair; clad it as a walnut feature wall
  // (vertical grain, satin, the room's reflections) up to the ceiling. Not baked: lit by the house's entrance light + the env.
  try {
    const [wm, wn, wr] = await Promise.all(['black_walnut_veneer_01_Diffuse_1k.jpg', 'black_walnut_veneer_01_nor_gl_1k.jpg', 'black_walnut_veneer_01_Rough_1k.jpg'].map((f, i) => tex('tex/' + f, i === 0)));
    [wm, wn, wr].forEach((t) => { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1.6, 1.1); t.rotation = Math.PI / 2; t.center.set(0.5, 0.5); });
    const g = new THREE.BoxGeometry(0.11, 3.185, 4.64); g.translate(0.43, 0.005 + 3.185 / 2, -6.5);
    const m = new THREE.MeshStandardMaterial({ map: wm, normalMap: wn, roughnessMap: wr, roughness: 0.8, color: new THREE.Color(0.3, 0.21, 0.15), envMap: envTex, envMapIntensity: 0.5, emissive: new THREE.Color(0.22, 0.15, 0.1), emissiveMap: wm });
    m.onBeforeCompile = (sh) => { sh.fragmentShader = sh.fragmentShader.replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n reflectedLight.directDiffuse *= 0.0; reflectedLight.directSpecular *= 0.0;'); };   // no hot spot from the light beside it: even, baked-looking light
    m.customProgramCacheKey = () => 'walnut-wall';
    const wall = new THREE.Mesh(g, m); wall.name = 'interior-entrance-walnut'; ctx.house.floors.ground.add(wall);
  } catch (e) { console.warn('[interior] walnut stair wall skipped', e); }
  return api;
}
