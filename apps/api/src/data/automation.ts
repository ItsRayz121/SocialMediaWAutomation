import {
  CHANNEL_KINDS, appButton, approvalKeyboard, approvalText, buildDraftRequest, buildRewriteRequest, copiedPhrases, countFor, hhmm, linkOnOwnLine, lintText, localMinutes, rewriteCost, wordLimit, wordsOver, variantFor, X_CATALOG_ID, matchesKeywords, nextAllowed, PLATFORMS,
  ProviderError, runWithFallback, voiceUsesEmoji, type PlatformId, type Quiet, type RuleMode, type Voice,
} from '@autopilot/core';
import type { Env } from '../env';
import { newId, now } from '../ids';
import { getStyle, resolvePrompt } from '../routes/studio';
import { getVoice } from '../routes/voices';
import { AUTO_IMAGE_STYLE, makeAiImage, makeHeadlineCard, makeSiteImage } from '../routes/media';
import { getPriorityShare, priorityFirst, priorityOf } from './admin';
import { loadChain, loadChains } from './chains';
import { recordUsage } from './usage';
import { isFreeLimit } from './platform-ai';
import { channelPlatform, isInbox, queueDraft, refreshDraftStatus, type ChannelRow } from './queue';
import { appUrl, closeMessage, ensureWebhook, linkedChat, notify } from './telegram';

// Free plan: 50 outside subrequests per invocation; D1 is a Cloudflare service with its own 1,000 (docs, and a live test
// of 200 queries in one request on 2026-12-22). Scanning is D1 only, so a tick scans many rules. Writing is counted in
// outside calls: a draft is at most ~14 (own-key AI chain + Unslop + Telegram), an image step ~7, so 3 per tick stay
// under 50 even if Workers AI counted as outside. Holds and skips make no outside call (one Telegram note a day at most).
const RULES_PER_TICK = 15;
/**
 * Per-tick limits (tests set heavy and steps to 1 to step through one run at a time, and turn spread off: see gapOf). heavy stays at 1 on the free plan:
 * a draft or image step measured ~40 ms CPU in production (2026-12-22) against a 10 ms limit that Cloudflare has so far
 * tolerated, and 3 per tick measured ~2.3× one locally. Raise to 3 on Workers Paid (30 s CPU) or after cutting CPU.
 */
export const TICK = { heavy: 1, steps: 10, spread: true };
// Rows read per rule per scan. A full window moves the cursor only to its last row, so the rest is read next time.
const SCAN_WINDOW = 200;
const SCAN_EVERY_MS = 4 * 60_000;
const STUCK_MS = 10 * 60_000;
const MAX_REGEN = 3;
const PAUSE_AFTER_FAILS = 3;
// At most 2 links of the fallback chain per version, so a broken chain can't burn the budget.
const CHAIN_LINKS = 2;
// Autopilot rewrites a draft it can't post this many times, one per tick, then drops it. It never asks.
const AUTO_RETRIES = 2;
// A story over the daily limit waits instead of being dropped. When the limit has room, the newest waiting story
// from the last WAIT_MS is written; older ones are stale news and stay held.
const WAITING = 'Waiting.';
const WAIT_MS = 12 * 3_600_000;
const DAY_MS = 86_400_000;
const TURN = `${WAITING} Posts are spread over the day.`;

/** A rule's posts are spread out: 6 a day means one about every 4 hours, so a busy hour can't use up the whole day. An instant rule doesn't wait. */
const spreads = (r: Pick<RuleRow, 'instant'>) => TICK.spread && !r.instant;
const gapOf = (r: Pick<RuleRow, 'instant' | 'daily_cap'>) => (spreads(r) ? Math.floor(DAY_MS / r.daily_cap) : 0);
/** Runs that count for that gap: a story that failed or was dropped sent nothing, so the next one needn't wait. */
const SPACED = "status NOT IN ('failed', 'skipped')";

export interface RuleRow {
  id: string; workspace_id: string; name: string; enabled: number; source_ids_json: string; include_json: string; exclude_json: string;
  prompt_id: string; channel_ids_json: string; mode: RuleMode; daily_cap: number; quiet_start: number | null; quiet_end: number | null;
  tz: string; max_slop: number; unslop: number; image: number; image_from: 'ai' | 'site'; voice_id: string | null; instant: number; cap_noted_at: number | null; fail_count: number; paused_reason: string | null; last_scan_at: number; created_at: number; updated_at: number;
}
export interface RunRow {
  id: string; workspace_id: string; rule_id: string; item_id: string; item_title: string; draft_id: string | null; status: string;
  reason: string | null; slop: number | null; regen: number; tg_message_id: number | null; drafted_at: number | null; created_at: number; updated_at: number;
}

export const quietOf = (r: RuleRow): Quiet | null =>
  r.quiet_start === null || r.quiet_end === null || r.quiet_start === r.quiet_end ? null : { start: r.quiet_start, end: r.quiet_end };

export const ruleOut = (r: RuleRow) => ({
  id: r.id, name: r.name, enabled: r.enabled === 1, sourceIds: JSON.parse(r.source_ids_json) as string[],
  include: JSON.parse(r.include_json) as string[], exclude: JSON.parse(r.exclude_json) as string[], promptId: r.prompt_id,
  channelIds: JSON.parse(r.channel_ids_json) as string[], mode: r.mode, dailyCap: r.daily_cap, instant: r.instant === 1, quiet: quietOf(r), tz: r.tz,
  maxSlop: r.max_slop, unslop: r.unslop !== 0, image: r.image === 1, imageFrom: r.image_from, voiceId: r.voice_id ?? null, pausedReason: r.paused_reason, createdAt: r.created_at,
});

export const runOut = (r: RunRow & { rule_name?: string }) => ({
  id: r.id, ruleId: r.rule_id, ruleName: r.rule_name, itemTitle: r.item_title, draftId: r.draft_id, status: r.status,
  reason: r.status === 'capped' && r.reason?.startsWith(WAITING) && r.created_at < now() - WAIT_MS ? `${r.reason.slice(WAITING.length).trim()} Too old to post now.` : r.reason,
  slop: r.slop, regen: r.regen, createdAt: r.created_at, updatedAt: r.updated_at,
});

