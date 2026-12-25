// Goldberg polyhedron cell builder — the dual of a class-I geodesic icosahedron.
// Produces a sphere tiled almost entirely with hexagons, plus exactly 12 pentagons
// (which Euler's formula demands: V - E + F = 2 forbids an all-hexagon sphere).
// Pure math, zero dependencies, so it can be unit-tested directly in node.

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l]; };
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// Drawn-cell fit caps (see the fit computation in buildGoldbergCells): the flat
// cell is never wider than FIT_R_FRAC× the mean circumradius, nor wider than
// FIT_MARGIN× the true inscribed regular-polygon radius. test.mjs pins both
// caps — the literals here and the fitted radius by dense sampling — so
// changing either is a deliberate, test-breaking act.
// Fit caps for the drawn regular polygon inside each spherical cell.
// FIT_R_FRAC: the drawn radius is never more than this fraction of the mean
// circumradius c.r (prevents cells from appearing wider than they are on the
// sphere). FIT_MARGIN: the drawn radius is also capped by this fraction of the
// largest regular polygon that actually fits inside the true cell (computed
// via gnomonic projection and dense sampling). Both values are deliberately
// pinned: changing either silently shrinks or grows every drawn cell, and the
// dense-sampling topology checks in test.mjs already pin their effect on
// radius, so these literals guarantee a change fails loudly here too.
const FIT_R_FRAC = 0.92;
const FIT_MARGIN = 0.96;

/**
 * @param {number} freq subdivision frequency (>=1). Cell count = 10*freq^2 + 2.
 * @returns {Array<object>} One record per cell:
 *   `center` [x,y,z] (outward unit normal), `poly` [[x,y,z]...] (ordered ring of corners),
 *   `r` (mean center-to-corner distance), `neighbors` [indices] of cells sharing an edge
 *   (6 for hexagons, 5 for pentagons), `pent` boolean, `frame` {u,w} (tangent basis),
 *   and `radius` (fitted drawn radius).
 * `frame.u` points at ring corner 0 and `frame.w = center × u`; `radius` is the
 * largest regular ring-aligned polygon that fits inside the cell: the inscribed
 * fit scaled by FIT_MARGIN, and never more than FIT_R_FRAC×r (see the fit computation below).
 */
