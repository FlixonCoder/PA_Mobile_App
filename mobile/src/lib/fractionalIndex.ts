/**
 * Deterministic lexicographic fractional indexing for Notion-style block ordering (PROJ-04).
 * Reordering a block updates only that block's `position` string.
 */

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE = ALPHABET.length;
const MID_CHAR = ALPHABET[Math.floor(BASE / 2)]; // 'V'

function charIndex(ch: string): number {
  const idx = ALPHABET.indexOf(ch);
  if (idx === -1) {
    throw new Error(`Invalid fractional-index character: "${ch}"`);
  }
  return idx;
}

/**
 * Generate a string key strictly between `before` and `after` (in standard JS `<` order).
 * Pass `null` for an unbounded end.
 */
export function generateKeyBetween(before: string | null, after: string | null): string {
  if (before !== null && after !== null && before >= after) {
    throw new Error(`Invalid bounds: "${before}" >= "${after}"`);
  }

  if (before === null && after === null) {
    return MID_CHAR;
  }

  if (before === null && after !== null) {
    const first = charIndex(after[0]);
    if (first > 1) {
      return ALPHABET[Math.floor(first / 2)];
    }
    if (first === 1) {
      return `0${MID_CHAR}`;
    }
    return `0${generateKeyBetween(null, after.slice(1) || null)}`;
  }

  if (before !== null && after === null) {
    const lastIdx = before.length - 1;
    const chIdx = charIndex(before[lastIdx]);
    if (chIdx < BASE - 1) {
      return before.slice(0, lastIdx) + ALPHABET[Math.ceil((chIdx + BASE) / 2)];
    }
    return `${before}${MID_CHAR}`;
  }

  // Both bounds non-null: find common prefix and midpoint
  const a = before as string;
  const b = after as string;
  let i = 0;
  while (i < a.length || i < b.length) {
    const aIdx = i < a.length ? charIndex(a[i]) : 0;
    const bIdx = i < b.length ? charIndex(b[i]) : BASE;
    if (aIdx === bIdx) {
      i += 1;
      continue;
    }
    if (bIdx - aIdx > 1) {
      const mid = Math.floor((aIdx + bIdx) / 2);
      return a.slice(0, i) + ALPHABET[mid];
    }
    // Adjacent characters: keep `a`'s prefix up to `i` and step above `a.slice(i + 1)`
    const prefix = a.slice(0, i) + ALPHABET[aIdx];
    const tail = generateKeyBetween(i + 1 < a.length ? a.slice(i + 1) : null, null);
    return prefix + tail;
  }

  throw new Error(`Cannot generate key between "${a}" and "${b}"`);
}
