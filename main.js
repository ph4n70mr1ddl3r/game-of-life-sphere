import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { buildGoldbergCells } from './geodesic.js';
import { parseRule, stepGeneration, ruleMasks } from './sim.js';

// Reviewed for consistency, unambiguity, correctness, completeness, efficiency, and effectiveness.

const $ = (id) => document.getElementById(id);
const genEl = $('gen'), popEl = $('pop'), spinEl = $('spin'), ctxEl = $('ctxnotice');

// ---------------- renderer / scene / camera ----------------
// antialias is off: the scene renders through the composer into an offscreen
// target (see composerTarget below), whose 4x MSAA antialiases the cell edges.
// MSAA on the default framebuffer would only allocate an unused multisampled
// backbuffer, since the final pass draws a fullscreen quad with no geometry edges.
const renderer = new THREE.WebGLRenderer({ antialias: false });
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.15;
// Tabbable so keyboard users can focus the view and use its shortcuts —
// without it, Tab only lands on the panel controls, whose focused state
// suspends the global keydown shortcuts (and keyboard zoom would be
// unreachable, since the panel has no zoom control). Prepended below so the
// view is the first tab stop rather than trailing all the panel controls.
renderer.domElement.tabIndex = 0;
renderer.domElement.setAttribute('role', 'application');
renderer.domElement.setAttribute('aria-label', 'HexaSphere 3D view. Drag to orbit, scroll or pinch to zoom, click a cell to toggle it. Press space to play or pause, s or right arrow to step, r to reseed, c to clear, a to toggle auto-rotate, + or - to zoom while this view is focused.');
renderer.domElement.id = 'gl'; // stylesheet hook: touch-action + focus ring target #gl, not every <canvas>
// prepend (not append): the canvas leads the tab order, so Tab focuses the
// view's shortcuts ahead of the panel controls
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x04060b);
const camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 0.1, 200);

scene.add(new THREE.AmbientLight(0x93a7c8, 0.55));
const keyLight = new THREE.DirectionalLight(0xffffff, 1.7);
keyLight.position.set(3, 4, 5);
scene.add(keyLight);
const fillLight = new THREE.DirectionalLight(0x5f7cff, 0.6);
fillLight.position.set(-4, -2, -3);
scene.add(fillLight);

{ // starfield backdrop
  const n = 900, pos = new Float32Array(n * 3), v = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    v.randomDirection().multiplyScalar(30 + Math.random() * 25);
    pos[i * 3] = v.x; pos[i * 3 + 1] = v.y; pos[i * 3 + 2] = v.z;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  scene.add(new THREE.Points(g, new THREE.PointsMaterial({
    color: 0x647ea8, size: 0.1, transparent: true, opacity: 0.7, depthWrite: false,
  })));
}

const group = new THREE.Group(); // holds the sphere; auto-rotate spins this
scene.add(group);

// MSAA must live on the composer's render target: the default target has
// samples:0 (verified in vendored EffectComposer), so cell edges would alias
// without an explicit multisampled target. 4 samples is the WebGL2 sweet
// spot; its clone (renderTarget2) inherits samples. The target is created at
// CSS size because EffectComposer treats a custom target's width/height as
// the CSS size and multiplies by pixel ratio only in setSize()/setPixelRatio():
// pre-scaling here would make addPass() size every pass at width × pixelRatio
// (double-scaled bloom targets) until a setSize() resets the dimensions. The
// constructor never calls setSize (addPass sizes passes, not the target), so
// without an explicit startup sizing (onResize() below, invoked once before
// the first frame) the target stays at CSS resolution on HiDPI displays and
// the final pass upscales a half-res image for the whole session (until the
// first window resize). HalfFloatType matches the composer's default (bloom
// chain). Pinned in test.mjs (.samples option + unscaled constructor size +
// startup onResize call).
const _csize = renderer.getSize(new THREE.Vector2());
const composerTarget = new THREE.WebGLRenderTarget(
  _csize.x, _csize.y,
  { type: THREE.HalfFloatType, samples: 4 });
const composer = new EffectComposer(renderer, composerTarget);
composer.addPass(new RenderPass(scene, camera));
composer.addPass(new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.75, 0.55, 0.5));
composer.addPass(new OutputPass());

// ---------------- simulation state ----------------
// This file is an ES module, so every `let`/`const` below is module-scoped:
// module bindings like `pop` shadow the window named-access globals the id'd
// elements in index.html create rather than colliding with them. Keep DOM
// access explicit via $()/the cached consts — an unqualified id-named
// reference with no module binding would silently resolve to the element.
let cells = [], N = 0;
let hexMesh = null, pentMesh = null, linesObj = null, occluder = null;
let hexIds = [], pentIds = [];
// allocated in buildWorld for the current cell count (N changes on rebuild)
let alive, age, scratch;
let gen = 0, pop = 0, history = [];
// fractional step accumulator for the frame loop (only the sub-step remainder
// is kept); declared with the sim state because randomize()/clearWorld() reset
// it to 0 so a reseed/clear cannot fire a banked step immediately
let acc = 0;
// boot-overlay ownership: the frame loop removes #boot after its first render
// (see firstFrameDrawn below); showBootMessage updates it only while the
// original still exists, so a context loss after a good frame cannot
// resurrect the removed overlay.
let bootPresent = true;
// declared BEFORE the context listeners below: listeners stay registered even
// if module evaluation aborts later (e.g. WebGL unavailable in buildWorld), so
// any flag a later GPU-reset event assigns must already be initialized — a
// declaration placed after the listeners would sit in TDZ on that event
let instancesDirty = true, sparkDirty = true, viewDirty = true;
// mirrors WebGL context liveness for the frame loop: while lost, the renderer
// early-returns from render() (vendored three r170), so the loop must not
// treat that no-op pass as a drawn first frame (see firstFrameDrawn below)
let contextLost = false;

