import { describe, it, expect } from 'vitest';
import { wrapText, CARD_THEMES, cardSizeFor } from '../src/index';

const mono = (s: string) => s.length * 10; // 10px per char

describe('wrapText', () => {
  it('wraps on words within the width', () => {
    expect(wrapText('one two three four', mono, 90, 5)).toEqual(['one two', 'three', 'four']);
  });
  it('ellipsises when lines run out', () => {
    const lines = wrapText('alpha beta gamma delta epsilon', mono, 110, 2);
    expect(lines).toHaveLength(2);
    expect(lines[1]!.endsWith('…')).toBe(true);
    expect(mono(lines[1]!)).toBeLessThanOrEqual(110);
  });
  it('breaks a single word that is wider than the line', () => {
    const lines = wrapText('supercalifragilistic', mono, 60, 5);
    expect(lines.every((l) => mono(l) <= 60)).toBe(true);
    expect(lines.join('')).toBe('supercalifragilistic');
  });
  it('keeps explicit line breaks and ignores empty text', () => {
    expect(wrapText('a\nb', mono, 100, 4)).toEqual(['a', 'b']);
    expect(wrapText('   ', mono, 100, 4)).toEqual([]);
  });
});

describe('card presets', () => {
  it('has readable themes and platform sizes', () => {
    expect(CARD_THEMES.length).toBeGreaterThanOrEqual(4);
    for (const t of CARD_THEMES) expect(t.bg).toMatch(/^#[0-9a-f]{6}$/i);
    expect(cardSizeFor('instagram')).toEqual([1080, 1350]);
    expect(cardSizeFor('x')[0]).toBeGreaterThan(cardSizeFor('x')[1]);
  });
});
