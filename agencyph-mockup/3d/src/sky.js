// The sky: the real sun over geo.SITE on 15 November 2026, 20 minutes after sunset.
// create(ctx) -> { group, sun: { azimuthDeg, altitudeDeg, sunsetLocal, dir }, update(time, dt), fogColor }
// Sun maths: low-precision solar ephemeris (Astronomical Almanac / NOAA style, ~0.01 deg), no library.

const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const UTC_OFFSET_H = -8; // PST: DST ended 1 Nov 2026

function sunAt(dateUTC, lat, lon) {
  const n = dateUTC.getTime() / 86400000 + 2440587.5 - 2451545.0; // days since J2000.0
  const L = (280.460 + 0.9856474 * n) % 360;
  const g = ((357.528 + 0.9856003 * n) % 360) * D2R;
  const lam = (L + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * D2R;
  const eps = (23.439 - 0.0000004 * n) * D2R;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam));
  const dec = Math.asin(Math.sin(eps) * Math.sin(lam));
  const gmst = (280.46061837 + 360.98564736629 * n) % 360;
  const H = ((gmst + lon) * D2R) - ra;
  const phi = lat * D2R;
  const alt = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
  const azS = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi)); // from south, westward
  return { alt: alt * R2D, az: ((azS * R2D + 180) % 360 + 360) % 360 };
}

