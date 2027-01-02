// Unit tests for geodesic.js + sim.js — run with `npm test` (no dependencies).
// (Header list below is the full invariant catalog; keep it in sync when adding checks.)
// Verifies the structural invariants of the Goldberg polyhedron builder, and
// the pure simulation rules (parseRule / stepGeneration / ruleMasks):
//   · rule bitmasks agree with the Sets stepGeneration reads by count
//     (equivalence over every neighbor count; timing is informational only)
//   · cell count is exactly 10·freq² + 2
//   · exactly 12 pentagons, everything else hexagonal
//   · adjacency is symmetric, self-free, unique, in-range, and matches polygon size
//   · adjacent cell centers lie within the sum of their circumradii (geometric, not just
//     topological, adjacency)
//   · for freq >= 2, no two pentagons are edge-adjacent
//   · every cell ring is a simple (non-self-intersecting) polygon on the sphere
//   · centers and ring corners lie on the unit sphere, and `r` equals the mean
//     chord distance from the center to the ring corners
//   · cell frames are orthonormal and right-handed (u × w = center), so makeBasis in main.js
//     orients ring-aligned without mirroring
//   · the flat drawn cell (ring-aligned, fitted radius) stays inside its true cell
//   · non-integer / invalid frequencies are rejected
//   · main.js / sim.js / geodesic.js / smoke.mjs parse under node --check and
//     package.json's scripts point at real files
//   · index.html stays consistent with main.js/sim.js (ids, rule presets +
//     labels, resolution labels, initial slider labels + slider/resolution
//     ranges vs README, exactly-one-selected rules and resolutions,
//     theme-color vs scene background, HISTORY_MAX vs
//     README, capture-phase boot error handler, mouse-click blur, initial
//     #play label vs the playing default, keydown shortcut gating (modifier/
//     repeat skip + focused form controls), reduced-motion uncheck of
//     auto-rotate, import-map paths resolvable,
//     seam-shell ordering + stylesheet touch-action, tabbable WebGL canvas
//     (prepended as the first tab stop) + its focus ring + pointerdown focus,
//     FIT_R_FRAC/FIT_MARGIN fit caps,
//     vendored-addon import closure, shared-material disposal, paintAt
//     front-facing guards (geometry-local face.normal lifted through the
//     per-instance matrix; no separate hit.distance guard), paintAt
//     group-matrix refresh + world-space fallback + sphere-silhouette guard,
//     paintAt pose refresh,
//     press-point tap coordinates + exact visible-cap fallback test,
//     capture-loss clearance, context-loss recovery,
//     clear shortcut + hint sync, keyboard +/- zoom, reseed/clear acc reset,
//     no dead manifest, dvh panel sizing,
//     idle-skip (paused or between steps) + step-banking + non-negative dt
//     clamp + visibility guard,
//     sparkline width guard,
//     tap-vs-drag slop gating (fixed 6px/10px slop, no cell-size scaling),
//     wheel deltaMode normalization + pinch baseline reset on last-pointer
//     lift, camera gestures only flag viewDirty when
//     the pose actually changes (zero delta / clamp bounds do not repaint),
//     composer MSAA target + startup resize sizing + guarded DPR sync,
//     shared devicePixelRatio fallback + window-resize sparkline sizing,
//     hint overlay click-through, context-loss notice pill, auxiliary-button
//     pointer guard, paintAt sparkline endpoint sync, sparkline
//     aria-describedby, boot dismissal gated on live context, boot error
//     handler scoping, smoke-server traversal guard + Chromium cache layouts)
//   · sparkline canvas: fill under the line (stroke before close/fill) and the
//     dynamic aria-label naming HISTORY_MAX, sim-state arrays re-allocated per
//     rebuild (bare declaration, allocated to N in buildWorld)
//   · vendored three.js revision matches the version the docs claim, and
//     every vendored file is byte-identical to three@0.170.0 (SHA-256 pin)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { buildGoldbergCells } from './geodesic.js';
import { parseRule, stepGeneration, ruleMasks } from './sim.js';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// ---------------- simulation rules (sim.js) ----------------

test('parseRule parses B/S counts, including empty sides', () => {
  assert.deepEqual(parseRule('B2/S34'), { B: new Set([2]), S: new Set([3, 4]) });
  assert.deepEqual(parseRule('B2/S'), { B: new Set([2]), S: new Set() });
  assert.deepEqual(parseRule('B/S0'), { B: new Set(), S: new Set([0]) });
  // duplicated digits collapse in the Set — harmless, and pinned so a future
  // strictness change is deliberate rather than accidental
  assert.deepEqual(parseRule('B22/S334'), { B: new Set([2]), S: new Set([3, 4]) });
  assert.deepEqual(parseRule('B/S'), { B: new Set(), S: new Set() });
});

test('parseRule rejects malformed rules', () => {
  for (const bad of ['', 'B2S34', 'b2/s34', 'B9/S0', 'B2/s34', '2/34', 'B2/S34 ', ' B2/S34', 'B2/S34\n', 'B/S0x']) {
    assert.throws(() => parseRule(bad), /bad rule/, `should reject ${JSON.stringify(bad)}`);
  }
});

// stepper calls take ruleMasks(parseRule(...)) — main.js caches those masks
// and passes them per step; the tiny helper here keeps the call sites short
const masks = (s) => ruleMasks(parseRule(s));

test('stepGeneration applies B/S, ages survivors, returns population', () => {
  // 4 cells in a ring (each cell has 6 neighbors on the real sphere; here we
  // use a small hand-built graph — the stepper only reads `neighbors`)
  const cells = [0, 1, 2, 3].map((i) => ({ neighbors: [0, 1, 2, 3].filter((j) => j !== i) }));
  const alive = new Uint8Array([1, 1, 0, 0]);
  const age = new Uint16Array([5, 1, 0, 0]);
  const scratch = new Uint8Array(4);

  // B2/S34: cells 0,1 have 1 live neighbor (die), cells 2,3 have 2 (born)
  let { B, S } = masks('B2/S34');
  let pop = stepGeneration(cells, alive, age, scratch, B, S);
  assert.equal(pop, 2);
  assert.deepEqual([...alive], [0, 0, 1, 1]);
  assert.deepEqual([...age], [0, 0, 1, 1]); // newborns enter at age 1, dead reset to 0

  // Seeds (B2/S): the two live cells have 1 neighbor each (die); the dead
  // ones have 2 live neighbors (born) — the pair oscillates
  ({ B, S } = masks('B2/S'));
  pop = stepGeneration(cells, alive, age, scratch, B, S);
  assert.equal(pop, 2);
  assert.deepEqual([...alive], [1, 1, 0, 0]);
});

test('stepGeneration applies pentagons (5 neighbors) the same counts', () => {
  // one pentagon (index 0, five neighbors) surrounded by five hexagons that
  // are each adjacent to the pentagon and two of the other ring cells — a
  // minimal stand-in for pentagon birth at exactly 5 live neighbors
  const cells = [0, 1, 2, 3, 4, 5].map((i) => ({ neighbors:
    i === 0 ? [1, 2, 3, 4, 5] : [0, 1 + (i % 5), 1 + ((i + 1) % 5)] }));
  const alive = new Uint8Array([0, 1, 1, 1, 1, 1]);
  const age = new Uint16Array([0, 1, 1, 1, 1, 1]);
  const scratch = new Uint8Array(6);
  // B5/S: the pentagon has 5 live neighbors (born); each ring cell has 3 live
  // neighbors (the pentagon is dead, the two ring partners live) and nothing
  // survives under S—
  const { B, S } = masks('B5/S');
  const pop = stepGeneration(cells, alive, age, scratch, B, S);
  assert.equal(pop, 1);
  assert.deepEqual([...alive], [1, 0, 0, 0, 0, 0]);
  assert.deepEqual([...age], [1, 0, 0, 0, 0, 0]);
});

test('stepGeneration clamps age instead of wrapping the Uint16', () => {
  const cells = [{ neighbors: [] }];
  const alive = new Uint8Array([1]);
  const age = new Uint16Array([0xffff]);
  const scratch = new Uint8Array(1);
  // B/S0 with no neighbors: the live cell survives forever
  const { B, S } = masks('B/S0');
  const pop = stepGeneration(cells, alive, age, scratch, B, S);
  assert.equal(pop, 1);
  assert.equal(age[0], 0xffff); // would be 0 (newborn-bright) if it had wrapped
});

test('ruleMasks agree with the Sets over every neighbor count (0–8)', () => {
  // The stepper reads masks by bit test; this pins the conversion so a
  // bit-order slip is caught: for every preset, every count 0–8, the mask
  // bit must say exactly what Set membership says.
  for (const s of [
    'B2/S34', 'B3/S23', 'B36/S23', 'B3678/S34678', 'B2/S', 'B3/S12345', 'B3/S45678', 'B/S0', 'B/S',
  ]) {
    const rule = parseRule(s);
    const { B, S } = ruleMasks(rule);
    for (let c = 0; c <= 8; c++) {
      assert.equal((B >> c) & 1, rule.B.has(c) ? 1 : 0, `${s}: B bit ${c}`);
      assert.equal((S >> c) & 1, rule.S.has(c) ? 1 : 0, `${s}: S bit ${c}`);
    }
  }
});

