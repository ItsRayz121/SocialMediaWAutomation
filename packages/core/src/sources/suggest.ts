// Word suggestions while typing match / skip words. Plain lists on purpose: instant, free, and no AI call per keystroke.
// Every word is one or two words long, because items match on whole words in a headline.

export interface WordGroup {
  /** Typing or picking any of these brings up the whole group. */
  topic: string[];
  /** Most useful first, broad before narrow. */
  words: string[];
}

export const WORD_GROUPS: WordGroup[] = [
  { topic: ['ai', 'artificial intelligence', 'machine learning'], words: ['ai', 'artificial intelligence', 'openai', 'chatgpt', 'anthropic', 'claude', 'gemini', 'llm', 'ai agents', 'ai model', 'machine learning', 'deepseek', 'mistral', 'llama', 'copilot', 'nvidia', 'robotics', 'ai safety', 'ai regulation', 'open source', 'data center', 'deepmind', 'midjourney', 'hugging face'] },
  { topic: ['crypto', 'cryptocurrency', 'bitcoin', 'ethereum', 'web3'], words: ['crypto', 'cryptocurrency', 'bitcoin', 'btc', 'ethereum', 'eth', 'solana', 'xrp', 'stablecoin', 'blockchain', 'defi', 'bitcoin etf', 'altcoin', 'binance', 'coinbase', 'token', 'airdrop', 'memecoin', 'web3', 'nft', 'crypto regulation', 'crypto hack', 'wallet', 'mining', 'staking', 'layer 2'] },
  { topic: ['blockchain'], words: ['blockchain', 'smart contract', 'layer 2', 'on-chain', 'web3', 'crypto', 'ethereum', 'bitcoin', 'solana', 'defi', 'tokenization', 'stablecoin', 'dao', 'rollup', 'validator', 'bridge', 'cbdc'] },
  { topic: ['tech', 'technology', 'gadgets'], words: ['technology', 'tech', 'apple', 'google', 'microsoft', 'meta', 'amazon', 'samsung', 'tesla', 'iphone', 'android', 'smartphone', 'laptop', 'chips', 'semiconductor', 'startup', 'privacy', 'antitrust', 'wearable', 'cloud'] },
  { topic: ['dev', 'developer', 'programming', 'coding', 'software'], words: ['software', 'developer', 'programming', 'coding', 'javascript', 'typescript', 'python', 'rust', 'react', 'node.js', 'github', 'open source', 'api', 'framework', 'linux', 'docker', 'kubernetes', 'database', 'postgres', 'devops'] },
  { topic: ['security', 'cybersecurity', 'hacking'], words: ['cybersecurity', 'security', 'data breach', 'ransomware', 'malware', 'phishing', 'vulnerability', 'zero-day', 'hackers', 'exploit', 'patch', 'spyware', 'encryption', 'scam'] },
  { topic: ['business', 'economy', 'company'], words: ['business', 'economy', 'earnings', 'revenue', 'ipo', 'acquisition', 'merger', 'layoffs', 'ceo', 'tariffs', 'retail', 'supply chain', 'e-commerce', 'jobs', 'bankruptcy'] },
  { topic: ['finance', 'stocks', 'investing', 'trading', 'markets'], words: ['stocks', 'stock market', 'markets', 'investing', 'inflation', 'interest rates', 'federal reserve', 'fed', 'nasdaq', 's&p 500', 'bonds', 'gold', 'oil', 'forex', 'dividend', 'earnings', 'recession', 'etf'] },
  { topic: ['startup', 'startups', 'funding', 'venture capital'], words: ['startup', 'funding', 'venture capital', 'seed round', 'series a', 'valuation', 'unicorn', 'founder', 'y combinator', 'accelerator', 'acquisition', 'ipo'] },
  { topic: ['marketing', 'seo', 'advertising', 'social media'], words: ['marketing', 'social media', 'seo', 'advertising', 'branding', 'google ads', 'content marketing', 'influencer', 'creator', 'instagram', 'tiktok', 'youtube', 'linkedin', 'algorithm', 'core update', 'email marketing', 'campaign', 'analytics'] },
  { topic: ['design', 'ux', 'ui'], words: ['design', 'ux', 'ui', 'figma', 'typography', 'branding', 'accessibility', 'redesign', 'design system', 'logo', 'illustration', 'interior design', 'architecture'] },
  { topic: ['science', 'research', 'physics'], words: ['science', 'research', 'study', 'discovery', 'physics', 'biology', 'chemistry', 'quantum', 'genetics', 'crispr', 'neuroscience', 'fossil', 'archaeology'] },
  { topic: ['space', 'nasa', 'astronomy'], words: ['space', 'nasa', 'spacex', 'starship', 'rocket', 'satellite', 'moon', 'mars', 'telescope', 'astronomy', 'astronaut', 'asteroid', 'black hole', 'isro', 'blue origin'] },
  { topic: ['climate', 'energy', 'environment'], words: ['climate', 'climate change', 'renewable energy', 'solar', 'wind power', 'nuclear', 'emissions', 'carbon', 'electric vehicles', 'battery', 'wildfire', 'flood', 'heatwave', 'sustainability'] },
  { topic: ['health', 'medicine', 'fitness', 'wellness'], words: ['health', 'mental health', 'medicine', 'vaccine', 'cancer', 'diabetes', 'nutrition', 'fitness', 'sleep', 'obesity', 'fda', 'clinical trial', 'virus', 'hospital', 'longevity'] },
  { topic: ['sports', 'sport'], words: ['sports', 'football', 'cricket', 'basketball', 'tennis', 'formula 1', 'olympics', 'world cup', 'final', 'injury', 'transfer', 'coach', 'record'] },
  { topic: ['football', 'soccer'], words: ['football', 'soccer', 'premier league', 'champions league', 'la liga', 'world cup', 'transfer', 'goal', 'fifa', 'uefa', 'real madrid', 'barcelona', 'arsenal', 'liverpool', 'manager'] },
  { topic: ['cricket'], words: ['cricket', 'ipl', 'psl', 't20', 'odi', 'test match', 'world cup', 'icc', 'wicket', 'century', 'asia cup', 'captain'] },
  { topic: ['gaming', 'games', 'esports'], words: ['gaming', 'video game', 'playstation', 'xbox', 'nintendo', 'steam', 'gta', 'fortnite', 'minecraft', 'esports', 'trailer', 'release date', 'dlc', 'indie game'] },
  { topic: ['entertainment', 'movies', 'film', 'tv', 'music'], words: ['movie', 'box office', 'netflix', 'disney', 'trailer', 'tv series', 'streaming', 'oscars', 'music', 'album', 'concert', 'tour', 'grammy', 'celebrity', 'anime'] },
  { topic: ['politics', 'world', 'government'], words: ['politics', 'election', 'government', 'president', 'congress', 'parliament', 'policy', 'supreme court', 'sanctions', 'ceasefire', 'diplomacy', 'united nations', 'immigration', 'trade'] },
  { topic: ['travel', 'tourism'], words: ['travel', 'tourism', 'airline', 'flights', 'hotel', 'visa', 'airport', 'cruise', 'destination'] },
  { topic: ['food', 'recipes', 'cooking'], words: ['food', 'recipe', 'restaurant', 'cooking', 'chef', 'coffee', 'baking', 'vegan', 'street food'] },
  { topic: ['cars', 'automotive', 'ev'], words: ['cars', 'electric vehicles', 'ev', 'tesla', 'byd', 'toyota', 'bmw', 'self-driving', 'hybrid', 'battery', 'charging', 'recall'] },
  { topic: ['education', 'learning'], words: ['education', 'school', 'university', 'students', 'teachers', 'scholarship', 'online course', 'exam', 'edtech'] },
  { topic: ['real estate', 'property', 'housing'], words: ['real estate', 'housing', 'property', 'mortgage', 'home prices', 'rent', 'construction', 'landlord'] },
  { topic: ['sponsored', 'ads', 'promo'], words: ['sponsored', 'advertisement', 'promo code', 'deal', 'deals', 'discount', 'giveaway', 'coupon', 'black friday', 'affiliate'] },
  { topic: ['rumor', 'opinion', 'clickbait'], words: ['rumor', 'rumour', 'opinion', 'leak', 'gossip', 'quiz', 'horoscope', 'podcast', 'newsletter', 'live blog', 'price prediction'] },
];

