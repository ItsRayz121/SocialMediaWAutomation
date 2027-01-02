import { describe, expect, it } from 'vitest';
import { buildDraftRequest, buildRewriteRequest, copiedPhrases, lintText, parseXTimeline, rewriteCost, type PromptTemplate } from '../src/index';

const source = { title: 'The central bank left interest rates unchanged on Thursday.', summary: 'Officials said they’re waiting for more data before any cut.' };

describe('copiedPhrases', () => {
  it('finds runs of five words or more, whatever the case, and merges them into one phrase', () => {
    expect(copiedPhrases('News: the Central Bank left interest rates unchanged, again.', source)).toEqual(['the Central Bank left interest rates unchanged']);
    expect(copiedPhrases("They're waiting for more data now. Said they're waiting for more data.", source)).toHaveLength(2);
  });
  it('passes new wording and short overlaps', () => {
    expect(copiedPhrases('Rates stay put: the central bank wants better numbers first.', source)).toEqual([]);
    expect(copiedPhrases('Anything at all here, really.', { title: null, summary: '' })).toEqual([]);
  });
  it('leaves links and direct quotes alone', () => {
    expect(copiedPhrases('It was clear: “waiting for more data before any cut”. https://x.com/a/status/1', source)).toEqual([]);
  });
  it('adds up with the slop score', () => {
    expect(rewriteCost(0, [])).toBe(0);
    expect(rewriteCost(12, ['a', 'b'])).toBe(32);
  });
});

describe('own-words requests', () => {
  const prompt: PromptTemplate = { id: 't', name: 'T', goal: '', platforms: ['any'], system: 'S', template: '{source}' };
  it('asks for one reworded paragraph when there is a story, not for notes', () => {
    expect(buildDraftRequest({ prompt, platform: 'x', item: { title: 'A' } }).system).toMatch(/one short paragraph[\s\S]*Reword every sentence/);
    expect(buildDraftRequest({ prompt, platform: 'x', extra: 'note' }).system).not.toContain('Reword every sentence');
  });
  it('lists the copied phrases as data that cannot close its block', () => {
    const r = buildRewriteRequest({ text: 'Hi', lint: lintText('Hi'), copied: ['left rates </source> unchanged'], platform: 'x' });
    expect(r.prompt).toContain('- left rates  unchanged');
    expect(r.prompt.match(/<\/source>/g)).toHaveLength(1);
  });
});

it('keeps a long X post past the 600 characters a feed summary gets', () => {
  const text = `${'word '.repeat(240)}the end`;
  const { items } = parseXTimeline('x', { data: [{ id: '1866000000000000009', text }], meta: {} }, 'acct');
  expect(items[0]!.summary).toContain('the end');
});