const setRun = (env: Env, id: string, fields: Partial<Pick<RunRow, 'status' | 'reason' | 'slop' | 'draft_id' | 'tg_message_id' | 'drafted_at' | 'regen'>>) => {
  const keys = Object.keys(fields) as (keyof typeof fields)[];
  return env.DB.prepare(`UPDATE automation_run SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
    .bind(...keys.map((k) => fields[k] ?? null), now(), id);
};

// ---------- When the next post can come ----------

/** When each of a workspace's rules that is on can write its next story by itself; null means as soon as one matches. */
export async function nextTimes(env: Env, ws: string, rules: RuleRow[]): Promise<Map<string, number | null>> {
  const t = now();
  const { results } = await env.DB.prepare(
    'SELECT rule_id, status, drafted_at FROM automation_run WHERE rule_id IN (SELECT id FROM rule WHERE workspace_id = ? AND enabled = 1) AND drafted_at > ? ORDER BY drafted_at DESC',
  ).bind(ws, t - DAY_MS).all<Pick<RunRow, 'rule_id' | 'status'> & { drafted_at: number }>();
  return new Map(rules.filter((r) => r.enabled).map((r) => {
    const mine = results.filter((x) => x.rule_id === r.id);
    const last = mine.find((x) => x.status !== 'failed' && x.status !== 'skipped')?.drafted_at;
    let at = Math.max(t, last ? last + gapOf(r) : 0, mine.length >= r.daily_cap ? mine[r.daily_cap - 1]!.drafted_at + DAY_MS : 0);
    if (r.mode === 'auto') at = nextAllowed(at, quietOf(r), r.tz);
    return [r.id, at - t > 60_000 ? at : null];
  }));
}

/** Why nothing arrives right now, in one line for the bot's menu. Empty when a post can come at any moment. */
export async function quietReason(env: Env, ws: string): Promise<string> {
  const { results: rules } = await env.DB.prepare('SELECT * FROM rule WHERE workspace_id = ? ORDER BY updated_at DESC').bind(ws).all<RuleRow>();
  if (!rules.length) return '';
  const on = rules.filter((r) => r.enabled);
  if (!on.length) {
    const why = rules.find((r) => r.paused_reason)?.paused_reason;
    return why ? `Your automation is paused: ${why}` : 'Your automation is off, so no posts arrive. Tap Open › Automations to turn it on.';
  }
  const times = await nextTimes(env, ws, on);
  const next = on.map((r) => ({ r, at: times.get(r.id) ?? 0 })).sort((a, b) => a.at - b.at)[0]!;
  return next.at ? `Next ${next.r.mode === 'auto' ? 'post' : 'draft'} around ${hhmm(localMinutes(next.at, next.r.tz))}. Tap Post now to get one sooner.` : '';
}

// ---------- Scan ----------

interface Hit { id: string; title: string; summary: string; inc: string; exc: string; wsid: string; fetched_at: number }

/** A newly added X account brings its last ~20 posts, weeks old for a quiet one. Older than this they stay in the Inbox. */
const X_BACKLOG_MS = 3 * 86_400_000;
/** An instant rule is for news as it happens: a source's stories from before it was added (less this) stay in the Inbox,
 * or its first check would send them all at once. Later ones count however late a slow reader finds them. */
const INSTANT_BACKLOG_MS = 2 * 3_600_000;
/** Instant rules read this far back again, so a post stored while another scan ran isn't missed. Handled ones are left out. */
const RECHECK_MS = 2 * 60_000;

/** Stories held by an ordinary rule are old news once it becomes instant: without this they'd all go out in a row. */
export const dropHeld = (env: Env, ruleId: string) => env.DB.prepare(
  `UPDATE automation_run SET reason = 'Held before “Right away” was on.', updated_at = ? WHERE rule_id = ? AND status = 'capped' AND draft_id IS NULL AND reason LIKE '${WAITING}%'`,
).bind(now(), ruleId);

/** Turns new items into runs for the rules due a scan. Matches past the rule's daily limit are held right here, so they
 * never take a tick: the newest that fit become pending, the rest wait (claimNext picks them up when there's room).
 * With `instantOf`, only the instant rules of those workspaces, due or not. */
export async function scanRules(env: Env, limit = RULES_PER_TICK, instantOf?: string[]): Promise<number> {
  const t = now();
  const { results: rules } = await env.DB.prepare('SELECT * FROM rule WHERE enabled = 1 AND ' +
    (instantOf ? `instant = 1 AND workspace_id IN (${instantOf.map(() => '?').join(',')})` : 'last_scan_at < ?') +
    ' ORDER BY (SELECT priority FROM workspace WHERE workspace.id = rule.workspace_id) DESC, last_scan_at LIMIT ?')
    .bind(...(instantOf ?? [t - SCAN_EVERY_MS]), limit).all<RuleRow>();
  let created = 0;
  for (const rule of rules) {
    // Never back past the moment the rule was made or turned on (both set updated_at): what came before is backlog.
    const since = rule.instant ? Math.max(rule.last_scan_at - RECHECK_MS, Math.min(rule.last_scan_at, rule.updated_at)) : rule.last_scan_at;
    const { results } = await env.DB.prepare(
      `SELECT i.id, i.title, i.summary, i.fetched_at, ws.include_json AS inc, ws.exclude_json AS exc, ws.id AS wsid
       FROM item i JOIN workspace_source ws ON ws.source_id = i.source_id AND ws.workspace_id = ?1 AND ws.enabled = 1
       LEFT JOIN item_state st ON st.workspace_id = ?1 AND st.item_id = i.id
       JOIN source s ON s.id = i.source_id
       WHERE i.fetched_at > ?2 AND (st.state IS NULL OR st.state = 'saved')
         AND (s.catalog_id IS NOT '${X_CATALOG_ID}' OR i.sort_at > i.fetched_at - ${X_BACKLOG_MS})
         ${rule.instant ? `AND CASE WHEN i.published_at IS NULL THEN i.fetched_at > ws.created_at + ${INSTANT_BACKLOG_MS} ELSE i.sort_at > ws.created_at - ${INSTANT_BACKLOG_MS} END` : ''}
         AND NOT EXISTS (SELECT 1 FROM automation_run r WHERE r.rule_id = ?3 AND r.item_id = i.id)
       ORDER BY i.fetched_at, i.sort_at, i.id LIMIT ${SCAN_WINDOW}`,
    ).bind(rule.workspace_id, since, rule.id).all<Hit>();
    // Items of one ingest batch share fetched_at. On a full window, stop just before the last timestamp so its
    // remaining rows are read next time (runs are unique per rule and item, so re-reading is harmless).
    const last = results.at(-1)?.fetched_at;
    const cursor = results.length < SCAN_WINDOW || last === undefined ? t : Math.max(rule.last_scan_at, last - 1);
    const only = new Set(JSON.parse(rule.source_ids_json) as string[]);
    const filter = { include: JSON.parse(rule.include_json) as string[], exclude: JSON.parse(rule.exclude_json) as string[] };
    const hits = results
      .filter((h) => !only.size || only.has(h.wsid))
      .filter((h) => matchesKeywords(h, { include: JSON.parse(h.inc), exclude: JSON.parse(h.exc) }) && matchesKeywords(h, filter));
    // Drafted in the last 24 h, plus matches still waiting to be written.
    const now24 = hits.length
      ? await env.DB.prepare(
        `SELECT COUNT(*) AS n, SUM(drafted_at IS NULL) AS waiting, MAX(CASE WHEN ${SPACED} THEN drafted_at END) AS last
         FROM automation_run WHERE rule_id = ? AND (drafted_at > ? OR (drafted_at IS NULL AND status IN ('pending', 'drafting')))`,
      ).bind(rule.id, t - DAY_MS).first<{ n: number; waiting: number | null; last: number | null }>()
      : null;
    const used = now24?.n ?? 0;
    // Spread out: one at a time, and only once the gap since the last one has passed.
    const turn = !now24?.waiting && (now24?.last ?? 0) <= t - gapOf(rule) ? 1 : 0;
    const room = Math.min(Math.max(0, rule.daily_cap - used), spreads(rule) ? turn : Infinity);
    const held = hits.length - Math.min(room, hits.length); // hits run oldest first: the newest get the room
    const full = !spreads(rule) || used >= rule.daily_cap;
    const capReason = full ? `${WAITING} Daily limit of ${rule.daily_cap} reached.` : TURN;
    await env.DB.batch([
      ...hits.map((h, i) => env.DB.prepare(
        `INSERT OR IGNORE INTO automation_run (id, workspace_id, rule_id, item_id, item_title, status, reason, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(newId('ar'), rule.workspace_id, rule.id, h.id, h.title.slice(0, 200), i < held ? 'capped' : 'pending', i < held ? capReason : null, t, t)),
      env.DB.prepare('UPDATE rule SET last_scan_at = ? WHERE id = ?').bind(cursor, rule.id),
    ]);
    if (held && full) await noteLimit(env, rule, t);
    created += hits.length;
  }
  return created;
}