test('stepGeneration over the real freq-6 sphere (informational timing + regression pin)', () => {
  // Timing on a shared runner is noisy, so this asserts nothing about speed —
  // the duration shows up in the runner report so a future perf regression
  // (e.g. someone reverting to Set lookups per cell) is visible there. What it
  // does pin is the long-run population: a stepper that silently does nothing
  // (or drifts) shows up as a wrong count, not a >= 0 tautology.
  const cells = buildGoldbergCells(6);
  const rule = parseRule('B2/S34');
  const { B, S } = ruleMasks(rule);
  const N = cells.length;
  const alive = new Uint8Array(N), age = new Uint16Array(N), scratch = new Uint8Array(N);
  for (let i = 0; i < N; i += 5) alive[i] = 1;
  const t0 = performance.now();
  for (let g = 0; g < 2000; g++) stepGeneration(cells, alive, age, scratch, B, S);
  const ms = performance.now() - t0;
  assert.ok(ms > 0); // reachable for readers; the runner reports the duration
  assert.equal(alive.reduce((s, a) => s + a, 0), 12,
    'population after 2000 gens of B2/S34 from the every-5th seed — a drift here means the stepper changed behavior');
});

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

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
  assert.throws(() => buildGoldbergCells(2.5), /freq/);
  assert.throws(() => buildGoldbergCells('6'), /freq/);
});

// pentagon centers are the original icosahedron vertices; for freq >= 2 the
// subdivision puts at least one interior vertex on every original edge, so no
// two of them can ever be edge-adjacent
for (const freq of [2, 3, 5, 8]) {
  test(`freq ${freq}: pentagons are isolated from each other`, () => {
    const cells = buildGoldbergCells(freq);
    for (const c of cells) {
      if (!c.pent) continue;
      assert.ok(c.neighbors.every((j) => !cells[j].pent), 'two pentagons are adjacent');
    }
  });
}

for (const freq of [1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 16, 20]) {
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

    // geometry: centers and ring corners on the unit sphere, neighbors unique,
    // rings are simple polygons, adjacent centers actually close together
    for (const c of cells) {
      assert.equal(new Set(c.neighbors).size, c.neighbors.length, 'duplicate neighbor');
      assert.ok(Math.abs(Math.hypot(...c.center) - 1) < 1e-9);
      assert.ok(c.r > 0);
      // r is documented as the mean chord distance from the center to the
      // ring corners — pin the definition itself, not just that all corners
      // sit near some common radius
      const meanR = c.poly.reduce((s, p) => s + dist(p, c.center), 0) / c.poly.length;
      assert.ok(Math.abs(c.r - meanR) <= c.r * 1e-12,
        `r ${c.r} is not the mean chord distance to ring corners ${meanR}`);
      assert.ok(isSimpleRing(c.poly, c.center), 'cell ring is not a simple polygon');
      for (const j of c.neighbors) {
        // topologically adjacent cells share two ring corners, so their centers
        // must lie within each other's reach — catches geometry that is
        // topologically valid but spatially corrupt
        assert.ok(dist(c.center, cells[j].center) < c.r + cells[j].r,
          'adjacent cell centers farther than the sum of their radii');
      }
      for (const p of c.poly) {
        assert.ok(Math.abs(Math.hypot(...p) - 1) < 1e-9, 'ring corner off the unit sphere');
        assert.ok(Math.abs(dist(p, c.center) - c.r) < c.r * 0.35);
      }
    }

    // manifold: every ring corner is shared by exactly 3 cells (dual face centers).
    // A shared corner is the same face-center array in geodesic.js (computed
    // once per face), so its coordinates are bit-identical across the 3
    // incident cells (and after main.js spreads them into fresh Vector3s).
    // Quantized keys at 1e7 (the same scale as main.js's seam keys) identify
    // those identical corners without merging distinct ones; the quantization
    // is defensive tolerance, matching the seam dedup, not a requirement.
    const cornerUse = new Map();
    for (const c of cells)
      for (const p of c.poly) {
        const k = p.map((x) => Math.round(x * 1e7)).join(',');
        cornerUse.set(k, (cornerUse.get(k) || 0) + 1);
      }
    for (const [k, uses] of cornerUse) assert.equal(uses, 3, `corner ${k} shared by ${uses} cells`);

    // every edge turns counter-clockwise around the outward normal
    for (let i = 0; i < N; i++) {
      const P = cells[i].poly, n = P.length;
      for (let k = 0; k < n; k++) {
        const a = P[k], b = P[(k + 1) % n];
        assert.ok(dot(cross(a, b), cells[i].center) > 0, `ring ${i} is wound clockwise`);
      }
    }

    // the neighbor list must be exactly the ring-derived edge relation: two cells
    // are adjacent iff their rings share two corners, and adjacent cells share
    // exactly one edge (all-pairs is O(N^2), so only the cheap sizes run it)
    const sameCorner = (a, b) => dist(a, b) < 1e-9;
    if (N <= 252) {
      for (let i = 0; i < N; i++) {
        const P = cells[i].poly, n = P.length;
        for (let j = i + 1; j < N; j++) {
          const Q = cells[j].poly;
          const idxP = P.map((p, k) => (Q.some((q) => sameCorner(p, q)) ? k : -1)).filter((k) => k >= 0);
          const adjacent = idxP.length === 2 &&
            ((idxP[1] - idxP[0] + n) % n === 1 || (idxP[0] - idxP[1] + n) % n === 1);
          assert.equal(adjacent, cells[i].neighbors.includes(j),
            `neighbor list disagrees with ring geometry for ${i},${j}`);
        }
      }
    } else {
      for (let i = 0; i < N; i++)
        for (const j of cells[i].neighbors)
          if (j > i) {
            const shared = cells[i].poly.filter((p) => cells[j].poly.some((q) => sameCorner(p, q))).length;
            assert.equal(shared, 2, `edge cells ${i},${j} share ${shared} corners`);
          }
    }

    // the flat drawn cell must lie inside the true spherical cell. Cells tile
    // the sphere, so containment also guarantees adjacent drawn cells cannot
    // overlap. The frame is ring-aligned (u points at ring corner 0) and the
    // fitted radius is the largest regular polygon that fits, so corners and
    // edge midpoints are the extreme points to check.
    for (let i = 0; i < N; i++) {
      const c = cells[i];
      const n = c.poly.length;
      const { u, w } = c.frame;
      assert.ok(Math.abs(dot(u, c.center)) < 1e-12, 'frame u is not tangent');
      assert.ok(Math.abs(dot(w, c.center)) < 1e-12, 'frame w is not tangent');
      assert.ok(Math.abs(dot(u, w)) < 1e-12, 'frame is not orthogonal');
      // right-handed: main.js builds the basis (u, w, n) via makeBasis, so a
      // mirrored frame (u × w = −center) would flip every drawn cell without
      // breaking orthonormality — pin the handedness, not just orthogonality
      const uxw = cross(u, w);
      assert.ok(Math.abs(uxw[0] - c.center[0]) < 1e-12 &&
                Math.abs(uxw[1] - c.center[1]) < 1e-12 &&
                Math.abs(uxw[2] - c.center[2]) < 1e-12,
        'frame is left-handed (u × w ≠ center)');
      assert.ok(dot(u, c.poly[0]) > 0, 'frame u does not point at ring corner 0');
      assert.ok(c.radius > 0);
      // spherical half-spaces dot(a × b, p) >= 0 define the convex cell ring
      const inside = (p) => {
        for (let k = 0; k < n; k++) {
          const a = c.poly[k], b = c.poly[(k + 1) % n];
          assert.ok(dot(cross(a, b), p) >= -1e-9, `drawn cell ${i} pokes outside its true cell`);
        }
      };
      for (let k = 0; k < n; k++) {
        for (const t of [0, 0.5, 1]) { // corners and edge midpoint
          const th = ((k + t) / n) * Math.PI * 2;
          const rr = t === 0.5 ? c.radius * Math.cos(Math.PI / n) : c.radius;
          // the half-space test is a cone condition, so no normalization needed
          inside([
            c.center[0] + Math.cos(th) * rr * u[0] + Math.sin(th) * rr * w[0],
            c.center[1] + Math.cos(th) * rr * u[1] + Math.sin(th) * rr * w[1],
            c.center[2] + Math.cos(th) * rr * u[2] + Math.sin(th) * rr * w[2],
          ]);
        }
      }

      // dense boundary containment: corners and midpoints alone do not prove
      // the whole drawn edge stays inside — sample the drawn polygon boundary
      // (t along each edge) against every spherical half-space of the true cell
      for (let k = 0; k < n; k++) {
        const th1 = (k / n) * 2 * Math.PI, th2 = ((k + 1) / n) * 2 * Math.PI;
        for (const t of [0.25, 0.5, 0.75]) {
          const x = Math.cos(th1) * c.radius + (Math.cos(th2) - Math.cos(th1)) * c.radius * t;
          const y = Math.sin(th1) * c.radius + (Math.sin(th2) - Math.sin(th1)) * c.radius * t;
          inside([
            c.center[0] + x * u[0] + y * w[0],
            c.center[1] + x * u[1] + y * w[1],
            c.center[2] + x * u[2] + y * w[2],
          ]);
        }
      }

      // the drawn radius must be exactly the smaller of the two fitted caps:
      // the FIT_R_FRAC (0.92) × mean-circumradius cap — pinned literally below
      // so a change to the constant fails here, not silently — and FIT_MARGIN
      // (0.96) × the true inscribed regular-polygon radius. That radius is
      // computed independently here by dense sampling of the ring boundary in
      // gnomonic coordinates (great-circle edges are straight there): at angle
      // th the regular polygon reaches R·cos(π/n)/cos(sector − π/n), where
      // sector is th's offset within its corner-to-corner wedge, so
      // R ≤ radiusAt(th)·cos(sector − π/n)/cos(π/n). The check is two-sided
      // (equality within 1e-9 relative) so shrinking either cap — which a
      // one-sided ≤ would wave through — fails here too; a dense-sampled
      // fitTrue can only overestimate the true inscribed radius, so a radius
      // built from the exact fit matches dense sampling to float precision.
      const ring = c.poly.map((p) => {
        const k = 1 / dot(p, c.center);
        return [dot(p, u) * k, dot(p, w) * k];
      });
      const radiusAt = (th) => {
        const dx = Math.cos(th), dy = Math.sin(th);
        let best = Infinity;
        for (let k = 0; k < n; k++) {
          const a = ring[k], b = ring[(k + 1) % n];
          const ex = b[0] - a[0], ey = b[1] - a[1];
          const den = dx * ey - dy * ex;
          if (Math.abs(den) < 1e-12) continue;
          const t = (a[0] * ey - a[1] * ex) / den;
          const s = (a[0] * dy - a[1] * dx) / den;
          // endpoint slack, as in geodesic.js: a ray aimed at a shared ring
          // corner lands at s ≈ 1 on one edge and s ≈ 0 on the next — strict
          // bounds would silently drop the tightest (corner) constraint
          if (t > 0 && s >= -1e-9 && s <= 1 + 1e-9) best = Math.min(best, t);
        }
        return best;
      };
      const wedge = (2 * Math.PI) / n;
      let fitTrue = Infinity;
      const SAMPLES = 720;
      for (let s = 0; s < SAMPLES; s++) {
        const th = (s / SAMPLES) * 2 * Math.PI;
        const sector = ((th % wedge) + wedge) % wedge;
        fitTrue = Math.min(fitTrue, radiusAt(th) * Math.cos(sector - Math.PI / n) / Math.cos(Math.PI / n));
      }
      const expectedRadius = Math.min(c.r * 0.92, fitTrue * 0.96);
      assert.ok(Math.abs(c.radius - expectedRadius) <= expectedRadius * 1e-9,
        `drawn cell ${i} radius ${c.radius} is not the fitted min(0.92·r, 0.96·fit) = ${expectedRadius} (dense fit ${fitTrue})`);
    }
  });
}

