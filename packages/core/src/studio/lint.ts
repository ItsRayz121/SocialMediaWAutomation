import { countFor, PLATFORMS, type PlatformId } from './platforms';

export interface LintFinding {
  rule: 'phrase' | 'em-dash' | 'emoji' | 'hashtags' | 'exclaim' | 'opener' | 'closer' | 'not-just' | 'triplet' | 'length';
  message: string;
  start: number;
  end: number;
  excerpt: string;
  weight: number;
}

export interface LintResult {
  score: number; // 0 clean … 100 heavy
  findings: LintFinding[];
}

// Words and phrases that mark text as machine-written. Source: humanizer/unslop guidance. Users can add their own.
export const DEFAULT_BANNED = [
  'delve', 'delves', 'delving', 'tapestry', 'testament to', "in today's fast-paced world", "in today's digital age", "in today's world",
  'game-changer', 'game changer', 'unlock', 'unlocks', 'unleash', 'elevate', 'elevates', 'seamless', 'seamlessly', 'leverage',
  'navigate the complexities', 'ever-evolving', 'ever-changing', 'landscape', 'realm', 'embark', 'robust', 'cutting-edge',
  'revolutionize', 'revolutionizing', 'harness', "it's important to note", 'it is important to note', 'in conclusion', 'moreover',
  'furthermore', 'crucial', 'pivotal', 'vibrant', 'bustling', 'intricate', 'meticulous', 'meticulously', 'showcase', 'showcasing',
  'foster', 'fostering', 'synergy', 'paradigm', 'holistic', 'transformative', 'groundbreaking', 'dive into', 'deep dive',
  "let's dive", 'buckle up', 'at the end of the day', 'look no further', 'stay tuned', 'supercharge', 'empower', 'empowering',
  'next-level', 'unparalleled', 'in the world of', 'when it comes to', 'a myriad of', 'plethora', 'nestled', 'boasts',
  'redefine', 'redefining', 'resonate', 'resonates', 'underscore', 'underscores', 'game-changing', 'must-have', 'mind-blowing',
];

