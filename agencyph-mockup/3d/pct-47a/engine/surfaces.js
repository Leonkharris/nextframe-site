// (copied unchanged from crest-3d-replica/src/surfaces.js)
// surfaces: procedural surface textures (drawn on a canvas at load, no downloads), a warm interior
// environment map for reflections, and box-projected UVs so one texture tile is always the same size in metres.
// Every map is a light grey pattern: it multiplies the material's own colour, so colours stay where they were.
import * as THREE from 'three';

const rng = (s) => () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
const lerp = (a, b, t) => a + (b - a) * t;
function texture(n, tile, paint, tileV = tile) {
  const c = document.createElement('canvas'); c.width = c.height = n;
  paint(c.getContext('2d'), n);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1 / tile, 1 / tileV);
  t.anisotropy = 8; t.colorSpace = THREE.SRGBColorSpace; return t;
}
// tileable value noise, returns f(x, y) in 0..1 for pixel coordinates on an n-pixel tile (cx by cy cells)
function noise(n, cx, r, cy = cx) {
  const g = Array.from({ length: cx * cy }, r), sx = n / cx, sy = n / cy;
  return (x, y) => {
    const fx = x / sx, fy = y / sy, x0 = Math.floor(fx), y0 = Math.floor(fy);
    let tx = fx - x0, ty = fy - y0; tx = tx * tx * (3 - 2 * tx); ty = ty * ty * (3 - 2 * ty);
    const at = (i, j) => g[(((j % cy) + cy) % cy) * cx + (((i % cx) + cx) % cx)];
    return lerp(lerp(at(x0, y0), at(x0 + 1, y0), tx), lerp(at(x0, y0 + 1), at(x0 + 1, y0 + 1), tx), ty);
  };
}
// fill the canvas from a per-pixel grey function (0..1)
function pixels(ctx, n, f) {
  const im = ctx.createImageData(n, n), d = im.data;
  for (let y = 0, i = 0; y < n; y++) for (let x = 0; x < n; x++, i += 4) { const v = Math.max(0, Math.min(255, f(x, y) * 255)); d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255; }
  ctx.putImageData(im, 0, 0);
}
// a stroke repeated on the 3x3 neighbours so it wraps at the tile edges
function wrapped(ctx, n, draw) { for (const ox of [-n, 0, n]) for (const oy of [-n, 0, n]) { ctx.save(); ctx.translate(ox, oy); draw(); ctx.restore(); } }