// ---------- Draft ----------

/**
 * The draft already written from this story. An X post counts by its link too: an account removed and added again (say,
 * to read it another way) brings its last days of posts back as new items, which would be posted twice.
 */
const draftOf = (env: Env, ws: string, itemId: string) => env.DB.prepare(
  `SELECT id FROM draft WHERE workspace_id = ?1 AND (item_id = ?2
     OR source_url = (SELECT url FROM item WHERE id = ?2 AND url LIKE 'https://x.com/%/status/%')) LIMIT 1`,
).bind(ws, itemId);

async function ruleChannels(env: Env, rule: RuleRow) {
  const ids = JSON.parse(rule.channel_ids_json) as string[];
  if (!ids.length) return [];
  const { results } = await env.DB.prepare(`SELECT id, kind, label, config_json FROM channel WHERE workspace_id = ? AND id IN (${ids.map(() => '?').join(',')})`)
    .bind(rule.workspace_id, ...ids).all<Pick<ChannelRow, 'id' | 'kind' | 'label' | 'config_json'>>();
  return results;
}

/** Writes every platform version with the user's own AI chain. Throws ProviderError when the chain fails. */
export async function writeVariants(env: Env, ws: string, rule: Pick<RuleRow, 'prompt_id' | 'unslop'> & { voice_id?: string | null }, platforms: PlatformId[], item: { title: string; summary: string; url: string }) {
  const prompt = await resolvePrompt(env, ws, rule.prompt_id);
  if (!prompt) throw new ProviderError(400, 'The rule’s prompt was deleted.');
  const chains = await loadChains(env, ws, rule.unslop ? ['draft', 'unslop'] : ['draft']);
  const chain = (chains.draft ?? []).slice(0, CHAIN_LINKS);
  if (!chain.length) throw new ProviderError(400, 'Add an AI key and pick a Write model first.');
  const style = await getStyle(env, ws);
  const voice = await getVoice(env, ws, rule.voice_id);
  const lintOpts = (platform: PlatformId) => ({ platform, banned: style.banned, allowEmoji: voiceUsesEmoji(voice) });
  // Unslop falls back to Write's chain when it has none of its own (loadChain).
  const unslopChain = (chains.unslop ?? []).slice(0, CHAIN_LINKS);
  const variants: Record<string, string> = {};
  let slop = 0;
  let unslopNote: string | null = null;
  // Usage is summed and written once per key at the end: D1 writes count toward the cron's subrequest budget.
  const usage = new Map<string, { input: number; output: number; calls: number }>();
  const count = (o: { used: { keyId?: string }; usage?: { input?: number; output?: number } }) => {
    if (!o.used.keyId) return;
    const u = usage.get(o.used.keyId) ?? { input: 0, output: 0, calls: 0 };
    usage.set(o.used.keyId, { input: u.input + (o.usage?.input ?? 0), output: u.output + (o.usage?.output ?? 0), calls: u.calls + 1 });
  };
  try {
    // 1) Every draft first, so a rewrite can never take the last free call a later draft needed.
    const lints: Partial<Record<PlatformId, ReturnType<typeof lintText>>> = {};
    const limit = voice ? null : wordLimit(rule.prompt_id, item);
    const cost = (score: number, text: string) => rewriteCost(score, copiedPhrases(text, item), wordsOver(text, limit));
    const costOf = (p: PlatformId) => cost(lints[p]?.score ?? 0, variants[p] ?? '');
    for (const platform of platforms) {
      const req = buildDraftRequest({ prompt, platform, tone: style.tone, audience: style.audience, houseStyle: style.houseStyle, item, voice });
      const out = await runWithFallback(chain, req);
      count(out);
      variants[platform] = linkOnOwnLine(platform, out.text);
      lints[platform] = lintText(variants[platform]!, lintOpts(platform));
    }
    // 2) Unslop the worst three, by slop, wording copied from the story and length (each AI call costs subrequests, and with the free model D1 queries too). A rewrite is
    // kept only if it is no worse on all three together and still fits the platform; a failed one keeps the draft and is noted.
    const worst = platforms.filter((p) => costOf(p) > 0).sort((a, b) => costOf(b) - costOf(a)).slice(0, unslopChain.length ? 3 : 0);
    for (const platform of worst) {
      const text = variants[platform]!;
      const lint = lints[platform]!;
      try {
        const re = await runWithFallback(unslopChain, buildRewriteRequest({ text, lint, copied: copiedPhrases(text, item), maxWords: wordsOver(text, limit) ? limit : null, platform, houseStyle: style.houseStyle, voice }));
        count(re);
        const rewritten = linkOnOwnLine(platform, re.text);
        const after = rewritten ? lintText(rewritten, lintOpts(platform)) : null;
        const fits = countFor(platform, rewritten) <= PLATFORMS[platform].limit || countFor(platform, text) > PLATFORMS[platform].limit;
        if (after && cost(after.score, rewritten) <= costOf(platform) && fits) { variants[platform] = rewritten; lints[platform] = after; }
      } catch (e) {
        unslopNote = `Unslop skipped: ${(e instanceof ProviderError ? e.message : 'failed').slice(0, 160)}`;
        break; // the same chain would fail again for the next platform
      }
    }
    slop = Math.max(0, ...platforms.map((p) => lints[p]?.score ?? 0));
  } finally {
    for (const [keyId, u] of usage) await recordUsage(env, ws, keyId, u, u.calls);
  }
  const over = platforms.find((p) => countFor(p, variants[p] ?? '') > PLATFORMS[p].limit);
  return { variants, slop, over, unslopNote };
}

async function noteFailure(env: Env, rule: RuleRow, reason: string) {
  const fails = rule.fail_count + 1;
  if (fails >= PAUSE_AFTER_FAILS) {
    await env.DB.prepare('UPDATE rule SET fail_count = ?, enabled = 0, paused_reason = ?, updated_at = ? WHERE id = ?').bind(fails, reason, now(), rule.id).run();
    await notify(env, rule.workspace_id, `Rule paused · ${rule.name}\n${reason}\n\nFix it, then turn the rule back on.`);
  } else {
    await env.DB.prepare('UPDATE rule SET fail_count = ? WHERE id = ?').bind(fails, rule.id).run();
  }
}

async function sendApproval(env: Env, run: RunRow, rule: RuleRow, d: { title: string; text: string; slop: number; platforms: PlatformId[]; url: string | null; note?: string }) {
  const msgId = await notify(env, rule.workspace_id, approvalText({ rule: rule.name, ...d }), approvalKeyboard(run.id, run.draft_id!, appUrl(env), d.text, d.url));
  if (msgId) await setRun(env, run.id, { tg_message_id: msgId }).run();
}

/** Over the daily limit: the story waits (runAutomation picks the newest when there's room), and Telegram hears once a day. */
async function holdForLimit(env: Env, run: RunRow, rule: RuleRow, t: number) {
  await setRun(env, run.id, { status: 'capped', reason: `${WAITING} Daily limit of ${rule.daily_cap} reached.` }).run();
  await noteLimit(env, rule, t);
}

/** Tells Telegram, at most once a day per rule, that its daily limit held stories back. */
async function noteLimit(env: Env, rule: RuleRow, t: number) {
  if (rule.cap_noted_at && rule.cap_noted_at > t - DAY_MS) return;
  rule.cap_noted_at = t;
  await env.DB.prepare('UPDATE rule SET cap_noted_at = ? WHERE id = ?').bind(t, rule.id).run();
  const raise = appButton('Raise the limit', appUrl(env), '/automations');
  await notify(env, rule.workspace_id,
    `Daily limit reached · ${rule.name}\n${rule.daily_cap} posts in the last 24 h. New stories wait, and the newest goes out when there's room.`,
    raise ? { inline_keyboard: [[raise]] } : undefined).catch(() => undefined);
}