// WebGL context loss (GPU reset, driver restart, too many live contexts):
// three.js prevents the default on lose (allowing restore) and re-inits its
// GL context on restored, but nothing tells the user the view froze, and
// after restore the paused idle-skip could leave a stale/blank frame on
// screen. Flag the re-uploads (instance matrices/colors + a full view
// repaint) and surface a message for as long as the overlay still exists
// (pre-first-frame), plus on the context-loss pill (#ctxnotice) afterwards —
// otherwise a post-boot freeze is silent. Pinned in test.mjs.
renderer.domElement.addEventListener('webglcontextlost', () => {
  contextLost = true;
  showBootMessage('graphics context lost — waiting for the GPU to recover…');
  if (!bootPresent) ctxEl.classList.add('show'); // post-boot there is no overlay left to say this on
});
renderer.domElement.addEventListener('webglcontextrestored', () => {
  contextLost = false;
  // three's restore re-inits its GL caches, so CPU-side buffers re-upload on
  // the next render; flag the instance matrices explicitly too (they are
  // written once in buildWorld and never touched again) alongside the
  // colors/spark/view flags so the restored frame is rebuilt either way.
  for (const mesh of [hexMesh, pentMesh]) {
    if (mesh) mesh.instanceMatrix.needsUpdate = true;
  }
  instancesDirty = true; viewDirty = true; sparkDirty = true;
  ctxEl.classList.remove('show');
});
function showBootMessage(msg) {
  if (!bootPresent) return;
  const b = document.getElementById('boot');
  if (!b) { bootPresent = false; return; }
  const sub = b.querySelector('.bsub');
  if (sub) sub.textContent = msg;
}
// speed/density defaults are read from the DOM below (the elements exist by
// the time this module runs), so the markup stays the single source of truth
// for initial control values; `playing` has no input control of its own, so
// its default lives here and the markup's initial #play label mirrors it
// (pinned in test.mjs)
let playing = true, stepsPerSec = 0, densityFrac = 0; // densityFrac: 0..1 fraction (slider shows percent)
// instance colors depend on (alive, age), not on the camera, so they only need
// rewriting when simulation state actually changes — auto-rotate spins the
// group, which leaves per-instance data untouched. Instance matrices never
// change after buildWorld, so they are written exactly once there.
// The sparkline redraw is likewise deferred to the next frame (sparkDirty,
// cleared by drawSpark itself), so a burst of steps within one frame
// redraws it once, not once per step.

// bitmasks mirror the parsed rule's B/S counts for the stepper's hot loop
// (see sim.js stepGeneration); only the masks are kept — nothing reads the
// parsed Sets after this point
let { B: ruleB, S: ruleS } = ruleMasks(parseRule($('rule').value));
// upper bound on generations simulated per frame: with dt clamped to 0.05 s
// and stepsPerSec <= 60, a frame can need at most 3 steps — so this cap only
// guards against a future slower/faster combination and a hidden tab cannot
// bank a catch-up burst.
const MAX_STEPS_PER_FRAME = 8;
const HISTORY_MAX = 140; // sparkline window, in generations

// scratch objects, reused everywhere instead of allocating per cell/frame
const _m = new THREE.Matrix4(), _b = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3(), _c = new THREE.Color();
const _P = new THREE.Vector3(), _rel = new THREE.Vector3(), _nrm = new THREE.Vector3();

// flat regular polygon (hexagon/pentagon), lying in the local XY plane
/**
 * Build the flat, ring-aligned polygon geometry used for instanced cell drawing.
 * @param {number} sides - 5 for pentagons, 6 for hexagons.
 * @returns {THREE.ShapeGeometry} A regular polygon centered at the origin in the XY plane.
 */
function flatPolyGeometry(sides) {
  const sh = new THREE.Shape();
  for (let k = 0; k < sides; k++) {
    const a = (k / sides) * Math.PI * 2;
    const x = Math.cos(a), y = Math.sin(a);
    k === 0 ? sh.moveTo(x, y) : sh.lineTo(x, y);
  }
  sh.closePath();
  return new THREE.ShapeGeometry(sh);
}

/**
 * Rebuild the world at the given subdivision frequency.
 * Disposes the previous sphere, meshes, seam lines, occluder, and their
 * shared cell material, rebuilds the Goldberg polyhedron cells, re-creates
 * the instanced meshes, the occluder, and the seam shell, then reseeds.
 * @param {number} freq - Subdivision frequency (integer >= 1; the panel offers 4–20).
 */
