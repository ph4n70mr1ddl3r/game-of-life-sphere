// Opt-in browser smoke test: `npm run smoke` (NOT part of `npm test`).
// test.mjs pins main.js behavior statically because node has no DOM/WebGL;
// this script exercises the real interaction paths (pause/step/reseed keys and
// panel buttons, first-Tab canvas focus + canvas focus retained across
// keyboard shortcuts, shortcut gating while an input or select has focus,
// keyboard-activated buttons toggling once and retaining focus, cell clicks
// inside/outside the sphere, short and long orbit drags, canvas click focus,
// sparkline render, density-slider reseed population, max resolution,
// reseed-on-rebuild, resize-while-paused, context loss/restore, reduced
// motion startup + live change, and page-error cleanliness in both contexts)
// in a headless Chromium. It needs
// playwright-core + a Chromium binary — neither is a project dependency
// (npm test stays dependency-free) — so resolve them from
// the environment and SKIP cleanly (exit 0) when absent:
//   npm i -g playwright-core  OR  PW_DIR=/path/to/node_modules/playwright-core
//   npx playwright install chromium  (or set PW_EXE=/path/to/chromium)
// A local static server is started on an ephemeral port; nothing is published.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = dirname(fileURLToPath(import.meta.url));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.md': 'text/markdown', '.svg': 'image/svg+xml' };

function skip(reason) {
  console.log(`smoke: SKIPPED (${reason}) — install with: npm i -g playwright-core && npx playwright install chromium (or set PW_EXE). The static suite (npm test) still covers the pure logic.`);
  process.exit(0);
}

async function loadPlaywright() {
  const candidates = [];
  if (process.env.PW_DIR) candidates.push(process.env.PW_DIR);
  // `npm root -g` is where a global `npm i -g playwright-core` lands; PW_DIR
  // may point at the package itself or its parent node_modules (handled below).
  try { candidates.push(join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'playwright-core')); } catch { /* npm missing */ }
  for (const c of candidates) {
    try {
      // tolerate a trailing separator on PW_DIR, and accept either the
      // package directory itself or the node_modules directory holding it
      const dir = c.replace(/[\\/]+$/, '');
      const p = dir.endsWith('playwright-core') ? dir : join(dir, 'playwright-core');
      // index.mjs is the ESM entry (named `chromium` export); index.js is CJS
      // whose namespace hides it — prefer .mjs, fall back to unwrapping .js.
      for (const entry of ['index.mjs', 'index.js']) {
        const file = join(p, entry);
        if (!existsSync(file)) continue;
        const mod = await import(pathToFileURL(file).href).catch(() => null);
        const chromium = mod?.chromium || mod?.default?.chromium;
        if (chromium) return { chromium };
      }
    } catch { /* try next */ }
  }
  // last resort: plain import (works if installed locally in the repo)
  try { return await import('playwright-core'); } catch { return null; }
}

function findChromium() {
  if (process.env.PW_EXE && existsSync(process.env.PW_EXE)) return process.env.PW_EXE;
  // the loaded playwright-core's own expected binary (exact revision match)
  try {
    const own = pw.chromium.executablePath?.();
    if (own && existsSync(own)) return own;
  } catch { /* not configured */ }
  // otherwise any cached Chromium under ~/.cache/ms-playwright (a revision
  // mismatch usually still works, and is the common case when playwright-core
  // was updated without re-running `playwright install`)
  const base = join(process.env.HOME || '', '.cache/ms-playwright');
  try {
    for (const d of readdirSync(base).sort().reverse()) {
      // layouts across Playwright revisions: old headless shell, new
      // headless shell, old full Chromium (chrome-linux), new full Chromium
      // (chrome-linux64)
      for (const rel of [
        'chrome-linux/headless_shell',
        'chrome-headless-shell-linux64/chrome-headless-shell',
        'chrome-linux/chrome',
        'chrome-linux64/chrome',
      ]) {
        const p = join(base, d, rel);
        if (existsSync(p)) return p;
      }
    }
  } catch { /* no cache */ }
  return null;
}

const pw = await loadPlaywright();
if (!pw) skip('playwright-core not found');
const exe = findChromium();
if (!exe) skip('no Chromium binary found under ~/.cache/ms-playwright (set PW_EXE)');

