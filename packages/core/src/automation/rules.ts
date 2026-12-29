import { parseKeywords } from '../sources/filter';

export interface Quiet { start: number; end: number } // minutes of the local day; end is exclusive

// Building an Intl.DateTimeFormat loads time-zone data: ~5 ms of CPU the first time in a Worker, ~1 ms after. One per zone.
const formatters = new Map<string, Intl.DateTimeFormat>();

/** Minutes since local midnight for a timestamp in an IANA time zone. */
export function localMinutes(ts: number, tz: string): number {
  let fmt = formatters.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    if (formatters.size >= 100) formatters.delete(formatters.keys().next().value!);
    formatters.set(tz, fmt);
  }
  const parts = fmt.formatToParts(new Date(ts));
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return n('hour') * 60 + n('minute');
}

export function isTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function inQuiet(min: number, q: Quiet | null): boolean {
  if (!q || q.start === q.end) return false;
  return q.start < q.end ? min >= q.start && min < q.end : min >= q.start || min < q.end;
}

/** The first moment at or after ts that is outside quiet hours (minute precision; a DST change can shift it by an hour). */
export function nextAllowed(ts: number, q: Quiet | null, tz: string): number {
  const min = localMinutes(ts, tz);
  if (!inQuiet(min, q)) return ts;
  const wait = (q!.end - min + 1440) % 1440;
  const startOfMinute = ts - (ts % 60_000);
  return startOfMinute + wait * 60_000;
}

export const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

export type RuleMode = 'approve' | 'auto';
export interface RuleInput {
  name: string;
  enabled: boolean;
  /** Workspace source ids; empty means every connected source. */
  sourceIds: string[];
  include: string[];
  exclude: string[];
  promptId: string;
  channelIds: string[];
  mode: RuleMode;
  dailyCap: number;
  /** Write each story as soon as it arrives, instead of spreading the posts over the day. */
  instant: boolean;
  quiet: Quiet | null;
  tz: string;
  /** Autopilot posts only when every version scores at or under this. */
  maxSlop: number;
  /** Rewrite each draft with the Unslop step before asking or posting. */
  unslop: boolean;
  /** Attach an image to each draft. */
  image: boolean;
  /** Where that image comes from: the user's image model, or the story's own page. */
  imageFrom: 'ai' | 'site';
  /** A copied style (voice table); null writes in the house style. */
  voiceId: string | null;
}

const ids = (v: unknown, max: number) =>
  Array.isArray(v) && v.length <= max && v.every((x) => typeof x === 'string' && /^[\w-]{1,64}$/.test(x)) ? [...new Set(v as string[])] : null;
const int = (v: unknown, dflt: number) => (v === undefined || v === null || v === '' ? dflt : Number(v));
const minute = (v: unknown) => (v === undefined || v === null || v === '' ? null : Number(v));

/** The most a rule may write in 24 hours. The user picks the number; the automation cron writes one draft a minute for everyone. */
export const MAX_DAILY_CAP = 50;

export function validateRule(b: any): { ok: true; rule: RuleInput } | { ok: false; error: string } {
  const bad = (error: string) => ({ ok: false as const, error });
  const name = typeof b?.name === 'string' ? b.name.trim().slice(0, 60) : '';
  if (!name) return bad('Give the rule a name.');
  const sourceIds = ids(b?.sourceIds ?? [], 50);
  if (!sourceIds) return bad('Pick up to 50 sources.');
  const channelIds = ids(b?.channelIds, 5);
  if (!channelIds || !channelIds.length) return bad('Pick 1 to 5 channels.');
  const promptId = typeof b?.promptId === 'string' ? b.promptId.trim() : '';
  if (!/^[\w-]{1,80}$/.test(promptId)) return bad('Pick a prompt.');
  const voiceId = b?.voiceId === undefined || b?.voiceId === null || b?.voiceId === '' ? null : String(b.voiceId);
  if (voiceId !== null && !/^[\w-]{1,80}$/.test(voiceId)) return bad('Pick a style.');
  const mode = b?.mode ?? 'approve';
  if (mode !== 'approve' && mode !== 'auto') return bad('Pick a mode.');
  const dailyCap = int(b?.dailyCap, 3);
  if (!Number.isInteger(dailyCap) || dailyCap < 1 || dailyCap > MAX_DAILY_CAP) return bad(`Posts per day must be 1 to ${MAX_DAILY_CAP}.`);
  const maxSlop = int(b?.maxSlop, 30);
  if (!Number.isInteger(maxSlop) || maxSlop < 0 || maxSlop > 100) return bad('Slop limit must be 0 to 100.');
  const tz = b?.tz ?? 'UTC';
  if (!isTimeZone(tz)) return bad('Unknown time zone.');
  const qs = minute(b?.quietStart ?? b?.quiet?.start);
  const qe = minute(b?.quietEnd ?? b?.quiet?.end);
  const okMin = (m: number | null) => m !== null && Number.isInteger(m) && m >= 0 && m < 1440;
  let quiet: Quiet | null = null;
  if (qs !== null || qe !== null) {
    if (!okMin(qs) || !okMin(qe)) return bad('Quiet hours need a start and an end.');
    quiet = qs === qe ? null : { start: qs!, end: qe! };
  }
  return {
    ok: true,
    rule: {
      name, enabled: b?.enabled !== false, sourceIds, include: parseKeywords(b?.include), exclude: parseKeywords(b?.exclude),
      promptId, channelIds, mode, dailyCap, instant: b?.instant === true, quiet, tz, maxSlop, unslop: b?.unslop !== false, image: b?.image === true, imageFrom: b?.imageFrom === 'site' ? 'site' : 'ai', voiceId,
    },
  };
}