// wood: grain runs along u. rows > 0 draws floor boards (rows per tile) with staggered end joints.
function wood(seed, tile, rows = 0, tileV = tile) {
  return texture(512, tile, (ctx, n) => {
    const r = rng(seed), lo = noise(n, 2, r, 28);
    const tone = rows ? Array.from({ length: rows * 3 }, () => 0.9 + r() * 0.1) : null, cut = rows ? Array.from({ length: rows }, () => r() * n) : null;
    pixels(ctx, n, (x, y) => {
      let v = 0.9 + (lo(x, y) - 0.5) * 0.12;
      if (rows) { const k = Math.floor((y / n) * rows), seg = Math.floor((((x - cut[k] + n) % n) / n) * 3); v *= tone[k * 3 + seg]; }
      return v;
    });
    for (let i = 0; i < 1100; i++) {                                       // grain streaks
      const x = r() * n, y = r() * n, len = 40 + r() * 260, dy = (r() - 0.5) * 5, dark = r() < 0.72;
      ctx.strokeStyle = dark ? `rgba(40,26,14,${0.05 + r() * 0.13})` : `rgba(255,248,235,${0.04 + r() * 0.08})`; ctx.lineWidth = 0.6 + r() * 1.2;
      wrapped(ctx, n, () => { ctx.beginPath(); ctx.moveTo(x, y); ctx.bezierCurveTo(x + len * 0.3, y + dy, x + len * 0.7, y - dy, x + len, y + dy * 0.4); ctx.stroke(); });
    }
    if (rows) {
      ctx.strokeStyle = 'rgba(20,12,6,0.4)'; ctx.lineWidth = 1.2; const h = n / rows;
      for (let k = 0; k < rows; k++) {
        ctx.beginPath(); ctx.moveTo(0, k * h + 0.5); ctx.lineTo(n, k * h + 0.5); ctx.stroke();
        for (let s = 0; s < 3; s++) { const x = (cut[k] + (s * n) / 3) % n; ctx.beginPath(); ctx.moveTo(x, k * h); ctx.lineTo(x, (k + 1) * h); ctx.stroke(); }
      }
    }
  }, tileV);
}
// woven cloth: slubby threads both ways plus soft mottling
function fabric(seed, tile) {
  return texture(256, tile, (ctx, n) => {
    const r = rng(seed), lo = noise(n, 6, r), row = Array.from({ length: n }, () => (r() - 0.5) * 0.1), col = Array.from({ length: n }, () => (r() - 0.5) * 0.1);
    pixels(ctx, n, (x, y) => 0.9 + ((((x >> 1) + (y >> 1)) & 1) ? 0.025 : -0.025) + row[y & ~1] * 0.45 + col[x & ~1] * 0.3 + (lo(x, y) - 0.5) * 0.07 + (r() - 0.5) * 0.03);
  });
}
// honed stone: soft clouding and a few veins; grid > 0 adds grout joints (tiles per tile side)
function stone(seed, tile, veins = 7, grid = 0) {
  return texture(512, tile, (ctx, n) => {
    const r = rng(seed), a = noise(n, 5, r), b = noise(n, 19, r);
    pixels(ctx, n, (x, y) => 0.92 + (a(x, y) - 0.5) * 0.1 + (b(x, y) - 0.5) * 0.05);
    for (let i = 0; i < veins; i++) {
      let x = r() * n, y = r() * n, ang = r() * Math.PI * 2; const pts = [[x, y]];
      for (let k = 0; k < 26; k++) { ang += (r() - 0.5) * 0.9; x += Math.cos(ang) * 22; y += Math.sin(ang) * 22; pts.push([x, y]); }
      ctx.strokeStyle = `rgba(70,62,54,${0.1 + r() * 0.2})`; ctx.lineWidth = 0.6 + r() * 1.8; ctx.shadowColor = 'rgba(70,62,54,0.5)'; ctx.shadowBlur = 5;
      wrapped(ctx, n, () => { ctx.beginPath(); pts.forEach(([px, py], k) => (k ? ctx.lineTo(px, py) : ctx.moveTo(px, py))); ctx.stroke(); });
    }
    ctx.shadowBlur = 0;
    if (grid) { ctx.strokeStyle = 'rgba(30,26,22,0.45)'; ctx.lineWidth = 1.6; for (let k = 0; k < grid; k++) { const p = (k * n) / grid + 0.5; ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, n); ctx.moveTo(0, p); ctx.lineTo(n, p); ctx.stroke(); } }
  });
}
// travertine: banded along u with small pits
function travertine(seed, tile) {
  return texture(512, tile, (ctx, n) => {
    const r = rng(seed), a = noise(n, 3, r, 34), b = noise(n, 9, r);
    pixels(ctx, n, (x, y) => 0.9 + (a(x, y) - 0.5) * 0.16 + (b(x, y) - 0.5) * 0.05);
    for (let i = 0; i < 260; i++) { const x = r() * n, y = r() * n, w = 2 + r() * 9; ctx.fillStyle = `rgba(50,40,30,${0.12 + r() * 0.22})`; wrapped(ctx, n, () => { ctx.beginPath(); ctx.ellipse(x, y, w, 0.6 + r() * 1.2, 0, 0, 7); ctx.fill(); }); }
  });
}
// painted plaster / cast concrete: fine mottling
function plaster(seed, tile) {
  return texture(256, tile, (ctx, n) => { const r = rng(seed), a = noise(n, 5, r), b = noise(n, 23, r); pixels(ctx, n, (x, y) => 0.93 + (a(x, y) - 0.5) * 0.08 + (b(x, y) - 0.5) * 0.05 + (r() - 0.5) * 0.02); });
}
// rug pile
function pile(seed, tile) {
  return texture(256, tile, (ctx, n) => { const r = rng(seed), a = noise(n, 7, r); pixels(ctx, n, (x, y) => 0.86 + (a(x, y) - 0.5) * 0.14 + (r() - 0.5) * 0.16); });
}
// leather: pebbled grain
function leather(seed, tile) {
  return texture(256, tile, (ctx, n) => {
    const r = rng(seed), a = noise(n, 11, r), b = noise(n, 29, r);
    pixels(ctx, n, (x, y) => 0.88 + (a(x, y) - 0.5) * 0.12 + (b(x, y) - 0.5) * 0.08);
    for (let i = 0; i < 420; i++) { const x = r() * n, y = r() * n, w = 0.6 + r() * 1.6; ctx.fillStyle = `rgba(40,24,16,${0.05 + r() * 0.1})`; wrapped(ctx, n, () => { ctx.beginPath(); ctx.ellipse(x, y, w, w * 0.7, r() * 3, 0, 7); ctx.fill(); }); }
  });
}