function buildWorld(freq) {
  // Build the Goldberg polyhedron sphere and initialize simulation state.
  // hexMesh and pentMesh share one material — collect both meshes' materials
  // and dispose the set exactly once (disposing per mesh would hit the shared
  // material twice; either mesh may still be null before the first build).
  // InstancedMesh.dispose() also releases the instanceMatrix/instanceColor GPU
  // buffers, which geometry.dispose() does not touch.
  const oldMats = new Set();
  ;[hexMesh, pentMesh].forEach(o => {
    if (o) { group.remove(o); o.dispose(); o.geometry.dispose(); oldMats.add(o.material); }
  });
  for (const m of oldMats) m.dispose();
  for (const o of [linesObj, occluder]) {
    if (o) { group.remove(o); o.geometry.dispose(); o.material.dispose(); }
  }

  const raw = buildGoldbergCells(freq);
  // Keep only the runtime state the sim/renderer need; build-only geometry
  // (polygon rings, frames, fitted radius) stays in `raw` and is dropped after
  // the meshes/lines are constructed to avoid retaining thousands of Vector3s.
  cells = raw.map((c) => ({
    n: new THREE.Vector3(...c.center),          // outward normal / cell center
    r: c.r,                                     // mean circumradius (mean chord distance to ring corners)
    neighbors: c.neighbors,
  }));
  N = cells.length;
  alive = new Uint8Array(N);
  age = new Uint16Array(N);
  scratch = new Uint8Array(N);

  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.55, metalness: 0.12, flatShading: true,
  });
  const hexIdx = [], pentIdx = [];
  raw.forEach((c, i) => (c.pent ? pentIdx : hexIdx).push(i));
  hexIds = hexIdx; pentIds = pentIdx;

  hexMesh = new THREE.InstancedMesh(flatPolyGeometry(6), mat, hexIdx.length);
  pentMesh = new THREE.InstancedMesh(flatPolyGeometry(5), mat, pentIdx.length);
  // the sphere is always centered in view (the camera looks at the origin) —
  // skip per-object frustum culling
  hexMesh.frustumCulled = pentMesh.frustumCulled = false;
  // direct index assignment (an indexOf per cell would be O(N²) at high resolution)
  hexIdx.forEach((ci, k) => { cells[ci].mesh = hexMesh; cells[ci].local = k; });
  pentIdx.forEach((ci, k) => { cells[ci].mesh = pentMesh; cells[ci].local = k; });
  // placement never changes after this: write each instance matrix exactly
  // once (StaticDrawUsage, the default) and only rewrite colors as the
  // sim evolves (DynamicDrawUsage, set below)
  // setColorAt once per instance so the instanceColor buffer exists (and can be
  // marked dynamic + flagged for upload) before updateInstances() runs below;
  // updateInstances() immediately overwrites these placeholders with the real
  // per-cell colors. The loop is a no-op for a zero-count mesh — at freq=1
  // every cell is a pentagon, so hexMesh.instanceColor stays null.
  _c.set(0xffffff);
  hexIdx.forEach((_, k) => hexMesh.setColorAt(k, _c));
  pentIdx.forEach((_, k) => pentMesh.setColorAt(k, _c));
  // instanceColor is null until setColorAt runs, so a zero-count mesh
  // (freq 1 would be all pentagons) has none to mark dynamic
  for (const mesh of [hexMesh, pentMesh]) mesh.instanceColor?.setUsage(THREE.DynamicDrawUsage);
  const u = new THREE.Vector3(), w = new THREE.Vector3();
  for (let i = 0; i < N; i++) {
    const src = raw[i];
    const cell = cells[i];
    _s.set(src.radius, src.radius, 1);
    // ring-aligned orientation: local +X along frame.u, +Y along frame.w,
    // +Z along the outward normal; flat on the sphere, no height offset
    u.fromArray(src.frame.u);
    w.fromArray(src.frame.w);
    _q.setFromRotationMatrix(_b.makeBasis(u, w, cell.n));
    _m.compose(cell.n, _q, _s);
    cell.mesh.setMatrixAt(cell.local, _m);
  }
  hexMesh.instanceMatrix.needsUpdate = pentMesh.instanceMatrix.needsUpdate = true;
  group.add(hexMesh, pentMesh);

  // dark inner sphere (r=0.96) so gaps between flat cells don't show the
  // far side; the cell plane is r=1 and the seam lines sit at r=0.995
  occluder = new THREE.Mesh(
    new THREE.SphereGeometry(0.96, 48, 32),
    new THREE.MeshStandardMaterial({ color: 0x05070d, roughness: 1, metalness: 0 }),
  );
  group.add(occluder);

  // faint cell borders in the seams (r=0.995 shell, between occluder and
  // cell plane, so they only show through gaps). Each shared edge is emitted
  // once — adjacent cells both walk the edge, so the naive per-cell loop
  // would draw every segment twice (same alpha, just wasted vertices).
  // Dedup keys on quantized coordinates: each ring corner is a face center
  // shared by exactly 3 cells and computed once in buildGoldbergCells, so it
  // is bit-identical in every incident cell; quantizing at 1e7 (far finer
  // than any corner spacing — freq 20: min edge ~2.5e-2) identifies identical
  // corners without merging distinct ones.
  const lp = [];
  const seenEdge = new Set();
  const vkey = (p) => `${Math.round(p[0] * 1e7)},${Math.round(p[1] * 1e7)},${Math.round(p[2] * 1e7)}`;
  for (const src of raw) {
    const P = src.poly;
    for (let k = 0; k < P.length; k++) {
      const a = P[k], b = P[(k + 1) % P.length];
      const ka = vkey(a), kb = vkey(b);
      const ek = ka < kb ? ka + '|' + kb : kb + '|' + ka;
      if (seenEdge.has(ek)) continue;
      seenEdge.add(ek);
      lp.push(a[0] * 0.995, a[1] * 0.995, a[2] * 0.995, b[0] * 0.995, b[1] * 0.995, b[2] * 0.995);
    }
  }
  const lg = new THREE.BufferGeometry();
  lg.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
  linesObj = new THREE.LineSegments(lg,
    new THREE.LineBasicMaterial({ color: 0x3d4c6e, transparent: true, opacity: 0.5 }));
  group.add(linesObj);

  $('cellcount').textContent = `${N} cells · ${pentIdx.length} pentagons`;
  randomize(); // also marks instancesDirty
  updateInstances(); // snap initial placement before the first frame
  instancesDirty = false;
}

/**
 * Seed the simulation with a random live/dead pattern: each cell is live with
 * probability densityFrac. Resets generation, accumulator, and flags a full repaint.
 */
function randomize() {
  pop = 0;
  for (let i = 0; i < N; i++) {
    const a = Math.random() < densityFrac ? 1 : 0;
    alive[i] = a; age[i] = a; pop += a;
  }
  gen = 0;
  acc = 0; // drop any banked fractional step so a reseed doesn't immediately tick
  instancesDirty = true; sparkDirty = true;
  history = [pop]; // seed the sparkline so gen 0 already shows its population
}

/**
 * Reset the simulation to a fully dead state.
 * Fills alive/age arrays, resets counters, and seeds sparkline at gen 0.
 */
function clearWorld() {
  alive.fill(0); age.fill(0);
  pop = 0;
  gen = 0; acc = 0; // drop any banked fractional step so clear stays settled
  history = [0]; // one 0-point baseline so the sparkline shows a flat line at gen 0
  instancesDirty = true; sparkDirty = true;
}

