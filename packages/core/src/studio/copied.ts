// How much of a draft is still the source's own wording. Plain word runs, so it costs no AI call and almost no CPU.

const RUN = 5; // this many words in a row, the same as the source, counts as copied
const COPIED_WEIGHT = 10; // one copied phrase weighs as much as a typical slop finding
const WORD = /[\p{L}\p{N}]+(?:['’.,-][\p{L}\p{N}]+)*/gu;
// Links and direct quotes have to stay as they are.
const KEEP = /https?:\/\/\S+|"[^"\n]{1,300}"|“[^”\n]{1,300}”/g;

const norm = (w: string) => w.toLowerCase().replace(/’/g, "'");

/** Phrases of five or more words in a row that the text shares with its source, in the text's own spelling. */
export function copiedPhrases(text: string, source: { title?: string | null; summary?: string | null }): string[] {
  const grams = new Set<string>();
  for (const part of [source.title, source.summary]) {
    const words = (part ?? '').match(WORD)?.map(norm) ?? [];
    for (let i = 0; i + RUN <= words.length; i++) grams.add(words.slice(i, i + RUN).join(' '));
  }
  if (!grams.size) return [];
  const out: string[] = [];
  for (const piece of text.split(KEEP)) {
    const words = [...piece.matchAll(WORD)];
    for (let i = 0; i + RUN <= words.length; i++) {
      const hit = (at: number) => at + RUN <= words.length && grams.has(words.slice(at, at + RUN).map((m) => norm(m[0])).join(' '));
      if (!hit(i)) continue;
      let last = i;
      while (hit(last + 1)) last++;
      const end = words[last + RUN - 1]!;
      out.push(piece.slice(words[i]!.index, end.index + end[0].length));
      i = last + RUN - 1;
    }
  }
  return out;
}

/** What a rewrite has to bring down: the slop score, the copied phrases and the words over the limit. 0 means there is nothing to fix. */
export const rewriteCost = (slop: number, copied: string[], over = 0) => slop + COPIED_WEIGHT * copied.length + over;