/** Broad starting points when nothing is typed or picked yet. */
export const BROAD_WORDS = ['ai', 'crypto', 'technology', 'business', 'stocks', 'startup', 'science', 'health', 'climate', 'sports', 'gaming', 'marketing', 'cybersecurity', 'politics', 'space', 'movie'];

/** Words people often leave out, for "Skip words" and "Hide words". */
export const SKIP_WORDS = ['sponsored', 'rumor', 'opinion', 'deal', 'deals', 'giveaway', 'podcast', 'quiz', 'horoscope', 'price prediction', 'live blog', 'newsletter'];

const clean = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
const uniq = (list: string[]) => [...new Set(list)];

/** Groups about a word: by topic first, else the first two groups that list it. */
function groupsFor(word: string): WordGroup[] {
  const byTopic = WORD_GROUPS.filter((g) => g.topic.includes(word));
  return byTopic.length ? byTopic : WORD_GROUPS.filter((g) => g.words.includes(word)).slice(0, 2);
}

/** Words that go with the ones given, most recent first in, most recent first out. The given words are left out. */
export function relatedWords(words: string[]): string[] {
  const given = words.map(clean).filter(Boolean);
  return uniq(given.flatMap(groupsFor).flatMap((g) => g.words)).filter((w) => !given.includes(w));
}

/** Suggestions for a half-typed word: completions first, then words related to the closest ones. `extra` adds known words. */
export function completeWords(typed: string, extra: string[] = []): string[] {
  const q = clean(typed);
  if (!q) return [];
  const all = uniq([...WORD_GROUPS.flatMap((g) => [...g.words, ...g.topic]), ...extra.map(clean)]);
  const starts = all.filter((w) => w.startsWith(q)).sort((a, b) => Number(b === q) - Number(a === q)); // stable: list order otherwise
  const inside = all.filter((w) => !w.startsWith(q) && w.includes(` ${q}`));
  // One letter matches far too much to guess a topic from.
  const near = q.length < 2 ? [] : (starts[0] === q ? [q] : starts.slice(0, 2));
  return uniq([...starts, ...inside, ...relatedWords(near)]);
}