/**
 * Advance the simulation by one generation using the B/S rule from sim.js.
 * Updates alive/age in place, increments generation count, and records
 * the population for the sparkline history (capped at HISTORY_MAX).
 * The accumulator `acc` is managed in the frame loop; steps beyond MAX_STEPS_PER_FRAME
 * are discarded rather than banked, preventing a catch-up burst in hidden tabs.
 */
function step() {
  pop = stepGeneration(cells, alive, age, scratch, ruleB, ruleS);
  gen++;
  instancesDirty = true;
  history.push(pop);
  // history is capped at HISTORY_MAX samples here (one append per step,
  // single shift is sufficient). Sparkline window = last HISTORY_MAX gens.
  if (history.length > HISTORY_MAX) history.shift();
  sparkDirty = true; // redrawn once per frame, not once per step
  // (Aging happens inside stepGeneration: survivors' ages are incremented and
  // clamped at MAX_AGE there, dead cells reset to 0 — step() only propagates
  // the resulting state flags.)
}

// ---------------- per-instance visuals ----------------
// cells are flat polygons lying directly on the sphere (placement written
// once in buildWorld); liveness is conveyed by brightness alone
//
// Age-to-color mapping (updateInstances):
//   age 1 → C_NEW (bright aqua newborn)
//   ages 2–6 → linear blend from C_NEW toward C_MID (fully C_MID at age 6)
//   ages 7–22 → additionally blend from C_MID toward C_OLD (fully C_OLD at age 22)
//   alive cells saturate at C_OLD beyond age 22; dead cells → C_DEAD.
const C_DEAD = new THREE.Color(0x18202e);
const C_NEW  = new THREE.Color(0xa6fff4);
const C_MID  = new THREE.Color(0x6f9dff);
const C_OLD  = new THREE.Color(0x6a3ee8);

/**
 * Write per-instance colors from alive/age state using the age-to-color
 * mapping:
 *   age 1        → C_NEW   (bright aqua newborn)
 *   ages 2–6     → linear blend C_NEW → C_MID (fully C_MID at age 6)
 *   ages 7–22    → additionally blend toward C_OLD (fully C_OLD at age 22)
 *   alive cells  → saturate at C_OLD beyond age 22
 *   dead cells   → C_DEAD
 *
 * Two-stage lerp:
 *   Stage 1: lerp C_NEW → C_MID by t1, where t1=[0..1] maps age 1→0, age 6→1
 *   Stage 2: lerp the result toward C_OLD by t2, where t2=[0..1] maps age 6→0, age 22→1
 * Because t1 = 1 for all ages ≥ 6, cells age 6–22 are blended from C_MID toward C_OLD,
 * and cells ≥ 22 display C_OLD. Dead cells always show C_DEAD.
 */
function updateInstances() {
  for (let i = 0; i < N; i++) {
    const c = cells[i];
    if (alive[i]) {
      const a = age[i];
      // t1 [0..1]: age 1→0, age 6→1  (new-born aqua → mid-blue)
      const t1 = Math.min(1, Math.max(0, (a - 1) / 5));
      // t2 [0..1]: age 6→0, age 22→1  (mid-blue → oldest-violet)
      const t2 = Math.min(1, Math.max(0, (a - 6) / 16));
      // Stage 1: lerp C_NEW → C_MID by t1
      // Stage 2: lerp the result toward C_OLD by t2
      _c.copy(C_NEW);
      _c.lerp(C_MID, t1);
      _c.lerp(C_OLD, t2);
    } else {
      _c.copy(C_DEAD);
    }
    c.mesh.setColorAt(c.local, _c);
  }
  for (const mesh of [hexMesh, pentMesh]) {
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }
}

// ---------------- population sparkline ----------------
const spark = $('spark');
const sctx = spark.getContext('2d');
// name the exact sample window from HISTORY_MAX; the markup carries no label
// (only role=img + describedby), so this is the single source of truth
spark.setAttribute('aria-label', `Population over the last ${HISTORY_MAX} generations`);
// size the backing store to the CSS box × devicePixelRatio so the line stays crisp
function sizeSpark() {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.round(spark.clientWidth * dpr));
  const h = Math.max(1, Math.round(spark.clientHeight * dpr));
  if (spark.width !== w || spark.height !== h) { spark.width = w; spark.height = h; sparkDirty = true; } // next frame redraws at the new size
}
/**
 * Draw the sparkline (population over the last HISTORY_MAX generations) on the canvas.
 * A single history sample is drawn as a flat line at its value; the
 * maximum floor of 2 prevents 0/0 division when all samples are 0.
 */
function drawSpark() {
  sparkDirty = false; // drawSpark owns the flag: callers need not clear it
  if (!sctx) return;
  const w = spark.width, h = spark.height;
  sctx.clearRect(0, 0, w, h);
  if (history.length < 1) return;
  // history is capped at HISTORY_MAX samples by step(), so it *is* the
  // window — x maps the current sample count across the full width, so the
  // curve stretches to fill the chart until the window is full (then each
  // new sample shifts the fixed window left). A single sample (gen 0, just
  // seeded/cleared) draws as a flat line at its value instead of nothing —
  // handled by duplicating the lone point inline rather than allocating a
  // copy array.
  const single = history.length === 1;
  const count = single ? 2 : history.length;
  // Use the maximum population seen, floored at 2: an all-zero history
  // (e.g. right after clearWorld) then divides by 2 instead of 0/0, whose
  // NaN coordinates would silently drop the stroke and draw nothing.
  let max = 2;
  for (const p of history) if (p > max) max = p;
  sctx.beginPath();
  for (let i = 0; i < count; i++) {
    const p = single ? history[0] : history[i];
    const x = 2 + (i / (count - 1)) * (w - 4);
    const y = h - 3 - (p / max) * (h - 8);
    i ? sctx.lineTo(x, y) : sctx.moveTo(x, y);
  }
  sctx.strokeStyle = '#6fd8ff';
  // scale by the backing-store ratio so the line stays 1.5 CSS px at any
  // pixel ratio; a zero CSS width (clientWidth 0) would make the ratio
  // Infinity, which the canvas silently ignores — fall back to 1.5 instead
  const cw = spark.clientWidth;
  sctx.lineWidth = cw > 0 ? 1.5 * (spark.width / cw) : 1.5;
  sctx.stroke();
  // close the stroked polyline down to the bottom edge and fill the region
  // underneath with a faint tint — a filled area under the line reads better
  // at a glance than the bare stroke
  sctx.lineTo(w - 2, h);
  sctx.lineTo(2, h);
  sctx.closePath();
  sctx.fillStyle = 'rgba(111,216,255,0.12)';
  sctx.fill();
}