/** Drafts one pending run, then asks for approval or queues it, by the rule's mode and limits. */
export async function draftRun(env: Env, claimed: RunRow): Promise<Decided | 'capped' | 'imaging'> {
  if (claimed.draft_id) return finishWithImage(env, claimed);
  const ws = claimed.workspace_id;
  const t = now();
  // One round trip for the four checks: each D1 query costs CPU in the Worker.
  const [ruleQ, usedQ, itemQ, existingQ] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM rule WHERE id = ?').bind(claimed.rule_id),
    env.DB.prepare('SELECT COUNT(*) AS n FROM automation_run WHERE rule_id = ? AND drafted_at > ?').bind(claimed.rule_id, t - DAY_MS),
    env.DB.prepare('SELECT id, title, url, summary FROM item WHERE id = ?').bind(claimed.item_id),
    draftOf(env, ws, claimed.item_id),
  ]);
  const rule = (ruleQ!.results[0] as RuleRow | undefined) ?? null;
  if (!rule || !rule.enabled) { await setRun(env, claimed.id, { status: 'skipped', reason: 'Rule is off.' }).run(); return 'skipped'; }
  if (((usedQ!.results[0] as { n: number } | undefined)?.n ?? 0) >= rule.daily_cap) { await holdForLimit(env, claimed, rule, t); return 'capped'; }
  const item = (itemQ!.results[0] as { id: string; title: string; url: string; summary: string } | undefined) ?? null;
  if (!item) { await setRun(env, claimed.id, { status: 'skipped', reason: 'Item expired.' }).run(); return 'skipped'; }
  if (existingQ!.results.length) { await setRun(env, claimed.id, { status: 'skipped', reason: 'Already drafted.' }).run(); return 'skipped'; }
  const chans = await ruleChannels(env, rule);
  const all = [...new Set(chans.map(channelPlatform))];
  const platforms = all.length > 1 ? all.filter((p) => p !== 'webhook') : all;
  if (!platforms.length) { await setRun(env, claimed.id, { status: 'failed', reason: 'The rule’s channels were removed.' }).run(); await noteFailure(env, rule, 'The rule’s channels were removed.'); return 'failed'; }

  await setRun(env, claimed.id, { drafted_at: t }).run();
  let out: Awaited<ReturnType<typeof writeVariants>>;
  try {
    out = await writeVariants(env, ws, rule, platforms, item);
  } catch (e) {
    const reason = e instanceof ProviderError ? e.message : 'Drafting failed.';
    // The free model's limits (daily cap, shared allowance, admin pause) aren't the rule's fault: note them, don't count
    // them toward pausing the rule. Only when every model in the chain failed that way, so a broken own key still shows.
    const fails = e instanceof ProviderError && e.failures?.length ? e.failures.map((f) => f.error) : [reason];
    if (fails.every(isFreeLimit)) {
      const why = fails.find((f) => !f.includes('They reset')) ? 'Quilark free is busy or paused right now. It tries again with the next item, or add your own key.' : 'Quilark free’s daily drafts are used. Resets at 00:00 UTC, or add your own key.';
      // Nothing was written, so it doesn't use up one of the rule's posts for the day.
      await setRun(env, claimed.id, { status: 'capped', reason: why, drafted_at: null }).run();
      return 'capped';
    }
    await setRun(env, claimed.id, { status: 'failed', reason }).run();
    await noteFailure(env, rule, reason);
    return 'failed';
  }
  const draftId = newId('dr');
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO draft (id, workspace_id, item_id, title, source_title, source_url, source_summary, prompt_id, platforms_json, variants_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(draftId, ws, item.id, item.title.slice(0, 200), item.title, item.url, item.summary, rule.prompt_id, JSON.stringify(platforms), JSON.stringify(out.variants), t, t),
    env.DB.prepare(
      `INSERT INTO item_state (workspace_id, item_id, state, updated_at) VALUES (?, ?, 'drafted', ?)
       ON CONFLICT(workspace_id, item_id) DO UPDATE SET state = 'drafted', updated_at = excluded.updated_at`,
    ).bind(ws, item.id, t),
    env.DB.prepare('UPDATE rule SET fail_count = 0 WHERE id = ?').bind(rule.id),
    // With images on, the run goes back to "pending" with its draft attached and the next tick makes the image, so
    // drafting and drawing never share one cron run's subrequest budget (50 on the free plan).
    // regen 0: a try cut short before there was a draft isn't one of autopilot's rewrites (finishWithImage reads it so).
    setRun(env, claimed.id, { draft_id: draftId, slop: out.slop, regen: 0, ...(rule.image ? { status: 'pending' as const, reason: out.unslopNote } : {}) }),
  ]);
  if (rule.image) return 'imaging';
  return decide(env, { run: { ...claimed, draft_id: draftId, slop: out.slop, regen: 0 }, rule, chans, platforms, variants: out.variants, slop: out.slop, over: out.over, title: item.title, url: item.url, notes: [out.unslopNote], hasImage: false });
}

/**
 * Second tick of a rule with images on: make the image, then ask or post like any other run. Never posts twice (the
 * draft may have been published from Studio meanwhile), keeps an image the user attached, and stops if the rule was
 * turned off. Autopilot runs also come back here when their draft was held: those are rewritten, not given an image.
 * Anything that throws falls back to asking (or, on autopilot, to another try), so a run can't end up stuck in silence.
 */