// ---------------- markup consistency (index.html <-> main.js/sim.js) ----------------
// index.html is the source of truth for initial control values and main.js
// reads its defaults from the DOM, so drift between the two files is a real
// bug class (a renamed id breaks startup; a wrong cell-count label lies to
// the user). These checks pin the cross-file contract without a browser.

const readText = async (f) => readFile(new URL(f, import.meta.url), 'utf8');

test('every id main.js looks up exists in index.html', async () => {
  const [html, main] = await Promise.all([readText('./index.html'), readText('./main.js')]);
  const used = new Set([...main.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]));
  assert.ok(used.size >= 10, 'sanity: id scan found the expected lookups');
  for (const id of used) assert.ok(html.includes(`id="${id}"`), `main.js uses #${id}, missing from index.html`);
  // the boot overlay is queried by getElementById, not $()
  assert.ok(main.includes("getElementById('boot')"));
  assert.ok(html.includes('id="boot"'));
});

test('every rule preset in index.html parses', async () => {
  const html = await readText('./index.html');
  const rules = [...html.matchAll(/<option value="(B[^"]*)" selected>/g)].map((m) => m[1]);
  const all = [...html.matchAll(/<option value="(B[^"]*)"(?: selected)?>/g)].map((m) => m[1]);
  assert.ok(rules.length >= 1, 'sanity: found the selected rule');
  assert.equal(new Set(all).size, all.length, 'duplicate rule preset values');
  for (const r of all) assert.doesNotThrow(() => parseRule(r), `rule preset ${r} does not parse`);
  // labels must name their own rule and not end in a dangling separator
  // (e.g. the old "Seeds — B2/S—" typo)
  const labels = [...html.matchAll(/<option value="(B[^"]*)"(?: selected)?>([^<]+)<\/option>/g)];
  assert.equal(labels.length, all.length, 'sanity: found a label for every rule preset');
  for (const [, value, label] of labels) {
    assert.ok(label.includes(value), `rule preset label "${label}" should name ${value}`);
    assert.ok(!/—\s*$/.test(label), `rule preset label "${label}" has a dangling dash`);
  }
  // exactly one selected — a second `selected` silently makes the browser
  // pick the last, and the README's "Default is Hex Life B2/S34" would lie
  assert.equal(rules.length, 1, `expected exactly one selected rule preset, found ${rules.length}`);
  assert.equal(rules[0], 'B2/S34', 'selected rule must be the documented default B2/S34');
});

test('resolution labels match the true cell counts', async () => {
  const html = await readText('./index.html');
  const resBlock = html.match(/<select id="res">([\s\S]*?)<\/select>/)[1];
  const opts = [...resBlock.matchAll(/<option value="(\d+)"(?: selected)?>([^<]+)<\/option>/g)];
  assert.ok(opts.length >= 5, 'sanity: found the resolution options');
  for (const [, v, label] of opts) {
    const freq = Number(v);
    const m = label.match(/— ([0-9,]+) cells$/);
    assert.ok(m, `resolution label "${label}" should end with "— N cells"`);
    assert.equal(Number(m[1].replace(/,/g, '')), 10 * freq * freq + 2,
      `freq ${freq} label claims ${m[1]} cells, true count is ${10 * freq * freq + 2}`);
  }
  const selected = resBlock.match(/<option value="(\d+)" selected>/);
  assert.ok(selected, 'exactly one resolution should be selected');
  assert.equal([...resBlock.matchAll(/<option value="\d+" selected>/g)].length, 1,
    'a second selected resolution option would silently override the first');
  const main = await readText('./main.js');
  assert.ok(main.includes("buildWorld(+$('res').value)"), 'startup must build the resolution selected in the markup');
});

test('initial play button label mirrors the playing default', async () => {
  // #play is the only markup hint of the initial run state: main.js starts
  // with playing = true and re-syncs the label at startup, so a drifted
  // markup label would flash the wrong state before the module runs (and a
  // changed default would silently keep "Pause" on screen until then).
  const [html, main] = await Promise.all([readText('./index.html'), readText('./main.js')]);
  const btn = html.match(/<button type="button" id="play">([^<]+)<\/button>/);
  assert.ok(btn, 'play button present in markup');
  assert.ok(main.includes('let playing = true,'), 'main.js starts playing');
  assert.equal(btn[1], 'Pause', 'markup label mirrors playing = true');
  assert.ok(main.includes("$('play').textContent = playing ? 'Pause' : 'Play';"),
    'startup syncs the label from playing');
});

test('initial slider labels match their values (markup is the source of truth)', async () => {
  const html = await readText('./index.html');
  const speed = html.match(/<input id="speed"[^>]*value="(\d+)"/);
  const speedLabel = html.match(/<span id="speedval">([^<]+)<\/span>/);
  assert.ok(speed && speedLabel, 'speed slider + label present');
  assert.equal(speedLabel[1], `${speed[1]}/s`);
  const dens = html.match(/<input id="density"[^>]*value="(\d+)"/);
  const densLabel = html.match(/<span id="densityval">([^<]+)<\/span>/);
  assert.ok(dens && densLabel, 'density slider + label present');
  assert.equal(densLabel[1], `${dens[1]}%`);
});

test('slider and resolution ranges match the README', async () => {
  // The README states the panel ranges in prose while index.html carries the
  // real min/max; drift means the docs lie (and MAX_STEPS_PER_FRAME's comment
  // assumes stepsPerSec <= 60), so pin the three ranges pairwise. The README
  // wraps these phrases across lines, so compare against whitespace-flattened
  // text.
  const [html, readme] = await Promise.all([readText('./index.html'), readText('./README.md')]);
  const flat = readme.replace(/\s+/g, ' ');
  const speed = html.match(/<input id="speed"[^>]*min="(\d+)"[^>]*max="(\d+)"/);
  assert.ok(speed, 'speed slider min/max found');
  assert.ok(flat.includes(`speed (${speed[1]}–${speed[2]} steps/s)`),
    `README should describe the speed range as ${speed[1]}–${speed[2]} steps/s`);
  const dens = html.match(/<input id="density"[^>]*min="(\d+)"[^>]*max="(\d+)"/);
  assert.ok(dens, 'density slider min/max found');
  assert.ok(flat.includes(`seed density (${dens[1]}–${dens[2]}%`),
    `README should describe the seed density range as ${dens[1]}–${dens[2]}%`);
  const resBlock = html.match(/<select id="res">([\s\S]*?)<\/select>/)[1];
  const freqs = [...resBlock.matchAll(/<option value="(\d+)"/g)].map((m) => Number(m[1]));
  const minF = Math.min(...freqs), maxF = Math.max(...freqs);
  const cells = (f) => 10 * f * f + 2;
  assert.ok(flat.includes(`resolution (${cells(minF)}–${cells(maxF)} cells`),
    `README should describe the resolution range as ${cells(minF)}–${cells(maxF)} cells`);
  assert.ok(flat.includes(`panel offers ${minF}–${maxF}`),
    `README should describe the panel frequency range as ${minF}–${maxF}`);
});

test('vendored three.js revision matches index.html/README/version comment', async () => {
  const [threeSrc, html, readme] = await Promise.all([
    readText('./vendor/three.module.js'), readText('./index.html'), readText('./README.md'),
  ]);
  const rev = threeSrc.match(/REVISION = '(\d+)'/);
  assert.ok(rev, 'sanity: found REVISION in vendored three.module.js');
  const r = rev[1];
  assert.ok(html.includes(`three.js r${r} vendored`), `index.html should name vendored three.js r${r}`);
  assert.ok(readme.includes(`three.js r${r}`), `README should name vendored three.js r${r}`);
});

