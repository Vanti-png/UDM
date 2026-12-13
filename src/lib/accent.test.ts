import { describe, expect, test } from 'vitest';

import { ACCENT_PRESETS, DEFAULT_ACCENT, accentTokens, contrast, isAccent } from './accent';

const AWKWARD = ['#000000', '#ffffff', '#ffff00', '#00ff00', '#0000ff', '#808080'];
const ALL = [...ACCENT_PRESETS.map((preset) => preset.color as string), ...AWKWARD];

describe('the accent', () => {
  test("starts as the logo's colour, used unchanged as a fill", () => {
    expect(DEFAULT_ACCENT).toBe('#ff4000');
    expect(accentTokens(DEFAULT_ACCENT, true)['--accent']).toBe('#ff4000');
    expect(accentTokens(DEFAULT_ACCENT, false)['--accent']).toBe('#ff4000');
  });

  test.each(ALL)('%s stays readable as text and under a label, in both themes', (color) => {
    for (const dark of [false, true]) {
      const tokens = accentTokens(color, dark);
      expect(contrast(tokens['--accent-text'], dark ? '#2c2c2e' : '#ededf0')).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tokens['--accent-fg'], tokens['--accent'])).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tokens['--accent-fg'], tokens['--accent-hover'])).toBeGreaterThanOrEqual(4.5);
    }
  });

  test('anything that is not a colour falls back to the default', () => {
    for (const bad of ['', 'red', '#fff', '#12345g', null, undefined]) expect(isAccent(bad)).toBe(false);
    expect(accentTokens('red', true)).toEqual(accentTokens(DEFAULT_ACCENT, true));
  });
});
