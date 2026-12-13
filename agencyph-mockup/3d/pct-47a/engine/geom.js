// geom: plain 2D maths on plan coordinates (x right, z down, metres). No three.js, so node can run it.
// In: points [x, z], polygons [[x, z], ...]. Out: numbers, points, booleans. Rects are {x, z, w, d, ry}:
// centre, width along the piece's local x, depth along local z (its front), ry = rotation about +y (three.js),
// so local x -> (cos ry, -sin ry) and local z (front) -> (sin ry, cos ry).
export const EPS = 1e-6;
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
export const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
export const mul = (a, k) => [a[0] * k, a[1] * k];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
export const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
export const len = (a) => Math.hypot(a[0], a[1]);
export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l]; };
export const rot90 = (a) => [-a[1], a[0]];                   // right-hand side of a direction on a z-down plan
export const lerp2 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
export const ryFacing = (f) => Math.atan2(f[0], f[1]);        // ry that turns a piece's front (+z) to direction f
export const r3 = (n) => Math.round(n * 1000) / 1000;

export function area(poly) { let s = 0; for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; }
export function bbox(pts) {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const [x, z] of pts) { x0 = Math.min(x0, x); z0 = Math.min(z0, z); x1 = Math.max(x1, x); z1 = Math.max(z1, z); }
  return { x0, z0, x1, z1 };
}
export function centroid(poly) {
  let a = 0, cx = 0, cz = 0;
  for (let i = 0; i < poly.length; i++) { const p = poly[i], q = poly[(i + 1) % poly.length], c = p[0] * q[1] - q[0] * p[1]; a += c; cx += (p[0] + q[0]) * c; cz += (p[1] + q[1]) * c; }
  return Math.abs(a) < EPS ? poly[0] : [cx / (3 * a), cz / (3 * a)];
}
export function pip(p, poly) {                                 // point in polygon (even-odd)
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > p[1]) !== (zj > p[1]) && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
export function distSeg(p, a, b) {                             // distance point -> segment, and the segment parameter
  const ab = sub(b, a), l2 = dot(ab, ab); let t = l2 < EPS ? 0 : dot(sub(p, a), ab) / l2; t = Math.max(0, Math.min(1, t));
  return { d: dist(p, lerp2(a, b, t)), t };
}
export function distPoly(p, poly) { let d = Infinity; for (let i = 0; i < poly.length; i++) d = Math.min(d, distSeg(p, poly[i], poly[(i + 1) % poly.length]).d); return d; }
// intersection of lines p + s*d and q + t*e; null when parallel
export function lineX(p, d, q, e) { const c = cross(d, e); if (Math.abs(c) < 1e-9) return null; const s = cross(sub(q, p), e) / c; return add(p, mul(d, s)); }
// drop vertices on a straight line between their neighbours (and duplicates)
export function simplify(poly, tol = 0.005) {
  let pts = poly.filter((p, i) => dist(p, poly[(i + 1) % poly.length]) > tol);
  let changed = true;
  while (changed && pts.length > 3) {
    changed = false;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[(i + pts.length - 1) % pts.length], b = pts[i], c = pts[(i + 1) % pts.length];
      if (distSeg(b, a, c).d < tol) { pts.splice(i, 1); changed = true; break; }
    }
  }
  return pts;
}
export function rectAxes(r) { const c = Math.cos(r.ry), s = Math.sin(r.ry); return { u: [c, -s], v: [s, c] }; }
export function rectCorners(r, grow = 0) {
  const { u, v } = rectAxes(r), hw = r.w / 2 + grow, hd = r.d / 2 + grow, c = [r.x, r.z];
  return [add(add(c, mul(u, -hw)), mul(v, -hd)), add(add(c, mul(u, hw)), mul(v, -hd)), add(add(c, mul(u, hw)), mul(v, hd)), add(add(c, mul(u, -hw)), mul(v, hd))];
}
export function inRect(p, r, grow = 0) {
  const { u, v } = rectAxes(r), q = sub(p, [r.x, r.z]);
  return Math.abs(dot(q, u)) <= r.w / 2 + grow && Math.abs(dot(q, v)) <= r.d / 2 + grow;
}
// overlap of two rects (separating axes); tol > 0 lets them touch by that much
export function rectsOverlap(a, b, tol = 0.01) {
  const A = rectCorners(a, -tol / 2), B = rectCorners(b, -tol / 2);
  for (const r of [a, b]) {
    const { u, v } = rectAxes(r);
    for (const ax of [u, v]) {
      const pa = A.map((p) => dot(p, ax)), pb = B.map((p) => dot(p, ax));
      if (Math.max(...pa) <= Math.min(...pb) || Math.max(...pb) <= Math.min(...pa)) return false;
    }
  }
  return true;
}
// sample points over a rect (step metres), shrunk by `inset` so touching edges do not count
export function rectSamples(r, step = 0.05, inset = 0.01) {
  const { u, v } = rectAxes(r), out = [], hw = r.w / 2 - inset, hd = r.d / 2 - inset;
  if (hw <= 0 || hd <= 0) return [[r.x, r.z]];
  const nu = Math.max(1, Math.ceil((2 * hw) / step)), nv = Math.max(1, Math.ceil((2 * hd) / step));
  for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) {
    const a = -hw + (2 * hw * i) / nu, b = -hd + (2 * hd * j) / nv;
    out.push([r.x + u[0] * a + v[0] * b, r.z + u[1] * a + v[1] * b]);
  }
  return out;
}
export function rectInPoly(r, poly, step = 0.05) { return rectSamples(r, step).every((p) => pip(p, poly)); }
// point of a polygon farthest from its edges (a pin / label spot that also works for L shapes)
export function visualCentre(poly, step = 0.1) {
  const b = bbox(poly); let best = centroid(poly), bd = pip(best, poly) ? distPoly(best, poly) : -1;
  for (let x = b.x0 + step / 2; x < b.x1; x += step) for (let z = b.z0 + step / 2; z < b.z1; z += step) {
    if (!pip([x, z], poly)) continue; const d = distPoly([x, z], poly); if (d > bd) { bd = d; best = [x, z]; }
  }
  return best;
}
// inset a simple polygon by k (positive = inwards for a clockwise-on-screen ring); mitred, fine for rooms
export function inset(poly, k) {
  const s = Math.sign(area(poly)) || 1, n = poly.length, out = [];
  for (let i = 0; i < n; i++) {
    const p0 = poly[(i + n - 1) % n], p1 = poly[i], p2 = poly[(i + 1) % n];
    const d0 = norm(sub(p1, p0)), d1 = norm(sub(p2, p1)), n0 = mul(rot90(d0), s * k), n1 = mul(rot90(d1), s * k);
    out.push(lineX(add(p0, n0), d0, add(p1, n1), d1) || add(p1, n1));
  }
  return out;
}
// strict crossing of segments ab and cd (touching or collinear overlap does not count)
export function segsCross(a, b, c, d) {
  const d1 = cross(sub(b, a), sub(c, a)), d2 = cross(sub(b, a), sub(d, a)), d3 = cross(sub(d, c), sub(a, c)), d4 = cross(sub(d, c), sub(b, c));
  return d1 * d2 < -1e-12 && d3 * d4 < -1e-12;
}
const edgesCross = (A, B) => { for (let i = 0; i < A.length; i++) for (let j = 0; j < B.length; j++) if (segsCross(A[i], A[(i + 1) % A.length], B[j], B[(j + 1) % B.length])) return true; return false; };
// exact overlap of two simple polygons (convex or not): an edge crossing, or one inside the other
export function polysOverlap(A, B) { return edgesCross(A, B) || pip(A[0], B) || pip(B[0], A) || pip(centroid(A), B); }
// polygon A entirely inside polygon B
export function polyInside(A, B) { return A.every((p) => pip(p, B)) && !edgesCross(A, B); }
// a door swing as a convex polygon: hinge, then the arc from the shut leaf to the open leaf
export function sector(H, closed, nS, r, steps = 8) { const out = [H]; for (let k = 0; k <= steps; k++) { const a = (k / steps) * Math.PI / 2; out.push(add(H, add(mul(closed, r * Math.cos(a)), mul(nS, r * Math.sin(a))))); } return out; }
// inward normal of edge i of a polygon
export function inwardNormal(poly, i) { const a = poly[i], b = poly[(i + 1) % poly.length], s = Math.sign(area(poly)) || 1; return mul(rot90(norm(sub(b, a))), s); }
