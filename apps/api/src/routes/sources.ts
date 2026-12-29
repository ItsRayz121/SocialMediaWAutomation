import { Hono, type Context } from 'hono';
import {
  assertPublicUrl, discoverSource, fillTemplate, isXProvider, maskSecret, matchesKeywords, parseKeywords, parseXHandles, parseXUser,
  redact, searchCatalog, seedsFor, topTerms, UnsafeUrlError, X_CATALOG_ID, X_MAX_HANDLES, xAccountId, xErrorMessage, xProvider, xProviderName, xTimelineBase,
  xUserLookupRequest, type CatalogSource, type XProviderId,
} from '@autopilot/core';
import type { AppEnv, Env } from '../env';
import { CATALOG, CATALOG_BY_ID, TOPICS } from '../catalog';
import { audit } from '../data/audit';
import { FetchError, safeFetch } from '../data/fetch';
import { allow } from '../data/rate-limit';
import { fetchSource, recordResult, type SourceRow } from '../data/sources';
import { seal, unseal } from '../data/vault';
import { errorUnbilled, sharedXProviders, sharedXReadRow, takeReadQuota } from '../data/xread';
import { monitoredId, syncMonitor } from '../data/xmonitor';
import { instantIds, syncXPush } from '../data/xpush';
import { newId, now } from '../ids';
import { afterReply } from './xhook';

export const sources = new Hono<AppEnv>();

const MAX_SOURCES = 50;
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

interface WsSourceRow extends SourceRow {
  ws_id: string;
  label: string;
  include_json: string;
  exclude_json: string;
  enabled: number;
  created_at: number;
}

const SELECT_WS = `SELECT s.*, ws.id AS ws_id, ws.label, ws.include_json, ws.exclude_json, ws.enabled, ws.created_at
  FROM workspace_source ws JOIN source s ON s.id = ws.source_id`;

function toPublic(r: WsSourceRow) {
  return {
    id: r.ws_id,
    label: r.label,
    title: r.title,
    url: r.kind === 'api' ? undefined : r.url,
    kind: r.kind,
    api: r.api ?? undefined,
    catalogId: r.catalog_id,
    include: JSON.parse(r.include_json) as string[],
    exclude: JSON.parse(r.exclude_json) as string[],
    enabled: !!r.enabled,
    masked: r.secret_masked ?? undefined,
    health: { lastFetchedAt: r.last_fetched_at, ok: r.last_ok === null ? null : !!r.last_ok, error: r.last_error },
  };
}

async function getWsSource(env: Env, workspaceId: string, id: string) {
  return env.DB.prepare(`${SELECT_WS} WHERE ws.id = ? AND ws.workspace_id = ?`).bind(id, workspaceId).first<WsSourceRow>();
}

async function count(env: Env, workspaceId: string) {
  const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM workspace_source WHERE workspace_id = ?').bind(workspaceId).first<{ n: number }>();
  return r?.n ?? 0;
}