// ---------------- orbit controls (custom, no addons) ----------------
let theta = 0.9, phi = 1.05, dist = 3.0;
const clampDist = (d) => Math.max(1.6, Math.min(8, d)); // shared pinch/wheel zoom bounds
const pointers = new Map();
let downX = 0, downY = 0, dragged = false, pinchD = 0;
const el = renderer.domElement;
// touch-action:none for this canvas lives in index.html's stylesheet (see
// the canvas#gl rule there) — the id is set before the element is inserted
// into the DOM, so the rule applies the moment the canvas appears. Deliberately
// not re-set here via el.style: the stylesheet is the single source of
// truth, and a second write only invites the two to drift apart.

// distance between the first two tracked pointers (pinch zoom); avoids
// allocating an array of all pointers on every move event
const pinchDist = () => {
  let ax = 0, ay = 0, seen = 0;
  for (const p of pointers.values()) {
    if (seen === 0) { ax = p.x; ay = p.y; }
    else return Math.hypot(p.x - ax, p.y - ay);
    seen++;
  }
  return 0;
};

el.addEventListener('pointerdown', (e) => {
  // only primary contact orbits or taps: mouse/pen button 0, touch (button
  // -1 or 0 by browser). A right/middle mouse press — or a pen barrel/eraser
  // press (button 2/5) — would otherwise toggle a cell on pointerup (and
  // summon the context menu on top)
  if (e.button !== 0 && e.pointerType !== 'touch') return;
  // focus the canvas explicitly: it is tabbable, but not every browser moves
  // focus to a non-control element on pointerdown (Safari), and the documented
  // shortcuts (+/- zoom gates on e.target === el) should work after a click
  el.focus({ preventScroll: true });
  // a failed capture must not abort the handler (the pointer would never be
  // tracked, so the following move/up — including tap-to-toggle — would
  // silently do nothing); tracking proceeds without capture
  try { el.setPointerCapture(e.pointerId); } catch { /* already released */ }
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 1) { downX = e.clientX; downY = e.clientY; dragged = false; }
  else if (pointers.size === 2) { pinchD = pinchDist(); dragged = true; }
});
el.addEventListener('pointermove', (e) => {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  const dx = e.clientX - p.x, dy = e.clientY - p.y;
  p.x = e.clientX; p.y = e.clientY;
  if (pointers.size === 1) {
    // Tap-vs-drag slop in CSS px: within the slop the release is a tap and
    // paintAt toggles the cell under the PRESS point, so drift cannot shift
    // the target; past it the gesture orbits and never paints. Mouse/pen
    // clicks barely move (6px); fingers drift more, so touch gets 10px.
    // Scaling the slop to a cell diameter (tried before) swallowed ordinary
    // drags at coarse resolution / close zoom — ~145px at freq 4, default
    // zoom on a 700px-high viewport — and then toggled a cell on release.
    const slop = e.pointerType === 'touch' ? 10 : 6;
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > slop) dragged = true;
    // Only orbit once the tap-vs-drag slop is crossed: rotating on
    // sub-threshold jitter would move the sphere under a tap and force a
    // repaint while paused.
    if (dragged) {
      const prevTheta = theta, prevPhi = phi;
      theta -= dx * 0.005;
      phi = Math.max(0.15, Math.min(Math.PI - 0.15, phi - dy * 0.005));
      // only flag a repaint when the pose actually changed: zero-delta moves
      // and phi clamped at a pole must not defeat the paused idle-skip
      if (theta !== prevTheta || phi !== prevPhi) viewDirty = true;
    }
  } else if (pointers.size === 2) {
    const d = pinchDist();
    if (d > 0 && pinchD > 0) {
      const next = clampDist(dist * pinchD / d);
      // at a zoom bound the pinch changes nothing: do not force a repaint
      if (next !== dist) { dist = next; viewDirty = true; }
    }
    pinchD = d;
  }
});
const endPointer = (e) => {
  if (!pointers.has(e.pointerId)) return;
  pointers.delete(e.pointerId);
  // fingers remain: re-baseline the pinch distance on the survivors, else
  // the next move ratios against a stale pair and the zoom jumps
  if (pointers.size >= 2) pinchD = pinchDist();
  else if (pointers.size === 0) pinchD = 0;
  // Toggle the cell under the press point (downX/downY), not the release
  // point: sub-threshold drift still counts as a tap, and the release point
  // could sit over a neighbor once the pointer crossed a cell edge.
  if (pointers.size === 0 && !dragged) paintAt(downX, downY);
};
el.addEventListener('pointerup', endPointer);
// a cancelled pointer is gone for good: clear the tap state so its later
// pointerup (if any) cannot be mistaken for a fresh tap and paint a cell.
// lostpointercapture needs the same cleanup: with capture held (the usual
// case, set on pointerdown), losing it — element hidden, capture implicitly
// released — fires lostpointercapture with no following pointerup/cancel,
// and the stale entry would wedge orbit/pinch until the next pointerdown.
// Pinned in test.mjs.
const cancelPointer = (e) => {
  if (!pointers.has(e.pointerId)) return;
  pointers.delete(e.pointerId);
  dragged = true; // suppress any following up-as-tap until the next pointerdown resets it
  if (pointers.size >= 2) pinchD = pinchDist(); // re-baseline on the survivors (see endPointer)
  else if (pointers.size === 0) pinchD = 0;
};
el.addEventListener('pointercancel', cancelPointer);
el.addEventListener('lostpointercapture', cancelPointer);
el.addEventListener('contextmenu', (e) => e.preventDefault()); // the orbit canvas has no menu of its own
el.addEventListener('wheel', (e) => {
  e.preventDefault();
  // deltaY units vary by browser/device: pixels (Chrome), lines (Firefox
  // wheel, ~3/notch), or pages — normalize to pixels so one notch zooms
  // alike everywhere instead of ~40x slower in line mode
  const dyPx = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? innerHeight : 1);
  // a horizontal wheel scroll (deltaY 0) or a zoom clamped at its bounds
  // changes nothing — flag viewDirty only for a real zoom change, so the
  // paused idle-skip still holds
  const next = clampDist(dist * Math.exp(dyPx * 0.0012));
  if (next !== dist) { dist = next; viewDirty = true; }
}, { passive: false });

