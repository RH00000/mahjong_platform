import { bench, describe } from 'vitest';
import { goldShanten } from '../src/gold.js';
import { createRng } from '../src/tiles.js';
import { bruteShanten, makeCase } from '../test/gold-gen.js';

// Fixed corpus per gold count. Small: the 4-gold brute force takes tens of ms per hand.
const HANDS = 50;

for (let g = 1; g <= 4; g++) {
  const rng = createRng(`gold-bench-${g}`);
  const cases = Array.from({ length: HANDS }, () => makeCase(rng, g));
  describe(`gold shanten, ${g} gold(s), ${HANDS} hands`, () => {
    bench('goldShanten (fast)', () => {
      for (const { c, m } of cases) goldShanten(c, g, m);
    });
    bench('bruteShanten (each combination once)', () => {
      for (const { c, m } of cases) bruteShanten(c, g, m);
    });
  });
}