test('package.json scripts point at real files', async () => {
  const pkg = JSON.parse(await readText('./package.json'));
  assert.equal(pkg.scripts.test, 'node --test test.mjs');
  assert.equal(pkg.scripts.smoke, 'node smoke.mjs');
  await assert.doesNotReject(readText('./test.mjs'));
  await assert.doesNotReject(readText('./smoke.mjs'));
  assert.match(pkg.scripts.start, /http\.server/);
});

test('main.js resizes the sparkline canvas on window resize', async () => {
  // A resized backing store without a redraw leaves a stretched frame; the
  // resize handler must call sizeSpark (which flags sparkDirty) and mark the
  // view dirty so the idle-skip doesn't swallow the repaint.
  const main = await readText('./main.js');
  assert.ok(main.includes('sizeSpark();'), 'onResize must call sizeSpark');
  assert.ok(main.includes("window.addEventListener('resize', onResize)"));
});

test('main.js parses cleanly (node --check, as CI does)', () => {
  // npm test only imports geodesic.js/sim.js; this keeps a syntax error in
  // main.js from slipping past local runs (CI already checks it).
  const here = fileURLToPath(new URL('.', import.meta.url));
  for (const f of ['main.js', 'sim.js', 'geodesic.js', 'smoke.mjs']) {
    assert.doesNotThrow(() => execFileSync(process.execPath, ['--check', f], { cwd: here, stdio: 'pipe' }), `${f} should parse`);
  }
});

test('main.js wires controls with addEventListener, never on* assignment', async () => {
  // addEventListener attaches without overwriting any existing handler; pin
  // the listener form so on* assignment (which replaces a prior handler)
  // cannot creep back in.
  const main = await readText('./main.js');
  assert.ok(!/\.on[a-zA-Z]+\s*=(?!=)/.test(main), 'no on* property assignment in main.js');
  for (const id of ['play', 'step', 'rand', 'clear', 'rule', 'speed', 'density', 'res']) {
    assert.ok(main.includes(`$('${id}').addEventListener(`), `#${id} should use addEventListener`);
  }
  // Mouse-clicked buttons must blur back to <body>, else the BUTTON-focus
  // keydown skip (see the handler) swallows s/r/→ until the user clicks
  // elsewhere; keyboard activation (detail === 0) must keep focus.
  assert.ok(main.includes("const blurAfterMouseClick = (e) => { if (e.detail > 0) e.currentTarget.blur(); };"),
    'mouse-click blur helper present');
  assert.equal((main.match(/blurAfterMouseClick\(e\)/g) || []).length, 4,
    'all four panel buttons blur after a mouse click');
});

test('cross-file constants stay in sync (theme color, sparkline window, boot error capture)', async () => {
  // These literals live in two files each; drift is invisible at runtime
  // (a mismatched theme color flashes the wrong chrome, a changed
  // HISTORY_MAX silently contradicts the README) so pin them pairwise.
  const [html, main, readme] = await Promise.all([
    readText('./index.html'), readText('./main.js'), readText('./README.md'),
  ]);
  const theme = html.match(/<meta name="theme-color" content="(#[0-9a-fA-F]{6})">/);
  assert.ok(theme, 'theme-color meta present');
  const bg = main.match(/scene\.background = new THREE\.Color\((0x[0-9a-fA-F]+)\)/);
  assert.ok(bg, 'scene background found in main.js');
  assert.equal(theme[1].toLowerCase(), '#' + bg[1].slice(2).toLowerCase(),
    'theme-color must match the WebGL scene background');

  const histMax = main.match(/const HISTORY_MAX = (\d+);/);
  assert.ok(histMax, 'HISTORY_MAX found in main.js');
  assert.ok(readme.includes(`last ${histMax[1]} generations`),
    `README should describe the sparkline as the last ${histMax[1]} generations`);

  // The boot-error listener must be capture-phase: a bubble-phase listener
  // misses module fetch/parse failures (they report on the <script> element
  // with bubbles=false) and the overlay would hang on "loading renderer…".
  assert.ok(/addEventListener\('error'[\s\S]*?\}, true\)/.test(html),
    'boot error handler must listen in the capture phase');
  // ...and scoped to startup failures: an <img>/<link> error reported while
  // the app boots fine must not overwrite the loading message.
  assert.ok(html.includes("t.tagName === 'SCRIPT'"),
    'boot error handler scoped to module-script + window errors');
});

test('import map paths resolve and every three/addons import in main.js exists', async () => {
  const [html, main] = await Promise.all([readText('./index.html'), readText('./main.js')]);
  const im = html.match(/<script type="importmap">([\s\S]*?)<\/script>/);
  assert.ok(im, 'import map present');
  const map = JSON.parse(im[1]);
  assert.ok(map.imports.three.startsWith('./'));
  assert.ok(existsSync(new URL(map.imports.three, import.meta.url)), 'three path resolves');
  assert.ok(map.imports['three/addons/'].endsWith('/'));
  assert.ok(existsSync(new URL(map.imports['three/addons/'], import.meta.url)), 'addons prefix resolves');
  const addonImports = [...main.matchAll(/from 'three\/addons\/([^']+)'/g)].map((m) => m[1]);
  assert.ok(addonImports.length >= 4, 'sanity: found the post-processing imports');
  for (const p of addonImports) {
    const target = new URL(map.imports['three/addons/'] + p, import.meta.url);
    assert.ok(existsSync(target), `three/addons/${p} should exist under the vendored addons prefix`);
    const src = await readFile(target, 'utf8');
    for (const rel of src.matchAll(/(?:from|import) '(\.[^']+)'/g)) {
      // relative imports inside vendored addons stay within vendor/ (and must
      // resolve) — the import map cannot fix a missing sibling file
      const t2 = new URL(rel[1], target);
      assert.ok(existsSync(t2), `${p} imports missing ${rel[1]}`);
    }
  }
});

test('seam shells and touch-action stay ordered (occluder < seams < cells)', async () => {
  // The seam lines must sit strictly between the occluder sphere and the
  // cell plane (r=1): if the seam radius drifted to 1.0 the lines would
  // z-fight the flat cells; at/below the occluder they would be hidden.
  // The seam-key quantization scale (1e7 here, matching main.js) must stay
  // far finer than the smallest corner spacing (freq 20: min edge ~2.5e-2,
  // so 1e7 is ~5 orders of margin) — pin the scale so a future
  // coarsening can't silently merge distinct corners.
  const [html, main] = await Promise.all([readText('./index.html'), readText('./main.js')]);
  const occ = main.match(/SphereGeometry\((0\.\d+),/);
  assert.ok(occ, 'occluder sphere radius found');
  const seam = main.match(/a(?:\.x|\[0\]) \* (0\.\d+), a(?:\.y|\[1\]) \* \1, a(?:\.z|\[2\]) \* \1/);
  assert.ok(seam, 'seam shell radius found (same factor on x/y/z)');
  assert.ok(Number(occ[1]) < Number(seam[1]) && Number(seam[1]) < 1,
    `occluder ${occ[1]} < seams ${seam[1]} < cell plane 1`);
  assert.ok(main.includes('1e7'), 'seam keys quantized at 1e7 (see header note)');
  // touch-action:none lives in the stylesheet (never el.style) so CSS is the
  // single source of truth and applies the moment main.js inserts the id'd
  // canvas; the sparkline canvas keeps the default (auto) behavior.
  assert.ok(/canvas#gl \{ touch-action:none/.test(html),
    'stylesheet touch-action:none on the WebGL canvas (single source of truth)');
  assert.ok(!/canvas \{[^}]*touch-action/.test(html),
    'bare canvas rule carries no touch-action (only #gl owns gestures; #spark keeps auto)');
  assert.ok(/canvas#spark \{ touch-action:auto/.test(html),
    'sparkline canvas exempted from touch-action:none');
});

test('WebGL canvas is tabbable with an accessible label (keyboard shortcuts reachable)', async () => {
  // Without tabIndex the canvas is unreachable by keyboard: Tab lands only
  // on panel controls, whose focused state suspends the global keydown
  // shortcuts — so the view's shortcuts (notably +/- zoom, which has no panel
  // equivalent) would be unreachable for keyboard-only users. Prepending the
  // canvas to <body> makes it the first tab stop: Tab reaches the view before
  // any panel control (appending would trail all of them in DOM tab order).
  const main = await readText('./main.js');
  assert.ok(main.includes('.tabIndex = 0'), 'canvas made tabbable');
  assert.ok(main.includes('document.body.prepend(renderer.domElement)'),
    'canvas is prepended so it leads the tab order (first tab stop)');
  assert.ok(!main.includes('document.body.appendChild(renderer.domElement)'),
    'canvas must not be appended (would trail all panel controls in tab order)');
  assert.ok(main.includes("setAttribute('role', 'application')"), 'canvas role set');
  assert.ok(main.includes("setAttribute('aria-label'"), 'canvas labelled for AT');
  assert.ok(main.includes("renderer.domElement.id = 'gl';"), 'WebGL canvas carries the #gl stylesheet hook');
  // tabIndex alone does not guarantee focus on click in every browser (Safari
  // does not focus non-control elements on pointerdown), so the handler
  // focuses the canvas explicitly — +/- zoom gates on e.target === el.
  assert.ok(main.includes('el.focus({ preventScroll: true });'),
    'pointerdown focuses the canvas so the documented shortcuts target the view after a click');
});

test('fit caps in geodesic.js are pinned (FIT_R_FRAC, FIT_MARGIN)', async () => {
  // The two drawn-cell fit caps: changing either silently shrinks or grows
  // every drawn cell. The dense-sampling equality check inside the topology
  // invariants already pins their *effect* on the radius; this pins the
  // literals so a constant change fails loudly here even where the other
  // cap binds (where the radius can't tell which one moved).
  const geo = await readText('./geodesic.js');
  assert.ok(geo.includes('const FIT_R_FRAC = 0.92;'), 'FIT_R_FRAC pinned at 0.92');
  assert.ok(geo.includes('const FIT_MARGIN = 0.96;'), 'FIT_MARGIN pinned at 0.96');
});

test('vendored addon import closure is complete (transitive relative imports)', async () => {
  // main.js imports four addons directly, but the bloom chain's second level
  // (EffectComposer → ShaderPass/Pass/MaskPass, UnrealBloomPass →
  // LuminosityHighPassShader) carries its own relative imports. A missing
  // second-level file breaks the page at runtime with no local signal, so
  // walk the closure from main.js's imports through every relative import.
  const main = await readText('./main.js');
  const seeds = [...main.matchAll(/from 'three\/addons\/([^']+)'/g)].map((m) => m[1]);
  assert.ok(seeds.length >= 4, 'sanity: found the direct addon imports');
  const seen = new Set();
  const queue = seeds.map((p) => new URL(`./vendor/jsm/${p}`, import.meta.url));
  while (queue.length) {
    const url = queue.pop();
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    assert.ok(existsSync(url), `vendored file exists: ${url.pathname}`);
    const src = await readFile(url, 'utf8');
    for (const rel of src.matchAll(/(?:from|import) '(\.[^']+)'/g)) {
      queue.push(new URL(rel[1], url));
    }
  }
  // the closure must actually reach the second level the README names, not
  // stop at the four direct imports (that would make the walk vacuous)
  assert.ok([...seen].some((h) => h.endsWith('/Pass.js')), 'closure reaches Pass.js');
  assert.ok([...seen].some((h) => h.endsWith('/CopyShader.js')), 'closure reaches CopyShader.js');
  assert.ok([...seen].some((h) => h.endsWith('/LuminosityHighPassShader.js')),
    'closure reaches LuminosityHighPassShader.js');
});

