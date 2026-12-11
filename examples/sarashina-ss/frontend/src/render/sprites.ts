// Character sprite sheets (sarashina-village format): 96x128 PNG, 3 walk
// frames x 4 rows (down, left, right, up), 32x32 each.

// The sheets are ぴぽや's (https://pipoya.net/), listed in characters.ts.

import { CHARACTERS } from "./characters";

export const ROW = { down: 0, left: 1, right: 2, up: 3 } as const;
export type Dir = keyof typeof ROW;

export const FONT = '"LINE Seed JP", "Hiragino Sans", "Yu Gothic", sans-serif';

const KNOWN = new Set(CHARACTERS.map((c) => c.id));
const POOL = CHARACTERS.filter((c) => c.pool).map((c) => c.id);

/** The persona's sprite id if it names a known one, else a deterministic
 * pick from the everyday sprites by name hash. */
export function spriteId(name: string, sprite?: string | null): string {
  if (sprite && KNOWN.has(sprite)) return sprite;
  let h = 2166136261;
  for (const ch of name) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619);
  return POOL[(h >>> 0) % POOL.length];
}

export function spriteUrl(name: string, sprite?: string | null): string {
  return `${import.meta.env.BASE_URL}assets/characters/${spriteId(name, sprite)}.png`;
}

