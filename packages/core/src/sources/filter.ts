export interface KeywordFilter {
  include: string[];
  exclude: string[];
}

function escape(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function has(text: string, word: string): boolean {
  const w = word.trim().toLowerCase();
  if (!w) return false;
  // Whole-word match that also works for non-Latin letters.
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escape(w)}($|[^\\p{L}\\p{N}])`, 'u').test(text);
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