test('tabbable canvas has a visible focus ring (CSS in index.html)', async () => {
  // main.js makes the WebGL canvas tabbable, but a focusable element with
  // no :focus-visible style is invisible to keyboard users — the ring is
  // the whole point of tabIndex. Pin the stylesheet rule here.
  const html = await readText('./index.html');
  assert.ok(/canvas#gl:focus-visible \{[^}]*outline:/.test(html),
    'stylesheet gives the tabbable WebGL canvas a visible focus outline');
});

test('buildWorld disposes the shared cell material once', async () => {
  // hexMesh/pentMesh share one material; collecting into a Set and disposing
  // it once avoids calling material.dispose() twice for the same material.
  // (A zero-count mesh still holds the shared material — freq 1 is all
  // pentagons — so hexMesh is never null once pentMesh exists; both are null
  // only before the first build.)
  const main = await readText('./main.js');
  assert.ok(main.includes('for (const m of oldMats) m.dispose();'), 'shared material disposed once, from the collected set');
  assert.ok(main.includes('oldMats.add(o.material)'), 'materials collected from both instanced meshes');
  assert.ok(!main.includes('hexMesh.material.dispose()'), 'no hexMesh-only material disposal');
});

test('paintAt rejects back-facing/limb hits (static pin; behavior needs a browser)', async () => {
  // paintAt itself needs DOM/WebGL, so it cannot run under node --test; pin
  // its front-hemisphere guards statically instead (the same style as the
  // other markup-consistency tests): a hit must carry a face normal and an
  // instanceId, and the world-space face normal must face the ray
  // (dot < -1e-6, i.e. not back-facing and not exactly at the limb). For a
  // flat cell plane (n·Q = 1), n·D = (1 − n·O)/|Q − O|, so the dot test is
  // the exact near-hemisphere check (n·O > 1); a separate hit.distance < dist
  // guard was redundant and slightly wrong at the limb (it compares the hit
  // point to the camera radius, not to the horizon). FrontSide culling
  // already removes strictly back-facing triangles.
  // face.normal is GEOMETRY-local in r170 (always +Z for these flat cells),
  // so lifting it through the mesh matrixWorld alone tests the group's Z
  // axis against the ray and rejects valid clicks at most group rotations —
  // the per-instance matrix must compose in front of it (pinned below; the
  // old mesh-only lift string must never come back).
  const main = await readText('./main.js');
  assert.ok(main.includes('hit.face?.normal == null'), 'face-normal guard present');
  assert.ok(main.includes('hit.instanceId == null'), 'instanceId guard present');
  assert.ok(main.includes('hit.object.getMatrixAt(hit.instanceId, _m)'), 'per-instance matrix fetched for the normal lift');
  assert.ok(main.includes('_m.multiplyMatrices(hit.object.matrixWorld, _m)'), 'instance matrix composed under the mesh world matrix');
  assert.ok(main.includes('_nrm.copy(hit.face.normal).transformDirection(_m)'), 'face normal lifted to world space via the instance matrix');
  assert.ok(!main.includes('transformDirection(hit.object.matrixWorld)'), 'mesh-only normal lift must not return (geometry-local normal)');
  assert.ok(main.includes('_nrm.dot(raycaster.ray.direction) >= -1e-6'), 'front-facing/horizon threshold pinned');
  assert.ok(!main.includes('hit.distance < dist'),
    'no separate distance guard (the lifted-normal dot test is the exact horizon check)');
});

test('vendored files are byte-identical to three@0.170.0 (hash pin)', async () => {
  // README/index.html claim vendor/ is three r170 "unmodified". The revision
  // check above only pins the REVISION string; a patched vendored file would
  // sail through it. These SHA-256s were taken from the official npm tarball
  // three@0.170.0 (registry.npmjs.org/three/-/three-0.170.0.tgz) — any drift
  // here means vendor/ was edited (or corrupt) and the docs lie. To upgrade:
  // replace vendor/ wholesale and update these hashes in the same commit.
  const { createHash } = await import('node:crypto');
  const expected = {
    './vendor/three.module.js': 'ce1fa418de16a19495a9f72495580e3015d7745c296d3ce0485897f902ddedfb',
    './vendor/jsm/postprocessing/EffectComposer.js': 'd234e578618fa816955ebdc059c049c577e203e650e33cf22bde3f232c29e669',
    './vendor/jsm/postprocessing/MaskPass.js': '328cf7db0da5d9be83ffe39d54b01d5ac1fddf108cc98182ddbb056f5c8b537f',
    './vendor/jsm/postprocessing/OutputPass.js': '32f879d2179087676631c799857a885586b3cdd13b9731bd3b13f06428bd58b7',
    './vendor/jsm/postprocessing/Pass.js': 'b3c6128340eaa37e40a6a2f1b738e894c855239417d50959759b34a2b5e89f92',
    './vendor/jsm/postprocessing/RenderPass.js': '6c9b8a539ea16e898f65e4760f14937ef9ea94043bd9842c141e0301f41903e8',
    './vendor/jsm/postprocessing/ShaderPass.js': '3b28a1ee27e0eb96c0eab137a1f442ccf127a926904eced2d51e125ec44af781',
    './vendor/jsm/postprocessing/UnrealBloomPass.js': '3bd23a1097af75c7002d0ffc21a6c14f45c4dd701dbaf737030dfc61fb7c64d9',
    './vendor/jsm/shaders/CopyShader.js': '4e3346db194db56a596cd074e9bdb39fb5eb52040c333e0d29dc4eb1324d3b1d',
    './vendor/jsm/shaders/LuminosityHighPassShader.js': '9f4866f9abb2d96fd83eec46ba4bf2165b22155a7a37ff425c0f60eba18007cb',
    './vendor/jsm/shaders/OutputShader.js': '4944cecd49c0d4d1520a4d927bde8a590fd43f041ee913252b9451855a01d0f0',
    './vendor/LICENSE.md': '4c40a1ef62450b857c3b2aaf294936304cd552d965fbcd9d32d4c5bcf4ba4454',
  };
  for (const [rel, want] of Object.entries(expected)) {
    const got = createHash('sha256').update(await readFile(new URL(rel, import.meta.url))).digest('hex');
    assert.equal(got, want, `${rel} differs from three@0.170.0 — vendor/ must stay byte-identical (or update docs + hashes together)`);
  }
});

test('composer render target carries the MSAA samples (renderer antialias is a no-op)', async () => {
  // The scene renders through EffectComposer into an offscreen target whose
  // default samples is 0 — so renderer antialias (default framebuffer only)
  // never AA's the cells; MSAA belongs on the composer target. Pin the explicit
  // multisampled target, and that it is built at CSS size: EffectComposer adopts
  // a custom target's width/height as its CSS size and multiplies by pixel ratio
  // in setSize(), so pre-scaling here would make addPass() size the passes at
  // width × pixelRatio (double-scaled bloom targets) until a setSize() resets them.
  const main = await readText('./main.js');
  assert.ok(main.includes('{ type: THREE.HalfFloatType, samples: 4 }'),
    'composer target is HalfFloat + 4x MSAA');
  assert.ok(!main.includes('_csize.x * renderer.getPixelRatio()'),
    'composer target must be CSS-sized, not pre-scaled by pixel ratio');
  assert.ok(main.includes('new EffectComposer(renderer, composerTarget)'),
    'composer constructed with the multisampled target');
  // The constructor adopts the target's CSS size but never scales the target
  // by pixel ratio (only setSize/setPixelRatio do) — so startup must invoke
  // onResize() once, or HiDPI displays render half-res and upscale for the
  // whole session until the first window resize. Pin the call site before
  // buildWorld/first frame so a refactor can't silently drop it.
  assert.ok(main.includes('\nonResize(); // startup sizing'),
    'startup invokes onResize() so the composer target is pixel-ratio scaled before the first frame');
  // composer.setPixelRatio() calls setSize() internally, so calling it on every
  // window resize allocates both targets (and the bloom mip chain) twice.
  assert.ok(main.includes('if (dpr !== renderer.getPixelRatio()) {'),
    'composer pixel ratio synced only when it changes (no double reallocation per resize)');
});

