/** Which generator a match seed deals with: `s2:` seeds use SHA-256, older ones the 32-bit generator their replays need. */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { dealHand, hashSeed, startMatch, type Match } from '../src/index.js';

/** Hand `n`'s deal, banker fixed so only the shuffle can differ. */
const deal = (seed: string, n = 0) => {
  const st = dealHand({ ...startMatch(seed), banker: 0, hands: n } satisfies Match);
  return { hands: st.players.map((p) => p.hand), gold: st.goldIndicator, dice: st.dice, wall: st.wall };
};

describe('old seeds (no prefix)', () => {
  it('still deal exactly what they did before the change, so stored matches replay', () => {
    const h = createHash('sha256');
    for (let i = 0; i < 100; i++) {
      const seed = createHash('sha256').update(`old-${i}`).digest('hex').slice(0, 32); // what the server made
      h.update(String(startMatch(seed).banker));
      for (let n = 0; n < 5; n++) h.update(JSON.stringify(deal(seed, n)));
    }
    expect(h.digest('hex')).toBe('111a4fa0c2eb1fe12d4f3b3cfc3daecbdc71188b691f93440540403771983e96');
  });
});

describe('s2: seeds', () => {
  it('two seeds with the same 32-bit hash deal differently', () => {
    const [a, b] = ['s2:2c67fc88bbaecde295cf1cb155208c48', 's2:3a597228f2dc738378c8041dc1a2e25c'] as const;
    expect(hashSeed(a)).toBe(hashSeed(b)); // the old generator can't tell them apart
    for (let n = 0; n < 5; n++) expect(deal(a, n), `hand ${n}`).not.toEqual(deal(b, n));
  });

  it('the same seed always deals the same; another seed or hand number deals something else', () => {
    const seed = 's2:0123456789abcdef0123456789abcdef';
    expect(deal(seed)).toEqual(deal(seed));
    const all = [...Array(20).keys()].flatMap((n) => [deal(seed, n), deal(seed.replace('f', 'e'), n)]);
    expect(new Set(all.map((d) => JSON.stringify(d))).size).toBe(40);
  });
});