// Sunset = upper limb on the horizon with standard refraction (apparent centre at -0.833 deg).
export function computeSun(lat, lon, y = 2026, m = 11, d = 15, afterMin = 20) {
  const localMid = Date.UTC(y, m - 1, d) - UTC_OFFSET_H * 3600000; // local midnight as UTC ms
  let t = localMid + 12 * 3600000, step = 60000;
  while (sunAt(new Date(t), lat, lon).alt > -0.833) t += step;        // minute scan from noon
  let a = t - step, b = t;                                             // bisect to the second
  for (let i = 0; i < 20; i++) { const c = (a + b) / 2; if (sunAt(new Date(c), lat, lon).alt > -0.833) a = c; else b = c; }
  const sunset = (a + b) / 2, when = sunset + afterMin * 60000;
  const s = sunAt(new Date(when), lat, lon);
  const fmt = (ms) => { const l = new Date(ms + UTC_OFFSET_H * 3600000); return `${String(l.getUTCHours()).padStart(2, '0')}:${String(l.getUTCMinutes()).padStart(2, '0')}:${String(l.getUTCSeconds()).padStart(2, '0')}`; };
  return { azimuthDeg: s.az, altitudeDeg: s.alt, sunsetLocal: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')} ${fmt(sunset)} PST`, viewLocal: `${fmt(when)} PST`, sunsetUTC: new Date(sunset).toISOString() };
}

const VERT = /* glsl */`
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 p = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * p;
  gl_Position.z = gl_Position.w; // pin to the far plane
}`;

const FRAG = /* glsl */`
uniform vec3 uSun;       // unit vector to the (below-horizon) sun
uniform vec3 uZenith, uUpper, uHorizon, uHorizonSun, uGlow, uViolet, uHaze, uGround;
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  float h = d.y;
  vec2 sh = normalize(uSun.xz), dh = normalize(d.xz + 1e-5);
  float c = dot(sh, dh);                         // 1 toward the sun azimuth, -1 opposite
  float toward = 0.5 + 0.5 * c;
  float hp = max(h, 0.0);

  // dusk (polish pass 3, matched to the room photos and the reel): deep navy at the zenith, a softer blue lower down,
  // the orange band only toward the sunset side, fading out round the sky; away from the sun a dim grey-blue, never a daytime blue
  vec3 col = mix(uHorizon, uUpper, smoothstep(0.02, 0.38, hp));
  col = mix(col, uZenith, smoothstep(0.25, 0.95, hp));
  col *= mix(0.62, 1.0, smoothstep(-0.6, 0.9, c));
  float az = pow(max(c, 0.0), 6.0);
  float wide = pow(max(c, 0.0), 2.0);
  float side = smoothstep(-0.25, 0.85, c);          // 0 away from the sun .. 1 toward it
  float band = exp(-hp * mix(34.0, 16.0, side));
  col = mix(col, mix(uHorizonSun, uGlow, az), band * side * side * (0.55 + 0.45 * wide));
  col += uGlow * az * exp(-hp * 7.0) * 0.3;
  col = mix(col, uViolet, band * (1.0 - side) * 0.35);    // away side: a faint cool haze at the horizon, no orange

  // thin haze band that the far city sinks into
  vec3 haze = mix(uHaze, uHorizonSun, 0.35 + az * 0.4);
  col = mix(col, haze, exp(-abs(h) * 60.0) * 0.55);

  // below the horizon: haze fading to the fog colour (matches scene.fog away from the sun)
  if (h < 0.0) col = mix(mix(col, uGround, 0.5), uGround, smoothstep(0.0, 0.015, -h));

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export async function create(ctx) {
  const { THREE, scene, geo } = ctx;
  const s = computeSun(geo.SITE.lat, geo.SITE.lon);
  const dirArr = geo.azAltToDir(s.azimuthDeg, s.altitudeDeg);
  const dir = new THREE.Vector3(...dirArr).normalize();
  const sun = { azimuthDeg: s.azimuthDeg, altitudeDeg: s.altitudeDeg, sunsetLocal: s.sunsetLocal, viewLocal: s.viewLocal, dir };
  console.info(`[sky] sunset ${s.sunsetLocal}; at ${s.viewLocal}: az ${s.azimuthDeg.toFixed(2)} deg, alt ${s.altitudeDeg.toFixed(2)} deg`);

  // palette (linear)
  const C = (hex) => new THREE.Color(hex);
  const fogColor = C(0x162440);
  const L = (r, g, b) => new THREE.Color(r, g, b);          // linear values (pre tone mapping)
  const U = {
    uSun: { value: dir.clone() },
    uZenith: { value: L(0.011, 0.015, 0.042) },
    uUpper: { value: L(0.05, 0.072, 0.15) },
    uHorizon: { value: L(0.13, 0.155, 0.24) },
    uHorizonSun: { value: L(0.62, 0.3, 0.13) },
    uGlow: { value: L(1.1, 0.48, 0.16) },
    uViolet: { value: L(0.09, 0.11, 0.17) },
    uHaze: { value: L(0.2, 0.17, 0.2) },
    uGround: { value: fogColor.clone() },
  };

  const group = new THREE.Group(); group.name = 'sky';
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(60000, 64, 32),
    new THREE.ShaderMaterial({ uniforms: U, vertexShader: VERT, fragmentShader: FRAG, side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false, toneMapped: true }),
  );
  dome.renderOrder = -1000; dome.frustumCulled = false;
  group.add(dome);

  // a few faint stars, high up and away from the glow
  const N = 700, pos = new Float32Array(N * 3), bri = new Float32Array(N);
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0, k = 0; k < N && i < 20000; i++) {
    const az = rnd() * Math.PI * 2, y = 0.22 + rnd() * 0.78;
    const r = Math.sqrt(1 - y * y), x = Math.cos(az) * r, z = Math.sin(az) * r;
    const away = 1 - Math.max(0, x * dir.x + z * dir.z) / Math.hypot(dir.x, dir.z);
    if (rnd() > away * (y - 0.2)) continue;
    pos.set([x * 55000, y * 55000, z * 55000], k * 3); bri[k] = 0.25 + rnd() * 0.75; k++;
  }
  const sg = new THREE.BufferGeometry();
  sg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  sg.setAttribute('bri', new THREE.BufferAttribute(bri, 1));
  const stars = new THREE.Points(sg, new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 } },
    vertexShader: `attribute float bri; varying float vB; uniform float uTime;
      void main(){ vB = bri * (0.8 + 0.2 * sin(uTime * 1.7 + position.x * 0.013)); vec4 p = modelViewMatrix * vec4(position,1.0);
      gl_Position = projectionMatrix * p; gl_Position.z = gl_Position.w * 0.99999; gl_PointSize = 1.2 + bri * 1.4; }`,
    fragmentShader: `varying float vB; void main(){ vec2 q = gl_PointCoord - 0.5; float a = smoothstep(0.5, 0.0, length(q));
      gl_FragColor = vec4(vec3(0.75,0.82,1.0) * vB * 0.8 * a, 1.0); }`,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: true, fog: false, toneMapped: false,
  }));
  stars.renderOrder = -999; stars.frustumCulled = false;
  group.add(stars);
  scene.add(group);

  // fog: exponential, the horizon colour away from the sun. ~4% at 1.5 km, ~16% at 3 km, ~80% at 9 km, opaque by ~18 km.
  scene.fog = new THREE.FogExp2(fogColor, 1.4e-4);
  scene.background = fogColor.clone();

  // base lighting: blue sky fill + the last warm rim from the sun's azimuth (held just above the horizon)
  const hemi = new THREE.HemisphereLight(0x8aa2d6, 0x202028, 2.2);
  hemi.name = 'sky-hemi'; scene.add(hemi);
  const rim = new THREE.DirectionalLight(0xff9a66, 0.35);
  rim.name = 'sky-rim';
  const rimDir = new THREE.Vector3(...geo.azAltToDir(s.azimuthDeg, Math.max(s.altitudeDeg, 3)));
  rim.position.copy(rimDir).multiplyScalar(1000); rim.target.position.set(0, 0, 0);
  scene.add(rim, rim.target);

  function update(time) {
    group.position.copy(ctx.camera.position);
    stars.material.uniforms.uTime.value = time;
  }
  update(0);
  return { group, sun, update, fogColor, lights: { hemi, rim } };
}
