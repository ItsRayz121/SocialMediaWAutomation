export interface KeywordFilter {
  include: string[];
  exclude: string[];
}

function escape(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Compiled once per word: building a Unicode regex for every item × word cost tens of ms of CPU per automation scan
// (the free plan allows 10 ms per run).
const wordCache = new Map<string, RegExp>();

function has(text: string, word: string): boolean {
  const w = word.trim().toLowerCase();
  if (!w) return false;
  let re = wordCache.get(w);
  if (!re) {
    // Whole-word match that also works for non-Latin letters.
    re = new RegExp(`(^|[^\\p{L}\\p{N}])${escape(w)}($|[^\\p{L}\\p{N}])`, 'u');
    if (wordCache.size >= 500) wordCache.delete(wordCache.keys().next().value!);
    wordCache.set(w, re);
  }
  return re.test(text);
}

/** Empty include = everything. Any exclude word hides the item. */
export function matchesKeywords(item: { title: string; summary?: string }, f: KeywordFilter): boolean {
  const text = `${item.title} ${item.summary ?? ''}`.toLowerCase();
  if (f.exclude.some((w) => has(text, w))) return false;
  const inc = f.include.filter((w) => w.trim());
  return inc.length === 0 || inc.some((w) => has(text, w));
}

/** "ai, bitcoin ,  etf" → ["ai","bitcoin","etf"]; max 20 words of 40 chars. */
export function parseKeywords(input: unknown): string[] {
  const list = Array.isArray(input) ? input : typeof input === 'string' ? input.split(',') : [];
  return [...new Set(list.map((w) => String(w).trim().toLowerCase()).filter((w) => w && w.length <= 40))].slice(0, 20);
}
