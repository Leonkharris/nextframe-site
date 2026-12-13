// grid: raster helpers for furnishing and checks. In: a bbox and a cell size (metres). Out: index maths,
// an exact Euclidean distance transform (cells) and 4-connected component labels. No three.js.
export class Grid {
  constructor(b, res, pad = 0.1) {
    this.res = res; this.x0 = b.x0 - pad; this.z0 = b.z0 - pad;
    this.nx = Math.ceil((b.x1 - b.x0 + 2 * pad) / res); this.nz = Math.ceil((b.z1 - b.z0 + 2 * pad) / res); this.n = this.nx * this.nz;
  }
  cx(i) { return this.x0 + (i + 0.5) * this.res; }
  cz(j) { return this.z0 + (j + 0.5) * this.res; }
  at(x, z) { const i = Math.floor((x - this.x0) / this.res), j = Math.floor((z - this.z0) / this.res); return i < 0 || j < 0 || i >= this.nx || j >= this.nz ? -1 : j * this.nx + i; }
  // every cell whose centre passes test(x, z), inside the bbox [x0, z0, x1, z1]
  cells(x0, z0, x1, z1, test) {
    const out = [], i0 = Math.max(0, Math.floor((x0 - this.x0) / this.res)), i1 = Math.min(this.nx - 1, Math.floor((x1 - this.x0) / this.res));
    const j0 = Math.max(0, Math.floor((z0 - this.z0) / this.res)), j1 = Math.min(this.nz - 1, Math.floor((z1 - this.z0) / this.res));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (test(this.cx(i), this.cz(j))) out.push(j * this.nx + i);
    return out;
  }
}
// distance (in cells) from every cell to the nearest cell with obstacle[c] != 0 (Felzenszwalb & Huttenlocher)
export function edt(obstacle, nx, nz) {
  const INF = 1e12, f = new Float64Array(nx * nz);
  for (let c = 0; c < f.length; c++) f[c] = obstacle[c] ? 0 : INF;
  const N = Math.max(nx, nz), d = new Float64Array(N), v = new Int32Array(N), zz = new Float64Array(N + 1), g = new Float64Array(N);
  const pass = (n, get, set) => {
    for (let q = 0; q < n; q++) g[q] = get(q);
    let k = 0; v[0] = 0; zz[0] = -INF; zz[1] = INF;
    for (let q = 1; q < n; q++) {
      let s; do { const p = v[k]; s = (g[q] + q * q - (g[p] + p * p)) / (2 * q - 2 * p); if (s <= zz[k]) k--; else break; } while (k >= 0);
      k++; v[k] = q; zz[k] = s; zz[k + 1] = INF;
    }
    k = 0; for (let q = 0; q < n; q++) { while (zz[k + 1] < q) k++; const p = v[k]; d[q] = (q - p) * (q - p) + g[p]; }
    for (let q = 0; q < n; q++) set(q, d[q]);
  };
  for (let j = 0; j < nz; j++) pass(nx, (i) => f[j * nx + i], (i, x) => { f[j * nx + i] = x; });
  for (let i = 0; i < nx; i++) pass(nz, (j) => f[j * nx + i], (j, x) => { f[j * nx + i] = x; });
  const out = new Float32Array(nx * nz); for (let c = 0; c < f.length; c++) out[c] = Math.sqrt(f[c]); return out;
}
// 4-connected labels of cells where ok[c] is true (0 = not ok)
export function label(ok, nx, nz) {
  const lab = new Int32Array(nx * nz), st = []; let n = 0;
  for (let c = 0; c < lab.length; c++) {
    if (!ok[c] || lab[c]) continue; n++; lab[c] = n; st.push(c);
    while (st.length) {
      const k = st.pop(), i = k % nx, j = (k - i) / nx;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const a = i + di, b = j + dj; if (a < 0 || b < 0 || a >= nx || b >= nz) continue;
        const m = b * nx + a; if (ok[m] && !lab[m]) { lab[m] = n; st.push(m); }
      }
    }
  }
  return lab;
}
