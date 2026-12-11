// Unit tests for geodesic.js + sim.js — run with `npm test` (no dependencies).
// (Header list below is the full invariant catalog; keep it in sync when adding checks.)
// Verifies the structural invariants of the Goldberg polyhedron builder, and
// the pure simulation rules (parseRule / stepGeneration):
//   · cell count is exactly 10·freq² + 2
//   · exactly 12 pentagons, everything else hexagonal
//   · adjacency is symmetric, self-free, unique, in-range, and matches polygon size
//   · adjacent cell centers lie within the sum of their circumradii (geometric, not just
//     topological, adjacency)
//   · for freq >= 2, no two pentagons are edge-adjacent
//   · every cell ring is a simple (non-self-intersecting) polygon on the sphere
//   · centers and ring corners lie on the unit sphere
//   · cell frames are orthonormal and right-handed (u × w = center), so makeBasis in main.js
//     orients ring-aligned without mirroring
//   · the flat drawn cell (ring-aligned, fitted radius) stays inside its true cell
//   · non-integer / invalid frequencies are rejected
//   · index.html stays consistent with main.js/sim.js (ids, rule presets,
//     resolution labels, initial slider labels)
//   · vendored three.js revision matches the version the docs claim
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildGoldbergCells } from './geodesic.js';
import { parseRule, stepGeneration } from './sim.js';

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

test('stepGeneration applies B/S, ages survivors, returns population', () => {
  // 4 cells in a ring (each cell has 6 neighbors on the real sphere; here we
  // use a small hand-built graph — the stepper only reads `neighbors`)
  const cells = [0, 1, 2, 3].map((i) => ({ neighbors: [0, 1, 2, 3].filter((j) => j !== i) }));
  const alive = new Uint8Array([1, 1, 0, 0]);
  const age = new Uint16Array([5, 1, 0, 0]);
  const scratch = new Uint8Array(4);

  // B2/S34: cells 0,1 have 1 live neighbor (die), cells 2,3 have 2 (born)
  let pop = stepGeneration(cells, alive, age, scratch, parseRule('B2/S34'));
  assert.equal(pop, 2);
  assert.deepEqual([...alive], [0, 0, 1, 1]);
  assert.deepEqual([...age], [0, 0, 1, 1]); // newborns enter at age 1, dead reset to 0

  // Seeds (B2/S): the two live cells have 1 neighbor each (die); the dead
  // ones have 2 live neighbors (born) — the pair oscillates
  pop = stepGeneration(cells, alive, age, scratch, parseRule('B2/S'));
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
  const pop = stepGeneration(cells, alive, age, scratch, parseRule('B5/S'));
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
  const pop = stepGeneration(cells, alive, age, scratch, parseRule('B/S0'));
  assert.equal(pop, 1);
  assert.equal(age[0], 0xffff); // would be 0 (newborn-bright) if it had wrapped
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
    // Quantized keys, same 1e7 scale as geodesic.js dedup (and main.js seam keys):
    // exact floats would split a corner whose copies differ by an ulp.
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

      // the drawn radius must respect the fitted cap: it may never exceed
      // 0.96 × the true inscribed regular-polygon radius. That radius is
      // computed independently here by dense sampling of the ring boundary in
      // gnomonic coordinates (great-circle edges are straight there): at angle
      // th the regular polygon reaches R·cos(π/n)/cos(sector − π/n), where
      // sector is th's offset within its corner-to-corner wedge, so
      // R ≤ radiusAt(th)·cos(sector − π/n)/cos(π/n).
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
      assert.ok(c.radius <= fitTrue * 0.96 + fitTrue * 1e-9,
        `drawn cell ${i} radius ${c.radius} exceeds the 0.96 fitted cap (true fit ${fitTrue})`);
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
  const all = [...html.matchAll(/<option value="(B[^"]*)">/g)].map((m) => m[1]);
  assert.ok(rules.length >= 1, 'sanity: found the selected rule');
  assert.equal(new Set(all).size, all.length, 'duplicate rule preset values');
  for (const r of all) assert.doesNotThrow(() => parseRule(r), `rule preset ${r} does not parse`);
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
  const main = await readText('./main.js');
  assert.ok(main.includes("buildWorld(+$('res').value)"), 'startup must build the resolution selected in the markup');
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
  await assert.doesNotReject(readText('./test.mjs'));
  assert.match(pkg.scripts.start, /http\.server/);
});