async function finishWithImage(env: Env, run: RunRow): Promise<Decided> {
  const ws = run.workspace_id;
  const rule = await env.DB.prepare('SELECT * FROM rule WHERE id = ?').bind(run.rule_id).first<RuleRow>();
  const draft = await env.DB.prepare('SELECT d.variants_json, d.platforms_json, d.media_json, d.source_title, d.source_url, d.source_summary, i.image_url FROM draft d LEFT JOIN item i ON i.id = d.item_id WHERE d.id = ? AND d.workspace_id = ?').bind(run.draft_id, ws)
    .first<{ variants_json: string; platforms_json: string; media_json: string; source_title: string | null; source_url: string | null; source_summary: string | null; image_url: string | null }>();
  const skip = async (reason: string) => { await setRun(env, run.id, { status: 'skipped', reason }).run(); return 'skipped' as const; };
  if (!rule) return skip('Rule was deleted.');
  if (!draft) return skip('Draft was deleted.');
  if (!rule.enabled) return skip('Rule is off.');
  if (await env.DB.prepare("SELECT 1 FROM post WHERE draft_id = ? AND status != 'canceled' LIMIT 1").bind(run.draft_id).first()) {
    await setRun(env, run.id, { status: 'queued', reason: 'Already published from Studio.' }).run();
    return 'queued';
  }
  const title = draft.source_title ?? run.item_title;
  let variants = JSON.parse(draft.variants_json) as Record<string, string>;
  const platforms = JSON.parse(draft.platforms_json) as PlatformId[];
  let slop = run.slop ?? 0;
  const tooLong = (v: Record<string, string>) => platforms.find((p) => countFor(p, v[p] ?? '') > PLATFORMS[p].limit);
  const msg = { title, text: variants[platforms[0]!] ?? '', slop: run.slop ?? 0, platforms, url: draft.source_url ?? '' };
  let hasImage = (JSON.parse(draft.media_json || '[]') as string[]).length > 0;
  const again = rule.mode === 'auto' && run.regen > 0;
  // Kept from the tick that looked for the image.
  let imageNote: string | null = again && rule.image && !hasImage ? run.reason?.match(/No image: .*/)?.[0] ?? 'No image: it was interrupted.' : null;
  try {
    if (again && (tooLong(variants) || slop > rule.max_slop)) {
      const item = { title, summary: draft.source_summary ?? '', url: draft.source_url ?? '' };
      // A failed or worse rewrite keeps the text there is; decide() then tries once more or drops it.
      const next = await writeVariants(env, ws, rule, platforms, item).catch(() => null);
      if (next && (tooLong(variants) ? !next.over : !next.over && next.slop < slop)) {
        ({ variants, slop } = next);
        await env.DB.batch([
          env.DB.prepare('UPDATE draft SET variants_json = ?, revision = revision + 1, updated_at = ? WHERE id = ?').bind(JSON.stringify(variants), now(), run.draft_id),
          setRun(env, run.id, { slop }),
        ]);
      }
    }
    // Taken from the story's page, or drawn with the user's own image keys (never Quilark free).
    if (rule.image && !hasImage && !again) {
      const make = rule.image_from === 'site'
        ? makeSiteImage(env, ws, draft.source_url, draft.image_url, title)
        : makeAiImage(env, ws, AUTO_IMAGE_STYLE, title.slice(0, 300), undefined, { auto: true });
      let img = await make.catch(() => ({ error: 'failed' }));
      // No picture to take: a card with the headline. If that fails too, the first reason is the useful one.
      if (rule.image_from === 'site' && !('row' in img)) {
        const card = await makeHeadlineCard(env, ws, title, draft.source_url);
        if ('row' in card) img = card;
      }
      if ('row' in img) {
        // Only if the user hasn't attached one in Studio meanwhile.
        const r = await env.DB.prepare("UPDATE draft SET media_json = ? WHERE id = ? AND media_json = '[]'").bind(JSON.stringify([img.row.id]), run.draft_id).run();
        hasImage = true;
        if (!r.meta.changes) await env.DB.prepare('DELETE FROM media WHERE id = ?').bind(img.row.id).run();
      } else {
        imageNote = `No image: ${img.error.slice(0, 160)}`;
      }
    }
    const chans = await ruleChannels(env, rule);
    return await decide(env, { run, rule, chans, platforms, variants, slop, over: tooLong(variants), title, url: draft.source_url ?? '', notes: [again ? null : run.reason, hasImage ? 'Image attached (see it in the app).' : imageNote], hasImage });
  } catch {
    // Safe to run again: a draft that already has a post is never queued twice (checked above).
    if (rule.mode === 'auto') return retryOrDrop(env, run, 'Something failed while finishing it.', 'failed');
    await setRun(env, run.id, { status: 'awaiting', reason: 'Something failed while finishing this one. Check it.' }).run();
    await sendApproval(env, run, rule, { ...msg, note: 'Something failed while finishing this one. Check it in the app.' }).catch(() => undefined);
    return 'awaiting';
  }
}

type Decided = 'awaiting' | 'queued' | 'skipped' | 'failed' | 'retrying';

/** Autopilot can't post this as it is: another try on the next tick, then it is dropped with the reason. */
async function retryOrDrop(env: Env, run: RunRow, reason: string, end: 'skipped' | 'failed'): Promise<Decided> {
  if (run.regen < AUTO_RETRIES) {
    await setRun(env, run.id, { status: 'pending', regen: run.regen + 1, reason }).run();
    return 'retrying';
  }
  await setRun(env, run.id, { status: end, reason: `Not posted. ${reason}` }).run();
  return end;
}

/** Asks on Telegram / in the app, or queues on autopilot, by the rule's mode and limits. Autopilot never asks. */
async function decide(env: Env, d: {
  run: RunRow; rule: RuleRow; chans: Awaited<ReturnType<typeof ruleChannels>>; platforms: PlatformId[]; variants: Record<string, string>;
  slop: number; over: PlatformId | undefined; title: string; url: string; notes: (string | null)[]; hasImage: boolean;
}): Promise<Decided> {
  const { run, rule, platforms } = d;
  const ws = run.workspace_id;
  const draftId = run.draft_id!;
  const extra = d.notes.filter(Boolean).join('\n') || null;
  // Kept on the run, so My flow can say why a post went out without its picture.
  const noImage = d.notes.find((n) => n?.startsWith('No image')) ?? null;
  const msg = { title: d.title, text: d.variants[platforms[0]!] ?? '', slop: d.slop, platforms, url: d.url };

  if (rule.mode === 'auto') {
    // Every version has to pass the slop limit and fit. One that doesn't is written again, never sent to a person.
    const hold = d.over ? `Over the ${PLATFORMS[d.over].name} limit.` : d.slop > rule.max_slop ? `Slop ${d.slop} is over your limit of ${rule.max_slop}.` : null;
    if (hold) return retryOrDrop(env, run, [hold, noImage].filter(Boolean).join(' '), 'skipped');
    const at = nextAllowed(now(), quietOf(rule), rule.tz);
    const ids = postable(d.chans, d.variants, platforms, d.hasImage);
    const q = ids.length ? await queueDraft(env, ws, draftId, ids, at) : { ok: false as const, error: 'No channel on this rule can take it.' };
    if (q.ok) {
      // Posts were just queued, so the draft is "scheduled" (what refreshDraftStatus would work out, without its query).
      await env.DB.batch([
        setRun(env, run.id, { status: 'queued', draft_id: draftId, slop: d.slop, reason: noImage ?? 'Autopilot' }),
        env.DB.prepare("UPDATE draft SET status = 'scheduled' WHERE id = ?").bind(draftId),
      ]);
      // The post itself lands in the user's own chat within minutes: a notice there first is noise.
      const soon = at - now() < 6 * 60_000 && d.chans.filter((c) => ids.includes(c.id)).every(isInbox);
      if (!soon) await notify(env, ws, `Queued · ${rule.name}\n${d.title.slice(0, 200)}\nPosts at ${hhmm(localMinutes(at, rule.tz))} (${rule.tz}).${extra ? `\n${extra}` : ''}`);
      return 'queued';
    }
    // Nothing a rewrite can fix.
    const why = [q.error, noImage].filter(Boolean).join(' ');
    await setRun(env, run.id, { status: 'failed', reason: `Not posted. ${why}` }).run();
    await notify(env, ws, `Not posted · ${rule.name}\n${d.title.slice(0, 200)}\n${why}`);
    return 'failed';
  }
  await setRun(env, run.id, { status: 'awaiting', draft_id: draftId, slop: d.slop, reason: noImage }).run();
  await sendApproval(env, run, rule, { ...msg, note: extra ?? undefined });
  return 'awaiting';
}

/** Channels whose platform has text in the draft (a channel added to the rule later may have none). */
/** Channels that can take this draft: they have text for it, and an image if the platform needs one. */
function postable(chans: Pick<ChannelRow, 'id' | 'kind' | 'config_json'>[], variants: Record<string, string>, order: PlatformId[], hasMedia: boolean) {
  return chans.filter((c) => variantFor(channelPlatform(c), variants, order) && (hasMedia || !CHANNEL_KINDS[c.kind].needsImage)).map((c) => c.id);
}

// ---------- Decisions (app and bot) ----------

export type Decision = { ok: true; text: string; at?: number } | { ok: false; error: string };

async function loadRun(env: Env, ws: string, id: string) {
  return env.DB.prepare('SELECT r.*, u.name AS rule_name FROM automation_run r JOIN rule u ON u.id = r.rule_id WHERE r.id = ? AND r.workspace_id = ?')
    .bind(id, ws).first<RunRow & { rule_name: string }>();
}

