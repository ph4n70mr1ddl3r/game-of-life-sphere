// Pure Game-of-Life rule + generation step, extracted from main.js so the
// rules themselves (not just the polyhedron) are unit-testable in node.
// No DOM, no three.js, no dependencies.

/**
 * Parse a B…/S… rule string into two Sets of neighbour counts.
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
 * `cells` supplies `neighbors` per index. Ages clamp at 0xffff (before the
 * Uint16 would wrap newborn-bright) and reset to 0 on death; a click-seeded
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
  }
  for (let i = 0; i < N; i++) {
    if (scratch[i]) age[i] = Math.min(age[i] + 1, 0xffff);
    else age[i] = 0;
  }
  alive.set(scratch);
  return pop;
}