/** Find or create the shared row for a public URL. */
async function publicSourceId(env: Env, s: { url: string; kind: SourceRow['kind']; api?: string; catalogId?: string; title: string }) {
  await env.DB.prepare(
    `INSERT OR IGNORE INTO source (id, url, kind, api, catalog_id, title, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(newId('src'), s.url, s.kind, s.api ?? null, s.catalogId ?? null, s.title, now()).run();
  const row = await env.DB.prepare('SELECT id FROM source WHERE url = ? AND owner_workspace_id IS NULL').bind(s.url).first<{ id: string }>();
  return row!.id;
}

async function link(env: Env, workspaceId: string, sourceId: string, label: string, body: any) {
  const id = newId('ws');
  try {
    await env.DB.prepare(
      'INSERT INTO workspace_source (id, workspace_id, source_id, label, include_json, exclude_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).bind(id, workspaceId, sourceId, label, JSON.stringify(parseKeywords(body?.include)), JSON.stringify(parseKeywords(body?.exclude)), now()).run();
  } catch (e) {
    if (String(e).includes('UNIQUE')) return null;
    throw e;
  }
  return id;
}

sources.get('/catalog', async (c) => {
  const q = c.req.query('q') ?? '';
  const topic = c.req.query('topic') || undefined;
  const { results } = await c.env.DB.prepare(
    'SELECT s.catalog_id FROM workspace_source ws JOIN source s ON s.id = ws.source_id WHERE ws.workspace_id = ? AND s.catalog_id IS NOT NULL',
  ).bind(c.var.workspaceId).all<{ catalog_id: string }>();
  const connected = new Set(results.map((r) => r.catalog_id));
  const list = searchCatalog(CATALOG, q, topic).map((s) => ({
    ...s,
    // Templates can be connected many times with different values.
    connected: !s.params?.length && connected.has(s.id),
  }));
  return c.json({ topics: TOPICS, sources: list });
});

/** After X accounts change: alerts follow the accounts in use. */
async function syncAlerts(c: Context<AppEnv>, api: string | null) {
  if (api === 'x') await afterReply(c, syncXPush(c.env));
  if (api === 'twitterapis') await afterReply(c, syncMonitor(c.env));
}

sources.get('/sources', async (c) => {
  const { results } = await c.env.DB.prepare(`${SELECT_WS} WHERE ws.workspace_id = ? ORDER BY ws.created_at DESC`).bind(c.var.workspaceId).all<WsSourceRow>();
  // Providers whose shared token (set by the admin) is on, so "Add X accounts" can default to one instead of asking for a token.
  const xShared = await sharedXProviders(c.env);
  // X (data/xpush.ts) and TwitterAPIs (data/xmonitor.ts) tell Quilark when these accounts post.
  const alerted = results.some((r) => r.api === 'x') ? await instantIds(c.env) : new Set<string>();
  const free = results.some((r) => r.api === 'twitterapis') ? await monitoredId(c.env) : null;
  const isInstant = (r: WsSourceRow) => {
    const id = xAccountId(r.url);
    return !!id && !r.secret_ciphertext && !!r.enabled && (r.api === 'x' ? alerted.has(id) : r.api === 'twitterapis' && id === free);
  };
  return c.json({ sources: results.map((r) => ({ ...toPublic(r), instant: isInstant(r) })), xShared });
});

/**
 * Word suggestions for Keywords / Hide words: common words in a source's latest headlines (`id` = one of mine,
 * `catalogId` = a catalogue source, nothing = all of mine), plus starter words from its catalogue topics.
 * Only public sources and the workspace's own are read.
 */
sources.get('/sources/terms', async (c) => {
  const ws = c.var.workspaceId;
  const id = str(c.req.query('id'));
  const catalogId = str(c.req.query('catalogId'));
  let titles: { title: string }[] = [];
  let topics: string[] = [];
  if (id) {
    const row = await c.env.DB.prepare('SELECT ws.source_id, s.catalog_id FROM workspace_source ws JOIN source s ON s.id = ws.source_id WHERE ws.id = ? AND ws.workspace_id = ?')
      .bind(id, ws).first<{ source_id: string; catalog_id: string | null }>();
    if (!row) return c.json({ error: 'Not found' }, 404);
    topics = (row.catalog_id && CATALOG_BY_ID.get(row.catalog_id)?.topics) || [];
    titles = (await c.env.DB.prepare('SELECT title FROM item WHERE source_id = ? ORDER BY sort_at DESC LIMIT 200').bind(row.source_id).all<{ title: string }>()).results;
  } else if (catalogId) {
    const cat = CATALOG_BY_ID.get(catalogId);
    if (!cat) return c.json({ error: 'Unknown source.' }, 400);
    topics = cat.topics;
    if (!cat.params?.length && cat.cost === 'free') {
      titles = (await c.env.DB.prepare(
        'SELECT i.title FROM item i JOIN source s ON s.id = i.source_id WHERE s.url = ? AND s.owner_workspace_id IS NULL ORDER BY i.sort_at DESC LIMIT 200',
      ).bind(cat.url).all<{ title: string }>()).results;
    }
  } else {
    titles = (await c.env.DB.prepare(
      `SELECT i.title FROM item i JOIN workspace_source ws ON ws.source_id = i.source_id
       WHERE ws.workspace_id = ? AND ws.enabled = 1 ORDER BY i.sort_at DESC LIMIT 300`,
    ).bind(ws).all<{ title: string }>()).results;
  }
  return c.json({ terms: topTerms(titles.map((r) => r.title)), seeds: seedsFor(topics) });
});

sources.post('/sources/connect', async (c) => {
  const body: any = await c.req.json().catch(() => null);
  const cat: CatalogSource | undefined = CATALOG_BY_ID.get(str(body?.catalogId));
  if (!cat) return c.json({ error: 'Unknown source.' }, 400);
  if ((await count(c.env, c.var.workspaceId)) >= MAX_SOURCES) return c.json({ error: `Limit is ${MAX_SOURCES} sources.` }, 400);
  let url: string;
  try {
    url = fillTemplate(cat, typeof body?.params === 'object' && body.params ? body.params : {});
    assertPublicUrl(url);
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : 'Check the values.' }, 400);
  }
  const paramText = Object.values(body?.params ?? {}).filter((v) => typeof v === 'string').join(' ').slice(0, 40);
  const label = (str(body?.label) || (cat.params?.length ? `${cat.name}: ${paramText}` : cat.name)).slice(0, 80);
  const kind = cat.kind === 'api' ? 'api' : 'rss';
  const keyed = cat.cost !== 'free';
  let sourceId: string;
  if (keyed) {
    const apiKey = str(body?.apiKey);
    if (!apiKey || apiKey.length > 256) return c.json({ error: 'API key is required.' }, 400);
    sourceId = newId('src');
    await c.env.DB.prepare(
      `INSERT INTO source (id, url, kind, api, catalog_id, title, owner_workspace_id, secret_ciphertext, secret_masked, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(sourceId, url, kind, cat.api ?? null, cat.id, cat.name, c.var.workspaceId, await seal(c.env, apiKey), maskSecret(apiKey), now()).run();
  } else {
    sourceId = await publicSourceId(c.env, { url, kind, api: cat.api, catalogId: cat.id, title: cat.name });
  }
  const id = await link(c.env, c.var.workspaceId, sourceId, label, body);
  if (!id) return c.json({ error: 'Already connected.' }, 409);
  await audit(c.env, c.var.workspaceId, c.var.userId, 'source.connect', cat.id).run();
  return c.json(toPublic((await getWsSource(c.env, c.var.workspaceId, id))!), 201);
});