export function buildGoldbergCells(freq) {
  // non-integer freq would silently corrupt the subdivision loops, so reject it
  if (!(Number.isInteger(freq) && freq >= 1)) throw new Error('freq must be an integer >= 1');

  // --- icosahedron (12 verts, 20 faces), all vertices on the unit sphere ---
  const t = (1 + Math.sqrt(5)) / 2;
  const baseV = [
    [-1,  t, 0], [ 1,  t, 0], [-1, -t, 0], [ 1, -t, 0],
    [ 0, -1, t], [ 0,  1, t], [ 0, -1, -t], [ 0,  1, -t],
    [ t,  0, -1], [ t,  0, 1], [-t,  0, -1], [-t,  0, 1],
  ].map(norm);
  const baseF = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
    [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];

  // --- subdivide each face into freq^2 small triangles ---
  // Lattice points are keyed by intrinsic position, not float coordinates:
  // corners by base-vertex index, edge points by (sorted edge, step from the
  // lower-indexed end), interior points by (face, i, j). The same point
  // interpolated from two adjacent faces can differ in the last float bits;
  // float keys would split it into two seam vertices, and quantized keys
  // could in principle merge two distinct points at high freq. Canonical
  // keys create each point exactly once, so shared vertices are identical.
  const vmap = new Map();
  const verts = [];
  const edgeKey = (p, q, k) => (p < q ? `e${p},${q},${k}` : `e${q},${p},${freq - k}`);
  const faces = [];
  const gp = (fi, A, B, C, a, b, c, i, j) => {
    let key;
    if (i === 0 && j === 0) key = 'v' + A;
    else if (i === freq && j === 0) key = 'v' + B;
    else if (i === 0 && j === freq) key = 'v' + C;
    else if (j === 0) key = edgeKey(A, B, i);
    else if (i === 0) key = edgeKey(A, C, j);
    else if (i + j === freq) key = edgeKey(B, C, j);
    else key = `f${fi},${i},${j}`;
    let idx = vmap.get(key);
    if (idx === undefined) {
      idx = verts.length;
      verts.push(norm([
        a[0] + (b[0] - a[0]) * i / freq + (c[0] - a[0]) * j / freq,
        a[1] + (b[1] - a[1]) * i / freq + (c[1] - a[1]) * j / freq,
        a[2] + (b[2] - a[2]) * i / freq + (c[2] - a[2]) * j / freq,
      ]));
      vmap.set(key, idx);
    }
    return idx;
  };
  baseF.forEach(([A, B, C], fi) => {
    const a = baseV[A], b = baseV[B], c = baseV[C];
    for (let i = 0; i < freq; i++) {
      for (let j = 0; j < freq - i; j++) {
        const v00 = gp(fi, A, B, C, a, b, c, i, j), v10 = gp(fi, A, B, C, a, b, c, i + 1, j), v01 = gp(fi, A, B, C, a, b, c, i, j + 1);
        faces.push([v00, v10, v01]);
        if (i + j < freq - 1) {
          const v11 = gp(fi, A, B, C, a, b, c, i + 1, j + 1);
          faces.push([v10, v11, v01]);
        }
      }
    }
  });

  // --- adjacency: vertex->vertex (cell neighbors), vertex->incident face centers ---
  const n = verts.length;
  const nbr = Array.from({ length: n }, () => new Set());
  const incident = Array.from({ length: n }, () => []);
  for (const f of faces) {
    const center = norm([
      verts[f[0]][0] + verts[f[1]][0] + verts[f[2]][0],
      verts[f[0]][1] + verts[f[1]][1] + verts[f[2]][1],
      verts[f[0]][2] + verts[f[1]][2] + verts[f[2]][2],
    ]);
    for (let k = 0; k < 3; k++) {
      const v = f[k];
      nbr[v].add(f[(k + 1) % 3]);
      nbr[v].add(f[(k + 2) % 3]);
      incident[v].push(center);
    }
  }

  // --- dual: each geodesic vertex becomes a cell; its corners are the
  //     incident face centers, sorted in ring order around the vertex normal ---
  const cells = [];
  for (let v = 0; v < n; v++) {
    const nv = verts[v];
    // Pick the coordinate axis least aligned with the normal: the smallest
    // |component| guarantees |dot(up, nv)| <= 1/sqrt(3), so the projection
    // onto the tangent plane is never near zero (no axis-aligned singularity).
    // This is more robust than a fixed 0.9 threshold.
    const up_x = Math.abs(nv[0]), up_y = Math.abs(nv[1]), up_z = Math.abs(nv[2]);
    let up;
    if (up_x < up_y && up_x < up_z) up = [1, 0, 0];
    else if (up_y < up_z) up = [0, 1, 0];
    else up = [0, 0, 1];
    let u = sub(up, [nv[0] * dot(up, nv), nv[1] * dot(up, nv), nv[2] * dot(up, nv)]);
    u = norm(u);
    const w = cross(nv, u);
    const poly = incident[v]
      .map((c) => ({ c, a: Math.atan2(dot(c, w), dot(c, u)) }))
      .sort((p, q) => p.a - q.a)
      .map((o) => o.c);
    const center = norm(poly.reduce((s, p) => [s[0] + p[0], s[1] + p[1], s[2] + p[2]], [0, 0, 0]));
    const r = poly.reduce((s, p) => s + dist(p, center), 0) / poly.length;

    // --- flat (tangent-plane) placement, aligned with the ring ---
    // Gnomonic projection: a great-circle edge maps to a straight line, so the
    // spherical cell becomes a straight-sided polygon in (u, w) and planar
    // containment is exact. u points at ring corner 0 and the polygon is drawn
    // with corner k at angle k·2π/n from u, so it is rotated to match the cell.
    const u0 = norm(sub(poly[0], center.map((x) => x * dot(poly[0], center))));
    const w0 = cross(center, u0);
    const ring = poly.map((p) => { const k = 1 / dot(p, center); return [dot(p, u0) * k, dot(p, w0) * k]; });
    const radiusAt = (theta) => {
      const dx = Math.cos(theta), dy = Math.sin(theta);
      let best = Infinity;
      for (let k = 0; k < ring.length; k++) {
        const a = ring[k], b = ring[(k + 1) % ring.length];
        const ex = b[0] - a[0], ey = b[1] - a[1];
        const den = dx * ey - dy * ex;
        if (Math.abs(den) < 1e-12) continue;
        const t = (a[0] * ey - a[1] * ex) / den;
        const s = (a[0] * dy - a[1] * dx) / den;
        // a ray aimed at a shared ring corner lands at s ≈ 1 on one edge and
        // s ≈ 0 on the next; strict bounds would reject both and silently drop
        // the constraint, so allow float error at the endpoints
        if (t > 0 && s >= -1e-9 && s <= 1 + 1e-9) best = Math.min(best, t);
      }
      return best;
    };
    // largest regular ring-aligned polygon that stays inside the cell: its
    // corners and edge midpoints are the extreme points
    let fit = Infinity;
    for (let k = 0; k < ring.length; k++) {
      const th = (k / ring.length) * 2 * Math.PI;
      fit = Math.min(fit, radiusAt(th), radiusAt(th + Math.PI / ring.length) / Math.cos(Math.PI / ring.length));
    }
    const scale = Math.min(r * FIT_R_FRAC, fit * FIT_MARGIN);

    cells.push({
      center, poly, r, neighbors: [...nbr[v]], pent: nbr[v].size === 5,
      frame: { u: u0, w: w0 }, radius: scale,
    });
  }
  return cells;
}
