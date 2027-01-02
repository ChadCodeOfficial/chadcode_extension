// Colors (Chad 0.8.86, the `colors` capability): a color as the protocol carries it (`{ red, green, blue, alpha }`,
// each 0–1) to and from hex, written as Chad writes hex: `#rrggbb`, or `#rrggbbaa` when not opaque, lowercase, channels
// clamped. Chad reads every CSS notation (rgb(), hsl(), oklch(), names) in values; here only hex is read.

import type { RgbaColor } from './protocol.ts';

const byte = (x: number): number => Math.floor(Math.min(Math.max(Number.isNaN(x) ? 0 : x, 0), 1) * 255 + 0.5);
const two = (n: number): string => n.toString(16).padStart(2, '0');

/** `{ red, green, blue, alpha }` → `#rrggbb` (or `#rrggbbaa` when not opaque). */
export function colorToHex(c: RgbaColor): string {
  const a = byte(c.alpha ?? 1);
  return `#${two(byte(c.red))}${two(byte(c.green))}${two(byte(c.blue))}${a === 255 ? '' : two(a)}`;
}

/** `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa` → `{ red, green, blue, alpha }`; `null` for anything else. */
export function hexToColor(text: string): RgbaColor | null {
  const m = /^#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(text);
  if (!m) return null;
  let d = m[1];
  if (d.length <= 4) d = [...d].map((c) => c + c).join('');
  if (d.length === 6) d += 'ff';
  const [red, green, blue, alpha] = [0, 2, 4, 6].map((i) => parseInt(d.slice(i, i + 2), 16) / 255);
  return { red, green, blue, alpha };
}
