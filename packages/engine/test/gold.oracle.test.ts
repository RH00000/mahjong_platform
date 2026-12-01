/**
 * Gold oracle (run with `pnpm test:gold`).
 * Layer 1 (no golds): fast vs the slow references in gold-ref.ts.
 * Layer 2 (1-4 golds): fast vs brute force, each gold combination tried once.
 */
import { describe, expect, it } from 'vitest';
import { createRng, goldNeed, goldShanten, isWinningHand } from '../src/index.js';
import { bruteShanten, makeCase, someCombo, withSub } from './gold-gen.js';
import { isCompleteNoGold, refNeed } from './gold-ref.js';

const HANDS: readonly number[] = [30_000, 30_000, 30_000, 10_000, 2_000]; // by gold count

// A long synchronous loop starves vitest's worker heartbeat ("Timeout calling onTaskUpdate"); yield now and then.
const breathe = () => new Promise<void>((r) => setTimeout(r));

describe('gold oracle', { timeout: 600_000 }, () => {
  it(`layer 1: no golds, ${HANDS[0]} hands`, async () => {
    const rng = createRng('gold-oracle-0');
    let wins = 0;
    for (let i = 0; i < HANDS[0]!; i++) {
      if (i % 200 === 0) await breathe();
      const { c, m, full, label } = makeCase(rng, 0);
      const s = goldShanten(c, 0, m);
      expect(s, label).toBe(refNeed(c, 5 - m) - 1);
      const quad = c.indexOf(4);
      if (quad >= 0) expect(goldNeed(withSub(c, [quad]), m), `${label} +5th`).toBe(refNeed(withSub(c, [quad]), 5 - m));
      if (full) {
        const w = isWinningHand(c, 0, m);
        expect(w, label).toBe(isCompleteNoGold(c, 5 - m));
        if (w) wins++;
      } else {
        const someDrawWins = someCombo(1, (sub) => isCompleteNoGold(withSub(c, sub), 5 - m));
        expect(s === 0, label).toBe(someDrawWins);
      }
    }
    expect(wins).toBeGreaterThan(0);
  });

  for (let g = 1; g <= 4; g++) {
    it(`layer 2: ${g} gold(s), ${HANDS[g]} hands`, async () => {
      const rng = createRng(`gold-oracle-${g}`);
      let wins = 0;
      for (let i = 0; i < HANDS[g]!; i++) {
        if (i % 20 === 0) await breathe();
        const { c, m, full, label } = makeCase(rng, g);
        expect(goldShanten(c, g, m), label).toBe(bruteShanten(c, g, m));
        if (full) {
          const w = isWinningHand(c, g, m);
          expect(w, label).toBe(someCombo(g, (sub) => isCompleteNoGold(withSub(c, sub), 5 - m)));
          if (w) wins++;
        }
      }
      expect(wins).toBeGreaterThan(0);
    });
  }
});