function escape(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const MAX_PER_RULE = 50;

// One regex for all banned phrases, longest first so a phrase wins over a word inside it. Compiling ~100 Unicode
// regexes per call cost ~100 ms of CPU in a fresh Worker (the free plan allows 10 ms per run); one costs ~2 ms.
// Cached per word list, since a workspace's own banned words are the only thing that changes.
const phraseCache = new Map<string, RegExp>();
function phraseRegex(extra: string[]): RegExp {
  const words = [...new Set([...DEFAULT_BANNED, ...extra].map((w) => w.trim().toLowerCase()).filter(Boolean))].sort((a, b) => b.length - a.length);
  const key = words.join('\n');
  let re = phraseCache.get(key);
  if (!re) {
    re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.map(escape).join('|')})(?![\\p{L}\\p{N}])`, 'giu');
    if (phraseCache.size >= 50) phraseCache.delete(phraseCache.keys().next().value!);
    phraseCache.set(key, re);
  }
  re.lastIndex = 0;
  return re;
}
const OPENER = /^(in today's|ever wondered|are you (tired|ready|looking|struggling)|imagine (a|if|this)|picture this|let's (dive|talk|explore|unpack)|big news|exciting news|attention|did you know|here's (the thing|why)|buckle up|in a world where)/i;
const CLOSER = /(what do you think\??|thoughts\??|let me know in the comments|stay tuned|drop a comment|agree\?|follow for more|like and share|the future is (here|now)|let's (connect|discuss))[.!?\s]*$/i;
const NOT_JUST = /\b(it'?s|this is|is|isn'?t) (not )?(just|only|merely) (a |an |the )?[^.,;!?\n]{1,60}[,;—–-]\s*(it'?s|but|this is)\b/gi;
const TRIPLET = /\b([A-Za-z]+), ([A-Za-z]+),? and ([A-Za-z]+)\b/g;
const EMOJI = /\p{Extended_Pictographic}/gu;

/** allowEmoji: a copied style that uses emoji (see voice.ts), so they aren't counted as slop. */
export function lintText(input: string, opts: { platform?: PlatformId; banned?: string[]; allowEmoji?: boolean } = {}): LintResult {
  const text = input.replace(/’/g, "'"); // same length, so positions still match the input
  const findings: LintFinding[] = [];
  if (!text.trim()) return { score: 0, findings };
  const add = (f: LintFinding) => findings.push(f);

  let phraseCount = 0;
  for (const m of text.matchAll(phraseRegex(opts.banned ?? []))) {
    if (phraseCount++ >= MAX_PER_RULE) break;
    add({ rule: 'phrase', message: 'Sounds machine-written', start: m.index, end: m.index + m[0].length, excerpt: input.slice(m.index, m.index + m[0].length), weight: 12 });
  }

  const dashes = [...text.matchAll(/—| -- /g)];
  const dashAllowed = Math.max(1, Math.floor(text.length / 280));
  if (dashes.length > dashAllowed) {
    const d = dashes[dashAllowed]!;
    add({ rule: 'em-dash', message: `${dashes.length} em dashes. Use commas or full stops.`, start: d.index, end: d.index + d[0].length, excerpt: d[0], weight: 10 });
  }

  const emoji = [...text.matchAll(EMOJI)];
  if (!opts.allowEmoji && emoji.length > 1 + Math.floor(text.length / 200)) {
    const e = emoji[0]!;
    add({ rule: 'emoji', message: `${emoji.length} emoji. Keep one at most.`, start: e.index, end: e.index + e[0].length, excerpt: e[0], weight: 10 });
  }

  const tags = [...text.matchAll(/(^|\s)#[\p{L}\p{N}_]+/gu)];
  const tagLimit = opts.platform ? PLATFORMS[opts.platform].hashtags : 3;
  if (tags.length > tagLimit) {
    const t = tags[0]!;
    const s = t.index + t[1]!.length;
    add({ rule: 'hashtags', message: `${tags.length} hashtags. ${tagLimit === 0 ? 'None needed here.' : `Use ${tagLimit} at most.`}`, start: s, end: t.index + t[0].length, excerpt: t[0].trim(), weight: 10 });
  }

  const bangs = [...text.matchAll(/!/g)];
  if (bangs.length > 1) {
    const b = bangs[1]!;
    add({ rule: 'exclaim', message: `${bangs.length} exclamation marks.`, start: b.index, end: b.index + 1, excerpt: '!', weight: Math.min(18, 6 * (bangs.length - 1)) });
  }

  const lead = text.length - text.trimStart().length;
  const op = text.trimStart().match(OPENER);
  if (op) add({ rule: 'opener', message: 'Clichéd opening. Start with the news.', start: lead, end: lead + op[0].length, excerpt: input.slice(lead, lead + op[0].length), weight: 12 });

  const tail = text.trimEnd();
  const cl = tail.match(CLOSER);
  if (cl && cl.index !== undefined) add({ rule: 'closer', message: 'Stock sign-off. End on a fact or a real question.', start: cl.index, end: cl.index + cl[0].trimEnd().length, excerpt: input.slice(cl.index, cl.index + cl[0].trimEnd().length), weight: 10 });

  let nj = 0;
  for (const m of text.matchAll(NOT_JUST)) {
    if (nj++ >= MAX_PER_RULE) break;
    add({ rule: 'not-just', message: '"Not just X, it\'s Y" is a stock pattern.', start: m.index, end: m.index + m[0].length, excerpt: input.slice(m.index, m.index + m[0].length), weight: 12 });
  }

  const triplets = [...text.matchAll(TRIPLET)];
  if (triplets.length >= 2) {
    const t = triplets[1]!;
    add({ rule: 'triplet', message: 'Lists of three, again. Vary the rhythm.', start: t.index, end: t.index + t[0].length, excerpt: input.slice(t.index, t.index + t[0].length), weight: 10 });
  }

  if (opts.platform) {
    const n = countFor(opts.platform, input);
    const limit = PLATFORMS[opts.platform].limit;
    if (n > limit) add({ rule: 'length', message: `${n - limit} over the ${limit} limit.`, start: 0, end: input.length, excerpt: '', weight: 30 });
  }

  findings.sort((a, b) => a.start - b.start);
  return { score: Math.min(100, findings.reduce((s, f) => s + f.weight, 0)), findings };
}

export function slopLabel(score: number): 'Clean' | 'Light' | 'Sloppy' | 'Heavy' {
  return score < 10 ? 'Clean' : score < 30 ? 'Light' : score < 60 ? 'Sloppy' : 'Heavy';
}
