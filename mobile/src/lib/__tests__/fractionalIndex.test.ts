/// <reference types="jest" />

import { generateKeyBetween } from '@/lib/fractionalIndex';

describe('fractionalIndex', () => {
  it('generates keys strictly between bounds under repeated mid-insertions', () => {
    const k1 = generateKeyBetween(null, null);
    const k0 = generateKeyBetween(null, k1);
    const k2 = generateKeyBetween(k1, null);

    expect(k0 < k1).toBe(true);
    expect(k1 < k2).toBe(true);

    let prev = k0;
    const next = k1;
    for (let i = 0; i < 20; i += 1) {
      const mid = generateKeyBetween(prev, next);
      expect(prev < mid).toBe(true);
      expect(mid < next).toBe(true);
      prev = mid;
    }
  });

  it('appends sequentially in ascending order', () => {
    const keys: string[] = [];
    let last: string | null = null;
    for (let i = 0; i < 30; i += 1) {
      last = generateKeyBetween(last, null);
      keys.push(last);
    }
    for (let i = 1; i < keys.length; i += 1) {
      expect(keys[i - 1] < keys[i]).toBe(true);
    }
  });
});