/**
 * Apply the spherical orbit angles (theta, phi) and distance to the camera.
 */
function updateCamera() {
  const sp = Math.sin(phi);
  camera.position.set(dist * sp * Math.sin(theta), dist * Math.cos(phi), dist * sp * Math.cos(theta));
  camera.lookAt(0, 0, 0);
}

// ---------------- click-to-paint cells ----------------
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
/**
 * Toggle the cell under the given viewport client coordinates (the press point).
 * Fast path raycasts drawn cells (front-facing, near hemisphere only);
 * fallback picks the closest visible cell center inside the sphere silhouette
 * by perpendicular distance from the ray line, within twice the cell's mean
 * circumradius — the cell is toggled whether it is currently live or dead.
 * @param {number} x - Viewport client X of the tap/click.
 * @param {number} y - Viewport client Y of the tap/click.
 */
function paintAt(x, y) {
  // Fast path if no cells exist (should not happen with valid freq, but
  // defend against edge cases)
  if (N === 0) return;
  // The click may land before the next frame renders a drag/zoom: never
  // raycast a stale pose. updateCamera() moves the camera and re-aims it via
  // lookAt, but lookAt calls updateWorldMatrix *before* writing the new
  // quaternion (Object3D.lookAt), so camera.matrixWorld still carries the
  // previous orientation; setFromCamera reads matrixWorld to unproject the
  // ray, so refresh it or the ray direction comes from the old pose.
  updateCamera();
  camera.updateMatrixWorld();
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return;
  ndc.set(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  // Raycaster.setFromCamera normalizes ray.direction (three r170); the
  // fallback's perpendicular-distance math below relies on |D| = 1.
  // Raycasting reads matrixWorld and never refreshes it, so force-propagate
  // group→meshes once per click: freshly rebuilt meshes from a resolution
  // change have identity matrixWorld until a frame renders, and the group may
  // be rotated by auto-rotate — both paths must test the current pose.
  group.updateMatrixWorld(true);
  // Fast path: an exact hit on a drawn cell. The occluder is NOT in the
  // raycast list, so a click aimed at a seam or gap misses and falls to the
  // fallback below (nearest visible cell center) instead of being blocked or
  // toggling a cell on the far side. intersectObjects returns hits sorted by
  // distance (three r170) and the FrontSide material already culls back-facing
  // triangles, so hits[0] is the nearest front-facing cell. face.normal is
  // GEOMETRY-local in r170 (computed from the flat polygon's local vertices —
  // always +Z here), so the mesh matrixWorld alone does NOT lift it to world
  // space: the per-instance matrix must compose in front of it. (The old
  // mesh-only lift compared the group's Z axis against the ray, rejecting
  // valid clicks at random group rotations.)
  const targets = [hexMesh, pentMesh].filter(Boolean);
  if (targets.length === 0) return;
  const hits = raycaster.intersectObjects(targets);
  let hit = hits.length ? hits[0] : null;
  if (hit) {
    if (hit.face?.normal == null || hit.instanceId == null) hit = null;
    else {
      // Lift the geometry-local face normal through the instance matrix to
      // world space, composing the instance matrix under the mesh world matrix.
      hit.object.getMatrixAt(hit.instanceId, _m);
      _m.multiplyMatrices(hit.object.matrixWorld, _m);
      _nrm.copy(hit.face.normal).transformDirection(_m);
      // Near-hemisphere test: for a flat cell plane n·Q = 1, the dot product
      // n·D (normal · ray direction) < -1e-6 means the hit point is on the
      // near side of the cell (facing the camera).  We reject when
      // n·D >= -1e-6 i.e. back-facing or edge-on limb hits whose slivers
      // are not a reliable "aimed at this cell" signal.  The lifted normal
      // test is equivalent to n·O > 1 so no separate distance guard is needed.
      if (_nrm.dot(raycaster.ray.direction) >= -1e-6) hit = null;
    }
  }
  let cellIndex;
  if (hit) {
    cellIndex = hit.object === hexMesh ? hexIds[hit.instanceId] : pentIds[hit.instanceId];
  } else {
    // Missed every drawn polygon (a seam/gap or empty space): toggle the
    // visible cell whose center the ray passes closest to.
    // Cell centers are group-local while the ray is world-space
    // (auto-rotate spins the group), so rotate each center by group.matrixWorld
    // (refreshed above, before the fast-path raycast) before testing it.
    const O = raycaster.ray.origin, D = raycaster.ray.direction;
    // Empty space outside the sphere's silhouette has no cell: require the
    // ray to actually meet the unit sphere. Without this, a ray grazing the
    // limb still has a small perpendicular distance to a far limb center and
    // toggles it from tens of px outside the visible disk (the world-unit
    // tolerance widens in angle as the center gets farther away). D is unit,
    // so |O|² − (O·D)² is the squared distance from the origin to the ray
    // line; the ray meets the unit sphere iff that is ≤ 1 and O·D < 0 (the
    // camera is outside the unit sphere: 1.6 ≤ dist ≤ 8).
    const oDotD = O.dot(D);
    if (oDotD >= 0 || O.lengthSq() - oDotD * oDotD > 1) return;
    let best = Infinity;
    cellIndex = -1;
    for (let i = 0; i < N; i++) {
      // The sphere is centered at the origin and the group only rotates about
      // it, so the rotated unit center is also the world-space outward normal.
      _P.copy(cells[i].n).transformDirection(group.matrixWorld);
      // A unit-sphere point is visible from camera O (|O| = dist > 1) iff
      // P·O > 1 — the horizon circle is tangent to the view cone at P·O = 1.
      // Exact for every ray in the viewport; testing the ray direction instead
      // only approximates visibility and drifts with the view angle.
      if (_P.dot(O) <= 1) continue;
      _rel.subVectors(_P, O);
      const along = _rel.dot(D);
      // Skip if the cell center is behind the ray origin (the perpendicular
      // distance below projects onto the ray's forward half-line).
      if (along <= 0) continue;
      // Perpendicular distance from the ray line to the cell center (D is unit).
      const d2 = _rel.lengthSq() - along * along;
      if (d2 < best) { best = d2; cellIndex = i; }
    }
    if (cellIndex < 0) return;
    // Tolerance: only accept if the cell center is within 2× its mean
    // circumradius (one cell diameter), preventing toggles on distant cells.
    const tol = 2 * cells[cellIndex].r;
    if (best > tol * tol) return;
  }
  alive[cellIndex] ^= 1;
  age[cellIndex] = alive[cellIndex] ? 1 : 0;
  pop += alive[cellIndex] ? 1 : -1; // only this cell changed
  // Keep the sparkline endpoint in sync with the readout: it is the redraw
  // that is stale, not the data — rewriting history's last sample makes the
  // line end at the new pop instead of disagreeing until the next step
  if (history.length) history[history.length - 1] = pop;
  instancesDirty = true; sparkDirty = true;
}

// ---------------- UI wiring ----------------
// addEventListener throughout: it attaches the handler without overwriting
// any other listener on the same event, and keeps every control wired by an
// explicit element reference (see the named-globals note above the simulation
// state for the bare-identifier hazard this module avoids).
// After a *mouse* click, return focus to <body>: a clicked button otherwise
// keeps focus, and the keydown handler below skips BUTTON targets — s/r/→
// would silently do nothing until the user notices and clicks elsewhere
// (clicking the canvas would move focus to it — it is tabbable — but the
// shortcuts shouldn't depend on where the user happened to click next).
// Keyboard-activated clicks (detail === 0: Space/Enter on a focused button)
// keep focus, so the button stays tabbable and Space-repeat keeps working.
const blurAfterMouseClick = (e) => { if (e.detail > 0) e.currentTarget.blur(); };
$('play').addEventListener('click', (e) => {
  playing = !playing;
  $('play').textContent = playing ? 'Pause' : 'Play';
  blurAfterMouseClick(e);
});
$('step').addEventListener('click', (e) => { step(); blurAfterMouseClick(e); });
$('rand').addEventListener('click', (e) => { randomize(); blurAfterMouseClick(e); });
$('clear').addEventListener('click', (e) => { clearWorld(); blurAfterMouseClick(e); });
$('rule').addEventListener('change', (e) => {
  ({ B: ruleB, S: ruleS } = ruleMasks(parseRule(e.target.value)));
});
$('speed').addEventListener('input', (e) => {
  stepsPerSec = +e.target.value;
  $('speedval').textContent = stepsPerSec + '/s';
});
$('density').addEventListener('input', (e) => {
  densityFrac = +e.target.value / 100;
  $('densityval').textContent = `${+e.target.value}%`;
});
$('res').addEventListener('change', (e) => buildWorld(+e.target.value));

window.addEventListener('keydown', (e) => {
  // skip while any control has focus: Space on a focused button would both
  // re-trigger the button (native activation) and call this handler, toggling
  // play twice; and letters pressed while a select/range is focused are for
  // that control, not shortcuts. Mouse-clicked buttons blur back to <body>
  // (see blurAfterMouseClick above), but a clicked or tabbed select/slider
  // keeps focus — as the README documents — and a keyboard-activated button
  // keeps it deliberately, so the skip applies until focus leaves them.
  // with a modifier held these are browser/OS chords (Ctrl+R reloads, …),
  // not shortcuts
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  const tag = e.target.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'TEXTAREA') return;
  if (e.code === 'Space' || e.key === ' ') { e.preventDefault(); $('play').click(); }
  else if ((e.key === '+' || e.key === '=' || e.key === '-' || e.key === '_') && e.target === el) {
    e.preventDefault();
    // +/= zooms in (smaller dist), -/_ zooms out (larger dist), matching the wheel/pinch direction
    const next = clampDist(dist * (e.key === '-' || e.key === '_' ? 1 / 0.88 : 0.88));
    // at a zoom bound the key changes nothing: do not force a repaint
    if (next !== dist) { dist = next; viewDirty = true; }
  }
  else if (e.key === 'ArrowRight' || e.key === 's' || e.key === 'S') step();
  else if (e.key === 'r' || e.key === 'R') randomize();
  else if (e.key === 'c' || e.key === 'C') clearWorld();
  else if (e.key === 'a' || e.key === 'A') spinEl.checked = !spinEl.checked; // toggle auto-rotate (same control as the panel checkbox; takes effect on the next frame via the idle-skip's `spinning` term)
});

