// Streets: the near neighbourhood from OpenStreetMap (baked by tools/bake_streets.py into data/streets.json,
// (c) OpenStreetMap contributors, ODbL). Road ribbons draped on the terrain, dark neighbouring buildings with a
// few warm windows, moving head/tail lights on the main roads, and a driveway from the motor court.
// create(ctx) -> { group, update(time, dt), stats }.  Three draw calls: roads, buildings, traffic.

const LIFT = 0.3;            // ribbon lift above the rendered terrain
const STEP = 8;              // ribbon / path sample spacing (m)
const EDGE = 0.7;            // width of the lighter road edge band (m)

export async function create(ctx) {
  const { THREE, terrain, layout } = ctx;
  const T = {}; let tm = performance.now(); const mark = (k) => { const n = performance.now(); T[k] = Math.round(n - tm); tm = n; };
  // header JSON (source, licence, layout) + one int16-decimetre binary; rebuilt into plain road/building records
  const data = await (await fetch('data/streets.json')).json();
  const buf = await (await fetch(`data/${data.bin}`)).arrayBuffer(); mark('load');
  {
    const L = data.layout, ctor = { int16: Int16Array, uint16: Uint16Array, uint8: Uint8Array };
    const A = (k) => new ctor[L[k].type](buf, L[k].offset, L[k].length);
    const rXZ = A('roadXZ'), rN = A('roadCount'), rMeta = A('roadMeta'), rName = A('roadName');
    const bXZ = A('buildingXZ'), bN = A('buildingCount'), bH = A('buildingHeight');
    data.roads = []; let o = 0;
    for (let i = 0; i < rN.length; i++) {
      const n = rN[i] * 2, p = new Array(n); for (let k = 0; k < n; k++) p[k] = rXZ[o + k] / 10; o += n;
      const f = rMeta[i * 3 + 1], r = { c: rMeta[i * 3], w: rMeta[i * 3 + 2] / 4, p };
      if (f & 1) r.o = 1; if (f & 2) r.o = -1; if (f & 4) r.b = 1; if (f & 8) r.s = 1; if (rName[i]) r.n = data.names[rName[i]];
      data.roads.push(r);
    }
    data.buildings = []; o = 0;
    for (let i = 0; i < bN.length; i++) {
      const n = bN[i] * 2, p = new Array(n); for (let k = 0; k < n; k++) p[k] = bXZ[o + k] / 10; o += n;
      data.buildings.push({ h: bH[i] / 2, p });
    }
  }
  data.urls = data.urls || {}; mark('parse');
  const group = new THREE.Group(); group.name = 'streets';

  // ---------- ground height exactly as the terrain mesh renders it ----------
  // terrain.js draws the near grid as a PlaneGeometry(size, size, 420, 420) whose vertices sit on heightAt;
  // between vertices the GPU interpolates linearly on triangles split along the (ix, iy+1)-(ix+1, iy) diagonal.
  // Draping on that surface (instead of the bilinear heightAt) keeps ribbons from floating or sinking on slopes.
  const H0 = terrain ? terrain.heightAt : () => 0;
  const near = terrain && terrain.meta && terrain.meta.grids && terrain.meta.grids.near;
  let groundY = H0;
  if (near) {
    const SEG = 420, size = near.size, cell = size / SEG, x0 = near.cx - size / 2, z0 = near.cz - size / 2, N = SEG + 1;
    const vh = new Float32Array(N * N);
    for (let iy = 0; iy < N; iy++) for (let ix = 0; ix < N; ix++) vh[iy * N + ix] = H0(x0 + ix * cell, z0 + iy * cell);
    groundY = (x, z) => {
      const gx = (x - x0) / cell, gz = (z - z0) / cell;
      if (gx < 0 || gz < 0 || gx >= SEG || gz >= SEG) return H0(x, z);
      const ix = Math.floor(gx), iy = Math.floor(gz), u = gx - ix, v = gz - iy;
      const a = vh[iy * N + ix], d = vh[iy * N + ix + 1], b = vh[(iy + 1) * N + ix], c = vh[(iy + 1) * N + ix + 1];
      return u + v <= 1 ? a + (d - a) * u + (b - a) * v : c + (b - c) * (1 - u) + (d - c) * (1 - v);
    };
  }

  // resample a flat [x,z,x,z..] polyline every <= STEP m; returns {x:[], z:[], y:[]}
  function resample(p, bridge) {
    const xs = [], zs = [];
    for (let i = 0; i < p.length - 2; i += 2) {
      const ax = p[i], az = p[i + 1], bx = p[i + 2], bz = p[i + 3];
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / STEP));
      for (let k = 0; k < n; k++) { xs.push(ax + (bx - ax) * k / n); zs.push(az + (bz - az) * k / n); }
    }
    xs.push(p[p.length - 2]); zs.push(p[p.length - 1]);
    let ys = xs.map((x, i) => groundY(x, zs[i]));
    if (bridge && ys.length > 2) { const y0 = ys[0], y1 = ys[ys.length - 1], L = ys.length - 1; ys = ys.map((_, i) => y0 + (y1 - y0) * i / L); }
    return { x: xs, z: zs, y: ys };
  }

  mark('groundGrid');
  // ---------- roads: one merged ribbon mesh ----------
  const CLS_LIFT = [0.12, 0.10, 0.08, 0.06, 0.03, 0.0];
  const pos = [], col = [], idx = [];
  const asphalt = [0.075, 0.08, 0.092], edgeCol = [0.19, 0.195, 0.21], drivewayCol = [0.15, 0.14, 0.125];
  let roadMetres = 0;
  function ribbon(s, w, lift, inner, edge, drapeEdges = true) {
    const n = s.x.length; if (n < 2) return;
    const base = pos.length / 3, half = w / 2, offs = [-half, -half + EDGE, half - EDGE, half], cols = [edge, inner, inner, edge];
    for (let i = 0; i < n; i++) {
      const i0 = Math.max(0, i - 1), i1 = Math.min(n - 1, i + 1);
      let dx = s.x[i1] - s.x[i0], dz = s.z[i1] - s.z[i0]; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
      const rx = -dz, rz = dx;                       // right-hand side of the travel direction
      if (i) roadMetres += Math.hypot(s.x[i] - s.x[i - 1], s.z[i] - s.z[i - 1]);
      for (let k = 0; k < 4; k++) {
        const x = s.x[i] + rx * offs[k], z = s.z[i] + rz * offs[k];
        const y = (drapeEdges ? Math.max(groundY(x, z), s.y[i] - 0.25) : s.y[i]) + lift;  // drape each edge, never dip under the centre on a cross-slope crown
        pos.push(x, y, z); col.push(...cols[k]);
      }
      if (i < n - 1) for (let k = 0; k < 3; k++) {
        const a = base + i * 4 + k, b = a + 1, c = a + 4, d = a + 5;
        idx.push(a, b, c, b, d, c);        // counter-clockwise from above: normals up
      }
    }
  }
  const roads = data.roads.map((r) => ({ ...r, s: r.s, smp: resample(r.p, r.b) }));
  for (const r of roads) ribbon(r.smp, r.w, LIFT + CLS_LIFT[r.c], asphalt, r.c <= 2 ? edgeCol.map((v) => v * 1.15) : edgeCol, !r.b);

  mark('roads');
  // ---------- driveway: north edge of the motor court to the nearest real road ----------
  const MC = layout.MOTOR_COURT, start = [(MC.x0 + MC.x1) / 2, MC.z0];
  let best = { d: Infinity };
  for (const r of roads) {
    if (r.c > 4) continue;                          // join a street, not someone else's service drive
    const p = r.p;
    for (let i = 0; i < p.length - 2; i += 2) {
      const ax = p[i], az = p[i + 1], bx = p[i + 2], bz = p[i + 3], vx = bx - ax, vz = bz - az;
      const t = Math.max(0, Math.min(1, ((start[0] - ax) * vx + (start[1] - az) * vz) / (vx * vx + vz * vz || 1)));
      const x = ax + vx * t, z = az + vz * t, d = Math.hypot(x - start[0], z - start[1]);
      if (d < best.d) best = { d, x, z, w: r.w };
    }
  }
  let driveway = null;
  if (best.d < 400) {
    // leave the court heading north, then bend onto the street (quadratic curve), ending at the road centre
    const ex = best.x, ez = best.z, cx = start[0], cz = Math.min(start[1] - 6, (start[1] + ez) / 2);
    const pts = [start[0], start[1] + 2];
    for (let k = 0; k <= 16; k++) { const t = k / 16, u = 1 - t; pts.push(u * u * start[0] + 2 * u * t * cx + t * t * ex, u * u * start[1] + 2 * u * t * cz + t * t * ez); }
    const smp = resample(pts, false);
    ribbon(smp, 5.5, LIFT + 0.02, drivewayCol, [0.16, 0.15, 0.13]);
    driveway = { length: Math.round(best.d), to: [Math.round(ex), Math.round(ez)] };
  }

  const rg = new THREE.BufferGeometry();
  rg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  rg.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  rg.setIndex(idx); rg.computeVertexNormals();
  const roadMat = new THREE.MeshLambertMaterial({ vertexColors: true, emissive: 0x0b0d12, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
  roadMat.onBeforeCompile = (sh) => {             // the lighter edge band fades with distance so far ribbons don't sparkle
    sh.vertexShader = sh.vertexShader.replace('#include <fog_vertex>',
      '#include <fog_vertex>\n#ifdef USE_COLOR\n vColor.rgb = mix(vColor.rgb, vec3(0.085, 0.09, 0.1), smoothstep(350.0, 1400.0, -mvPosition.z));\n#endif');
  };
  const roadMesh = new THREE.Mesh(rg, roadMat); roadMesh.name = 'streets-roads';
  group.add(roadMesh);

  mark('roadMesh');
  // ---------- neighbouring buildings: dark merged extrusions, some with warm windows ----------
  let seed = 1234567; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const bp = [], bn = [], bw = [], bc = [];
  let nb = 0;
  for (const b of data.buildings) {
    const p = b.p, n = p.length / 2;
    let gMin = Infinity, gMax = -Infinity, cx = 0, cz = 0, area = 0;
    for (let i = 0; i < n; i++) {
      const x = p[i * 2], z = p[i * 2 + 1], g = groundY(x, z); gMin = Math.min(gMin, g); gMax = Math.max(gMax, g); cx += x / n; cz += z / n;
      const j = (i + 1) % n; area += x * p[j * 2 + 1] - p[j * 2] * z;
    }
    if (Math.hypot(cx, cz) < 45) continue;
    const h = b.h > 0 ? Math.min(b.h, 70) : 4.5 + rnd() * 3;
    const y0 = gMin - 1.2, y1 = (gMin + gMax) / 2 + h;   // hillside houses step down; the uphill side tucks into the slope
    const lit = rnd() < 0.25 ? 0.26 + rnd() * 0.14 : 0;           // ~1/4 of buildings lit; ~1/3 of their windows (also the per-building seed)
    const tone = 0.85 + rnd() * 0.3, wall = [0.072 * tone, 0.076 * tone, 0.088 * tone], roof = [0.12 * tone, 0.138 * tone, 0.17 * tone];   // lighter, cooler roofs read as houses at dusk
    let u = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, ax = p[i * 2], az = p[i * 2 + 1], bx = p[j * 2], bz = p[j * 2 + 1];
      const L = Math.hypot(bx - ax, bz - az); if (L < 0.05) continue;
      let nx = (bz - az) / L, nz = -(bx - ax) / L; if (area > 0) { nx = -nx; nz = -nz; }   // outward
      const v = [[ax, y0, az, u, 0], [bx, y0, bz, u + L, 0], [bx, y1, bz, u + L, y1 - y0], [ax, y1, az, u, y1 - y0]];
      for (const k of area > 0 ? [0, 2, 1, 0, 3, 2] : [0, 1, 2, 0, 2, 3]) {   // winding matches the outward normal
        bp.push(v[k][0], v[k][1], v[k][2]); bn.push(nx, 0, nz); bw.push(v[k][3], v[k][4], lit); bc.push(...wall);
      }
      u += L;
    }
    const contour = []; for (let i = 0; i < n; i++) contour.push(new THREE.Vector2(p[i * 2], p[i * 2 + 1]));
    for (const t of THREE.ShapeUtils.triangulateShape(contour, [])) for (const k of (((p[t[1] * 2 + 1] - p[t[0] * 2 + 1]) * (p[t[2] * 2] - p[t[0] * 2]) - (p[t[1] * 2] - p[t[0] * 2]) * (p[t[2] * 2 + 1] - p[t[0] * 2 + 1])) > 0 ? t : [t[0], t[2], t[1]])) {
      bp.push(p[k * 2], y1, p[k * 2 + 1]); bn.push(0, 1, 0); bw.push(0, -1, 0); bc.push(...roof);
    }
    nb++;
  }
  const bg = new THREE.BufferGeometry();
  bg.setAttribute('position', new THREE.Float32BufferAttribute(bp, 3));
  bg.setAttribute('normal', new THREE.Float32BufferAttribute(bn, 3));
  bg.setAttribute('color', new THREE.Float32BufferAttribute(bc, 3));
  bg.setAttribute('win', new THREE.Float32BufferAttribute(bw, 3));
  const bMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const winTime = { value: 0 };
  bMat.onBeforeCompile = (sh) => {
    sh.uniforms.uWinTime = winTime;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 win;\nvarying vec3 vWin;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWin = win;');
    // small 1.0-1.4 x 1.2 m windows on a 3.6 m x 3.1 m grid; only ~1/3 of a lit building's windows glow,
    // mostly 2700 K amber, some warm/cool white, the odd flickering blue TV; dim, and dimmer with distance
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vWin;\nuniform float uWinTime;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      if (vWin.z > 0.0 && vWin.y > 1.6) {
        vec2 g = vec2(vWin.x / 3.6, (vWin.y - 1.6) / 3.1);
        vec2 c = floor(g), f = fract(g);
        float h = fract(sin(dot(c + vWin.z * 31.0, vec2(12.9898, 78.233))) * 43758.5453);
        float h2 = fract(h * 113.7), h3 = fract(h * 57.31);
        float hw = (1.0 + 0.4 * h2) / 7.2;                                // half window width in cell units
        float inside = step(0.5 - hw, f.x) * step(f.x, 0.5 + hw) * step(0.36, f.y) * step(f.y, 0.75);
        float aa = 1.0 - smoothstep(0.25, 0.8, fwidth(g.x));
        float d = length(vViewPosition);
        if (h < vWin.z) {
          vec3 wc = h3 < 0.62 ? vec3(1.0, 0.55, 0.24) : h3 < 0.84 ? vec3(1.0, 0.78, 0.55) : h3 < 0.96 ? vec3(0.78, 0.86, 1.0)
                  : vec3(0.32, 0.45, 1.0) * (0.6 + 0.4 * sin(uWinTime * (7.0 + 9.0 * h2) + h * 40.0) * sin(uWinTime * 2.3 + h2 * 20.0));
          float k = (0.18 + 0.22 * h2) * mix(0.35, 1.0, aa) * (1.0 - 0.6 * smoothstep(250.0, 1400.0, d));
          totalEmissiveRadiance += wc * k * inside;
        }
      }`);
  };
  const bMesh = new THREE.Mesh(bg, bMat); bMesh.name = 'streets-buildings';
  group.add(bMesh);

  mark('buildings');
  // ---------- traffic: head (white, facing travel) and tail (red, facing back) lights ----------
  const key = (x, z) => `${x},${z}`;
  const ways = roads.filter((r) => r.c <= 2 && r.smp.x.length >= 2).map((r) => {
    const s = r.smp, cum = [0];
    for (let i = 1; i < s.x.length; i++) cum.push(cum[i - 1] + Math.hypot(s.x[i] - s.x[i - 1], s.z[i] - s.z[i - 1]));
    return { r, s, cum, len: cum[cum.length - 1], a: key(r.p[0], r.p[1]), b: key(r.p[r.p.length - 2], r.p[r.p.length - 1]), one: r.o || 0, name: r.n || '' };
  }).filter((w) => w.len > 5);
  const byNode = new Map();
  ways.forEach((w, i) => { for (const k of [w.a, w.b]) { if (!byNode.has(k)) byNode.set(k, []); byNode.get(k).push(i); } });
  const weight = (w) => (w.r.s ? 4.5 : w.r.c <= 1 ? 1.6 : 1.0);
  const totalW = ways.reduce((t, w) => t + w.len * weight(w), 0);
  const CARS = Math.min(460, Math.max(60, Math.round(totalW / 170)));
  function pickWay() {
    let t = rnd() * totalW;
    for (let i = 0; i < ways.length; i++) { t -= ways[i].len * weight(ways[i]); if (t <= 0) return i; }
    return ways.length - 1;
  }
  function spawn(c, fade) {
    const wi = pickWay(), w = ways[wi];
    c.w = wi; c.dir = w.one ? w.one : (rnd() < 0.5 ? 1 : -1); c.s = rnd() * w.len;
    c.v = (w.r.s ? 9 : 11) + rnd() * 7; c.a = fade ? 0 : 1; c.seg = 0;
  }
  function next(c) {                                 // continue onto a connected way at the end of this one
    const w = ways[c.w], node = c.dir > 0 ? w.b : w.a, opts = [];
    for (const j of byNode.get(node) || []) {
      if (j === c.w) continue;
      const o = ways[j], d = o.a === node ? 1 : -1;
      if (o.one && o.one !== d) continue;
      opts.push({ j, d, same: o.name && o.name === w.name });
    }
    if (!opts.length) return false;
    const same = opts.filter((o) => o.same), o = (same.length ? same : opts)[Math.floor(rnd() * (same.length ? same.length : opts.length))];
    c.w = o.j; c.dir = o.d; c.s = o.d > 0 ? 0 : ways[o.j].len; c.seg = 0;
    return true;
  }
  const cars = []; for (let i = 0; i < CARS; i++) { const c = {}; spawn(c, false); cars.push(c); }

  const NP = CARS * 4;
  const tPos = new Float32Array(NP * 3), tFace = new Float32Array(NP * 3), tCol = new Float32Array(NP * 3), tSize = new Float32Array(NP), tA = new Float32Array(NP);
  for (let i = 0; i < CARS; i++) for (let k = 0; k < 4; k++) {
    const j = i * 4 + k, head = k < 2;
    tCol.set(head ? [1.15, 1.08, 0.95] : [1.1, 0.06, 0.03], j * 3); tSize[j] = head ? 2.5 : 2.0;   // <= ~1 so post bloom stays a soft halo
  }
  const tg = new THREE.BufferGeometry();
  tg.setAttribute('position', new THREE.BufferAttribute(tPos, 3).setUsage(THREE.DynamicDrawUsage));
  tg.setAttribute('aFace', new THREE.BufferAttribute(tFace, 3).setUsage(THREE.DynamicDrawUsage));
  tg.setAttribute('aA', new THREE.BufferAttribute(tA, 1).setUsage(THREE.DynamicDrawUsage));
  tg.setAttribute('aCol', new THREE.BufferAttribute(tCol, 3));
  tg.setAttribute('aSize', new THREE.BufferAttribute(tSize, 1));
  const tMat = new THREE.ShaderMaterial({
    uniforms: { uScale: { value: 400 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `
      attribute vec3 aFace; attribute vec3 aCol; attribute float aSize; attribute float aA;
      uniform float uScale; varying vec3 vCol; varying float vA;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        float d = -mv.z;
        float facing = smoothstep(-0.15, 0.45, dot(aFace, normalize(cameraPosition - position)));
        vA = aA * facing * (1.0 - smoothstep(2600.0, 5000.0, d));
        vCol = aCol;
        gl_PointSize = clamp(aSize * uScale / d, 1.3, 6.0);
      }`,
    fragmentShader: `
      varying vec3 vCol; varying float vA;
      void main() {
        float r = length(gl_PointCoord - 0.5) * 2.0;
        float a = pow(max(0.0, 1.0 - r), 2.2) * vA;
        if (a < 0.003) discard;
        gl_FragColor = vec4(vCol * a, a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const traffic = new THREE.Points(tg, tMat); traffic.name = 'streets-traffic'; traffic.frustumCulled = false;
  group.add(traffic);

  const sz = new THREE.Vector2();
  function place(c, i) {
    const w = ways[c.w], s = w.s, cum = w.cum;
    let k = Math.min(c.seg, cum.length - 2);
    while (k < cum.length - 2 && cum[k + 1] < c.s) k++;
    while (k > 0 && cum[k] > c.s) k--;
    c.seg = k;
    const t = Math.max(0, Math.min(1, (c.s - cum[k]) / ((cum[k + 1] - cum[k]) || 1)));
    const x = s.x[k] + (s.x[k + 1] - s.x[k]) * t, z = s.z[k] + (s.z[k + 1] - s.z[k]) * t, y = s.y[k] + (s.y[k + 1] - s.y[k]) * t;
    let dx = (s.x[k + 1] - s.x[k]) * c.dir, dz = (s.z[k + 1] - s.z[k]) * c.dir, dy = (s.y[k + 1] - s.y[k]) * c.dir;
    const L = Math.hypot(dx, dy, dz) || 1; dx /= L; dy /= L; dz /= L;
    const rx = -dz, rz = dx, hL = Math.hypot(rx, rz) || 1;                 // right of travel: right-hand traffic
    const lane = w.one ? w.r.w * 0.12 : w.r.w * 0.27;
    const cx = x + (rx / hL) * lane, cz = z + (rz / hL) * lane, cy = y + LIFT + 0.75;
    for (let q = 0; q < 4; q++) {
      const j = i * 4 + q, head = q < 2, side = q % 2 ? 0.75 : -0.75, f = head ? 2.2 : -2.2, sg = head ? 1 : -1;
      tPos[j * 3] = cx + dx * f + (rx / hL) * side; tPos[j * 3 + 1] = cy + dy * f; tPos[j * 3 + 2] = cz + dz * f + (rz / hL) * side;
      tFace[j * 3] = dx * sg; tFace[j * 3 + 1] = dy * sg; tFace[j * 3 + 2] = dz * sg;
      tA[j] = c.a;
    }
  }
  function update(time, dt) {
    winTime.value = time || 0;
    if (!ways.length) return;
    dt = Math.min(dt || 0, 0.1);
    for (let i = 0; i < CARS; i++) {
      const c = cars[i];
      if (c.dying) { c.a -= dt * 1.5; if (c.a <= 0) { c.dying = false; spawn(c, true); } }
      else if (c.a < 1) c.a = Math.min(1, c.a + dt * 1.0);
      c.s += c.v * dt * c.dir;
      const w = ways[c.w];
      if (c.s > w.len || c.s < 0) {
        const over = c.s > w.len ? c.s - w.len : -c.s;
        if (next(c)) c.s += over * c.dir;
        else { c.s = Math.max(0, Math.min(w.len, c.s)); if (!c.dying) c.dying = true; }
      }
      place(c, i);
    }
    tg.attributes.position.needsUpdate = true; tg.attributes.aFace.needsUpdate = true; tg.attributes.aA.needsUpdate = true;
    ctx.renderer.getDrawingBufferSize(sz);
    tMat.uniforms.uScale.value = sz.y / 2 / Math.tan((ctx.camera.fov * Math.PI) / 360);
  }
  update(0, 0); mark('traffic');

  ctx.scene.add(group);
  const stats = {
    source: data.urls, credit: data.credit, licence: data.licence,
    roads: roads.length, roadKm: Math.round(roadMetres / 1000), buildings: nb, trafficWays: ways.length, cars: CARS,
    sunsetWays: ways.filter((w) => w.r.s).length, timing: T, driveway, drawCalls: 3,
    vertices: { roads: pos.length / 3, buildings: bp.length / 3, lights: NP },
  };
  return { group, update, stats };
}