sources.post('/sources/custom', async (c) => {
  const body: any = await c.req.json().catch(() => null);
  const url = str(body?.url);
  const kind = body?.kind === 'sitemap' ? 'sitemap' : 'rss';
  try {
    assertPublicUrl(url, { allowHttp: true });
  } catch (e) {
    return c.json({ error: e instanceof UnsafeUrlError ? e.message : 'Not a valid URL.' }, 400);
  }
  if (url.length > 2000) return c.json({ error: 'URL is too long.' }, 400);
  if ((await count(c.env, c.var.workspaceId)) >= MAX_SOURCES) return c.json({ error: `Limit is ${MAX_SOURCES} sources.` }, 400);
  const label = (str(body?.label) || new URL(url).hostname).slice(0, 80);
  const sourceId = await publicSourceId(c.env, { url, kind, title: label });
  const id = await link(c.env, c.var.workspaceId, sourceId, label, body);
  if (!id) return c.json({ error: 'Already connected.' }, 409);
  await audit(c.env, c.var.workspaceId, c.var.userId, 'source.custom').run();
  return c.json(toPublic((await getWsSource(c.env, c.var.workspaceId, id))!), 201);
});

/** The workspace's saved token for an X provider (every X source of a workspace shares one). */
async function savedXKey(env: Env, workspaceId: string, provider: XProviderId) {
  return env.DB.prepare(
    'SELECT secret_ciphertext, secret_masked FROM source WHERE owner_workspace_id = ? AND api = ? AND secret_ciphertext IS NOT NULL ORDER BY created_at DESC LIMIT 1',
  ).bind(workspaceId, provider).first<{ secret_ciphertext: string; secret_masked: string }>();
}

