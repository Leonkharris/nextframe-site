// The far city: one point per real street light (LA Bureau of Street Lighting + OpenStreetMap roads),
// baked by tools/bake_city.py into data/city_lights.bin. One THREE.Points, one draw call.
// create(ctx) -> { group, count, update(time, dt), meta }

const POLE = [8, 9, 11, 13];            // lamp height above ground by class: LA, OSM residential, arterial, freeway
const DEPTH_PULL = 0.004;                // pull points 0.4 % of their distance toward the eye (same pixel, nearer depth):
                                         // keeps far lamps from z-fighting the coarse far terrain sheet

const VERT = /* glsl */`
attribute vec4 aCol;                     // rgb colour * intensity, a = twinkle seed
uniform float uTime, uScale, uMinPx, uMaxPx, uWorld, uFog;
varying vec3 vCol;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float dist = -mv.z;
  float px = uWorld * uScale / max(dist, 1.0);              // true projected glow size
  float size = clamp(px, uMinPx, uMaxPx);
  float energy = clamp(px / uMinPx, 0.0, 1.0);              // below the floor: keep the dot, dim it
  energy = 0.5 + 0.5 * pow(energy, 0.7);
  float tw = 1.0 + 0.16 * sin(uTime * (1.3 + fract(aCol.a * 7.31) * 2.4) + aCol.a * 6.2831);
  float fd = uFog * max(dist, 0.0);
  float haze = exp(-fd * fd * 0.5);                          // sinks into the horizon haze, slower than surfaces
  haze *= 1.0 - 0.55 * smoothstep(9000.0, 34000.0, dist);
  vCol = clamp(aCol.rgb * energy * tw * haze, 0.0, 2.0);     // never negative / NaN into the bloom pass
  mv.xyz *= 1.0 - ${DEPTH_PULL.toFixed(4)};
  gl_Position = projectionMatrix * mv;
  gl_PointSize = size;
}`;

const FRAG = /* glsl */`
varying vec3 vCol;
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float d2 = dot(c, c);
  if (d2 > 1.0) discard;
  float a = exp(-d2 * 4.0) * (1.0 - d2);                    // hot core, soft round falloff
  gl_FragColor = vec4(vCol * a, 1.0);
}`;

export async function create(ctx) {
  const { THREE } = ctx;
  const meta = await (await fetch('data/city_lights.json')).json();
  const buf = await (await fetch(`data/${meta.file}`)).arrayBuffer();
  const N = meta.count;
  const X = new Int16Array(buf, meta.layout.x[1], N), Z = new Int16Array(buf, meta.layout.z[1], N);
  const C = new Uint8Array(buf, meta.layout.cls[1], N), F = new Uint8Array(buf, meta.layout.flg[1], N);
  const heightAt = ctx.terrain && ctx.terrain.heightAt ? ctx.terrain.heightAt : () => -280;

  // palettes (linear rgb): sodium amber, warm LED, cool LED, signal red / green
  const SODIUM = [1.0, 0.50, 0.16], WARM = [1.0, 0.72, 0.42], COOL = [0.78, 0.86, 1.0];
  const RED = [1.0, 0.08, 0.05], GREEN = [0.1, 1.0, 0.45];
  const pos = new Float32Array(N * 3), col = new Float32Array(N * 4);
  let s = 1234567;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < N; i++) {
    const x = X[i], z = Z[i], cls = C[i], flg = F[i];
    const d = Math.hypot(x, z);
    pos[i * 3] = x; pos[i * 3 + 2] = z;
    pos[i * 3 + 1] = heightAt(x, z) + POLE[cls] + d * 0.0006;   // a hair of lift far out, where the terrain mesh is coarse
    const r = rnd(), boulevard = flg & 2;
    let c, k;
    // intensities kept ~1.0-1.6: the shell runs a bloom pass
    if (cls === 3) { c = r < 0.7 ? SODIUM : WARM; k = 1.55; }
    else if (boulevard) {
      if (r < 0.012) { c = RED; k = 1.6; } else if (r < 0.02) { c = GREEN; k = 1.5; }
      else { c = r < 0.6 ? WARM : r < 0.85 ? SODIUM : COOL; k = 1.45; }
    } else if (cls === 0) {
      c = (flg & 1) ? (r < 0.62 ? WARM : r < 0.82 ? SODIUM : COOL) : SODIUM; k = 0.95 + rnd() * 0.2;
    } else { c = r < 0.55 ? SODIUM : r < 0.88 ? WARM : COOL; k = 0.95 + rnd() * 0.2; }
    col[i * 4] = c[0] * k; col[i * 4 + 1] = c[1] * k; col[i * 4 + 2] = c[2] * k; col[i * 4 + 3] = rnd();
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geom.setAttribute('aCol', new THREE.BufferAttribute(col, 4));
  geom.computeBoundingSphere();
  const uniforms = {
    uTime: { value: 0 }, uScale: { value: 1000 }, uMinPx: { value: 1.3 }, uMaxPx: { value: 9 },
    uWorld: { value: 5.0 }, uFog: { value: 0 },
  };
  const mat = new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG, uniforms,
    transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending, fog: false,
  });
  const points = new THREE.Points(geom, mat);
  points.name = 'city-lights'; points.frustumCulled = false; points.renderOrder = 2;
  const group = new THREE.Group(); group.name = 'city'; group.add(points);
  ctx.scene.add(group);

  const size = new THREE.Vector2();
  function update(time) {
    uniforms.uTime.value = time;
    const cam = ctx.camera, pr = ctx.renderer.getPixelRatio();
    ctx.renderer.getDrawingBufferSize(size);
    uniforms.uScale.value = size.y / (2 * Math.tan((cam.fov * Math.PI) / 360));
    uniforms.uMinPx.value = 1.3 * pr; uniforms.uMaxPx.value = 11 * pr;
    const fog = ctx.scene.fog;
    uniforms.uFog.value = fog && fog.isFogExp2 ? fog.density : 0;
  }
  update(0);
  return { group, count: N, update, meta };
}
