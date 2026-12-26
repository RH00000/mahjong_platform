import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { sha256 } from '../src/sha256.js';
import { createRng, createSecureRng } from '../src/tiles.js';

const hex = (words: Uint32Array): string => [...words].map((w) => w.toString(16).padStart(8, '0')).join('');
const node = (text: string): string => createHash('sha256').update(text).digest('hex');

it("matches Node's SHA-256 at every length from 0 to 300, so every padding case and several blocks", () => {
  const rng = createRng('sha256');
  for (let n = 0; n <= 300; n++)
    for (let k = 0; k < 5; k++) {
      const text = Array.from({ length: n }, () => String.fromCharCode(rng.nextInt(128))).join('');
      expect(hex(sha256(text)), `length ${n}, try ${k}`).toBe(node(text));
    }
});

it('refuses text it would hash differently from Node', () => {
  expect(() => sha256('金')).toThrow(RangeError);
});

it("createSecureRng gives the words of Node's SHA-256 of seed#0, seed#1, ...", () => {
  const rng = createSecureRng('s2:abc/0');
  const words = Uint32Array.from({ length: 80 }, () => rng.nextInt(2 ** 32));
  expect(hex(words)).toBe(Array.from({ length: 10 }, (_, n) => node(`s2:abc/0#${n}`)).join(''));
});