test('devicePixelRatio fallback is consistent across renderer, composer target, and sparkline', async () => {
  // A bare devicePixelRatio is undefined in non-browser/edge environments and
  // would turn setPixelRatio into NaN; all three caps must use the same guard.
  const main = await readText('./main.js');
  assert.ok(!/Math\.min\(devicePixelRatio, 2\)/.test(main), 'no unguarded devicePixelRatio cap');
  assert.equal((main.match(/Math\.min\(devicePixelRatio \|\| 1, 2\)/g) || []).length, 3,
    'renderer startup, onResize, and sizeSpark all cap DPR identically');
});

test('WebGL context loss surfaces and recovers (lost message, restored repaint)', async () => {
  // Without these listeners a GPU reset freezes the view silently, and after
  // restore the paused idle-skip can leave a stale/blank frame on screen.
  // three.js prevents the default on lose (allowing restore) and re-inits its
  // GL context; the app must still flag a repaint + re-upload and tell the
  // user while it lasts.
  const main = await readText('./main.js');
  assert.ok(main.includes("addEventListener('webglcontextlost'"), 'context-lost listener present');
  assert.ok(main.includes('showBootMessage('), 'context loss surfaces a boot-overlay message');
  assert.ok(main.includes("addEventListener('webglcontextrestored'"), 'context-restored listener present');
  assert.ok(/instancesDirty = true; viewDirty = true; sparkDirty = true;/.test(main),
    'restore flags re-upload + repaint');
  assert.ok(main.includes('mesh.instanceMatrix.needsUpdate = true;'),
    'restore explicitly flags the one-time instance matrices for re-upload');
  // While lost, render() early-returns and draws nothing — the boot overlay
  // must survive until a restored frame actually draws, or a startup GPU
  // reset leaves a blank canvas with the overlay (and its message) gone.
  assert.ok(main.includes('let contextLost = false;'), 'contextLost flag declared');
  assert.ok(main.includes('contextLost = true;') && main.includes('contextLost = false;'),
    'contextLost tracked in both handlers');
  assert.ok(main.includes('if (!firstFrameDrawn && !contextLost)'),
    'boot dismissal gated on a live context');
  // the flags the restored handler assigns must be declared before the
  // listeners are registered: listeners stay attached even if module
  // evaluation aborts later, so a GPU reset after an aborted startup must not
  // find the flags in TDZ (ReferenceError inside the handler)
  const decl = main.indexOf('let instancesDirty = true, sparkDirty = true, viewDirty = true;');
  const listener = main.indexOf("addEventListener('webglcontextrestored'");
  assert.ok(decl !== -1 && listener !== -1 && decl < listener,
    'dirty flags declared before the restored listener (no TDZ on early reset)');
});

test('pointer capture loss cleans up like pointercancel (no wedged orbit/pinch)', async () => {
  // With capture held (set on pointerdown), losing it — element hidden,
  // implicit release — fires lostpointercapture with no following
  // pointerup/cancel; without cleanup the stale pointer entry wedges orbit
  // and pinch until the next pointerdown.
  const main = await readText('./main.js');
  assert.ok(main.includes("el.addEventListener('lostpointercapture', cancelPointer)"),
    'lostpointercapture routed to the shared cancel cleanup');
  assert.ok(main.includes("el.addEventListener('pointercancel', cancelPointer)"),
    'pointercancel shares the same cleanup handler');
  // a failed setPointerCapture must not abort tracking (the tap would die)
  assert.ok(main.includes("try { el.setPointerCapture(e.pointerId); } catch"),
    'capture failure tolerated, tracking proceeds');
});

test('paintAt refreshes the camera pose before raycasting (no stale-pose clicks)', async () => {
  // A click can land after a drag/zoom but before the next frame renders;
  // raycasting the old pose toggles the wrong cell. updateCamera() re-aims the
  // camera via lookAt, but Object3D.lookAt calls updateWorldMatrix BEFORE it
  // writes the new quaternion, so camera.matrixWorld still carries the old
  // orientation; Raycaster.setFromCamera unprojects the ray through
  // camera.matrixWorld, so paintAt must also call updateMatrixWorld() or the
  // ray direction comes from the last frame's pose.
  // Raycasting reads mesh matrices and never refreshes them (verified in
  // vendored r170): freshly rebuilt meshes have identity matrixWorld until a
  // frame renders, and auto-rotate leaves the group rotated — so paintAt
  // force-propagates group→meshes before the fast-path raycast (a refresh
  // after the raycast, as the fallback once did, came too late).
  // (Behavior needs a browser; pin statically.)
  const main = await readText('./main.js');
  assert.ok(/^\s*updateCamera\(\);\n\s*camera\.updateMatrixWorld\(\);/m.test(main),
    'paintAt(x, y) calls updateCamera() + camera.updateMatrixWorld() before raycasting');
  assert.ok(main.includes('group.updateMatrixWorld(true);'),
    'paintAt force-refreshes group→mesh matrices before the fast-path raycast');
  assert.ok(main.indexOf('group.updateMatrixWorld(true);') < main.indexOf('raycaster.intersectObjects'),
    'group refresh precedes the fast-path raycast (the fallback refresh alone is too late)');
  // a tap toggles the cell under the press point: the release point can sit
  // over a neighbor when the press point is near a cell edge and the pointer
  // drifted within the tap slop
  assert.ok(main.includes('paintAt(downX, downY)'), 'endPointer paints the press point, not the release point');
  assert.ok(!main.includes('paintAt(e)'), 'no release-coordinate paintAt call');
});

test('paintAt fallback transforms local cell centers and culls beyond the horizon', async () => {
  // cells[i].n is in the group's local space (auto-rotate spins group.rotation.y),
  // while the ray is world-space. Comparing the ray directly against the local
  // normal/center picks far-side cells once the sphere has rotated, so the
  // fallback must apply group.matrixWorld (refreshed before the fast path).
  // Visibility on the unit sphere is exact and ray-independent: a cell center
  // P is visible from camera O (|O| = dist > 1) iff P·O > 1 (the horizon
  // tangent circle). A ray-direction dot product only approximates that and
  // drifts with the view angle, so the exact horizon test must stay.
  // Empty space outside the sphere silhouette must not toggle a limb cell:
  // the fallback first requires the ray to meet the unit sphere
  // (|O|² − (O·D)² ≤ 1 with O·D < 0; setFromCamera normalizes D).
  const main = await readText('./main.js');
  assert.ok(main.includes('_P.copy(cells[i].n).transformDirection(group.matrixWorld)'),
    'fallback rotates each local cell center/normal by group.matrixWorld');
  assert.ok(!main.includes('if (D.dot(cells[i].n) > 0) continue;'),
    'fallback must not test a world ray against a group-local normal');
  assert.ok(main.includes('if (_P.dot(O) <= 1) continue;'),
    'fallback culls cells beyond the horizon via the exact P·O > 1 visibility test');
  assert.ok(!main.includes('if (D.dot(_P) > 0) continue;'),
    'ray-direction proxy for visibility must not return');
  assert.ok(main.includes('const oDotD = O.dot(D);'), 'fallback computes O·D for the silhouette test');
  assert.ok(main.includes('if (oDotD >= 0 || O.lengthSq() - oDotD * oDotD > 1) return;'),
    'fallback rejects rays that miss the unit sphere (no outside-silhouette halo)');
});

test('frame loop: idle-skip, step banking guard, visibility re-baseline', async () => {
  // The idle-skip is what keeps the app from burning GPU re-rendering a static
  // frame — paused, or playing at a rate below the display refresh with
  // auto-rotate off (a frame with no step due changes nothing). Steps must be
  // accumulated before the skip decision, or a due step would be dropped.
  // The acc guard keeps a slow frame from spiraling; the visibility handler
  // re-baselines `last` so the first visible frame is honest. All static pins
  // — behavior needs a browser.
  const main = await readText('./main.js');
  assert.ok(main.includes('const idleSkip = !spinning && !instancesDirty && !sparkDirty'),
    'idle-skip condition present (clean frame + no spin skips the redraw)');
  assert.ok(main.includes('&& !viewDirty && gen === lastGen && pop === lastPop;'),
    'idle-skip also respects camera/flag changes and stale HUD values');
  assert.ok(!main.includes('const idleSkip = !playing'),
    'idle-skip must not be gated on paused (slow playback skips empty frames too)');
  assert.ok(main.includes('if (idleSkip)'),
    'idle-skip if-guard present');
  const frameStart = main.indexOf('function frame(now)');
  const stepBlock = main.indexOf('if (playing) {', frameStart);
  const skipCheck = main.indexOf('const idleSkip =', frameStart);
  assert.ok(frameStart !== -1 && stepBlock !== -1 && skipCheck !== -1 && stepBlock < skipCheck,
    'step accumulation runs before the idle-skip decision');
  assert.ok(main.includes('const MAX_STEPS_PER_FRAME = 8;'), 'catch-up bound pinned');
  assert.ok(main.includes('const dt = Math.max(0, Math.min(0.05, (now - last) / 1000));'),
    'dt is clamped to [0, 0.05] (a negative rAF delta cannot wrap acc into a phantom step)');
  assert.ok(main.includes('acc = Math.max(0, acc - Math.floor(acc));'),
    'banked steps dropped, only the sub-step remainder kept');
  assert.ok(main.includes("document.addEventListener('visibilitychange'"),
    'visibility re-baseline present');
  assert.ok(main.includes("if (document.visibilityState === 'visible') last = performance.now();"),
    're-baseline on return to visible');
});

