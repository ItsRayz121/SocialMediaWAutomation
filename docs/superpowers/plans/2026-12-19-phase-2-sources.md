# Phase 2 — Sources Implementation Plan

> Executed inline (executing-plans). Steps are RED → GREEN per task.

**Goal:** Users find sources in a catalogue (or add their own URL), filter them by keywords, and see new items in an Inbox. Public sources are fetched once for everyone by GitHub Actions and posted to a signed ingest endpoint.

**Architecture:** Parsing, discovery, keyword filtering, catalogue templates, keyed-API adapters and ingest signing live in `packages/core/src/sources/` (runs in Workers and Node). The Worker stores sources/items in D1, serves catalogue/inbox, does on-demand fetches (preview, refresh, keyed APIs). `apps/fetcher` is a Node script (bundled with esbuild) run hourly by Actions; it fetches public sources with a DNS-validated `https` client and posts results to `/api/ingest`.

**Spec:** `docs/superpowers/specs/2026-12-19-content-autopilot-design.md` §5.2, §7, §8, Phase 2.

## Global constraints
- Actions never sees user secrets. Keyed sources (`free_key`/`paid`) are private to a workspace and fetched only by the Worker.
- Feed HTML is never rendered: all feed text is reduced to plain text in core.
- SSRF: every URL passes `assertPublicUrl` (http allowed for feeds); redirects followed manually (max 3) and re-checked; Node fetcher re-checks resolved IPs at connect time.
- Limits: body ≤ 1.5 MB, 10 s timeout, ≤ 30 items per fetch, title ≤ 300 chars, summary ≤ 600 chars.
- Ingest is HMAC-SHA256 over `${ts}.${method}.${path}.${body}`, ±5 min, secret `INGEST_SECRET` (Worker secret + Actions secret). No cookies, no origin check on `/api/ingest/*`; body ≤ 512 KB.
- D1 writes: `INSERT OR IGNORE` on `UNIQUE(source_id, hash)`; conditional GET (ETag / Last-Modified); items pruned after 30 days.
- UI: mobile first, short labels, help behind (?), verified at 375 / 768 / 1440.

## Review focus
1. Feed with HTML/script in title/summary → stored as plain text, never markup.
2. Redirect from a public URL to a private one → refused.
3. Workspace B reading or changing A's source or item state → 404.
4. Replayed or stale ingest request → 401.
5. Keyword filter with empty include list → shows everything except excluded.

## Tasks
1. **Core text + feed parser** — `sources/text.ts` (`decodeEntities`, `toPlainText`, `clip`), `sources/feed.ts` (`parseFeed(body): ParsedFeed` for RSS 2.0, RDF, Atom, JSON Feed; `parseSitemap(xml)`; `FeedParseError`). Tests: RSS with CDATA + entities, Atom links/dates, JSON Feed, script tags stripped, non-feed throws, sitemap → items from slugs.
2. **Core discovery, filter, hash, signing** — `sources/discover.ts` (`findFeedLinks(html, base)`, `COMMON_FEED_PATHS`, `discoverSource(url, fetchText)`), `sources/filter.ts` (`matchesKeywords`), `sources/hash.ts` (`itemHash`), `sources/sign.ts` (`signIngest`, `verifyIngest`).
3. **Core catalogue + API adapters** — `sources/catalog.ts` (types, `fillTemplate`, `searchCatalog`), `sources/apis.ts` (`buildApiRequest`, `parseApiResponse` for guardian, newsapi, gnews, newsdata, gdelt, hn).
4. **Catalogue data** — `catalog/sources/*.json` by topic, ~150+ feeds plus templates; `scripts/verify-catalog.mjs` checks each feed once; validation test (unique ids, https, enums, params have patterns).
5. **D1 + API** — migration `0003_sources.sql` (`source`, `workspace_source`, `item`, `item_state`); `data/fetch.ts` (Worker safe fetch), `data/ingest.ts`, `routes/sources.ts` (catalog, list, connect, custom, discover, patch, delete, refresh, inbox, item state), `routes/ingest.ts` (due, post). Tests for every route incl. Review focus 2–5.
6. **Fetcher + workflow** — `apps/fetcher` (`safe-fetch.ts` with `lookup` guard, `run.ts`), `.github/workflows/fetch-sources.yml` hourly + manual, quiet exit without secrets.
7. **Web** — `Sources.tsx` (Catalogue / Mine, Connect sheet with params + keywords, Add-your-own wizard), `Inbox.tsx` (list, Saved filter, search, Save / Dismiss / Draft, Refresh), Home checklist step "Connect a source", e2e extended (connect, ingest-seeded inbox, dismiss, private URL refused).
