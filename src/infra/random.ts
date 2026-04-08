import { randomBytes } from "node:crypto";

const ALPHANUM_LOWER = "0123456789abcdefghijklmnopqrstuvwxyz";

/**
 * Generates a lower-case [0-9a-z] id using crypto-grade randomness.
 *
 * Uses rejection sampling to avoid modulo bias.
 */
export function randomLowerAlphaNum(length: number): string {
  if (!Number.isFinite(length) || length <= 0) {
    throw new Error(`randomLowerAlphaNum: invalid length ${length}`);
  }

  const target = Math.floor(length);
  const chars: string[] = [];

  // Largest multiple of 36 less than 256 (to avoid bias when doing % 36).
  const max = 36 * 7; // 252

  while (chars.length < target) {
    // Pull more entropy than needed to keep it fast.
    const buf = randomBytes(Math.max(16, target));
    for (const b of buf) {
      if (b >= max) continue;
      chars.push(ALPHANUM_LOWER[b % 36]);
      if (chars.length >= target) break;
    }
  }

  return chars.join("");
}

