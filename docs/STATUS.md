# Build status

Spec: `docs/superpowers/specs/2026-12-19-content-autopilot-design.md`

| Phase | State | Branch | Plan |
|---|---|---|---|
| 0 Foundation | done | `phase-0-1` | `plans/2026-12-19-phase-0-1-foundation-ai-keys.md` |
| 1 AI & Keys | done | `phase-0-1` | same |
| 2 Sources | done | `phase-2` (stacked on `phase-0-1`) | `plans/2026-12-19-phase-2-sources.md` |
| 3 Studio | done | `phase-3` | `plans/2026-12-19-phase-3-studio.md` |
| 4 Images | done | `phase-4` | `plans/2026-12-19-phase-4-images.md` |
| 5 Channels & publishing | next | — | to write |
| 6–8 | not started | — | — |

Branches are stacked: each phase branches from the previous one. Nothing is pushed or deployed.

## Run locally
1. `npm install`
2. `apps/api/.dev.vars` (gitignored) with `VAULT_KEY`, `BETTER_AUTH_SECRET`, `INGEST_SECRET`, optional `PEXELS_KEY` / `PIXABAY_KEY` / `UNSPLASH_KEY` (see `apps/api/.dev.vars.example`)
3. `npx wrangler d1 migrations apply DB --local` in `apps/api`
4. `npm run build -w apps/web`, then `npx wrangler dev` in `apps/api` → http://localhost:8787
   (or `npm run dev:api` + `npm run dev:web` → http://localhost:5173 with hot reload)

## Checks
- `npm test` (core 105, api 52, fetcher 7), `npm run typecheck`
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

Phase 4:
- Image bytes live in D1 (`media_blob`), not R2: R2 setup may ask for a payment method, D1 is already free. Files are capped at 1.5 MB (D1 row max is 2 MB), 40 files / 30 MB per workspace, and uploads stop when all media passes 300 MB (the free database is 500 MB). Files go after 30 days unless a scheduled post uses them. Cost if wrong: heavy use fills D1; the swap to R2 or Cloudinary touches only `routes/media.ts`.
- Stock picks are saved by link, not copied. Openverse and Wikimedia need no key; Pexels, Pixabay and Unsplash use app-level Worker secrets that never reach the browser. Each pick keeps creator, licence and a credit line. Unsplash downloads are reported as their terms ask.
- Every stored file is checked by its bytes (PNG, JPEG, WebP, GIF only; SVG and HTML refused), served with nosniff and a `default-src 'none'` CSP, owner only.
- AI images use the user's own key (BYOK) through the `image` model step: OpenAI, Gemini (Imagen), xAI, Together, Cloudflare Workers AI or a custom OpenAI-compatible endpoint. 10 image styles in `catalog/prompts/image.json`, each with a list of things to avoid.
- Cards are drawn in the browser on a canvas at each platform's size and saved as PNG (or WebP if too large).
- Fixed an old bug: requests over the body limit returned 500 instead of 413.
- Local E2E sends a per-run `cf-connecting-ip` so reruns don't hit the 10-per-hour sign-up limit (Cloudflare replaces this header in production).

## Open items for later phases
- Keyed sources: add to the Phase 5 cron (a few per tick) so they refresh without a tap.
- Swipe to dismiss/save in Inbox (buttons work now).
- Web bundle is one 475 KB chunk: split routes in Phase 8.
- Stock search isn't in the browser E2E (it would hit live APIs); unit and API tests cover it with stubs.
- Email verification needs an email provider (free tier). Decide in Phase 6/8.
- Not deployed. Needs a new Cloudflare account, a real D1 id in `wrangler.jsonc`, `wrangler secret put VAULT_KEY / BETTER_AUTH_SECRET / INGEST_SECRET` (and optional stock keys), and on GitHub: variable `INGEST_URL` + secret `INGEST_SECRET`.
- Git author is set locally to the ItsRayz121 noreply address; confirm the GitHub account before the first push.
