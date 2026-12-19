# Build status

Spec: `docs/superpowers/specs/2026-12-19-content-autopilot-design.md`

| Phase | State | Branch | Plan |
|---|---|---|---|
| 0 Foundation | done | `phase-0-1` | `plans/2026-12-19-phase-0-1-foundation-ai-keys.md` |
| 1 AI & Keys | done | `phase-0-1` | same |
| 2 Sources | done | `phase-2` (stacked on `phase-0-1`) | `plans/2026-12-19-phase-2-sources.md` |
| 3 Studio | done | `phase-3` | `plans/2026-12-19-phase-3-studio.md` |
| 4 Images | next | — | to write |
| 5–8 | not started | — | — |

Branches are stacked: each phase branches from the previous one. Nothing is pushed or deployed.

## Run locally
1. `npm install`
2. `apps/api/.dev.vars` (gitignored) with `VAULT_KEY`, `BETTER_AUTH_SECRET`, `INGEST_SECRET` (see `apps/api/.dev.vars.example`)
3. `npx wrangler d1 migrations apply DB --local` in `apps/api`
4. `npm run build -w apps/web`, then `npx wrangler dev` in `apps/api` → http://localhost:8787
   (or `npm run dev:api` + `npm run dev:web` → http://localhost:5173 with hot reload)

## Checks
- `npm test` (core 90, api 38, fetcher 7), `npm run typecheck`
- Browser smoke test: `python apps/web/e2e/smoke.py <screenshot-dir>` with the dev server running (reads `INGEST_SECRET` from `apps/api/.dev.vars` to seed the inbox)
- Catalogue check against live feeds: `python scripts/verify-catalog.py`
- Pre-commit Gitleaks hook is on (`git config core.hooksPath .githooks`)

## Decisions (rulings) so far
Phase 0–1: npm workspaces (not pnpm); same-Worker static assets (not Pages); `@cloudflare/vitest-plugin`; custom origin check; grey-green + pine + highlighter palette; moderate build-only npm audit findings accepted.

Phase 2:
- Feed HTML is never rendered: core turns all feed text into plain text (twice, to catch encoded markup). Cost if wrong: no rich formatting in summaries.
- Keyed news APIs (Guardian, NewsAPI, GNews, NewsData) are private per workspace and fetched only by the Worker (Refresh). Actions never sees them. Cost: keyed sources don't refresh hourly on their own yet. Phase 5's cron can pick them up.
- User-added URLs are shared public sources (deduped by URL), fetched by Actions. Other users only see their items if they add the same URL.
- Fetcher (Node, in Actions) checks resolved IPs at connect time and disables socket pooling, which closes the DNS-rebinding gap. The Worker relies on Cloudflare not routing to private networks, plus URL checks on every redirect.
- Catalogue: 185 feeds verified live on 2026-12-19, plus 12 adapters (Google News search, subreddit, YouTube channel, Substack, Medium tag, Mastodon tag, HN search, GDELT, 4 keyed APIs). 15 feeds dropped (404/403/429). 6 more couldn't be reached from this network (The Hindu, Times of India, Indian Express, DW, Al Jazeera, HBR) and were kept; the health dot shows if they fail from Actions.
- Inbox scans 150 newest rows and filters keywords in JS (≤30 per page). Cost: a very strict filter can need "Load more" to find matches.
- Items pruned after 30 days unless saved.
- Fixed a real race on Models: editing before the saved chain loaded got overwritten.

Phase 3:
- Lint (slop score) runs in the browser from `@autopilot/core`, so it's instant and free. The server runs the same lint for rewrite before/after scores.
- Rewrite uses the `unslop` model chain and falls back to `draft` if none is set.
- Feed text goes into the AI inside a `<source>` block that third-party text can't close; the system prompt says never to follow instructions inside it. Cost if wrong: a crafted feed could still nudge tone (it can't reach keys; keys never enter prompts).
- Autosave sends a revision number; a stale tab gets 409 and reloads the latest version instead of overwriting.
- One draft per inbox item: "Draft" on an item that already has a draft opens it.
- Platform limits (X 280 weighted, Bluesky 300 graphemes, LinkedIn 3000…) are as of Dec 2026; check before relying on edge cases.

## Open items for later phases
- Keyed sources: add to the Phase 5 cron (a few per tick) so they refresh without a tap.
- Swipe to dismiss/save in Inbox (buttons work now).
- Email verification needs an email provider (free tier). Decide in Phase 6/8.
- Not deployed. Needs a new Cloudflare account, a real D1 id in `wrangler.jsonc`, `wrangler secret put VAULT_KEY / BETTER_AUTH_SECRET / INGEST_SECRET`, and on GitHub: variable `INGEST_URL` + secret `INGEST_SECRET`.
- Git author is set locally to the ItsRayz121 noreply address; confirm the GitHub account before the first push.
