// Small, dependency-free colour maths: hex parsing, shade ramps, WCAG contrast.

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export function parseHex(hex: string): Rgb {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (m?.[1] === undefined) throw new RangeError(`Not a hex colour: ${hex}`);
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
}

const clamp = (n: number, lo = 0, hi = 1): number => Math.min(hi, Math.max(lo, n));

export function toHex({ r, g, b }: Rgb): string {
  const c = (n: number): string => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** Linear mix in sRGB: t = 0 → a, t = 1 → b. */
export function mix(a: string, b: string, t: number): string {
  const x = parseHex(a);
  const y = parseHex(b);
  return toHex({ r: x.r + (y.r - x.r) * t, g: x.g + (y.g - x.g) * t, b: x.b + (y.b - x.b) * t });
}

/**
 * Ten shades for a Mantine palette, light to dark, with the token itself at index 6
 * (Mantine's default primary shade), so the accent you set is the accent you see.
 */
export function ramp(base: string): [string, string, string, string, string, string, string, string, string, string] {
  const hex = toHex(parseHex(base));
  const lighter = [0.92, 0.8, 0.64, 0.48, 0.32, 0.16].map((t) => mix(hex, '#ffffff', t));
  const darker = [0.15, 0.3, 0.45].map((t) => mix(hex, '#000000', t));
  const [l0, l1, l2, l3, l4, l5] = lighter as [string, string, string, string, string, string];
  const [d0, d1, d2] = darker as [string, string, string];
  return [l0, l1, l2, l3, l4, l5, hex, d0, d1, d2];
}

/** WCAG 2.x relative luminance. */
export function luminance(hex: string): number {
  const { r, g, b } = parseHex(hex);
  const lin = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