test('sparkline lineWidth guards the zero-width canvas Infinity case', async () => {
  // When the canvas has zero CSS width (clientWidth 0), width/0 is Infinity,
  // which canvas silently ignores — pin the fallback so the line width
  // never regresses to a broken value.
  const main = await readText('./main.js');
  assert.ok(main.includes('sctx.lineWidth = cw > 0 ? 1.5 * (spark.width / cw) : 1.5;'),
    'lineWidth falls back to 1.5 when the canvas has no CSS width');
});

test('tap-vs-drag slop gates orbit (no cell-size scaling, no repaint below slop)', async () => {
  // Rotating on every single-pointer move — even below the tap-vs-drag slop
  // — would move the sphere under a tap and set viewDirty (defeating the
  // paused idle-skip). Orbiting must start only once the slop is crossed.
  // The slop is a small fixed CSS px value (6 mouse/pen, 10 touch): scaling
  // it to a cell diameter swallowed ordinary drags at coarse resolution /
  // close zoom (e.g. ~490px at freq 4, dist 1.6 on a 700px-high viewport)
  // and then toggled a cell on release, because releases under the slop paint
  // the press point.
  const main = await readText('./main.js');
  const move = main.slice(main.indexOf("el.addEventListener('pointermove'"), main.indexOf('const endPointer'));
  const single = move.slice(move.indexOf('if (pointers.size === 1)'), move.indexOf('} else if (pointers.size === 2)'));
  const gate = single.indexOf('if (dragged) {');
  assert.ok(gate !== -1, 'drag gate present in the single-pointer branch');
  assert.ok(single.includes("e.pointerType === 'touch' ? 10 : 6"),
    'tap slop pinned (10px touch, 6px mouse/pen)');
  assert.ok(!main.includes('cellPx') && !main.includes('TAN_HALF_FOV') && !main.includes('avgR'),
    'no cell-diameter/zoom-scaled drag threshold (swallows drags, toggles on release)');
  assert.ok(single.indexOf('Math.hypot(e.clientX - downX') < gate,
    'tap-vs-drag slop is checked before the orbit gate');
  assert.ok(!single.slice(0, gate).includes('theta -='), 'no orbit rotation before the slop is crossed');
  assert.ok(single.slice(gate).includes('theta -= dx * 0.005;'), 'orbit rotation gated on dragged');
  assert.ok(single.slice(gate).includes('viewDirty = true;'), 'viewDirty gated on dragged');
});

test('wheel zoom normalizes deltaMode and shares pinch bounds', async () => {
  // deltaY units differ (pixels Chrome, lines Firefox, pages) — without
  // normalization one notch zooms ~40x slower in line mode. Pin the
  // conversion and the shared clamp with pinch.
  const main = await readText('./main.js');
  assert.ok(main.includes('e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? innerHeight : 1'),
    'wheel deltaMode normalized to pixels');
  assert.ok(main.includes('const clampDist = (d) => Math.max(1.6, Math.min(8, d));'),
    'shared zoom bounds pinned');
  assert.ok(main.includes('if (pointers.size >= 2) pinchD = pinchDist();'),
    'pinch re-baselined when a finger lifts (no zoom jump)');
  assert.equal((main.match(/else if \(pointers\.size === 0\) pinchD = 0;/g) || []).length, 2,
    'pinch baseline cleared when the last pointer lifts (endPointer + cancelPointer)');
});

test('camera gestures flag viewDirty only when the pose actually changes', async () => {
  // The idle-skip treats viewDirty as "the camera moved"; flagging it
  // unconditionally would defeat the skip while paused on a zero-delta
  // pointer/wheel event, a horizontal wheel scroll, or a zoom/pole clamp
  // bound where nothing changed.
  const main = await readText('./main.js');
  assert.equal((main.match(/if \(next !== dist\) \{ dist = next; viewDirty = true; \}/g) || []).length, 3,
    'pinch, wheel, and keyboard zoom repaint only when dist changed');
  assert.ok(main.includes('if (theta !== prevTheta || phi !== prevPhi) viewDirty = true;'),
    'orbit repaints only when theta or phi changed');
  const gestures = main.slice(main.indexOf("el.addEventListener('pointermove'"),
    main.indexOf('// ---------------- click-to-paint cells'));
  assert.ok(gestures.length > 0, 'sanity: gesture-handler slice found');
  assert.ok(!/^\s*viewDirty = true;/m.test(gestures),
    'no unconditional viewDirty assignment left in the gesture handlers');
});