const server = createServer(async (req, res) => {
  try {
    let rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (rel === '/') rel = '/index.html';
    const file = normalize(join(ROOT, rel));
    // separator-aware: bare startsWith(ROOT) would also admit a sibling like
    // "<ROOT>-evil/secret" (ROOT is a prefix of it without being its parent)
    if (file !== ROOT && !file.startsWith(ROOT + sep)) { res.writeHead(403).end(); return; }
    const buf = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' }).end(buf);
  } catch { res.writeHead(404).end('not found'); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const url = `http://127.0.0.1:${port}/`;

let failures = 0, checks = 0;
const ok = (name, cond, extra = '') => {
  checks++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let browser;
try {
  try {
    // Modern Chromium requires --enable-unsafe-swiftshader for headless WebGL.
    browser = await pw.chromium.launch({ executablePath: exe,
      args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'] });
  } catch {
    browser = await pw.chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
  }
  const ctx = await browser.newContext({ viewport: { width: 900, height: 700 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  const txt = (id) => page.evaluate((i) => document.getElementById(i)?.textContent, id);
  const num = async (id) => Number(await txt(id));
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => !document.getElementById('boot'), null, { timeout: 10000 }).catch(() => {});
  ok('boot overlay dismissed after first frame', await page.evaluate(() => !document.getElementById('boot')));
  ok('no page errors on load', errors.length === 0, errors.join(' | '));

  // the sparkline is drawn on the first frame alongside the boot dismissal
  const sparkPainted = await page.evaluate(() => {
    const s = document.getElementById('spark');
    const d = s.getContext('2d').getImageData(0, 0, s.width, s.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
    return n;
  });
  ok('sparkline drawn on first frame', sparkPainted > 0, `${sparkPainted} painted px`);

  // the WebGL canvas is prepended to <body>, so it is the first tab stop:
  // Tab reaches the view before the panel controls
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Tab');
  ok('first Tab reaches the WebGL canvas (before the panel controls)',
    await page.evaluate(() => document.activeElement?.id === 'gl'));
  await page.evaluate(() => document.activeElement?.blur());

  // playing: generation advances
  await wait(600);
  const g1 = await num('gen');
  await wait(600);
  const g2 = await num('gen');
  ok('generation advances while playing', g2 > g1, `${g1} -> ${g2}`);

  // focus canvas, Space pauses
  await page.mouse.click(620, 350);
  ok('clicking the canvas focuses it (shortcuts target the view)',
    await page.evaluate(() => document.activeElement?.id === 'gl'));
  await page.keyboard.press('Space');
  await wait(300);
  const gp = await num('gen');
  await wait(500);
  ok('Space pauses (gen frozen)', (await num('gen')) === gp, `gen=${gp}`);
  ok('play button shows Play while paused', (await txt('play')) === 'Play');
  ok('Space keeps focus on the canvas (programmatic click does not blur)',
    await page.evaluate(() => document.activeElement?.id === 'gl'));

  // shortcuts are suspended while a panel control has focus (documented):
  // with the speed slider focused, 's' must not step; blurring restores it
  await page.focus('#speed');
  await page.keyboard.press('s');
  await wait(200);
  ok("panel-control focus suspends shortcuts ('s' does not step)",
    (await num('gen')) === gp, `gen=${await num('gen')}`);
  await page.evaluate(() => document.activeElement?.blur());
  // a focused select likewise consumes keys ('r' would reseed if the shortcut
  // leaked; no rule label starts with R, so type-ahead cannot change the rule)
  const popSel = await num('pop');
  await page.focus('#rule');
  await page.keyboard.press('r');
  await wait(200);
  ok("select focus suspends shortcuts ('r' does not reseed)",
    (await num('gen')) === gp && (await num('pop')) === popSel,
    `gen=${await num('gen')} pop=${await num('pop')}`);
  await page.evaluate(() => document.activeElement?.blur());

  // step keys advance exactly one generation while paused
  await page.keyboard.press('s');
  await wait(250);
  ok("'s' steps exactly one generation while paused", (await num('gen')) === gp + 1, `gen=${await num('gen')}`);
  await page.keyboard.press('ArrowRight');
  await wait(250);
  ok("'→' steps exactly one generation while paused", (await num('gen')) === gp + 2);

  // the Step button mirrors the shortcut and hands focus back to <body>
  const gStepBtn = await num('gen');
  await page.click('#step');
  await page.waitForFunction((g) => Number(document.getElementById('gen').textContent) === g + 1,
    gStepBtn, { timeout: 5000 }).catch(() => {});
  ok('Step button steps one generation and returns focus to <body>',
    (await num('gen')) === gStepBtn + 1 &&
    await page.evaluate(() => document.activeElement === document.body));

  // cell click toggles exactly one cell (pop ±1)
  const popBefore = await num('pop');
  await page.mouse.click(620, 350);
  await wait(300);
  const popAfter = await num('pop');
  ok('click toggles one cell (pop ±1)', Math.abs(popAfter - popBefore) === 1, `${popBefore} -> ${popAfter}`);

  // drag orbit does not error and does not paint
  const popDrag = await num('pop');
  await page.mouse.move(620, 350);
  await page.mouse.down();
  await page.mouse.move(760, 300, { steps: 8 });
  await page.mouse.up();
  await wait(300);
  ok('drag orbits without painting', (await num('pop')) === popDrag);
  // click after drag still toggles (pose refreshed, not stale)
  const popDrag2 = await num('pop');
  await page.mouse.click(620, 350);
  await wait(300);
  ok('click after drag toggles a cell', Math.abs((await num('pop')) - popDrag2) === 1);

  // a short drag past the tap slop orbits without painting (the slop is a
  // small fixed px value, not a cell diameter — a cell-diameter threshold
  // swallowed ordinary drags and toggled a cell on release)
  const popShort = await num('pop');
  await page.mouse.move(620, 350);
  await page.mouse.down();
  await page.mouse.move(660, 350, { steps: 8 });
  await page.mouse.up();
  await wait(300);
  ok('short drag orbits without painting', (await num('pop')) === popShort);

  // a click on empty space outside the sphere silhouette does nothing (the
  // fallback covers seams/gaps on the sphere, not a halo beyond it: at this
  // viewport/dist the sphere radius is ~299 px, so x=800 is ~51 px outside)
  const popOut = await num('pop');
  await page.mouse.click(800, 350);
  await wait(300);
  ok('click outside the sphere silhouette does not paint', (await num('pop')) === popOut);

  // Reseed key resets generation (while paused: stays 0)
  await page.keyboard.press('r');
  await wait(300);
  ok("'r' reseeds (gen back to 0 while paused)", (await num('gen')) === 0, `gen=${await num('gen')} pop=${await num('pop')}`);
  ok('reseed repopulates (>0 live)', (await num('pop')) > 0);

  // Clear button zeroes population
  await page.click('#clear');
  await wait(300);
  ok('Clear zeroes pop and gen', (await num('pop')) === 0 && (await num('gen')) === 0, `pop=${await num('pop')} gen=${await num('gen')}`);

  // the 'c' shortcut clears too (focus is back on <body> after the mouse
  // click above blurred the button, so the keydown handler sees it)
  await page.keyboard.press('r');
  await wait(300);
  ok("'r' reseeds again before the C-key clear check", (await num('pop')) > 0);
  await page.keyboard.press('c');
  await wait(300);
  ok("'c' clears (pop and gen zero)", (await num('pop')) === 0 && (await num('gen')) === 0, `pop=${await num('pop')} gen=${await num('gen')}`);

  // the Reseed button mirrors the r shortcut
  await page.click('#rand');
  await wait(300);
  ok('Reseed button repopulates at gen 0',
    (await num('pop')) > 0 && (await num('gen')) === 0, `gen=${await num('gen')} pop=${await num('pop')}`);

  // the density slider drives the seed on Reseed: at 60% of 362 cells the
  // population lands near 217 (binomial sd ~9), so 45–75% bounds are >5σ
  // from the mean — an ignored/stale densityFrac would stay near 18%
  const totalCells = await page.evaluate(() =>
    Number(document.getElementById('cellcount').textContent.match(/^\d+/)[0]));
  await page.evaluate(() => { const s = document.getElementById('density'); s.value = '60'; s.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.click('#rand');
  await page.waitForFunction((n) => {
    const p = Number(document.getElementById('pop').textContent);
    return p > 0.45 * n && p < 0.75 * n;
  }, totalCells, { timeout: 5000 }).catch(() => {});
  const popDense = await num('pop');
  ok('density slider drives the Reseed population (~60%)',
    popDense > 0.45 * totalCells && popDense < 0.75 * totalCells && (await num('gen')) === 0,
    `${popDense}/${totalCells} = ${(popDense / totalCells).toFixed(2)}`);

  // mouse-clicked panel buttons hand focus back to <body>: Play/Pause toggles
  // the run state and blurs, so the step shortcut keeps working afterwards
  // (keyboard activation, detail === 0, keeps focus instead)
  const gBeforePlay = await num('gen');
  await page.click('#play');
  await page.waitForFunction((g) => Number(document.getElementById('gen').textContent) > g,
    gBeforePlay, { timeout: 5000 }).catch(() => {});
  ok('Play button resumes and hands focus back to <body>',
    (await txt('play')) === 'Pause' &&
    (await num('gen')) > gBeforePlay &&
    await page.evaluate(() => document.activeElement === document.body));
  await page.click('#play');
  ok('Pause button shows Play and hands focus back to <body>',
    (await txt('play')) === 'Play' &&
    await page.evaluate(() => document.activeElement === document.body));
  const gPaused = await num('gen');
  await wait(300);
  ok('paused state holds after the button click', (await num('gen')) === gPaused);
  await page.keyboard.press('s');
  await page.waitForFunction((g) => Number(document.getElementById('gen').textContent) === g + 1,
    gPaused, { timeout: 5000 }).catch(() => {});
  ok("'s' still steps after a mouse-clicked button blurred", (await num('gen')) === gPaused + 1);

  // keyboard-activated buttons: Space on the focused Play button must toggle
  // exactly once — the native activation fires the button, and the window
  // keydown handler must skip BUTTON targets or it would toggle a second time
  // back to paused — while detail === 0 keeps focus on the button
  await page.focus('#play');
  await page.keyboard.press('Space');
  ok('Space on the focused Play button toggles once and keeps focus',
    (await txt('play')) === 'Pause' &&
    await page.evaluate(() => document.activeElement?.id === 'play'));
  await page.keyboard.press('Space');
  ok('Space again on the focused Pause button pauses and keeps focus',
    (await txt('play')) === 'Play' &&
    await page.evaluate(() => document.activeElement?.id === 'play'));
  // Enter on a focused Step button likewise activates once and keeps focus
  const gKbdStep = await num('gen');
  await page.focus('#step');
  await page.keyboard.press('Enter');
  await page.waitForFunction((g) => Number(document.getElementById('gen').textContent) === g + 1,
    gKbdStep, { timeout: 5000 }).catch(() => {});
  ok('Enter on the focused Step button steps once and keeps focus',
    (await num('gen')) === gKbdStep + 1 &&
    await page.evaluate(() => document.activeElement?.id === 'step'));
  await page.evaluate(() => document.activeElement?.blur());

  // Resolution change updates the cell-count label, reseeds at gen 0, and
  // preserves the pause state (play/pause is the user's, not the rebuild's)
  await page.selectOption('#res', '4');
  await page.waitForFunction(() => document.getElementById('cellcount').textContent.startsWith('162 cells'),
    null, { timeout: 5000 }).catch(() => {});
  const cc = await txt('cellcount');
  ok('resolution 4 shows 162 cells', cc.startsWith('162 cells'), cc);
  ok('resolution change reseeds at gen 0 and keeps the pause state',
    (await num('gen')) === 0 && (await num('pop')) > 0 && (await txt('play')) === 'Play',
    `gen=${await num('gen')} pop=${await num('pop')} play=${await txt('play')}`);
  await page.selectOption('#res', '6');
  await page.waitForFunction(() => document.getElementById('cellcount').textContent.startsWith('362 cells'),
    null, { timeout: 5000 }).catch(() => {});
  ok('resolution 6 shows 362 cells', (await txt('cellcount')).startsWith('362 cells'));

  // densest preset: label + hit-testing still toggle exactly one cell
  await page.selectOption('#res', '20');
  await page.waitForFunction(() => document.getElementById('cellcount').textContent.startsWith('4002 cells'),
    null, { timeout: 5000 }).catch(() => {});
  const cc20 = await txt('cellcount');
  ok('resolution 20 shows 4002 cells', cc20.startsWith('4002 cells'), cc20);
  const pop20 = await num('pop');
  await page.mouse.click(620, 350);
  // wait for the rendered HUD (updateHud runs after the frame's render, which
  // is slowest at this density under software GL) rather than a fixed sleep
  await page.waitForFunction((p) => Number(document.getElementById('pop').textContent) !== p,
    pop20, { timeout: 5000 }).catch(() => {});
  const pop20b = await num('pop');
  ok('click toggles one cell at resolution 20', Math.abs(pop20b - pop20) === 1, `${pop20} -> ${pop20b}`);
  await page.selectOption('#res', '6');
  await page.waitForFunction(() => document.getElementById('cellcount').textContent.startsWith('362 cells'),
    null, { timeout: 5000 }).catch(() => {});

  // Rule change + stepping still work
  await page.selectOption('#rule', 'B3/S23');
  // selectOption leaves focus unchanged in current Playwright, but blur so the
  // keydown handler cannot be gated on the focused select if that ever changes
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => Number(document.getElementById('gen').textContent) >= 1,
    null, { timeout: 5000 }).catch(() => {});
  ok('rule change keeps stepping (gen advances)', (await num('gen')) >= 1, `gen=${await num('gen')}`);

  // Sliders sync their labels
  await page.evaluate(() => { const s = document.getElementById('speed'); s.value = '30'; s.dispatchEvent(new Event('input', { bubbles: true })); });
  ok('speed slider label syncs', (await txt('speedval')) === '30/s', await txt('speedval'));
  await page.evaluate(() => { const s = document.getElementById('density'); s.value = '40'; s.dispatchEvent(new Event('input', { bubbles: true })); });
  ok('density slider label syncs', (await txt('densityval')) === '40%');

  // wheel zoom does not error
  await page.mouse.move(620, 350);
  await page.mouse.wheel(0, -400);
  await wait(300);
  ok('wheel zoom: no page errors', errors.length === 0, errors.join(' | '));

  // resize while paused repaints (viewDirty) without error
  await page.setViewportSize({ width: 700, height: 560 });
  await wait(500);
  ok('resize while paused: no page errors', errors.length === 0, errors.join(' | '));
  await page.setViewportSize({ width: 900, height: 700 });
  await wait(400);

  // resume via Space on canvas
  await page.mouse.click(620, 350);
  await page.keyboard.press('Space');
  await wait(300);
  const gr1 = await num('gen');
  await wait(500);
  ok('Space resumes (gen advances)', (await num('gen')) > gr1, `${gr1} -> ${await num('gen')}`);

  // WebGL context loss: the notice pill appears while lost and hides once
  // restored; the app keeps stepping afterwards.
  const ctxLost = await page.evaluate(() => {
    const gl = document.getElementById('gl').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_lose_context');
    if (!ext) return false;
    window.__loseCtx = ext;
    ext.loseContext();
    return true;
  });
  if (!ctxLost) {
    console.log('SKIP  context-loss checks (WEBGL_lose_context unavailable)');
  } else {
    await page.waitForFunction(() => document.getElementById('ctxnotice').classList.contains('show'),
      null, { timeout: 5000 }).catch(() => {});
    ok('context loss shows the notice pill',
      await page.evaluate(() => document.getElementById('ctxnotice').classList.contains('show')));
    await page.evaluate(() => window.__loseCtx.restoreContext());
    await page.waitForFunction(() => !document.getElementById('ctxnotice').classList.contains('show'),
      null, { timeout: 10000 }).catch(() => {});
    ok('context restore hides the pill',
      await page.evaluate(() => !document.getElementById('ctxnotice').classList.contains('show')));
    await page.mouse.click(620, 350); // focus canvas (also toggles a cell)
    await page.keyboard.press('Space'); // pause
    await wait(200);
    const gRestore = await num('gen');
    await page.keyboard.press('s');
    await page.waitForFunction((g) => Number(document.getElementById('gen').textContent) === g + 1,
      gRestore, { timeout: 5000 }).catch(() => {});
    ok('stepping works after context restore', (await num('gen')) === gRestore + 1);
  }

  // enabling reduced motion mid-session unchecks auto-rotate live (the
  // startup path is covered in the second context below)
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForFunction(() => document.getElementById('spin')?.checked === false,
    null, { timeout: 5000 }).catch(() => {});
  ok('mid-session reduced-motion change unchecks auto-rotate',
    await page.evaluate(() => document.getElementById('spin').checked === false));

  ok('zero page/console errors throughout', errors.length === 0, errors.join(' | '));
  await ctx.close();

  // reduced motion unchecks auto-rotate at startup
  const ctx2 = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 700, height: 540 } });
  const page2 = await ctx2.newPage();
  const errors2 = [];
  page2.on('pageerror', (e) => errors2.push(e.message.slice(0, 200)));
  page2.on('console', (m) => { if (m.type() === 'error') errors2.push(m.text().slice(0, 200)); });
  await page2.goto(url, { waitUntil: 'networkidle' });
  await page2.waitForFunction(() => !document.getElementById('boot'),
    null, { timeout: 10000 }).catch(() => {});
  await page2.waitForFunction(() => document.getElementById('spin')?.checked === false,
    null, { timeout: 10000 }).catch(() => {});
  ok('prefers-reduced-motion unchecks auto-rotate', await page2.evaluate(() => document.getElementById('spin').checked === false));
  ok('reduced-motion startup dismisses the boot overlay and logs no errors',
    await page2.evaluate(() => !document.getElementById('boot')) && errors2.length === 0,
    errors2.join(' | '));
  await ctx2.close();
} finally {
  if (browser) await browser.close().catch(() => {});
  server.close();
}
console.log(`smoke: ${checks - failures}/${checks} checks passed${failures ? ` — ${failures} FAILED` : ''}`);
process.exit(failures ? 1 : 0);
