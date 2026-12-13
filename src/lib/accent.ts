/**
 * The accent: one colour the user picks, and everything the stylesheet needs
 * derived from it.
 *
 * The picked colour is used as it is wherever it is a fill -- the primary
 * button, a switch that is on. Text needs more: "Open file" in a pale yellow on
 * a white page cannot be read. So where the accent is a text colour it is
 * darkened for the light theme and lightened for the dark one, only as far as
 * it takes to be readable there, and what is written on the fill is white or
 * ink, whichever reads better on it.
 */

/** The logo's colour. Mirrors `DEFAULT_ACCENT` in `settings.rs`. */
export const DEFAULT_ACCENT = '#ff4000';

export const ACCENT_PRESETS = [
  { id: 'orange', color: DEFAULT_ACCENT },
  { id: 'red', color: '#d93a3f' },
  { id: 'pink', color: '#d02f86' },
  { id: 'purple', color: '#7a4be0' },
  { id: 'blue', color: '#2468e0' },
  { id: 'teal', color: '#0d8074' },
  { id: 'green', color: '#1c8040' },
  { id: 'yellow', color: '#f5b301' },
] as const;

type Rgb = readonly [number, number, number];

const INK: Rgb = [18, 9, 3];
const WHITE: Rgb = [255, 255, 255];

/** The lightest thing accent text stands on in the dark theme, and the
 *  darkest in the light one: the soft accent fill is accounted for by asking
 *  for a little more than the 4.5:1 that body text needs. */
const PAGE = { light: [237, 237, 240] as Rgb, dark: [44, 44, 46] as Rgb };
const READABLE = 4.7;

export function isAccent(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

function parse(hex: string): Rgb {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function toHex(rgb: Rgb): string {
  return `#${rgb.map((part) => Math.round(part).toString(16).padStart(2, '0')).join('')}`;
}

function mix(from: Rgb, to: Rgb, amount: number): Rgb {
  return [0, 1, 2].map((i) => from[i]! + (to[i]! - from[i]!) * amount) as unknown as Rgb;
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((part) => {
    const c = part / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast between two colours, 1 to 21. */
export function contrast(a: string, b: string): number {
  return contrastOf(parse(a), parse(b));
}

function contrastOf(a: Rgb, b: Rgb): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** `rgb` moved toward `goal` only as far as it takes to be read on `page`. */
function readableOn(rgb: Rgb, page: Rgb, goal: Rgb): Rgb {
  for (let step = 0; step <= 50; step += 1) {
    const candidate = mix(rgb, goal, step / 50);
    if (contrastOf(candidate, page) >= READABLE) return candidate;
  }
  return goal;
}

export interface AccentTokens {
  '--accent': string;
  '--accent-hover': string;
  '--accent-fg': string;
  '--accent-text': string;
  '--accent-soft': string;
}

export function accentTokens(accent: string, dark: boolean): AccentTokens {
  const rgb = parse(isAccent(accent) ? accent : DEFAULT_ACCENT);
  // White keeps its place on any fill it can be read on, since it is what a
  // filled button is expected to carry; ink takes over on the bright ones.
  const onFill = contrastOf(WHITE, rgb) >= 4.5 ? WHITE : contrastOf(INK, rgb) > contrastOf(WHITE, rgb) ? INK : WHITE;
  const text = dark
    ? readableOn(rgb, PAGE.dark, WHITE)
    : readableOn(rgb, PAGE.light, [0, 0, 0]);
  return {
    '--accent': toHex(rgb),
    // Away from what is written on it, so the label only gains contrast.
    '--accent-hover': toHex(mix(rgb, onFill === WHITE ? [0, 0, 0] : WHITE, 0.14)),
    '--accent-fg': toHex(onFill),
    '--accent-text': toHex(text),
    '--accent-soft': `rgb(${rgb.join(' ')} / ${dark ? 0.16 : 0.1})`,
  };
}

/** The last accent applied, for the theme change that has to apply it again. */
let current = DEFAULT_ACCENT;

export function applyAccent(accent: string = current) {
  current = isAccent(accent) ? accent : DEFAULT_ACCENT;
  const root = document.documentElement;
  const tokens = accentTokens(current, root.classList.contains('dark'));
  for (const [name, value] of Object.entries(tokens)) root.style.setProperty(name, value);
}
