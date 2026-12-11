// Pure Game-of-Life rule + generation step, extracted from main.js so the
// rules themselves (not just the polyhedron) are unit-testable in node.
// No DOM, no three.js, no dependencies.

/**
 * Parse a B…/S… rule string into two Sets of neighbor counts (0–8 each).
 * Both counts may be empty (e.g. "B2/S" for Seeds: nothing ever survives).
 * @param {string} s e.g. "B2/S34"
 * @returns {{ B: Set<number>, S: Set<number> }}
 */
export function parseRule(s) {
  const m = /^B([0-8]*)\/S([0-8]*)$/.exec(s);
  if (!m) throw new Error('bad rule: ' + s);
  return { B: new Set([...m[1]].map(Number)), S: new Set([...m[2]].map(Number)) };
}

/**
 * Advance one generation in place.
 * `alive`, `age`, and `scratch` are Uint8Array/Uint16Array views of length N;
 * `cells` supplies `neighbors` per index. Ages clamp at 0xffff (so the
 * Uint16 never wraps newborn-bright) and reset to 0 on death — visually they
 * saturate far earlier (main.js maps age >= 22 to the oldest color); a click-seeded
 * live cell starts at age 1 (see main.js), newborns enter at age 1.
 * @returns {number} the new live-cell population
 */
export function stepGeneration(cells, alive, age, scratch, rule) {
  const N = alive.length;
  let pop = 0;
  for (let i = 0; i < N; i++) {
    const nb = cells[i].neighbors;
    let cnt = 0;
    for (let k = 0; k < nb.length; k++) cnt += alive[nb[k]];
    scratch[i] = alive[i] ? (rule.S.has(cnt) ? 1 : 0) : (rule.B.has(cnt) ? 1 : 0);
    pop += scratch[i];
    age[i] = scratch[i] ? Math.min(age[i] + 1, 0xffff) : 0;
  }
  alive.set(scratch);
  return pop;
}
