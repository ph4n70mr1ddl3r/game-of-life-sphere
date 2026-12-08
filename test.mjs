// Unit tests for geodesic.js — run with `npm test` (no dependencies).
// Verifies the structural invariants of the Goldberg polyhedron builder:
//   · cell count is exactly 10·freq² + 2
//   · exactly 12 pentagons, everything else hexagonal
//   · adjacency is symmetric, self-free, in-range, and matches polygon size
//   · every cell ring is a simple (non-self-intersecting) polygon on the sphere
//   · centers lie on the unit sphere
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGoldbergCells } from './geodesic.js';

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Is the ring (projected to the tangent plane at the cell center) a simple polygon? */
function isSimpleRing(poly, center) {
  const up = Math.abs(center[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const d = (up[0] * center[0] + up[1] * center[1] + up[2] * center[2]);
  let u = [up[0] - d * center[0], up[1] - d * center[1], up[2] - d * center[2]];
  const l = Math.hypot(...u);
  u = u.map((x) => x / l);
  const w = [
    center[1] * u[2] - center[2] * u[1],
    center[2] * u[0] - center[0] * u[2],
    center[0] * u[1] - center[1] * u[0],
  ];
  const flat = poly.map((p) => [
    (p[0] - center[0]) * u[0] + (p[1] - center[1]) * u[1] + (p[2] - center[2]) * u[2],
    (p[0] - center[0]) * w[0] + (p[1] - center[1]) * w[1] + (p[2] - center[2]) * w[2],
  ]);
  const crosses = (i, j) => {
    const [p1, p2, p3, p4] = [flat[i], flat[(i + 1) % flat.length], flat[j], flat[(j + 1) % flat.length]];
    const d1x = p2[0] - p1[0], d1y = p2[1] - p1[1], d2x = p4[0] - p3[0], d2y = p4[1] - p3[1];
    const den = d1x * d2y - d1y * d2x;
    if (Math.abs(den) < 1e-12) return false;
    const t = ((p3[0] - p1[0]) * d2y - (p3[1] - p1[1]) * d2x) / den;
    const s = ((p3[0] - p1[0]) * d1y - (p3[1] - p1[1]) * d1x) / den;
    return t > 1e-9 && t < 1 - 1e-9 && s > 1e-9 && s < 1 - 1e-9;
  };
  const n = flat.length;
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      if (j === (i + 1) % n || i === (j + 1) % n) continue;
      if (crosses(i, j)) return false;
    }
  return true;
}

test('throws on invalid frequency', () => {
  assert.throws(() => buildGoldbergCells(0), /freq/);
  assert.throws(() => buildGoldbergCells(-2), /freq/);
  assert.throws(() => buildGoldbergCells(NaN), /freq/);
});

for (const freq of [1, 2, 3, 4, 5, 6, 7, 8]) {
  test(`freq ${freq}: topology invariants`, () => {
    const cells = buildGoldbergCells(freq);
    const N = cells.length;

    // exactly 10·freq² + 2 cells, exactly 12 of them pentagons
    assert.equal(N, 10 * freq * freq + 2);
    assert.equal(cells.filter((c) => c.pent).length, 12);
    assert.ok(cells.every((c) => c.pent === (c.neighbors.length === 5)));
    assert.ok(cells.every((c) => c.poly.length === c.neighbors.length));

    // adjacency: in range, no self-loops, symmetric
    const nbrSet = new Set();
    for (let i = 0; i < N; i++) {
      assert.ok(cells[i].neighbors.length === 5 || cells[i].neighbors.length === 6);
      for (const j of cells[i].neighbors) {
        assert.ok(j >= 0 && j < N && j !== i);
        nbrSet.add(i < j ? `${i},${j}` : `${j},${i}`);
        assert.ok(cells[j].neighbors.includes(i), `adjacency not symmetric: ${i} -> ${j}`);
      }
    }
    // every edge shared by exactly 2 cells: |V|·6 - 12 = 2·|E|
    assert.equal(nbrSet.size, (6 * N - 12) / 2);

    // geometry: centers on the unit sphere, rings are simple polygons
    for (const c of cells) {
      assert.ok(Math.abs(Math.hypot(...c.center) - 1) < 1e-9);
      assert.ok(c.r > 0);
      assert.ok(isSimpleRing(c.poly, c.center), 'cell ring is not a simple polygon');
      for (const p of c.poly) assert.ok(Math.abs(dist(p, c.center) - c.r) < c.r * 0.35);
    }
  });
}