test('hint and context-loss pill are click-through (canvas corner stays interactive)', async () => {
  // .hint overlays the canvas corner; without pointer-events:none an orbit
  // drag or cell tap starting there hits the hint div instead of main.js.
  // #ctxnotice does the same job mid-screen — it must be click-through too,
  // or the notice itself blocks the very canvas that froze.
  const [html, main] = await Promise.all([readText('./index.html'), readText('./main.js')]);
  assert.ok(/\.hint \{[^}]*pointer-events:none/.test(html), '.hint is click-through');
  assert.ok(/\.hint \{[^}]*position:fixed/.test(html), '.hint still overlays the corner (click-through is the only change)');
  assert.ok(html.includes('id="ctxnotice"'), 'context-loss pill present in markup');
  assert.ok(/#ctxnotice \{[^}]*pointer-events:none/.test(html), '#ctxnotice is click-through');
  assert.ok(main.includes("ctxEl.classList.add('show')"), 'context loss shows the pill');
  assert.ok(main.includes("ctxEl.classList.remove('show')"), 'context restore hides the pill');
});

test('auxiliary mouse buttons never orbit, tap, or paint (button guard + contextmenu)', async () => {
  // A right/middle press tracked like a primary one toggles a cell on
  // pointerup and summons the context menu on top — pin the primary-button
  // filter at pointerdown and the canvas contextmenu suppression.
  const main = await readText('./main.js');
  assert.ok(main.includes("if (e.button !== 0 && e.pointerType !== 'touch') return;"),
    'pointerdown filters to primary contact (mouse/pen button 0; touch always passes; pen barrel/eraser rejected)');
  assert.ok(main.includes("el.addEventListener('contextmenu', (e) => e.preventDefault())"),
    'context menu suppressed on the orbit canvas');
});

test('paintAt keeps the sparkline endpoint in sync with the pop readout', async () => {
  // A manual toggle changes pop without a step; without this the sparkline
  // endpoint disagrees with the readout until the next generation (forever
  // while paused). Pin the history rewrite + redraw flag together.
  const main = await readText('./main.js');
  assert.ok(main.includes('if (history.length) history[history.length - 1] = pop;'),
    'paintAt rewrites the last history sample to the new pop');
  assert.ok(main.includes('instancesDirty = true; sparkDirty = true;'),
    'paintAt flags both the instance colors and the sparkline redraw');
});

test('sparkline canvas describes the keyboard shortcuts for AT (aria-describedby wiring)', async () => {
  // The sparkline is role=img with an aria-label, but a canvas readout of
  // population numbers means nothing to a screen reader without the
  // describedby pointing at the keyboard instructions. Pin the chain so a
  // markup edit can't silently detach it (the hint text also lives at
  // #cellhint, which is fine — visually-hidden, not the visible .hint).
  const html = await readText('./index.html');
  assert.ok(html.includes('aria-describedby="cellhint"'), 'spark describes via #cellhint');
  assert.ok(html.includes('id="cellhint"'), '#cellhint present');
  assert.ok(/id="cellhint"[^>]*>\s*Keyboard:/.test(html), '#cellhint carries the keyboard instructions');
});

test('context-loss pill cannot overflow a narrow viewport', async () => {
  // The pill text is ~44 chars; nowrap left:50%+translateX(-50%) would push
  // it past both edges on small phones. It must instead wrap inside a
  // viewport-bounded width.
  const html = await readText('./index.html');
  assert.ok(!/#ctxnotice \{[^}]*white-space:nowrap/.test(html), 'pill no longer nowrap (avoids edge overflow)');
  assert.ok(/#ctxnotice \{[^}]*max-width:calc\(100vw - 28px\)/.test(html), 'pill bounded to the viewport width');
});

test('keyboard +/- zooms only while the 3D view is focused', async () => {
  // Keyboard users who Tab to the view gained play/pause/step but had no way
  // to zoom (wheel/pinch only). Pin the view-only gate: +/=/_/- must not
  // hijack keys meant for panel controls, and the zoom reuses clampDist.
  const [main, html] = await Promise.all([readText('./main.js'), readText('./index.html')]);
  assert.ok(main.includes("e.key === '+' || e.key === '=' || e.key === '-' || e.key === '_'"),
    'zoom keys accept both shifted and unshifted variants');
  assert.ok(main.includes('&& e.target === el)'), 'zoom gated to the focused WebGL canvas');
  assert.ok(main.includes('const next = clampDist(dist * ('), 'zoom reuses the shared clampDist bounds');
  assert.ok(html.includes("+/- zoom (view focused)"), 'visible hint documents keyboard zoom');
  assert.ok(main.includes('+ or - to zoom'), 'canvas aria-label documents keyboard zoom');
});

test('smoke test server confines files to the repo (separator-aware traversal check)', async () => {
  // smoke.mjs serves the repo over a local ephemeral-port server; a bare
  // startsWith(ROOT) would also admit a sibling "<ROOT>-evil/…" path, so the
  // check must be separator-aware. (Behavior needs a browser to run the full
  // smoke suite; pin the guard statically.)
  const smoke = await readText('./smoke.mjs');
  assert.ok(smoke.includes('file !== ROOT && !file.startsWith(ROOT + sep)'),
    'smoke server traversal guard is separator-aware');
  assert.ok(!/import \{[^}]*\bstat\b[^}]*\} from 'node:fs\/promises'/.test(smoke),
    'smoke.mjs has no unused fs/promises imports');
});

test('smoke Chromium cache fallback covers old and new Playwright layouts', async () => {
  // Playwright's Linux full-Chromium build moved from chrome-linux/chrome to
  // chrome-linux64/chrome; the cache walk must include both, or a machine
  // with only the new full build (no headless shell) skips instead of running.
  const smoke = await readText('./smoke.mjs');
  assert.ok(smoke.includes("'chrome-linux/chrome'"), 'legacy chrome-linux layout kept');
  assert.ok(smoke.includes("'chrome-linux64/chrome'"), 'new chrome-linux64 layout included');
  assert.ok(smoke.includes("'chrome-headless-shell-linux64/chrome-headless-shell'"),
    'headless-shell layout kept');
});

test('reseed/clear reset the step accumulator (no immediate ghost step)', async () => {
  // A banked fractional step from before Reset must not fire on the next
  // frame after gen returns to 0; the accumulator is also declared with the
  // sim state so the reset helpers can never hit a TDZ error.
  const main = await readText('./main.js');
  const rand = main.slice(main.indexOf('function randomize()'), main.indexOf('function clearWorld()'));
  const clear = main.slice(main.indexOf('function clearWorld()'), main.indexOf('function step()'));
  assert.ok(rand.includes('acc = 0;'), 'randomize resets the step accumulator');
  assert.ok(clear.includes('acc = 0;'), 'clearWorld resets the step accumulator');
  const decl = main.indexOf('let acc = 0;');
  assert.ok(decl !== -1 && decl < main.indexOf('function randomize()'),
    'acc is declared before the reset helpers');
});

test('keyboard shortcuts: bindings and focused-control/modifier gating', async () => {
  // The global keydown handler implements the documented shortcuts (Space
  // play/pause, s/S/→ step, r/R reseed, c/C clear; +/- zoom is pinned
  // separately). It must bail on modified chords (Ctrl+R reloads, …), key
  // repeat, and any focused form control: otherwise Space on a focused
  // button would double-toggle (native activation + shortcut) and letters on
  // a select/range would fire shortcuts instead of reaching the control.
  // Pinned statically; the browser behavior (focused-button Space, suspended
  // 's') is covered by smoke.mjs.
  const main = await readText('./main.js');
  const kd = main.slice(main.indexOf("window.addEventListener('keydown'"),
    main.indexOf('function onResize'));
  assert.ok(kd.length > 0, 'sanity: keydown handler slice found');
  const mods = kd.indexOf('if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;');
  const tags = kd.indexOf("if (tag === 'INPUT' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'TEXTAREA') return;");
  const space = kd.indexOf("if (e.code === 'Space' || e.key === ' ') { e.preventDefault(); $('play').click(); }");
  assert.ok(mods !== -1 && tags !== -1 && space !== -1,
    'modifier/repeat, focused-control, and Space guards present');
  assert.ok(mods < space && tags < space, 'guards precede the bindings they protect');
  assert.ok(kd.includes("else if (e.key === 'ArrowRight' || e.key === 's' || e.key === 'S') step();"),
    'ArrowRight / s / S steps');
  assert.ok(kd.includes("else if (e.key === 'r' || e.key === 'R') randomize();"), 'r / R reseeds');
  assert.ok(kd.includes("else if (e.key === 'c' || e.key === 'C') clearWorld();"), 'c / C clears');
  assert.ok(kd.includes("else if (e.key === 'a' || e.key === 'A') spinEl.checked = !spinEl.checked;"),
    'a / A toggles auto-rotate via the same panel checkbox (no duplicate spin state)');
});

test('clear is bound to C and the hints agree (no shortcut-less button)', async () => {
  // Play/Step/Reseed all had keyboard shortcuts; Clear was mouse-only, so a
  // keyboard user who tabbed to the canvas could pause/step/reseed but had
  // to tab to the button to clear. Pin the binding and that all three hint
  // surfaces (visible .hint, #cellhint for AT, README) name it.
  const [main, html, readme] = await Promise.all([
    readText('./main.js'), readText('./index.html'), readText('./README.md'),
  ]);
  assert.ok(main.includes("else if (e.key === 'c' || e.key === 'C') clearWorld();"),
    'C/c key clears the world');
  assert.ok(/class="hint">drag orbit[^<]*c clear ·/.test(html), 'visible hint names C clear');
  assert.ok(html.includes('r reseed, c clear, a auto-rotate '), '#cellhint names C clear and the A auto-rotate toggle');
  assert.ok(/class="hint">[^<]*a auto-rotate ·/.test(html), 'visible hint names the A auto-rotate toggle');
  assert.ok(html.includes('a auto-rotate (mouse-clicked'), '#cellhint names A auto-rotate');
  assert.ok(readme.includes('**c** clear'), 'README names the C clear shortcut');
  assert.ok(readme.includes('**a** auto-rotate toggle'), 'README names the A auto-rotate shortcut');
  // Toggling must reuse the panel checkbox (single source of truth) so the
  // reduced-motion uncheck listener and the idle-skip's `spinning` term
  // observe the same state — a second `let spin` boolean would fork it.
  assert.ok(!main.includes('let spin'), 'no duplicate spin state next to the checkbox');
});

test('no dead manifest link (an incomplete data-URI manifest installs nothing)', async () => {
  // The old manifest was a data URI with no start_url and no icons: it could
  // never satisfy installability, and Chrome flags a manifest without
  // start_url/icons as an error. Pin its absence so a "fix" that restores a
  // still-incomplete manifest fails loudly instead of silently returning.
  const html = await readText('./index.html');
  assert.ok(!html.includes('rel="manifest"'), 'no manifest link until a complete one (start_url + icons) exists');
});

test('panel max-height uses dvh with a vh fallback (mobile chrome does not clip it)', async () => {
  const html = await readText('./index.html');
  assert.ok(html.includes('max-height:calc(100vh - 28px);'), 'vh fallback present');
  assert.ok(html.includes('max-height:calc(100dvh - 28px);'), 'dvh override present');
  const vh = html.indexOf('max-height:calc(100vh - 28px);');
  const dvh = html.indexOf('max-height:calc(100dvh - 28px);');
  assert.ok(vh !== -1 && dvh !== -1 && vh < dvh, 'dvh declared after vh so capable engines use it');
});

test('startup honors prefers-reduced-motion by unchecking auto-rotate', async () => {
  const main = await readText('./main.js');
  assert.ok(main.includes("const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');"),
    'reduced-motion query present');
  assert.ok(/reducedMotion\.matches\) spinEl\.checked = false;/.test(main),
    'reduced motion unchecks the spin checkbox at startup');
  assert.ok(main.includes("reducedMotion.addEventListener?.('change', (e) => { if (e.matches) spinEl.checked = false; });"),
    'mid-session reduced-motion change unchecks auto-rotate live');
  const html = await readText('./index.html');
  assert.ok(/<input id="spin" type="checkbox" checked>/.test(html),
    'markup defaults spin on, so the script uncheck is load-bearing');
});

test('sparkline fills the region under the line and names its HISTORY_MAX window', async () => {
  // Review additions: a faint filled area under the sparkline stroke reads at a
  // glance better than the bare stroke, and the canvas aria-label names the
  // exact sample window from HISTORY_MAX so markup and script cannot drift.
  const main = await readText('./main.js');
  const stroke = main.indexOf('sctx.stroke();');
  const down1 = main.indexOf('sctx.lineTo(w - 2, h);');
  const down2 = main.indexOf('sctx.lineTo(2, h);');
  const close = main.indexOf('sctx.closePath();');
  const fillStyle = main.indexOf("sctx.fillStyle = 'rgba(111,216,255,0.12)';");
  const fill = main.indexOf('sctx.fill();');
  assert.ok([stroke, down1, down2, close, fillStyle, fill].every((i) => i !== -1),
    'sparkline fill sequence present');
  assert.ok(stroke < down1 && down1 < down2 && down2 < close &&
            close < fillStyle && fillStyle < fill,
    'stroke is drawn first, then the path closes down and fills faint');
  const histMax = main.match(/const HISTORY_MAX = (\d+);/);
  assert.ok(histMax, 'HISTORY_MAX found');
  assert.ok(main.includes('`Population over the last ${HISTORY_MAX} generations`'),
    'aria-label template names HISTORY_MAX');
  assert.ok(!main.includes(`Population over the last ${histMax[1]} generations`),
    'aria-label must not hardcode the resolved window');
});

test('simulation state arrays are re-allocated per rebuild, never stale', async () => {
  // alive/age/scratch are declared bare at module scope and allocated to the
  // current N inside buildWorld (a resolution rebuild changes N); they must
  // not be pre-initialized to empty arrays that would silently drift stale.
  const main = await readText('./main.js');
  assert.ok(/let alive, age, scratch;/.test(main),
    'state arrays declared bare (allocated in buildWorld)');
  assert.ok(main.includes('alive = new Uint8Array(N);'),
    'alive allocated to N in buildWorld');
  assert.ok(main.includes('age = new Uint16Array(N);'),
    'age allocated to N in buildWorld');
  assert.ok(main.includes('scratch = new Uint8Array(N);'),
    'scratch allocated to N in buildWorld');
  const decl = main.indexOf('let alive, age, scratch;');
  const alloc = main.indexOf('alive = new Uint8Array(N);');
  assert.ok(decl !== -1 && alloc !== -1 && decl < alloc,
    'arrays declared before buildWorld allocates them');
});