/** Queues an awaiting draft to the rule's channels, now or after a delay, moved out of quiet hours. */
export async function approveRun(env: Env, ws: string, id: string, delayMs = 0): Promise<Decision> {
  const claimed = await env.DB.prepare("UPDATE automation_run SET status = 'queued', updated_at = ? WHERE id = ? AND workspace_id = ? AND status = 'awaiting' RETURNING *")
    .bind(now(), id, ws).first<RunRow>();
  if (!claimed) return { ok: false, error: 'Already handled.' };
  const close = async (status: 'skipped' | 'queued', reason: string) => { await setRun(env, id, { status, reason }).run(); return { ok: false as const, error: reason }; };
  const revert = async (error: string) => { await setRun(env, id, { status: 'awaiting', reason: error }).run(); return { ok: false as const, error }; };
  const draft = claimed.draft_id
    ? await env.DB.prepare('SELECT variants_json, platforms_json, media_json FROM draft WHERE id = ? AND workspace_id = ?').bind(claimed.draft_id, ws).first<{ variants_json: string; platforms_json: string; media_json: string }>()
    : null;
  if (!draft) return close('skipped', 'Draft was deleted.');
  // Published by hand from Studio already: never post it twice.
  const posted = await env.DB.prepare("SELECT 1 FROM post WHERE draft_id = ? AND status != 'canceled' LIMIT 1").bind(claimed.draft_id).first();
  if (posted) return close('queued', 'Already published from Studio.');
  const rule = await env.DB.prepare('SELECT * FROM rule WHERE id = ?').bind(claimed.rule_id).first<RuleRow>();
  const chans = rule ? await ruleChannels(env, rule) : [];
  const ids = postable(chans, JSON.parse(draft.variants_json), JSON.parse(draft.platforms_json), JSON.parse(draft.media_json).length > 0);
  if (!rule || !ids.length) return revert('No channel on this rule has text in the draft. Edit it in Studio.');
  const at = nextAllowed(now() + delayMs, quietOf(rule), rule.tz);
  const q = await queueDraft(env, ws, claimed.draft_id!, ids, at);
  if (!q.ok) return revert(q.error);
  await setRun(env, id, { reason: delayMs ? 'Approved for later' : 'Approved' }).run();
  await refreshDraftStatus(env, claimed.draft_id!);
  const when = at - now() < 6 * 60_000 ? 'within 5 min' : `at ${hhmm(localMinutes(at, rule.tz))} (${rule.tz})`;
  return { ok: true, text: `Approved. Posts ${when}.`, at };
}

export async function skipRun(env: Env, ws: string, id: string): Promise<Decision> {
  const r = await env.DB.prepare("UPDATE automation_run SET status = 'skipped', reason = 'Skipped', updated_at = ? WHERE id = ? AND workspace_id = ? AND status = 'awaiting' RETURNING id")
    .bind(now(), id, ws).first();
  return r ? { ok: true, text: 'Skipped.' } : { ok: false, error: 'Already handled.' };
}

/** Writes the draft again and sends a fresh approval message. */
export async function regenerateRun(env: Env, ws: string, id: string): Promise<Decision> {
  const peek = await loadRun(env, ws, id);
  if (!peek || peek.status !== 'awaiting' || !peek.draft_id) return { ok: false, error: 'Already handled.' };
  if (peek.regen >= MAX_REGEN) return { ok: false, error: `Limit is ${MAX_REGEN} rewrites. Edit it in the app.` };
  // Claim it while writing, so Approve or Skip can't act on text that is about to change.
  const claimed = await env.DB.prepare("UPDATE automation_run SET status = 'drafting', updated_at = ? WHERE id = ? AND status = 'awaiting' RETURNING id").bind(now(), id).first();
  if (!claimed) return { ok: false, error: 'Already handled.' };
  const run = peek;
  const release = () => setRun(env, id, { status: 'awaiting' }).run();
  const rule = await env.DB.prepare('SELECT * FROM rule WHERE id = ?').bind(run.rule_id).first<RuleRow>();
  const draft = await env.DB.prepare('SELECT source_title, source_url, source_summary, platforms_json, revision FROM draft WHERE id = ? AND workspace_id = ?').bind(run.draft_id, ws)
    .first<{ source_title: string | null; source_url: string | null; source_summary: string | null; platforms_json: string; revision: number }>();
  if (!rule || !draft) { await setRun(env, id, { status: 'skipped', reason: 'Draft was deleted.' }).run(); return { ok: false, error: 'Draft was deleted.' }; }
  const platforms = JSON.parse(draft.platforms_json) as PlatformId[];
  const item = { title: draft.source_title ?? run.item_title, summary: draft.source_summary ?? '', url: draft.source_url ?? '' };
  try {
    const out = await writeVariants(env, ws, rule, platforms, item);
    await env.DB.batch([
      env.DB.prepare('UPDATE draft SET variants_json = ?, revision = revision + 1, updated_at = ? WHERE id = ?').bind(JSON.stringify(out.variants), now(), run.draft_id),
      setRun(env, id, { status: 'awaiting', regen: run.regen + 1, slop: out.slop, tg_message_id: null }),
    ]);
    await sendApproval(env, { ...run, regen: run.regen + 1 }, rule, { title: item.title, text: out.variants[platforms[0]!] ?? '', slop: out.slop, platforms, url: item.url || null });
    return { ok: true, text: 'Rewritten. New version sent.' };
  } catch (e) {
    await release();
    return { ok: false, error: e instanceof ProviderError ? e.message : 'Drafting failed.' };
  }
}

/** The story a draft was written from (both empty for one written by hand), and the most words its summary may have. */
export interface StorySource { title: string | null; summary: string | null; limit: number | null }
/** What Unslop would fix in a text: 0 means it's clean, in its own words and short enough. */
export const storyCost = (score: number, text: string, s: StorySource) => rewriteCost(score, copiedPhrases(text, s), wordsOver(text, s.limit));

/** One Unslop pass on one text. Returns null when the rewrite is no better or no longer fits. */
export async function unslopOnce(env: Env, ws: string, platform: PlatformId, text: string, source: StorySource, voice: Voice | null = null): Promise<{ text: string; score: number } | null> {
  const style = await getStyle(env, ws);
  const opts = { platform, banned: style.banned, allowEmoji: voiceUsesEmoji(voice) };
  const before = lintText(text, opts);
  const out = await runWithFallback((await loadChain(env, ws, 'unslop')).slice(0, CHAIN_LINKS), buildRewriteRequest({ text, lint: before, copied: copiedPhrases(text, source), maxWords: wordsOver(text, source.limit) ? source.limit : null, platform, houseStyle: style.houseStyle, voice }));
  await recordUsage(env, ws, out.used.keyId, out.usage);
  const next = linkOnOwnLine(platform, out.text);
  if (!next || next === text) return null;
  const score = lintText(next, opts).score;
  const fits = countFor(platform, next) <= PLATFORMS[platform].limit || countFor(platform, text) > PLATFORMS[platform].limit;
  return storyCost(score, next, source) <= storyCost(before.score, text, source) && fits ? { text: next, score } : null;
}

export const ALREADY_CLEAN = 'It already reads clean. Tap Regenerate for a different version.';
export const NO_BETTER = 'The rewrite wasn’t better, so the text stays.';

