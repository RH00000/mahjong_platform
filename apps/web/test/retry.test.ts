import { describe, expect, it } from 'vitest';
import { retryDelay } from '../src/game/useGame';

describe('retryDelay (reconnect backoff with full jitter)', () => {
  it('the ceiling starts at 500 ms, doubles each failure and stops at 10 s', () => {
    const ceilings = Array.from({ length: 8 }, (_, n) => retryDelay(n, () => 1));
    expect(ceilings).toEqual([500, 1000, 2000, 4000, 8000, 10_000, 10_000, 10_000]);
    expect(retryDelay(1000, () => 1)).toBe(10_000); // no overflow after many failures
  });

  it('the wait is anywhere from 0 to the ceiling, in proportion to the random draw', () => {
    for (let n = 0; n < 8; n++) {
      const ceiling = retryDelay(n, () => 1);
      expect(retryDelay(n, () => 0)).toBe(0);
      expect(retryDelay(n, () => 0.25)).toBe(ceiling * 0.25);
    }
  });
});
