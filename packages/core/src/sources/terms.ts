// Word suggestions for a source's Keywords / Hide words: the words that come up most in its recent headlines,
// plus a few starter words per catalogue topic for a source that hasn't been fetched yet.

const STOP = new Set(`
a about above after again against all also am an and any are as at be because been before being below between both but by
can could did do does doing down during each few for from further had has have having he her here hers him his how i if in
into is it its itself just me more most my no nor not now of off on once only or other our ours out over own same she should
so some such than that the their theirs them then there these they this those through to too under until up very was we were
what when where which while who whom why will with would you your yours new says said get gets got make makes made one two
three first last year years day days week weeks today latest live update updates via may might much many like just still back
amid over could here's what's it's don't can't won't vs per top best way ways use using used know need want see look looks
`.split(/\s+/).filter(Boolean));

const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’.+#-]*[\p{L}\p{N}+#]|[\p{L}\p{N}]/gu;

function words(title: string): string[] {
  return (title.toLowerCase().match(WORD) ?? [])
    .map((w) => w.replace(/['’]s$/, ''))
    .filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w));
}

/**
 * The most common words (and two-word phrases seen at least twice) across headlines, counted once per headline.
 * Phrases win over the single words inside them when they are about as common.
 */
export function topTerms(titles: string[], limit = 18): string[] {
  const one = new Map<string, number>();
  const two = new Map<string, number>();
  for (const t of titles) {
    const w = words(t);
    for (const x of new Set(w)) one.set(x, (one.get(x) ?? 0) + 1);
    const pairs = new Set<string>();
    for (let i = 0; i + 1 < w.length; i++) pairs.add(`${w[i]} ${w[i + 1]}`);
    for (const p of pairs) two.set(p, (two.get(p) ?? 0) + 1);
  }
  const phrases = [...two].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, 6);
  const covered = new Set<string>();
  for (const [p, n] of phrases) for (const w of p.split(' ')) if ((one.get(w) ?? 0) <= n + 1) covered.add(w);
  const singles = [...one].filter(([w, n]) => n >= 2 && !covered.has(w));
  return [...phrases, ...singles]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([w]) => w);
}

/** Starter words per catalogue topic, for sources with no headlines yet. */
export const TOPIC_SEEDS: Record<string, string[]> = {
  ai: ['ai', 'llm', 'openai', 'anthropic', 'gemini', 'agents', 'open source', 'regulation'],
  tech: ['launch', 'apple', 'google', 'microsoft', 'startup', 'privacy', 'chips', 'security'],
  dev: ['javascript', 'typescript', 'python', 'rust', 'release', 'open source', 'api', 'framework'],
  crypto: ['bitcoin', 'ethereum', 'etf', 'solana', 'stablecoin', 'regulation', 'defi', 'hack'],
  business: ['earnings', 'ipo', 'acquisition', 'layoffs', 'funding', 'markets', 'ceo'],
  finance: ['stocks', 'rates', 'inflation', 'fed', 'earnings', 'markets', 'bonds'],
  startups: ['funding', 'seed', 'series a', 'launch', 'acquisition', 'founder', 'yc'],
  marketing: ['seo', 'social media', 'brand', 'campaign', 'ads', 'content', 'email'],
  seo: ['google', 'ranking', 'algorithm', 'search', 'core update', 'backlinks'],
  science: ['study', 'research', 'discovery', 'space', 'climate', 'health', 'physics'],
  space: ['nasa', 'spacex', 'launch', 'mars', 'moon', 'telescope', 'satellite'],
  climate: ['emissions', 'heat', 'renewable', 'solar', 'policy', 'flood', 'carbon'],
  health: ['study', 'vaccine', 'cancer', 'mental health', 'fda', 'nutrition'],
  security: ['breach', 'ransomware', 'vulnerability', 'patch', 'malware', 'zero-day'],
  sports: ['transfer', 'final', 'injury', 'match', 'record', 'coach'],
  football: ['transfer', 'goal', 'premier league', 'champions league', 'injury'],
  cricket: ['test', 't20', 'odi', 'world cup', 'century', 'wicket'],
  gaming: ['release', 'trailer', 'nintendo', 'playstation', 'xbox', 'steam', 'update'],
  design: ['figma', 'typography', 'ux', 'branding', 'accessibility', 'redesign'],
  entertainment: ['trailer', 'box office', 'netflix', 'series', 'album', 'premiere'],
  film: ['trailer', 'box office', 'festival', 'director', 'review', 'premiere'],
  music: ['album', 'tour', 'single', 'release', 'festival', 'grammy'],
  politics: ['election', 'policy', 'vote', 'parliament', 'congress', 'bill'],
  world: ['election', 'conflict', 'summit', 'trade', 'sanctions', 'ceasefire'],
  news: ['breaking', 'election', 'economy', 'policy', 'investigation', 'report'],
};

export function seedsFor(topics: string[]): string[] {
  const out: string[] = [];
  for (const t of topics) for (const w of TOPIC_SEEDS[t] ?? []) if (!out.includes(w)) out.push(w);
  return out.slice(0, 16);
}