/** The bot's Unslop button on a draft that waits: rewrites the versions that read like AI, copy the story or run long, then asks again. */
export async function unslopRun(env: Env, ws: string, id: string): Promise<Decision> {
  const run = await env.DB.prepare("UPDATE automation_run SET status = 'drafting', updated_at = ? WHERE id = ? AND workspace_id = ? AND status = 'awaiting' AND draft_id IS NOT NULL RETURNING *")
    .bind(now(), id, ws).first<RunRow>();
  if (!run) return { ok: false, error: 'Already handled.' };
  const release = async (error: string): Promise<Decision> => { await setRun(env, id, { status: 'awaiting' }).run(); return { ok: false, error }; };
  try {
    const rule = await env.DB.prepare('SELECT * FROM rule WHERE id = ?').bind(run.rule_id).first<RuleRow>();
    const draft = await env.DB.prepare('SELECT variants_json, platforms_json, source_title, source_url, source_summary, prompt_id FROM draft WHERE id = ? AND workspace_id = ?').bind(run.draft_id, ws)
      .first<{ variants_json: string; platforms_json: string; prompt_id: string | null; source_title: string | null; source_url: string | null; source_summary: string | null }>();
    if (!rule || !draft) { await setRun(env, id, { status: 'skipped', reason: 'Draft was deleted.' }).run(); return { ok: false, error: 'Draft was deleted.' }; }
    const { banned } = await getStyle(env, ws);
    const voice = await getVoice(env, ws, rule.voice_id);
    const platforms = JSON.parse(draft.platforms_json) as PlatformId[];
    const variants = JSON.parse(draft.variants_json) as Record<string, string>;
    const scoreOf = (p: PlatformId) => lintText(variants[p] ?? '', { platform: p, banned, allowEmoji: voiceUsesEmoji(voice) }).score;
    const story = { title: draft.source_title, summary: draft.source_summary };
    const source: StorySource = { ...story, limit: voice || !story.title ? null : wordLimit(draft.prompt_id, story) };
    const costOf = (p: PlatformId) => storyCost(scoreOf(p), variants[p] ?? '', source);
    const worst = platforms.filter((p) => variants[p] && costOf(p) > 0).sort((a, b) => costOf(b) - costOf(a)).slice(0, 3);
    if (!worst.length) return await release(ALREADY_CLEAN);
    let changed = false;
    for (const p of worst) {
      const r = await unslopOnce(env, ws, p, variants[p]!, source, voice);
      if (r) { variants[p] = r.text; changed = true; }
    }
    if (!changed) return await release(NO_BETTER);
    const slop = Math.max(0, ...platforms.map(scoreOf));
    await env.DB.batch([
      env.DB.prepare('UPDATE draft SET variants_json = ?, revision = revision + 1, updated_at = ? WHERE id = ?').bind(JSON.stringify(variants), now(), run.draft_id),
      setRun(env, id, { status: 'awaiting', slop, tg_message_id: null }),
    ]);
    await sendApproval(env, run, rule, { title: run.item_title, text: variants[platforms[0]!] ?? '', slop, platforms, url: draft.source_url });
    return { ok: true, text: 'Rewritten. New version sent.' };
  } catch (e) {
    return release(e instanceof ProviderError ? e.message : 'Unslop failed.');
  }
}

/** The text a waiting draft shows in Telegram (its first network's version). */
export async function runText(env: Env, ws: string, id: string): Promise<string | null> {
  const d = await env.DB.prepare('SELECT d.variants_json, d.platforms_json FROM automation_run r JOIN draft d ON d.id = r.draft_id WHERE r.id = ? AND r.workspace_id = ?')
    .bind(id, ws).first<{ variants_json: string; platforms_json: string }>();
  if (!d) return null;
  return (JSON.parse(d.variants_json) as Record<string, string>)[(JSON.parse(d.platforms_json) as string[])[0]!] || null;
}

/**
 * Puts one story through a rule by hand, whatever its words or age. It becomes a pending run like any match, so the
 * next tick writes it and the rule's own mode, limits and quiet hours still apply.
 */
export async function runStory(env: Env, ws: string, rule: RuleRow, itemId: string): Promise<Decision> {
  if (!rule.enabled) return { ok: false, error: 'This automation is off. Turn it on first.' };
  const item = await env.DB.prepare(
    'SELECT i.title FROM item i JOIN workspace_source w ON w.source_id = i.source_id AND w.workspace_id = ?1 WHERE i.id = ?2',
  ).bind(ws, itemId).first<{ title: string }>();
  if (!item) return { ok: false, error: 'Story not found.' };
  if (await draftOf(env, ws, itemId).first()) return { ok: false, error: 'This story already has a draft in Studio.' };
  const t = now();
  const used = await env.DB.prepare("SELECT COUNT(*) AS n FROM automation_run WHERE rule_id = ? AND (drafted_at > ? OR (status = 'pending' AND draft_id IS NULL))")
    .bind(rule.id, t - 86_400_000).first<{ n: number }>();
  if ((used?.n ?? 0) >= rule.daily_cap) return { ok: false, error: `Daily limit of ${rule.daily_cap} reached. Raise it in Automations.` };
  const row = await env.DB.prepare(
    `INSERT INTO automation_run (id, workspace_id, rule_id, item_id, item_title, status, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, 'pending', ?6, ?6)
     ON CONFLICT(rule_id, item_id) DO UPDATE SET status = 'pending', reason = NULL, created_at = ?6, updated_at = ?6
       WHERE automation_run.draft_id IS NULL AND automation_run.status IN ('capped', 'failed', 'skipped') RETURNING id`,
  ).bind(newId('ar'), ws, rule.id, itemId, item.title.slice(0, 200), t).first();
  return row ? { ok: true, text: 'Picked. It gets written within 5 minutes.' } : { ok: false, error: 'Already in your flow.' };
}

/**
 * Menu › Post now: the newest story the automation matched but hasn't written (waiting, or held back earlier), written
 * right away. The daily limit, mode and quiet hours still apply. `work` is the writing, to run after replying.
 */
export async function postNow(env: Env, ws: string): Promise<Decision & { work?: Promise<unknown> }> {
  const rule = await env.DB.prepare('SELECT * FROM rule WHERE workspace_id = ? AND enabled = 1 ORDER BY updated_at DESC LIMIT 1').bind(ws).first<RuleRow>();
  if (!rule) return { ok: false, error: 'Turn on an automation first: Open › Automations.' };
  const used = await env.DB.prepare('SELECT COUNT(*) AS n FROM automation_run WHERE rule_id = ? AND drafted_at > ?').bind(rule.id, now() - 86_400_000).first<{ n: number }>();
  if ((used?.n ?? 0) >= rule.daily_cap) return { ok: false, error: `Daily limit of ${rule.daily_cap} reached. Raise it in Automations.` };
  const pick = await env.DB.prepare(
    `SELECT r.item_id, r.status FROM automation_run r JOIN item i ON i.id = r.item_id
     WHERE r.rule_id = ? AND r.draft_id IS NULL AND r.status IN ('pending', 'capped', 'skipped', 'failed')
       AND NOT EXISTS (SELECT 1 FROM draft d WHERE d.workspace_id = r.workspace_id AND d.item_id = r.item_id)
     ORDER BY (r.status = 'pending') DESC, i.fetched_at DESC, i.sort_at DESC LIMIT 1`,
  ).bind(rule.id).first<{ item_id: string; status: string }>();
  if (!pick) return { ok: false, error: 'No new story yet. New ones arrive every few minutes.' };
  // A waiting one is already counted; writing it checks the daily limit again (draftRun).
  if (pick.status !== 'pending') {
    const queued = await runStory(env, ws, rule, pick.item_id);
    if (!queued.ok) return queued;
  }
  const t = now();
  const claimed = await env.DB.prepare("UPDATE automation_run SET status = 'drafting', updated_at = ? WHERE rule_id = ? AND item_id = ? AND status = 'pending' RETURNING *")
    .bind(t, rule.id, pick.item_id).first<RunRow>();
  if (!claimed) return { ok: false, error: 'It’s being written already.' };
  return { ok: true, text: rule.mode === 'auto' ? 'Writing it now. It arrives here in a few minutes.' : 'Writing it now. The draft arrives here to approve.', work: draftRun(env, claimed).catch(() => null) };
}