/**
 * Resize the renderer, composer, camera, and sparkline canvas.
 * Syncs devicePixelRatio and the camera projection.
 */
function onResize() {
  const dpr = Math.min(devicePixelRatio || 1, 2); // e.g. window moved to another monitor
  // EffectComposer.setPixelRatio() calls setSize() internally, so only sync it
  // when the ratio changes — otherwise every window resize reallocates both
  // composer targets (and the bloom mip chain) twice.
  if (dpr !== renderer.getPixelRatio()) {
    renderer.setPixelRatio(dpr);
    composer.setPixelRatio(dpr);
  }
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
  sizeSpark();
  viewDirty = true; // even while paused, the resized frame must be redrawn once
  // (camera moves set it too — see the orbit/wheel handlers)
}
window.addEventListener('resize', onResize);
visualViewport?.addEventListener('resize', onResize);

// initial control values come from the markup (single source of truth): the
// slider positions drive both the state and their labels, so editing a
// `value=` in the markup never leaves a stale label behind. Auto-rotate also
// honours prefers-reduced-motion — applied at startup and kept live as the
// system setting changes (see the listener below).
stepsPerSec = +$('speed').value;
densityFrac = +$('density').value / 100;
$('speedval').textContent = stepsPerSec + '/s';
$('densityval').textContent = $('density').value + '%';
$('play').textContent = playing ? 'Pause' : 'Play';
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
if (reducedMotion.matches) spinEl.checked = false;
// live-update: a mid-session OS reduced-motion toggle otherwise leaves
// auto-rotate spinning against the user's new preference until reload.
// Re-checked, never forced back on — an explicit user choice wins.
reducedMotion.addEventListener?.('change', (e) => { if (e.matches) spinEl.checked = false; });