let TEX = null;
export function textures() {
  return (TEX ??= {
    planks: wood(11, 4.4, 8, 2.0), oak: wood(12, 1.1), walnut: wood(13, 0.9),
    linen: fabric(21, 0.22), boucle: fabric(22, 0.3),
    marble: stone(31, 2.2), dark: stone(32, 1.8, 10), tiles: stone(33, 2.4, 4, 2), travertine: travertine(34, 1.6),
    plaster: plaster(41, 2.6), rugA: pile(51, 0.5), rugB: pile(52, 0.5), leather: leather(61, 0.28),
  });
}

// a small warm room at dusk: lit ceiling, timber floor, two plaster walls, two walls of blue-hour glass, a few lamps.
let ENV = null;
export function interiorEnv(renderer) {
  if (ENV) return ENV;
  const s = new THREE.Scene(), m = (r, g, b) => new THREE.MeshBasicMaterial({ color: new THREE.Color(r, g, b), side: THREE.BackSide });
  s.add(new THREE.Mesh(new THREE.BoxGeometry(10, 4, 10), [m(0.04, 0.07, 0.16), m(0.62, 0.42, 0.28), m(1.45, 1.05, 0.68), m(0.46, 0.32, 0.2), m(0.05, 0.08, 0.18), m(0.58, 0.4, 0.28)]));
  const lamp = new THREE.MeshBasicMaterial({ color: new THREE.Color(8.2, 5.6, 3.1) });
  for (const [x, y, z, w] of [[-2.5, 1.9, -2.5, 0.5], [2.8, 1.9, 1.5, 0.5], [0, 1.95, 3.2, 0.9], [-3.5, 0.2, 3, 0.35], [3.6, 0, -3.2, 0.35]]) { const b = new THREE.Mesh(new THREE.BoxGeometry(w, 0.06, w), lamp); b.position.set(x, y, z); s.add(b); }
  const p = new THREE.PMREMGenerator(renderer); ENV = p.fromScene(s, 0.03).texture; p.dispose();
  return ENV;
}

// Box projection: each vertex takes its UV from the two axes its normal does not point along, in metres.
// Pass the box's size when the geometry is still a unit shape that gets scaled afterwards.
export function projectUV(g, sx = 1, sy = 1, sz = 1) {
  const p = g.attributes.position, nrm = g.attributes.normal, uv = g.attributes.uv;
  if (!p || !nrm || !uv) return g;
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(nrm.getX(i)), ay = Math.abs(nrm.getY(i)), az = Math.abs(nrm.getZ(i)), x = p.getX(i) * sx, y = p.getY(i) * sy, z = p.getZ(i) * sz;
    if (ay >= ax && ay >= az) uv.setXY(i, x, z); else if (ax >= az) uv.setXY(i, z, y); else uv.setXY(i, x, y);
  }
  return g;
}
