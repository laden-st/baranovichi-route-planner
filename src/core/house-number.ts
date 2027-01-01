// This file has no imports on purpose: scripts/build-baranovichi-index.mjs loads it directly in Node.

const LOOKALIKES: Readonly<Record<string, string>> = {
  A: 'А', B: 'В', C: 'С', E: 'Е', H: 'Н', K: 'К', M: 'М', O: 'О', P: 'Р', T: 'Т', X: 'Х',
};

/** "11a" -> "11А", "94 К1" -> "94 к1": Latin lookalikes become Cyrillic, the letter is upper case. */
export const normalizeHouseNumber = (raw: string): string =>
  raw
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase()
    .replace(/[ABCEHKMOPTX]/g, (letter) => LOOKALIKES[letter]!)
    .replace(/\s*К\s*(?=\d)/g, ' к');
