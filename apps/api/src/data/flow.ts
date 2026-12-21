import { matchesKeywords, topTerms } from '@autopilot/core';
import type { Env } from '../env';
import { now } from '../ids';
import { ruleOut, type RuleRow, type RunRow } from './automation';

const DAY = 86_400_000;
// Newest stories read per call, and how many of each kind go to the browser (the counts cover all that were read).
const READ = 300;
const SHOW = 30;

interface StoryRow {
  id: string; title: string; summary: string; url: string; fetched_at: number; wsid: string; label: string; inc: string; exc: string; state: string | null; run: string | null;
}
interface FlowPost { id: string; draft_id: string; status: string; result_url: string | null; error: string | null; scheduled_at: number; updated_at: number; channel_id: string; channel: string | null; platform: string; text: string; image: string | null }

/** Why this rule doesn't take a story by itself, or null when its words match. */
function whyNot(s: StoryRow, rule: { include: string[]; exclude: string[] }): string | null {
  const has = (w: string) => matchesKeywords(s, { include: [w], exclude: [] });
  const src = { include: JSON.parse(s.inc) as string[], exclude: JSON.parse(s.exc) as string[] };
  const skip = [...src.exclude, ...rule.exclude].find(has);
  if (skip) return `Has your skip word “${skip}”`;
  if (src.include.length && !src.include.some(has)) return `None of ${s.label}’s own keywords`;
  if (rule.include.length && !rule.include.some(has)) return 'None of your match words';
  if (s.state === 'dismissed') return 'You dismissed it';
  if (s.state === 'drafted') return 'You drafted it yourself';
  return null;
}

/** What each step of a rule holds: stories of the last 24 hours, and runs that are active or moved in that time. */
export async function flowOf(env: Env, rule: RuleRow) {
  const t = now();
  const since = t - DAY;
  const ws = rule.workspace_id;
  const out = ruleOut(rule);
  // One batch is one subrequest and one round trip.
  const active = "(r.status IN ('pending', 'drafting', 'awaiting') OR r.updated_at > ?2)";
  const [stories, runs, posts, checked] = await env.DB.batch([
    env.DB.prepare(
      `SELECT i.id, i.title, i.summary, i.url, i.fetched_at, w.id AS wsid, w.label, w.include_json AS inc, w.exclude_json AS exc, st.state, r.id AS run
       FROM item i JOIN workspace_source w ON w.source_id = i.source_id AND w.workspace_id = ?1 AND w.enabled = 1
       LEFT JOIN item_state st ON st.workspace_id = ?1 AND st.item_id = i.id
       LEFT JOIN automation_run r ON r.rule_id = ?3 AND r.item_id = i.id
       WHERE i.fetched_at > ?2 ORDER BY i.fetched_at DESC, i.id LIMIT ${READ}`,
    ).bind(ws, since, rule.id),
    env.DB.prepare(
      `SELECT r.*, d.media_json FROM automation_run r LEFT JOIN draft d ON d.id = r.draft_id
       WHERE r.rule_id = ?1 AND ${active} ORDER BY r.updated_at DESC LIMIT 100`,
    ).bind(rule.id, since),
    env.DB.prepare(
      `SELECT p.id, p.draft_id, p.status, p.result_url, p.error, p.scheduled_at, p.updated_at, p.channel_id, c.label AS channel, p.platform, substr(p.text, 1, 1500) AS text,
         CASE WHEN m.id IS NULL THEN NULL WHEN m.kind = 'stock' THEN COALESCE(m.thumb, m.url) ELSE '/api/media/' || m.id || '/file' END AS image
       FROM automation_run r JOIN post p ON p.draft_id = r.draft_id LEFT JOIN channel c ON c.id = p.channel_id
         LEFT JOIN media m ON m.id = json_extract(p.media_json, '$[0]') AND m.workspace_id = p.workspace_id
       WHERE r.rule_id = ?1 AND ${active} AND p.status != 'canceled' ORDER BY p.updated_at DESC LIMIT 200`,
    ).bind(rule.id, since),
    env.DB.prepare('SELECT w.id, s.last_fetched_at AS at FROM workspace_source w JOIN source s ON s.id = w.source_id WHERE w.workspace_id = ? AND w.enabled = 1').bind(ws),
  ]) as unknown as [D1Result<StoryRow>, D1Result<RunRow & { media_json: string | null }>, D1Result<FlowPost>, D1Result<{ id: string; at: number | null }>];

  const only = new Set(out.sourceIds);
  const mine = stories.results.filter((s) => !only.size || only.has(s.wsid));
  const story = (s: StoryRow, note: string) => ({ id: s.id, title: s.title, url: s.url, source: s.label, at: s.fetched_at, note, taken: !!s.run });
  const matched: ReturnType<typeof story>[] = [];
  const missed: ReturnType<typeof story>[] = [];
  const missedTitles: string[] = [];
  const bySource: Record<string, number> = {};
  for (const s of mine) {
    bySource[s.wsid] = (bySource[s.wsid] ?? 0) + 1;
    const why = s.run ? null : whyNot(s, out);
    if (why) { missed.push(story(s, why)); missedTitles.push(s.title); continue; }
    // A match with no run yet is either read at the next check, or came in before the rule was made or turned on.
    matched.push(story(s, s.run ? 'In your flow' : s.fetched_at > rule.last_scan_at && rule.enabled ? 'Picked up within 5 minutes' : 'Came in before this rule was on'));
  }
  return {
    rule: out,
    checkedAt: Math.max(0, ...checked.results.filter((c) => !only.size || only.has(c.id)).map((c) => c.at ?? 0)) || null,
    counts: { stories: mine.length, matched: matched.length, missed: missed.length },
    bySource,
    stories: mine.slice(0, SHOW).map((s) => story(s, '')),
    matched: matched.slice(0, SHOW),
    missed: missed.slice(0, SHOW),
    // Words that come up in the stories that didn't match: likely match words to add.
    hints: out.include.length ? topTerms(missedTitles).slice(0, 5) : [],
    draftedToday: runs.results.filter((r) => (r.drafted_at ?? 0) > since).length,
    runs: runs.results.map((r) => ({
      id: r.id, title: r.item_title, status: r.status, reason: r.reason, slop: r.slop, draftId: r.draft_id, at: r.updated_at,
      hasImage: (JSON.parse(r.media_json || '[]') as string[]).length > 0,
      posts: posts.results.filter((p) => p.draft_id === r.draft_id)
        .map((p) => ({ id: p.id, status: p.status, channelId: p.channel_id, channel: p.channel ?? 'Removed channel', platform: p.platform, text: p.text, image: p.image, url: p.result_url, error: p.error, at: p.status === 'queued' ? p.scheduled_at : p.updated_at })),
    })),
  };
}
