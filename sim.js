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
 * `cells` supplies `neighbors` per index. Ages clamp at MAX_AGE (so the
 * Uint16 never wraps newborn-bright) and reset to 0 on death — visually they
 * saturate at age 22 (main.js lerps newborn→mid by age 6, then mid→oldest
 * color by age 22), long before the MAX_AGE clamp matters; a click-seeded
 * live cell starts at age 1 (see main.js), newborns enter at age 1.
 * @param {number} ruleB bitmask of birth counts (bit c set = born with c neighbors)
 * @param {number} ruleS bitmask of survival counts
 * @returns {number} the new live-cell population
 *
 * Counts are passed as bitmasks (see ruleMasks below) rather than the Sets
 * themselves: this loop runs per cell per generation, and `(mask >> cnt) & 1`
 * avoids a Set lookup per cell. main.js caches the masks in `ruleB`/`ruleS`
 * and rebuilds them when the preset changes.
 */
const MAX_AGE = 0xffff;
/**
 * Convert a parsed rule's count Sets into bitmasks for the hot loop.
 * `(mask >> cnt) & 1` tests whether neighbor count `cnt` is in the set.
 * Using bitmasks avoids a Set lookup per cell: the per-generation step runs
 * per cell, and the bit test is O(1) vs a Set's O(1) average but with higher
 * constant factor from hashing.
 */
export function ruleMasks(rule) {
  const mask = (set) => { let m = 0; for (const c of set) m |= 1 << c; return m; };
  return { B: mask(rule.B), S: mask(rule.S) };
}

export function stepGeneration(cells, alive, age, scratch, ruleB, ruleS) {
  // `scratch` is a per-cell work buffer: each cell's birth/survival result
  // is written here, then all at once copied to the `alive` array via `alive.set()`.
  // Using a shared scratch array avoids allocating per-cell Uint8Array each generation.
  const N = alive.length;
  let pop = 0;
  for (let i = 0; i < N; i++) {
    const nb = cells[i].neighbors;
    let cnt = 0;
    for (let k = 0; k < nb.length; k++) cnt += alive[nb[k]];
    // `(ruleS >> cnt) & 1` : survival if alive (cnt in rule's S set),
    // `(ruleB >> cnt) & 1` : birth if dead (cnt in rule's B set).
    // The stepper reads masks: alive cells test survival, dead cells test birth.
    scratch[i] = alive[i] ? ((ruleS >> cnt) & 1) : ((ruleB >> cnt) & 1);
    pop += scratch[i];
    age[i] = scratch[i] ? Math.min(age[i] + 1, MAX_AGE) : 0;
  }
  alive.set(scratch);
  return pop;
}