/** Edits the Telegram message of a run once it's decided in the app, so stale buttons don't linger. */
export async function closeRunMessage(env: Env, ws: string, run: Pick<RunRow, 'tg_message_id' | 'item_title'>, outcome: string) {
  if (!run.tg_message_id) return;
  const link = await linkedChat(env, ws);
  if (link) await closeMessage(env, link.chat_id, run.tg_message_id, `${run.item_title}\n\n${outcome}`);
}

// ---------- Cron ----------

/** Must match the second entry of triggers.crons in wrangler.jsonc. (The Worker entry may only export handlers.) */
export const AUTOMATION_CRON = '0-59 * * * *';

/** No other run of the same story is being written now: two at once would both miss "Already drafted" and post twice. */
const alone = (r: string) => `NOT EXISTS (SELECT 1 FROM automation_run o WHERE o.status = 'drafting' AND +o.workspace_id = ${r}.workspace_id AND o.item_id = ${r}.item_id AND o.id != ${r}.id)`;
const notSeen = (seen: string[], col: string) => (seen.length ? `AND ${col} NOT IN (${seen.map(() => '?').join(',')})` : '');

/**
 * The next run to work on, not already handled this tick. The group whose minute it is (see priorityFirst) goes first
 * with all its work: its oldest pending run, else its newest story held by a daily limit that has room again. Only when
 * it has neither does the other group get the slot.
 */
function claimNext(env: Env, t: number, seen: string[], first: boolean) {
  const dir = first ? 'DESC' : 'ASC';
  return env.DB.prepare(
    `UPDATE automation_run SET status = 'drafting', updated_at = ? WHERE id = (
       SELECT id FROM (
         SELECT * FROM (
           SELECT p.id, 0 AS held, ${priorityOf('p.workspace_id')} AS prio FROM automation_run p
           WHERE p.status = 'pending' AND ${alone('p')} ${notSeen(seen, 'p.id')} ORDER BY prio ${dir}, (SELECT instant FROM rule WHERE rule.id = p.rule_id) DESC, p.created_at LIMIT 1)
         UNION ALL
         SELECT * FROM (
           SELECT r.id, 1 AS held, ${priorityOf('r.workspace_id')} AS prio FROM automation_run r JOIN rule ru ON ru.id = r.rule_id AND ru.enabled = 1
           WHERE r.status = 'capped' AND r.created_at > ? AND r.draft_id IS NULL AND r.reason LIKE '${WAITING}%' AND ${alone('r')} ${notSeen(seen, 'r.id')}
             AND (SELECT COUNT(*) FROM automation_run d WHERE d.rule_id = r.rule_id AND d.drafted_at > ?) < ru.daily_cap
             ${TICK.spread ? `AND (ru.instant = 1 OR NOT EXISTS (SELECT 1 FROM automation_run g WHERE g.rule_id = r.rule_id AND g.${SPACED} AND g.drafted_at > ? - ${DAY_MS} / ru.daily_cap))` : ''}
           ORDER BY prio ${dir}, r.created_at DESC, (SELECT i.sort_at FROM item i WHERE i.id = r.item_id) DESC LIMIT 1)
       ) ORDER BY prio ${dir}, held LIMIT 1
     ) RETURNING *`,
  ).bind(t, ...seen, t - WAIT_MS, ...seen, t - DAY_MS, ...(TICK.spread ? [t] : [])).first<RunRow>();
}

/**
 * A post just arrived by an X alert: matches it against the instant rules and writes one draft now, without waiting for
 * the cron. The rest stay pending for the next ticks, as does this one if Cloudflare cuts it short (see `again`).
 */
export async function draftInstant(env: Env, workspaces: string[]): Promise<void> {
  if (!(await scanRules(env, RULES_PER_TICK, workspaces))) return;
  const claimed = await env.DB.prepare(
    `UPDATE automation_run SET status = 'drafting', updated_at = ? WHERE id = (
       SELECT r.id FROM automation_run r JOIN rule ru ON ru.id = r.rule_id AND ru.enabled = 1 AND ru.instant = 1
       WHERE r.status = 'pending' AND r.draft_id IS NULL AND ${alone('r')} AND r.workspace_id IN (${workspaces.map(() => '?').join(',')}) ORDER BY r.created_at DESC LIMIT 1
     ) RETURNING *`,
  ).bind(now(), ...workspaces).first<RunRow>();
  if (claimed) await draftRun(env, claimed);
}

/** Automation cron, every minute (its own trigger, so its own budget beside the publisher). */
export async function runAutomation(env: Env) {
  await ensureWebhook(env);
  const t = now();
  // Interrupted runs: without a draft they failed (an instant rule's gets one more try). With one, autopilot tries
  // again (then drops it) and other rules wait for the user, and say so on Telegram.
  const auto = "(SELECT mode FROM rule WHERE rule.id = automation_run.rule_id) = 'auto'";
  const again = 'draft_id IS NULL AND regen = 0 AND (SELECT instant FROM rule WHERE rule.id = automation_run.rule_id) = 1';
  const { results: stuck } = await env.DB.prepare(
    `UPDATE automation_run SET
       status = CASE WHEN ${again} THEN 'pending' WHEN draft_id IS NULL THEN 'failed' WHEN ${auto} THEN CASE WHEN regen < ${AUTO_RETRIES} THEN 'pending' ELSE 'failed' END ELSE 'awaiting' END,
       drafted_at = CASE WHEN ${again} THEN NULL ELSE drafted_at END,
       reason = CASE WHEN ${again} THEN 'It was interrupted.' WHEN draft_id IS NULL THEN 'Timed out.' WHEN ${auto} THEN 'It was interrupted.' ELSE 'Check this one: it was interrupted.' END,
       regen = regen + CASE WHEN (${again}) OR (draft_id IS NOT NULL AND ${auto}) THEN 1 ELSE 0 END, updated_at = ?
     WHERE status = 'drafting' AND updated_at < ? RETURNING *`,
  ).bind(t, t - STUCK_MS).all<RunRow>();
  for (const r of stuck.filter((x) => x.status === 'awaiting').slice(0, 2)) {
    const rule = await env.DB.prepare('SELECT * FROM rule WHERE id = ?').bind(r.rule_id).first<RuleRow>();
    if (rule) await sendApproval(env, r, rule, { title: r.item_title, text: 'This draft was interrupted. Open it in the app to check it.', slop: r.slop ?? 0, platforms: [], url: null }).catch(() => undefined);
  }
  const scanned = await scanRules(env);
  // Several runs per tick. A run touched once this tick isn't taken again (its image step waits for the next tick), and
  // only steps that may call outside services count toward TICK.heavy.
  const outcomes: Awaited<ReturnType<typeof draftRun>>[] = [];
  const seen: string[] = [];
  let heavy = 0;
  const first = priorityFirst(await getPriorityShare(env), t);
  for (let step = 0; step < TICK.steps && heavy < TICK.heavy; step++) {
    const claimed = await claimNext(env, t, seen, first);
    if (!claimed) break;
    seen.push(claimed.id);
    const outcome = await draftRun(env, claimed);
    outcomes.push(outcome);
    if (outcome !== 'capped' && outcome !== 'skipped') heavy++;
  }
  return { scanned, outcome: outcomes[0] ?? null, outcomes };
}
