import { describe, expect, it } from 'vitest';
import { completeWords, publishText, relatedWords, WORD_GROUPS } from '../src/index';

describe('publishText', () => {
  it('prefers the channel\'s own text, then the first written version that fits', () => {
    expect(publishText('telegram', { x: 'short', telegram: 'own' }, ['x', 'telegram'])).toEqual({ text: 'own', from: 'telegram' });
    expect(publishText('telegram', { x: 'short' }, ['x'])).toEqual({ text: 'short', from: 'x' });
    expect(publishText('x', { linkedin: 'y'.repeat(900), bluesky: 'fits' }, ['linkedin', 'bluesky'])).toEqual({ text: 'fits', from: 'bluesky' });
    // Nothing fits: name the long one, so the caller can say it is too long.
    expect(publishText('x', { linkedin: 'y'.repeat(900) }, ['linkedin'])?.from).toBe('linkedin');
    expect(publishText('telegram', { x: '  ' }, ['x', 'telegram'])).toBeNull();
  });
});

describe('word suggestions', () => {
  it('keeps every word short enough to save and in one or two words', () => {
    for (const g of WORD_GROUPS) for (const w of g.words) {
      expect(w).toBe(w.trim().toLowerCase());
      expect(w.split(' ').length, w).toBeLessThanOrEqual(2);
      expect(w.length).toBeLessThanOrEqual(40);
    }
  });
  it('completes what is typed, then adds related words', () => {
    const b = completeWords('blockchain');
    expect(b[0]).toBe('blockchain');
    expect(b).toContain('bitcoin');
    expect(completeWords('cryp')[0]).toBe('crypto');
    expect(completeWords('AI')).toEqual(expect.arrayContaining(['ai', 'chatgpt', 'llm']));
    expect(completeWords('zzqx')).toEqual([]);
    expect(completeWords('quil', ['quilark'])).toEqual(['quilark']);
  });
  it('suggests from picked words, without repeating them', () => {
    const r = relatedWords(['crypto']);
    expect(r).toContain('ethereum');
    expect(r).not.toContain('crypto');
    expect(relatedWords(['nothing known'])).toEqual([]);
  });
});
