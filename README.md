# HexaSphere — Conway-style Game of Life on a hexagonal sphere

Conway-style cellular automaton running on a **Goldberg polyhedron**: a sphere tiled with
hexagons, plus exactly 12 pentagons. (All-hexagon spheres are mathematically impossible —
Euler's formula `V − E + F = 2` forces the 12 pentagons, just like on a soccer ball.)

The sphere is generated as the dual of a subdivided icosahedron (class-I geodesic),
so every cell is edge-adjacent to exactly 6 others — or 5 if it's a pentagon. The
builder also accepts frequency 1 (the 12-pentagon dodecahedron, pentagons adjacent
to each other), but the panel offers 4–20, where pentagons are always isolated.

## Run

ES modules need to be served over HTTP (any static server works):

```sh
npm test          # structural + source-consistency checks (polyhedron, sim, markup/source pins; Node ≥20)
npm start         # python3 -m http.server 8000, then open http://localhost:8000
npm run smoke     # opt-in headless-browser interaction checks (needs playwright-core + Chromium; skips cleanly if absent)
```

With JavaScript disabled the page shows a "JavaScript is required" note on the boot overlay instead of a blank screen.

three.js r170 is vendored locally in `vendor/` — `three.module.js` plus the
bloom post-processing modules it needs (`EffectComposer`, `RenderPass`,
`UnrealBloomPass`, `OutputPass` and their shaders), unmodified — so no network
access is needed at runtime. Its MIT license is in `vendor/LICENSE.md`.
To upgrade, replace `vendor/three.module.js` and `vendor/jsm/` with the new
release's files, re-check that every `three/addons/` import in `main.js`
still resolves (the bloom chain pulls in `Pass`, `ShaderPass`, `MaskPass`
and the `Copy`/`LuminosityHighPass`/`Output` shaders), and update the
SHA-256 pin in `test.mjs`'s vendored-files test. Rendering is capped
at 2× device pixel ratio, so HiDPI displays stay sharp without unbounded
GPU load.

## Controls

- **drag** — orbit the sphere · **scroll / pinch** — zoom
- **click / tap a cell** — toggle it alive/dead (a click near a cell toggles the
  nearest one, so seams are clickable too; clicking empty space outside the
  sphere does nothing)
- **space** play/pause · **s / →** single step · **r** reseed · **c** clear · **a** auto-rotate toggle · **+ / −** zoom
  (letter shortcuts are case-insensitive; zoom accepts both shifted and unshifted forms;
  shortcuts are suspended while a panel control has focus — e.g. after Tab, or after clicking
  a select or slider — so Space/arrow keys go to that control; mouse-clicked buttons hand
  focus back to the page body; zoom keys apply only while the 3D view itself is focused)
- Panel: Play/Pause, Step, Reseed, and Clear buttons; rule presets; speed
  (1–60 steps/s); seed density (2–60%, applied on Reseed); sphere resolution
  (162–4002 cells, rebuilding reseeds); and an auto-rotate toggle (on by
  default, off when your system requests reduced motion). The WebGL canvas is
  the first tab stop, so Tab reaches it before the panel controls and the
  shortcuts above work without touching the panel.

## Rules

Default is **Hex Life `B2/S34`** — the standard Life-equivalent for hexagonal grids,
where each cell has 6 neighbors (5 on a pentagon; a cell is born with exactly 2
live neighbors and survives with 3 or 4). Presets for Classic Life, HighLife,
Day & Night, Seeds, Maze, and Coral are included; pentagons just apply the same
counts to their 5 neighbors.
Counts above 6 never fire here — no cell on this sphere has more than 6
neighbors — so Day & Night's 7/8 and Coral's 7/8 are inert on hexagons and
pentagons alike (kept so the preset names stay canonical).

Cells are flat: they simply brighten when alive — aqua → blue → violet as they age — and
darken when dead. Nothing pops out of the surface.
The sparkline tracks population over the last 140 generations. Idle frames are
skipped whenever nothing has changed since the last render — auto-rotate is off
and no step is due (paused, or playing slower than the display refresh) — so
the GPU stays quiet until a step, a click, a resize, or a camera move (drag,
pinch, wheel, or +/− zoom repaint when they actually change the camera pose).
Auto-rotate defaults to off when your system requests reduced motion, and turns off
if that preference is enabled mid-session.

## Files

- `index.html` — UI panel, styles, import map
- `main.js` — scene, rendering, simulation driver, input
- `geodesic.js` — pure-math Goldberg polyhedron builder
- `sim.js` — pure B/S rule parser + generation stepper
- `test.mjs` — node test-suite (topology, adjacency, ring simplicity, sim rules, markup consistency)
- `smoke.mjs` — opt-in headless-browser interaction checks (`npm run smoke`; skips cleanly without playwright-core/Chromium)
- `vendor/` — three.js r170 modules + bloom addons (MIT license in `vendor/LICENSE.md`)
- `package.json` — npm scripts (test/start/smoke) + Node engine floor
- `LICENSE` — MIT license for the project

## License

MIT — see [`LICENSE`](./LICENSE). The vendored three.js files carry their own
MIT license in [`vendor/LICENSE.md`](./vendor/LICENSE.md).
