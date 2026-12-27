// The hills: real USGS 3DEP elevation, baked by tools/bake_terrain.py.
// create(ctx) -> { group, heightAt(x, z) }.  y = 0 is the house pad.
import { PAD_RADIUS } from './layout.js';

const smooth = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

async function loadGrid(g) {
  const buf = await (await fetch(`data/${g.file}`)).arrayBuffer();
  return { ...g, d: new Float32Array(buf), x0: g.cx - g.size / 2, z0: g.cz - g.size / 2 };
}
function sample(g, x, z) {
  const n = g.n;
  const u = Math.min(n - 1.001, Math.max(0, ((x - g.x0) / g.size) * n - 0.5));
  const v = Math.min(n - 1.001, Math.max(0, ((z - g.z0) / g.size) * n - 0.5));
  const j = Math.floor(u), i = Math.floor(v), fu = u - j, fv = v - i, d = g.d;
  return (d[i * n + j] * (1 - fu) + d[i * n + j + 1] * fu) * (1 - fv) + (d[(i + 1) * n + j] * (1 - fu) + d[(i + 1) * n + j + 1] * fu) * fv;
}

export async function create(ctx) {
  const { THREE } = ctx;
  const meta = await (await fetch('data/terrain.json')).json();
  const near = await loadGrid(meta.grids.near), far = await loadGrid(meta.grids.far);
  const half = near.size / 2;

  function heightAt(x, z) {
    const edge = Math.max(Math.abs(x - near.cx), Math.abs(z - near.cz));
    let h = edge >= half ? sample(far, x, z)
      : sample(near, x, z) * (1 - smooth(half - 400, half - 20, edge)) + sample(far, x, z) * smooth(half - 400, half - 20, edge);
    const r = Math.hypot(x, z);                       // flat building pad, eased back into the ridge
    if (r < PAD_RADIUS + 30) h *= smooth(PAD_RADIUS, PAD_RADIUS + 30, r);
    return h;
  }

  const group = new THREE.Group(); group.name = 'terrain';
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  // polish pass 2: the near grid is 14 m a cell, so close to the house the slope read as flat blue facets. Break it up with
  // world-space value noise (scrub patches, bare earth, a little colour) that fades out with distance, and darken it toward a
  // night hillside; the far sheet is unchanged in practice (the detail fades out by ~1.5 km).
  mat.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vTw;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvTw = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
varying vec3 vTw;
float tHash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float tNoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(tHash(i), tHash(i + vec2(1, 0)), f.x), mix(tHash(i + vec2(0, 1)), tHash(i + vec2(1, 1)), f.x), f.y); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
  {
    vec2 q = vTw.xz;
    float n1 = tNoise(q / 2.5), n2 = tNoise(q / 9.0), n3 = tNoise(q / 40.0);
    float scrub = smoothstep(0.35, 0.75, n2 * 0.6 + n3 * 0.4);
    float d = length(vTw.xz);
    float k = 1.0 - smoothstep(300.0, 1500.0, d);
    vec3 earth = vec3(0.17, 0.145, 0.11), bush = vec3(0.07, 0.095, 0.055);
    vec3 detail = mix(earth, bush, scrub) * (0.75 + 0.5 * n1);
    vec3 lawn = vec3(0.045, 0.075, 0.035) * (0.8 + 0.4 * n1) * (0.85 + 0.3 * n2);      // the flat pad round the house: dark lawn
    detail = mix(lawn, detail, smoothstep(29.0, 32.0, d));
    diffuseColor.rgb = mix(diffuseColor.rgb, detail, k * 0.9);
  }`);
  };
  mat.customProgramCacheKey = () => 'terrain-detail-2';
  const col = new THREE.Color();
  function mesh(cx, cz, size, seg, sink) {
    const geo = new THREE.PlaneGeometry(size, size, seg, seg); geo.rotateX(-Math.PI / 2); geo.translate(cx, 0, cz);
    const p = geo.attributes.position, c = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), z = p.getZ(i); let y = heightAt(x, z);
      if (sink && Math.max(Math.abs(x), Math.abs(z)) < half - 60) y -= 60;   // far sheet ducks under the near sheet
      p.setY(i, y);
    }
    geo.computeVertexNormals();
    const nrm = geo.attributes.normal;
    for (let i = 0; i < p.count; i++) {                 // chaparral on slopes, paler dry ridges, dark canyon floors
      const slope = 1 - nrm.getY(i), y = p.getY(i);
      col.setRGB(0.15 + slope * 0.07, 0.17 + slope * 0.035, 0.15).multiplyScalar(1 + Math.min(0.5, Math.max(-0.35, y / 400)));
      c[i * 3] = col.r; c[i * 3 + 1] = col.g; c[i * 3 + 2] = col.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
    const m = new THREE.Mesh(geo, mat); m.receiveShadow = false; return m;
  }
  group.add(mesh(near.cx, near.cz, near.size, 420, false));
  group.add(mesh(far.cx, far.cz, far.size, ctx.lowPower ? 220 : 400, true));   // phones: a coarser far sheet (fogged mountains), the near grid stays (streets drape on it)
  ctx.scene.add(group);
  return { group, heightAt, meta };
}
