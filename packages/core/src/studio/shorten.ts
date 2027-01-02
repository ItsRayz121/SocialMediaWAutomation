// Keeps a summary shorter than its source. Models ignore "be shorter", so the limit is a number and is checked.
import { countFor, PLATFORMS, type PlatformId } from './platforms';

/** Built-in prompts that ask for a plain summary. The others (threads, LinkedIn posts...) and a user's own set their own length. */
const SUMMARY_PROMPTS = new Set(['news-summary', 'telegram-digest', 'newsletter-blurb']);
const SHARE = 0.6;
const MIN_WORDS = 25; // a headline alone can't be cut further
const MAX_WORDS = 90;
const SLACK = 1.15; // a few words over isn't worth another AI call

const words = (s: string) => s.replace(/https?:\/\/\S+/g, ' ').match(/[\p{L}\p{N}]+(?:['’.,-][\p{L}\p{N}]+)*/gu)?.length ?? 0;

/** Most words a summary of this story may have, or null when the prompt sets its own length. */
export function wordLimit(promptId: string | null | undefined, source: { title?: string | null; summary?: string | null }): number | null {
  if (!promptId || !SUMMARY_PROMPTS.has(promptId)) return null;
  const title = source.title ?? '';
  const summary = source.summary ?? '';
  // An X post's title is the start of its summary: count it once.
  const whole = summary.startsWith(title.replace(/…$/, '').trimEnd()) ? summary : `${title} ${summary}`;
  return Math.min(MAX_WORDS, Math.max(MIN_WORDS, Math.round(words(whole) * SHARE)));
}

/** Words over the limit, links not counted; 0 when it's close enough or there is no limit. */
export function wordsOver(text: string, limit: number | null): number {
  const n = limit === null ? 0 : words(text);
  return limit !== null && n > limit * SLACK ? n - limit : 0;
}

/** Puts a link that runs on from the last sentence on its own line, when the platform has room for it. */
export function linkOnOwnLine(platform: PlatformId, text: string): string {
  const out = text.trim().replace(/(?<=[.!?…"”)])[ \t]*\n?[ \t]*(https?:\/\/\S+)$/u, '\n\n$1');
  return countFor(platform, out) <= PLATFORMS[platform].limit ? out : text.trim();
}