/**
 * Adds X accounts as private sources. Each handle is looked up once (X bills about $0.01 a lookup, Dec 2026) to get
 * its id, which the timeline needs and which survives renames. A new token replaces the saved one on every X source.
 */
sources.post('/sources/x', async (c) => {
  const ws = c.var.workspaceId;
  if (!(await allow(c.env, `xadd:${ws}`, 30, 10 * 60_000))) return c.json({ error: 'Too many tries. Wait a few minutes.' }, 429);
  const body: any = await c.req.json().catch(() => null);
  const provider = body?.provider ?? 'x';
  if (!isXProvider(provider)) return c.json({ error: 'Unknown provider.' }, 400);
  const { handles, bad } = parseXHandles(Array.isArray(body?.handles) ? body.handles.slice(0, 50) : str(body?.handles).slice(0, 2000));
  if (bad.length) return c.json({ error: `Not an X handle: ${bad.slice(0, 3).join(', ')}` }, 400);
  if (!handles.length) return c.json({ error: 'Add at least one @handle.' }, 400);
  // The automation the new accounts should feed. Checked first, so nothing is billed for a wrong one.
  const ruleId = str(body?.ruleId);
  if (ruleId && !(await c.env.DB.prepare('SELECT 1 FROM rule WHERE id = ? AND workspace_id = ?').bind(ruleId, ws).first())) return c.json({ error: 'Automation not found.' }, 400);
  if (handles.length > X_MAX_HANDLES) return c.json({ error: `Up to ${X_MAX_HANDLES} accounts at a time.` }, 400);

  const typed = str(body?.apiKey);
  if (typed.length > 256) return c.json({ error: 'Token is too long.' }, 400);
  const saved = typed ? null : await savedXKey(c.env, ws, provider);
  const sharedRow = await sharedXReadRow(c.env, provider);
  const sharedOn = !!sharedRow?.enabled;

  // Which token reads X. 'own-typed' / 'own-saved' bill the user's own X app; 'shared' uses Quilark's token (set by
  // the admin), which the user never sees and whose reads bill Quilark, inside two daily caps.
  type Mode = 'own-typed' | 'own-saved' | 'shared';
  let mode: Mode;
  if (typed) mode = 'own-typed';
  else if (body?.useShared === true) {
    if (!sharedOn) return c.json({ error: 'Quilark\u2019s X reading is off. Paste your own token.' }, 400);
    mode = 'shared';
  } else if (saved) mode = 'own-saved';
  else if (sharedOn) mode = 'shared';
  else return c.json({ error: provider === 'x' ? 'Paste your X Bearer token.' : `Paste your ${xProviderName(provider)} ${xProvider(provider).keyLabel}.` }, 400);

  let key: string;
  try {
    key = mode === 'own-typed' ? typed : await unseal(c.env, mode === 'own-saved' ? saved!.secret_ciphertext : sharedRow!.ciphertext);
  } catch {
    return c.json({ error: mode === 'shared'
      ? 'Quilark\u2019s X token can\u2019t be read right now. Try again later, or paste your own.'
      : 'Your saved X token can no longer be read. Tap "Use another" and paste it again.' }, 400);
  }

  // Duplicates are decided by account id (in the timeline URL), never by the stored @name, which goes stale on renames.
  // An account already read through another provider counts too: reading it twice would post its stories twice.
  const { results: mine } = await c.env.DB.prepare('SELECT url, api FROM source WHERE owner_workspace_id = ? AND catalog_id = ?').bind(ws, X_CATALOG_ID).all<{ url: string; api: string }>();
  const haveIds = new Set(mine.map((r) => xAccountId(r.url)));
  const found: { id: string; username: string }[] = [];
  const notFound: string[] = [];
  const already: string[] = [];
  let stopped: string | null = null; // X refused partway: keep what was found (those lookups are already billed)
  let notDone: string[] = [];
  const room = MAX_SOURCES - (await count(c.env, ws));
  for (const [i, h] of handles.entries()) {
    // Checked before each lookup, so X never bills one that can't be added.
    if (found.length >= room) { stopped = `Limit is ${MAX_SOURCES} sources.`; notDone = handles.slice(i); break; }
    // Shared-token lookups also draw on the daily caps; an answer X doesn't bill hands the slot back below.
    let rel: (() => Promise<void>) | null = null;
    if (mode === 'shared') {
      const q = await takeReadQuota(c.env, provider, ws, sharedRow!);
      if (!q.ok) { stopped = q.error; notDone = handles.slice(i); break; }
      rel = q.refund;
    }
    const req = xUserLookupRequest(provider, h, key);
    try {
      const res = await safeFetch(req.url, { ...req, allowHttp: false, redirects: false });
      const answer = JSON.parse(res.body);
      const match = parseXUser(provider, answer);
      // SocialData reads an all-digits name as an account id: only the account asked for counts.
      const user = match?.username.toLowerCase() === h.toLowerCase() ? match : null;
      if (!user) {
        notFound.push(h);
        if (rel && provider === 'x' && !answer?.data) await rel();
      }
      else if (haveIds.has(user.id) || found.some((f) => f.id === user.id)) already.push(h);
      else found.push(user);
    } catch (e) {
      if (rel && e instanceof FetchError && errorUnbilled(provider, e.status)) await rel();
      if (e instanceof FetchError && e.status === 404) { notFound.push(h); continue; }
      const msg = e instanceof FetchError && e.status ? xErrorMessage(e.status, mode === 'shared', provider) : e instanceof FetchError ? e.message : 'X sent something unexpected.';
      stopped = redact(msg, [key]);
      notDone = handles.slice(i);
      break;
    }
  }
  // The token works if any lookup got an answer from X; then a newly typed one is saved even when nothing new is added.
  const tokenWorks = found.length + notFound.length + already.length > 0;
  // Shared sources store no token (null): they read through Quilark's shared token at check time. Own sources keep theirs.
  const ciphertext = mode === 'own-typed' ? (tokenWorks ? await seal(c.env, typed) : null) : mode === 'own-saved' ? saved!.secret_ciphertext : null;
  const masked = mode === 'own-typed' ? (tokenWorks ? maskSecret(typed) : null) : mode === 'own-saved' ? saved!.secret_masked : null;
  const stmts = [];
  // A newly pasted token replaces the token on every X source of the workspace (shared ones become own too).
  if (mode === 'own-typed' && tokenWorks) {
    stmts.push(c.env.DB.prepare('UPDATE source SET secret_ciphertext = ?, secret_masked = ?, fail_count = 0 WHERE owner_workspace_id = ? AND api = ?').bind(ciphertext, masked, ws, provider));
  }
  if (!found.length) {
    if (stmts.length) await c.env.DB.batch(stmts);
    // Tokens live on the X sources, so with none yet there was nowhere to save it.
    const saveNote = stmts.length && mine.some((r) => r.api === provider) ? ' Your new token is saved.' : '';
    if (stopped) return c.json({ error: stopped + saveNote }, 400);
    if (!notFound.length) return c.json({ error: `Already added.${saveNote}` }, 409);
    return c.json({ error: `No X account found: ${notFound.map((h) => `@${h}`).join(', ')}.${saveNote}` }, 400);
  }

  const t = now();
  const include = JSON.stringify(parseKeywords(body?.include));
  const exclude = JSON.stringify(parseKeywords(body?.exclude));
  const wsIds: string[] = [];
  for (const u of found) {
    const sourceId = newId('src');
    const wsId = newId('ws');
    wsIds.push(wsId);
    // OR IGNORE + the unique index on (workspace, url): a second request racing this one can't make a duplicate.
    stmts.push(c.env.DB.prepare(
      `INSERT OR IGNORE INTO source (id, url, kind, api, catalog_id, title, owner_workspace_id, secret_ciphertext, secret_masked, created_at)
       VALUES (?, ?, 'api', ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(sourceId, xTimelineBase(provider, u.id), provider, X_CATALOG_ID, `@${u.username}`, ws, ciphertext, masked, t));
    stmts.push(c.env.DB.prepare(
      `INSERT INTO workspace_source (id, workspace_id, source_id, label, include_json, exclude_json, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM source WHERE id = ?)`,
    ).bind(wsId, ws, sourceId, `X: @${u.username}`.slice(0, 80), include, exclude, t, sourceId));
  }
  stmts.push(audit(c.env, ws, c.var.userId, 'source.x', found.map((u) => u.username).join(',').slice(0, 200)));
  await c.env.DB.batch(stmts);
  const added = (await Promise.all(wsIds.map((id) => getWsSource(c.env, ws, id)))).filter((r): r is WsSourceRow => !!r);
  // An automation limited to picked sources gets these too; one that reads all sources has them already.
  if (ruleId) {
    const rule = await c.env.DB.prepare('SELECT source_ids_json AS ids FROM rule WHERE id = ? AND workspace_id = ?').bind(ruleId, ws).first<{ ids: string }>();
    const ids = rule ? (JSON.parse(rule.ids) as string[]) : [];
    if (ids.length) await c.env.DB.prepare('UPDATE rule SET source_ids_json = ?, updated_at = ? WHERE id = ?').bind(JSON.stringify([...new Set([...ids, ...added.map((r) => r.ws_id)])]), now(), ruleId).run();
  }
  await syncAlerts(c, provider);
  return c.json({ added: added.map(toPublic), notFound, already, notDone, error: stopped ?? undefined }, 201);
});

sources.post('/sources/discover', async (c) => {
  if (!(await allow(c.env, `discover:${c.var.workspaceId}`, 10, 60_000))) return c.json({ error: 'Too many checks. Wait a minute.' }, 429);
  const body: any = await c.req.json().catch(() => null);
  let url = str(body?.url);
  if (url && !/^https?:\/\//i.test(url)) url = `https://${url}`;
  try {
    assertPublicUrl(url, { allowHttp: true });
    const d = await discoverSource(url, async (u) => {
      const r = await safeFetch(u, { timeoutMs: 8000 });
      return { url: r.url, body: r.body, contentType: r.contentType };
    });
    return c.json({ kind: d.kind, url: d.url, title: d.title, items: d.items.slice(0, 5) });
  } catch (e) {
    const msg = e instanceof UnsafeUrlError || e instanceof FetchError ? e.message : e instanceof Error && e.message.startsWith('No feed') ? e.message : 'Could not read this address.';
    return c.json({ error: msg }, 400);
  }
});

sources.patch('/sources/:id', async (c) => {
  const row = await getWsSource(c.env, c.var.workspaceId, c.req.param('id'));
  if (!row) return c.json({ error: 'Not found' }, 404);
  const body: any = await c.req.json().catch(() => ({}));
  const label = 'label' in body ? str(body.label).slice(0, 80) || row.label : row.label;
  const include = 'include' in body ? JSON.stringify(parseKeywords(body.include)) : row.include_json;
  const exclude = 'exclude' in body ? JSON.stringify(parseKeywords(body.exclude)) : row.exclude_json;
  const enabled = 'enabled' in body ? (body.enabled ? 1 : 0) : row.enabled;
  const stmts = [c.env.DB.prepare('UPDATE workspace_source SET label = ?, include_json = ?, exclude_json = ?, enabled = ? WHERE id = ?').bind(label, include, exclude, enabled, row.ws_id)];
  // Switch every X source of the workspace back to Quilark's shared token (clears their own token).
  if (body.useShared === true && isXProvider(row.api) && row.owner_workspace_id === c.var.workspaceId) {
    if (!(await sharedXReadRow(c.env, row.api))?.enabled) return c.json({ error: 'Quilark\u2019s X reading is off.' }, 400);
    stmts.push(c.env.DB.prepare('UPDATE source SET secret_ciphertext = NULL, secret_masked = NULL, fail_count = 0 WHERE owner_workspace_id = ? AND api = ?').bind(c.var.workspaceId, row.api));
    stmts.push(audit(c.env, c.var.workspaceId, c.var.userId, 'source.rotate', row.ws_id));
  }
  const apiKey = str(body.apiKey);
  if (apiKey && row.owner_workspace_id === c.var.workspaceId) {
    if (apiKey.length > 256) return c.json({ error: 'API key is too long.' }, 400);
    const sealed = await seal(c.env, apiKey);
    stmts.push(isXProvider(row.api)
      ? c.env.DB.prepare('UPDATE source SET secret_ciphertext = ?, secret_masked = ?, fail_count = 0 WHERE owner_workspace_id = ? AND api = ?').bind(sealed, maskSecret(apiKey), c.var.workspaceId, row.api)
      : c.env.DB.prepare('UPDATE source SET secret_ciphertext = ?, secret_masked = ?, fail_count = 0 WHERE id = ?').bind(sealed, maskSecret(apiKey), row.id));
    stmts.push(audit(c.env, c.var.workspaceId, c.var.userId, 'source.rotate', row.ws_id));
  }
  await c.env.DB.batch(stmts);
  if (enabled !== row.enabled || stmts.length > 1) await syncAlerts(c, row.api);
  return c.json(toPublic((await getWsSource(c.env, c.var.workspaceId, row.ws_id))!));
});

sources.delete('/sources/:id', async (c) => {
  const row = await getWsSource(c.env, c.var.workspaceId, c.req.param('id'));
  if (!row) return c.json({ error: 'Not found' }, 404);
  const stmts = [
    c.env.DB.prepare('DELETE FROM item_state WHERE workspace_id = ? AND item_id IN (SELECT id FROM item WHERE source_id = ?)').bind(c.var.workspaceId, row.id),
    c.env.DB.prepare('DELETE FROM workspace_source WHERE id = ?').bind(row.ws_id),
    audit(c.env, c.var.workspaceId, c.var.userId, 'source.delete', row.catalog_id ?? undefined),
  ];
  // Take it out of the automations that picked it. One left with no source is paused and keeps its list: an empty list
  // means every source, which nobody asked for.
  const { results: rules } = await c.env.DB.prepare('SELECT id, source_ids_json AS ids FROM rule WHERE workspace_id = ?').bind(c.var.workspaceId).all<{ id: string; ids: string }>();
  for (const r of rules) {
    const ids = JSON.parse(r.ids) as string[];
    if (!ids.includes(row.ws_id)) continue;
    const left = ids.filter((x) => x !== row.ws_id);
    stmts.push(left.length
      ? c.env.DB.prepare('UPDATE rule SET source_ids_json = ? WHERE id = ?').bind(JSON.stringify(left), r.id)
      : c.env.DB.prepare("UPDATE rule SET enabled = 0, paused_reason = 'Its sources were removed. Pick others.' WHERE id = ?").bind(r.id));
  }
  // A private source (and its sealed key) belongs to this workspace only: remove it fully.
  if (row.owner_workspace_id === c.var.workspaceId) stmts.push(c.env.DB.prepare('DELETE FROM source WHERE id = ?').bind(row.id));
  await c.env.DB.batch(stmts);
  await syncAlerts(c, row.api); // X bills alerts until its subscription is gone
  return c.body(null, 204);
});

sources.post('/sources/:id/refresh', async (c) => {
  const row = await getWsSource(c.env, c.var.workspaceId, c.req.param('id'));
  if (!row) return c.json({ error: 'Not found' }, 404);
  if (!(await allow(c.env, `refresh:${c.var.workspaceId}`, 6, 10 * 60_000))) return c.json({ error: 'Too many refreshes. Try again in a few minutes.' }, 429);
  const r = await fetchSource(c.env, row);
  const added = await recordResult(c.env, row.id, r);
  return c.json({ ok: r.ok, added, error: r.error });
});

// ---- Inbox ----

interface InboxRow {
  id: string; title: string; url: string; summary: string; image_url: string | null; author: string | null;
  published_at: number | null; sort_at: number; ws_id: string; label: string; include_json: string; exclude_json: string; state: string | null;
}

sources.get('/inbox', async (c) => {
  const view = c.req.query('view') === 'saved' ? 'saved' : 'all';
  const q = (c.req.query('q') ?? '').trim().toLowerCase().slice(0, 100);
  const before = Number(c.req.query('before')) || Number.MAX_SAFE_INTEGER;
  const SCAN = 150;
  const PAGE = 30;
  const stateCond = view === 'saved' ? `st.state = 'saved'` : `(st.state IS NULL OR st.state != 'dismissed')`;
  const { results } = await c.env.DB.prepare(
    `SELECT i.id, i.title, i.url, i.summary, i.image_url, i.author, i.published_at, i.sort_at,
            ws.id AS ws_id, ws.label, ws.include_json, ws.exclude_json, st.state
     FROM workspace_source ws
     JOIN item i ON i.source_id = ws.source_id
     LEFT JOIN item_state st ON st.workspace_id = ws.workspace_id AND st.item_id = i.id
     WHERE ws.workspace_id = ? AND ws.enabled = 1 AND i.sort_at < ? AND ${stateCond}
     ORDER BY i.sort_at DESC LIMIT ${SCAN}`,
  ).bind(c.var.workspaceId, before).all<InboxRow>();
  const out: InboxRow[] = [];
  let next: number | null = results.length === SCAN ? results[results.length - 1]!.sort_at : null;
  for (const r of results) {
    const keep = (view === 'saved' || matchesKeywords(r, { include: JSON.parse(r.include_json), exclude: JSON.parse(r.exclude_json) })) &&
      (!q || r.title.toLowerCase().includes(q) || r.summary.toLowerCase().includes(q));
    if (!keep) continue;
    out.push(r);
    if (out.length === PAGE) {
      next = r.sort_at;
      break;
    }
  }
  return c.json({
    items: out.map((r) => ({
      id: r.id, title: r.title, url: r.url, summary: r.summary, imageUrl: r.image_url, author: r.author,
      publishedAt: r.published_at, sortAt: r.sort_at, source: { id: r.ws_id, label: r.label }, state: r.state,
    })),
    next,
  });
});

sources.put('/inbox/:itemId/state', async (c) => {
  const body: any = await c.req.json().catch(() => null);
  const state = body?.state;
  if (!['saved', 'dismissed', 'drafted', 'none'].includes(state)) return c.json({ error: 'Unknown state.' }, 400);
  const visible = await c.env.DB.prepare(
    'SELECT 1 AS ok FROM item i JOIN workspace_source ws ON ws.source_id = i.source_id AND ws.workspace_id = ? WHERE i.id = ?',
  ).bind(c.var.workspaceId, c.req.param('itemId')).first();
  if (!visible) return c.json({ error: 'Not found' }, 404);
  if (state === 'none') {
    await c.env.DB.prepare('DELETE FROM item_state WHERE workspace_id = ? AND item_id = ?').bind(c.var.workspaceId, c.req.param('itemId')).run();
  } else {
    await c.env.DB.prepare(
      `INSERT INTO item_state (workspace_id, item_id, state, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(workspace_id, item_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`,
    ).bind(c.var.workspaceId, c.req.param('itemId'), state, now()).run();
  }
  return c.json({ ok: true, state });
});
