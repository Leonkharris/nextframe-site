// mesh: collects faces (with linear vertex colours and UVs in metres) per material key and turns each key into one
// BufferGeometry. In: points in storey-local metres [x, y, z]. Out: geometry(key). Faces are flipped to the normal you ask for,
// so callers never think about winding. UVs: horizontal faces take (x, z); vertical faces run along their own face (u) and y (v),
// so a diagonal or curved wall tiles at the same size as a straight one (crest's projectUV picked a world axis instead).
import * as THREE from 'three';
import * as G from './geom.js';

export class Acc {
  constructor() { this.b = new Map(); }
  buf(key) { if (!this.b.has(key)) this.b.set(key, { p: [], n: [], c: [], u: [] }); return this.b.get(key); }
  // convex planar polygon (or triangulated with tris = [[i,j,k]...]) facing `want` ([nx, ny, nz])
  face(key, pts, col, want, tris = null) {
    const a = pts[0], b = pts[1], c = pts[2];
    let n = norm(crossv(sub3(b, a), sub3(c, a)));
    if (!Number.isFinite(n[0]) || (n[0] === 0 && n[1] === 0 && n[2] === 0)) n = want || [0, 1, 0];
    let flip = false; if (want && dot3(n, want) < 0) { flip = true; n = [-n[0], -n[1], -n[2]]; }
    const B = this.buf(key), T = tris || pts.slice(2).map((_, i) => [0, i + 1, i + 2]);
    const t = Math.abs(n[1]) > 0.7 ? null : norm([-n[2], 0, n[0]]);
    for (const tri of T) {
      const ord = flip ? [tri[0], tri[2], tri[1]] : tri;
      for (const k of ord) {
        const p = pts[k]; B.p.push(p[0], p[1], p[2]); B.n.push(n[0], n[1], n[2]); B.c.push(col[0], col[1], col[2]);
        if (t) B.u.push(p[0] * t[0] + p[2] * t[2], p[1]); else B.u.push(p[0], p[2]);
      }
    }
  }
  // axis-aligned box
  box(key, x0, y0, z0, x1, y1, z1, col, top = col) {
    const v = (x, y, z) => [x, y, z];
    this.face(key, [v(x0, y1, z0), v(x1, y1, z0), v(x1, y1, z1), v(x0, y1, z1)], top, [0, 1, 0]);
    this.face(key, [v(x0, y0, z0), v(x1, y0, z0), v(x1, y0, z1), v(x0, y0, z1)], col, [0, -1, 0]);
    this.face(key, [v(x0, y0, z0), v(x1, y0, z0), v(x1, y1, z0), v(x0, y1, z0)], col, [0, 0, -1]);
    this.face(key, [v(x0, y0, z1), v(x1, y0, z1), v(x1, y1, z1), v(x0, y1, z1)], col, [0, 0, 1]);
    this.face(key, [v(x0, y0, z0), v(x0, y0, z1), v(x0, y1, z1), v(x0, y1, z0)], col, [-1, 0, 0]);
    this.face(key, [v(x1, y0, z0), v(x1, y0, z1), v(x1, y1, z1), v(x1, y1, z0)], col, [1, 0, 0]);
  }
  // a vertical prism over a 2D ring [[x, z], ...] from y0 to y1. keys = { top, bottom, side(i) -> [key, col] | null }
  prism(ring, y0, y1, { top = null, bottom = null, side = null } = {}) {
    if (top || bottom) {
      const tris = triangulate(ring);
      if (top) this.face(top[0], ring.map(([x, z]) => [x, y1, z]), top[1], [0, 1, 0], tris);
      if (bottom) this.face(bottom[0], ring.map(([x, z]) => [x, y0, z]), bottom[1], [0, -1, 0], tris);
    }
    if (side) for (let i = 0; i < ring.length; i++) {
      const kc = side(i); if (!kc) continue;
      const a = ring[i], b = ring[(i + 1) % ring.length], dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz); if (l < 1e-5) continue;
      let nx = -dz / l, nz = dx / l;                                   // flip to the outside of the ring
      if (G.pip([(a[0] + b[0]) / 2 + nx * 1e-3, (a[1] + b[1]) / 2 + nz * 1e-3], ring)) { nx = -nx; nz = -nz; }
      this.face(kc[0], [[a[0], y0, a[1]], [b[0], y0, b[1]], [b[0], y1, b[1]], [a[0], y1, a[1]]], kc[1], [nx, 0, nz]);
    }
  }
  // flat polygon (with holes) at height y facing up or down
  flat(key, ring, holes, y, col, up = true) {
    const pts = [...ring, ...holes.flat()], tris = triangulate(ring, holes);
    this.face(key, pts.map(([x, z]) => [x, y, z]), col, [0, up ? 1 : -1, 0], tris);
  }
  geometry(key) {
    const B = this.b.get(key); if (!B || !B.p.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(B.p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(B.n, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(B.c, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(B.u, 2));
    return g;
  }
  keys() { return [...this.b.keys()]; }
}
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const crossv = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]); return l ? [a[0] / l, a[1] / l, a[2] / l] : a; };
export function triangulate(ring, holes = []) {
  const v = (p) => new THREE.Vector2(p[0], p[1]);
  return THREE.ShapeUtils.triangulateShape(ring.map(v), holes.map((h) => h.map(v)));
}
export const lin = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