// ---------------- main loop ----------------
let firstFrameDrawn = false;
let lastGen = -1, lastPop = -1;
function updateHud() {
  if (gen !== lastGen) { genEl.textContent = gen; lastGen = gen; }
  if (pop !== lastPop) { popEl.textContent = pop; lastPop = pop; }
}

let last = performance.now();
// Browsers throttle rAF in hidden tabs, so `dt` balloons on return. The dt
// clamp only bounds the damage (a ≤0.05 s delta still fires up to 3 steps at
// 60/s) and `last` keeps its old value across the hidden span — re-baseline
// it here so the first visible frame sees a fresh delta instead of a
// catch-up burst.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') last = performance.now();
});
function frame(now) {
  // clamp to [0, 0.05]: a non-monotonic rAF timestamp (e.g. right after the
  // visibility re-baseline above) must not make dt negative — the acc
  // remainder math assumes acc >= 0, and a negative acc would otherwise wrap
  // to a phantom fractional step
  const dt = Math.max(0, Math.min(0.05, (now - last) / 1000));
  last = now;
  // Advance the simulation before deciding whether to draw: a frame that
  // contains a generation step sets instancesDirty/sparkDirty and must render.
  if (playing) {
    acc += dt * stepsPerSec;
    let steps = Math.min(Math.floor(acc), MAX_STEPS_PER_FRAME);
    while (steps-- > 0) step();
    // Keep only the fractional sub-step remainder; whole steps beyond the cap
    // (should it ever bind) are discarded rather than banked, so a slow frame
    // cannot start a catch-up spiral.
    acc = Math.max(0, acc - Math.floor(acc));
  }
  // idle-skip: nothing changed since the last rendered frame — paused or
  // playing slower than the display refresh, no spin, no camera move, no
  // stale HUD values — so skip the redraw instead of burning GPU/battery on a
  // static frame. Auto-rotate also pauses while a pointer is down, so the
  // sphere cannot drift under a gesture; a pointer merely held still is no
  // reason to render (sub-threshold moves neither orbit nor set viewDirty,
  // while real orbit moves, pinch, wheel, and keyboard zoom all set
  // viewDirty; a tap's paintAt flags instancesDirty/sparkDirty instead — the
  // skip respects all of them). The gen/pop clause catches a HUD that would
  // otherwise stay stale while every flag is clean.
  const spinning = spinEl.checked && pointers.size === 0;
  const idleSkip = !spinning && !instancesDirty && !sparkDirty
    && !viewDirty && gen === lastGen && pop === lastPop;
  if (idleSkip) {
    requestAnimationFrame(frame);
    return;
  }

  if (spinning) group.rotation.y += dt * 0.18;

  if (instancesDirty) { updateInstances(); instancesDirty = false; }
  if (sparkDirty) drawSpark(); // clears sparkDirty itself
  viewDirty = false;
  updateCamera();
  composer.render();
  // while the context is lost the renderer's render() early-returns, so this
  // pass drew nothing: keep the boot overlay (its .bsub already says
  // context-lost) until a restored frame actually draws, or the user is left
  // staring at a blank canvas with no message and no pill until restore
  if (!firstFrameDrawn && !contextLost) {
    firstFrameDrawn = true;
    // instances and sparkline are on screen now — drop the overlay for good
    // (the error handler in index.html sets its text; with no overlay left
    // that write is a harmless no-op on a missing element, and showBootMessage
    // checks bootPresent before touching it)
    bootPresent = false;
    document.getElementById('boot')?.remove();
  }
  updateHud();
  requestAnimationFrame(frame);
}

onResize(); // startup sizing: the EffectComposer constructor never scales the custom target by pixel ratio (see composerTarget above), so without this the first — and, absent a window resize, every — frame renders into a CSS-size target and upscales blurry on HiDPI. onResize also sizes the sparkline, so no separate startup sizeSpark() call is needed.
buildWorld(+$('res').value); // resolution picked in the panel (markup-selected, 362 cells today)
// the frame loop clears the loading overlay after its first render (see
// firstFrameDrawn) — if setup above throws (e.g. WebGL unavailable), the
// overlay's error handler in index.html stays visible instead of a blank
// page, so it isn't removed eagerly here.
requestAnimationFrame(frame); // first frame's `now` arrives from rAF itself
