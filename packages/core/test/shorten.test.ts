import { describe, expect, it } from 'vitest';
import { buildDraftRequest, buildRewriteRequest, linkOnOwnLine, lintText, wordLimit, wordsOver, type PromptTemplate } from '../src/index';

const post = Array.from({ length: 70 }, (_, i) => `word${i}`).join(' ');

describe('wordLimit', () => {
  it('is 60% of the story, and counts an X post once though its title is the start of it', () => {
    expect(wordLimit('news-summary', { title: `${post.slice(0, 200)}…`, summary: post })).toBe(42);
  });
  it('stays between 25 and 90 words', () => {
    expect(wordLimit('news-summary', { title: 'Short headline' })).toBe(25);
    expect(wordLimit('news-summary', { title: 'T', summary: `${post} ${post} ${post} ${post}` })).toBe(90);
  });
  it('leaves prompts with their own layout, and a user’s own prompts, alone', () => {
    for (const id of ['thread', 'linkedin-post', 'pr_custom', null]) expect(wordLimit(id, { title: post })).toBeNull();
  });
});

it('wordsOver allows a little slack and does not count links', () => {
  expect(wordsOver(post, 42)).toBe(28);
  expect(wordsOver('one two three https://x.com/a/status/1', 3)).toBe(0);
  expect(wordsOver(post, 65)).toBe(0);
  expect(wordsOver(post, null)).toBe(0);
});

it('linkOnOwnLine moves a link that follows a sentence, and only then', () => {
  const url = 'https://x.com/a/status/1';
  for (const gap of [' ', '\n', '\n\n']) expect(linkOnOwnLine('telegram', `It ended.${gap}${url}`)).toBe(`It ended.\n\n${url}`);
  expect(linkOnOwnLine('telegram', `Read: ${url}`)).toBe(`Read: ${url}`);
  const full = `${'a'.repeat(255)}. ${url}`; // exactly 280 on X
  expect(linkOnOwnLine('x', full)).toBe(full);
});

it('puts the limit in both requests only when it applies', () => {
  const prompt: PromptTemplate = { id: 'news-summary', name: 'N', goal: '', platforms: ['any'], system: 'S', template: '{source}' };
  const item = { title: post.slice(0, 200), summary: post };
  expect(buildDraftRequest({ prompt, platform: 'telegram', item }).prompt).toContain('at most 42 words');
  expect(buildDraftRequest({ prompt: { ...prompt, id: 'thread' }, platform: 'telegram', item }).prompt).not.toContain('at most');
  expect(buildDraftRequest({ prompt, platform: 'telegram', item, voice: { name: 'V', card: 'Length: long', examples: [] } }).prompt).not.toContain('at most 42');
  const long = buildRewriteRequest({ text: post, lint: lintText(post), maxWords: 42, platform: 'telegram' });
  expect(long.prompt).toContain('at most 42 words');
  expect(long.system).not.toContain('every fact');
  expect(buildRewriteRequest({ text: 'Hi', lint: lintText('Hi'), platform: 'x' }).system).toContain('every fact');
});
