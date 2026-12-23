# Build status

Spec: `docs/superpowers/specs/2026-12-19-content-autopilot-design.md`

| Phase | State | Branch | Plan |
|---|---|---|---|
| 0 Foundation | done | `phase-0-1` | `plans/2026-12-19-phase-0-1-foundation-ai-keys.md` |
| 1 AI & Keys | done | `phase-0-1` | same |
| 2 Sources | done | `phase-2` (stacked on `phase-0-1`) | `plans/2026-12-19-phase-2-sources.md` |
| 3 Studio | done | `phase-3` | `plans/2026-12-19-phase-3-studio.md` |
| 4 Images | done | `phase-4` | `plans/2026-12-19-phase-4-images.md` |
| 5 Channels & publishing | done | `phase-5` | `plans/2026-12-19-phase-5-publishing.md` |
| 6 Telegram bot & automation | done (not committed) | `phase-6` | `plans/2026-12-19-phase-6-automations.md` |
| 7 Gated platforms | done (not committed) | `phase-6` (same working tree) | `plans/2026-12-19-phase-7-gated-platforms.md` |
| 8 Launch | deployed 2026-12-19 | `main` | this file |

Branches are stacked: each phase branches from the previous one. Nothing is pushed or deployed.

## Run locally
1. `npm install`
2. `apps/api/.dev.vars` (gitignored) with `VAULT_KEY`, `BETTER_AUTH_SECRET`, `INGEST_SECRET`, optional `PEXELS_KEY` / `PIXABAY_KEY` / `UNSPLASH_KEY`, optional `TG_BOT_TOKEN` / `TG_WEBHOOK_SECRET` (see `apps/api/.dev.vars.example`)
3. `npx wrangler d1 migrations apply DB --local` in `apps/api`
4. `npm run build -w apps/web`, then `npx wrangler dev` in `apps/api` → http://localhost:8787
   (or `npm run dev:api` + `npm run dev:web` → http://localhost:5173 with hot reload)
   Restart `wrangler dev` after rebuilding the web app: it stops serving the app when `dist/` is replaced under it.

## Checks
- `npm test` (core 170, api 161, fetcher 7), `npm run typecheck`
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

Phase 5:
- Channels: Telegram (bot), Discord and Slack (webhooks), Bluesky (app password), Mastodon (token), X (the user's own app keys, OAuth 1.0a), any webhook (optional HMAC signature), and Postiz as the bridge to LinkedIn, Instagram, TikTok and others. Every channel is checked before it's saved (except Slack and webhooks, where a check would post). Secrets are sealed like AI keys and never returned.
- X: posts text only for now (no images). Whether X still has a free API tier for new developers is unclear in Dec 2026 (sources disagree), so any cost sits on the user's own developer account.
- Postiz: uses the public API (`POST /public/v1/posts`, images uploaded first). Built from Postiz's docs; not yet tried against a live Postiz account.
- Share by hand: every platform with text gets an Open link (X, Threads, Bluesky, Telegram, WhatsApp; LinkedIn, Facebook, Reddit, Pinterest when the post has a link), plus Copy and the phone's Share sheet.
- Queue: text and images are copied when queued, so later edits don't change a scheduled post. Retries after 2, 10 and 30 min on 429/5xx/network errors, then Failed with the reason; 4xx fails at once. Posts stuck in "sending" for 10 min go back in the queue (Mastodon's idempotency key prevents a double post there; other networks could post twice in that rare case).
- Cron: a Workers Cron Trigger every 5 min in the same Worker (1 of the 5 the free plan allows). 288 runs/day, about 8,640/month, against 100,000 requests/day. An idle run is 3 small D1 queries with 0 rows written. Each run sends at most 3 posts and refreshes 2 keyed sources, which stays under 50 subrequests and the 10 ms CPU limit (network waits don't count). The project must live on its own Cloudflare account.
- Webhooks: with no webhook text of their own, they send the first written version.

Phase 6:
- Companion bot is owned by the app (one bot, Worker secrets), linked per workspace with a one-time code. Plain-text messages only. Buttons work only from the linked chat. Register with `scripts/telegram-webhook.mjs` after deploy.
- Rules react only to items that arrive after the rule is created or turned back on. Every match becomes a run; the daily cap (rolling 24 h) is checked before any AI call, so capped runs cost nothing.
- Autopilot posts only when every version is under the slop limit and the platform limit; otherwise it asks, with the reason. Quiet hours delay posts to the end of the window (time-zone aware; a DST change can shift it by an hour).
- 3 drafting failures in a row pause a rule with one alert. A failed post alerts with a Retry button.
- **Cloudflare free plan: D1 queries count toward the 50 subrequests per invocation** (docs, checked 2026-12-19). The publisher now sends 2 posts and refreshes 1 keyed source per tick. Automations have their own cron (minutes 2, 7, 12…), drafting 1 item per tick. 576 cron runs/day total. Limits: ~288 automated drafts and ~576 posts per day across all users.
- Code review found 8 issues (lost matches in big batches, double posting after a Studio publish, a regenerate/approve race, time zone fallback, interrupted runs, deleted drafts, platforms past the 3rd, turning off a broken rule). All fixed, with tests.

Phase 7:
- Sign-in channels (LinkedIn, Facebook Page, Instagram, Threads, Reddit, Pinterest, TikTok) use **the user's own developer app** (client id + secret, sealed). No platform review is needed to post to your own accounts; TikTok posts stay private until TikTok audits the app.
- Flow: Add → platform → save app (copy the redirect URL `<APP_URL>/api/oauth/callback/<platform>` into the app) → Sign in → pick page/board/account (Reddit also asks for a subreddit) → channel. Reconnecting the same account renews the channel.
- State is single-use, hashed and bound to the signed-in user; tokens wait in a sealed 15-minute grant until you pick; nothing token-like reaches the browser.
- Tokens are refreshed before posting (Reddit/TikTok/Pinterest; Instagram/Threads in their last 10 days). LinkedIn (60 days) can't be refreshed: the publisher cron warns on Telegram 7 days before any sign-in ends, once, on idle ticks only.
- Instagram, Pinterest and TikTok need an image; Instagram needs JPEG. Uploaded images reach them through signed one-hour links `/m/<id>/<exp>/<sig>` (HMAC from the vault key). TikTok also needs the app domain verified in its console.
- WhatsApp Business: pasted fields (system-user token, phone number id, one recipient, approved template with one {{1}}). Text becomes one line.
- YouTube stays share-only (no API for community posts).
- **Connectors are built from current docs and tested against stubs only.** The first real post on each platform is the real test. LinkedIn commentary escaping and the `Linkedin-Version: 202611` header are the likeliest to need a tweak.
- Public pages: /privacy, /terms, /data-deletion (fill `SITE.contact` in `apps/web/src/lib/site.ts` before launch; Meta requires it). Settings → Delete account (type email) removes the user and their workspaces.

Phase 8 (so far):
- Routes load on demand (react-router `lazy`). First-load JS 158 → 133 KB gzip; screens add 1–9 KB each. The rest of the main chunk is React, react-router and Radix.
- Landing page at `/` for signed-out visitors (static, no API calls). Redesigned with the stir method (Dec 20): live Studio demo that strikes real slop-lint findings (58 → 0), Telegram approval, three step cards, a 14-network table with `/brand/*.svg` logos, questions, dark closing band. Stir steps 1–13 done (Dec 20); design notes in `apps/web/src/routes/.stir/` (gitignored, licensed library parts), design handover in `apps/web/src/routes/DESIGN.md`. check-page still lists method flags (sections written from the parts rather than set in with take.mjs, check-page's own CSP style injection, provisional contact email); no layout alerts left.
- Help at `/help` (public, static): 9 topics; channel setup is rendered from `CHANNEL_KINDS` and `OAUTH_PROVIDERS`, so it can't drift from the forms. Linked from the landing, the sidebar and the More sheet.
- Lighthouse mobile (local): landing 100/96/96/92 → 100/100/100/100 (perf/a11y/best/SEO); privacy 100/100/100/100; sign-in 100/100/100/100 after adding a main landmark. Fixes: `--ink-3` darkened to #5e6863 (AA on all surfaces), robots.txt, no 401 for signed-out visitors (session asks `/api/auth/get-session` first).
- Gitleaks: history clean; files only `apps/api/.dev.vars` (gitignored). npm audit: 0 in production deps; 4 moderate in dev tooling (glob/minimatch), fix needs a breaking upgrade, left.
- **Live: https://quilark.xyz** (old address https://quilark.quilark.workers.dev still works) (Worker `quilark`, D1 `quilark`, env `production` in `wrangler.jsonc`). Deploy: `npm run build -w apps/web` then `npx wrangler deploy --env production` in `apps/api`; migrations: `npx wrangler d1 migrations apply quilark --env production --remote`.
- Secrets set in Cloudflare (VAULT_KEY, BETTER_AUTH_SECRET, INGEST_SECRET, TG_BOT_TOKEN, TG_WEBHOOK_SECRET); GitHub has secret INGEST_SECRET and variable INGEST_URL, so the hourly fetcher runs. Values were generated and piped straight in; they exist nowhere else. Rotating VAULT_KEY needs VAULT_KEYS_OLD (see env.ts).
- Telegram can't be reached from the dev machine's network, so the Worker registers its own webhook (`ensureWebhook`, on the automation cron, only when URL/secret/token change; `scripts/telegram-webhook.mjs` still works elsewhere).
- Custom domain quilark.xyz: when bought, add it to the Worker (Workers → quilark → Domains), then set BETTER_AUTH_URL, APP_URL and TRUSTED_ORIGINS in `env.production` to it, deploy, and update INGEST_URL on GitHub. OAuth redirect URLs change with it.
- break-ui pass (Dec 20) on local seeded accounts, fixed: list rows clamp titles to 2 lines and keep icons/buttons from shrinking, feed errors clamp to 2 lines (full text in the refresh toast), Inbox time never wraps, page heads wrap the action under the title only when it doesn't fit (320px), Studio title on its own line on phones, `dir=auto` on feed text, Source box has an open/closed chevron, small text links have 24px targets.
- All-pages sweep (Playwright, public/demo/worst/empty accounts × 320/375/430/768/1440): no sideways scroll; remaining flags are line-clamp overflow and hidden content (checked in screenshots) and wide one-line title links of 20–21px (pass WCAG 2.5.8 by spacing).
- Lighthouse mobile (local, Dec 20, after redesign): landing 92/100/100/100 (was 100/100/100/100; total blocking time ~250 ms from the 413 kB main bundle loading before the lazy landing), help 100/100/100/100.
- Lighthouse mobile (local, Dec 20, final): landing 92/100/100/100 (TBT ~210 ms), help 100/100/100/100.
- Dec 20, second pass: contact is GitHub Issues (`SITE.contact`, no email published; deletion requests are arranged privately). Every landing section is now its stir library part set in with take.mjs and dressed (header ref-256 #1 with a phone menu, hero ref-207 #2, steps ref-207 #5, networks ref-268 #7, questions ref-256 #4 as an APG accordion, closing ref-268 #10, footer ref-257 #7). check-page: 3 alerts left, all from its own injected style under our CSP (a plain Playwright run logs nothing).
- Main bundle 133 → 103 KB gzip: AppShell, Home and sign-in load on demand; Home is component-lazy so signed-out visitors no longer fetch it (or Radix). Below-fold landing sections use `content-visibility: auto`.
- Lighthouse mobile (local, noisy, median of 5): landing ~93–95 / 100 / 100 / 100, help 97/100/100/100. TBT ~200–250 ms is React starting before first paint; reaching 100 needs a prerendered landing served by the Worker to signed-out visitors (not done).
- ExpoKit not used: it is for Expo / React Native apps, and Quilark is a Vite + React web PWA.
- **Prebuilt landing (Dec 20, third pass).** `npm run build -w apps/web` now also renders `routes/Landing.tsx` to HTML (`scripts/prerender.mjs` → `dist/landing.html`); `src/landing/live.ts` (~2 KB gzip, no React) adds the motion, phone menu and accordion. The Worker answers `/` itself (`apps/api/src/landing.ts`, `run_worker_first` gains `/` and `/index.html`): no session cookie → landing page, cookie → the app. It checks only that the cookie exists (no D1 query); a stale cookie gets the app, which signs out and reloads once (`ToLanding` in `main.tsx`, 10 s guard against loops). Dev: http://localhost:5173/landing.html.
  - Rulings: `_headers` doesn't apply to Worker responses (Cloudflare docs), so `/` sets the same CSP and headers itself; a test keeps them equal to `public/_headers`. The CSP blocks `style=""` attributes in static HTML, so the landing's per-item delays and widths moved to `landing.css` (nth-child); the prerender fails the build if a style attribute comes back. `/index.html` is always the app, because the service worker precaches it as its shell (it was caching the landing page). Service worker: `directoryIndex` off and `/` denylisted, so `/` always reaches the Worker; the installed app starts at `/?app`, which still works offline. The landing page doesn't register the service worker (~100 ms long task); the app does.
  - Free-plan cost: every `/` visit is now one Worker request (before: a free static asset). CPU is a cookie regex plus one asset fetch (~1 ms). Even 10,000 bot hits a day is 10% of the 100,000 requests/day limit; the crons use 576/day.
  - Lighthouse mobile (local, 5 runs): landing 97/96/100/99/100 performance (median 99, was 93–95), 100/100/100 for the rest; TBT 20–230 ms. What's left is the first layout of the page (~400 ms at 4× CPU), spread across all sections; removing any one section or the fonts, filters, 3D or text-wrap changed nothing measurable.
- Prebuilt landing deployed 2026-12-20 12:22 UTC (Worker version 05e7e2a3); live `/` returns landing.html with the CSP headers.
- Telegram checked 2026-12-20: the Worker registered the webhook itself (`app_setting.tg_webhook` is written only after `setWebhook` succeeds), unsigned webhook calls get 403, bot is @quilark_Bot. No chat linked yet: Settings → Telegram → send the code to the bot.
- **Models, free model, words, prompts, Telegram (Dec 20, fourth pass).**
  - Model lists are sorted by what a model makes (OpenRouter `output_modalities`, Together `type`, Gemini methods, else the name) and each step lists only what fits: Write/Unslop text, Images image models. Free marks: OpenRouter pricing 0 or `:free`; Groq, Mistral and Cloudflare (except the 3 paid-only models) as free tiers; Gemini flash/gemma as a guess. An OpenRouter key on the free tier (`GET /key` → `is_free_tier`) starts filtered to free models. Searchable picker (ARIA combobox); a typed name not in the list still works.
  - Test per model: text models get a 64-token request; image models are only looked up in the key's list (a test picture can cost money).
  - **Quilark free** (built-in model, `src/data/platform-ai.ts`): the Worker's own Workers AI binding (`ai` in `env.production` only; local dev and tests have none). Text: Gemma 4 26B (default) or Llama 3.1 8B fast; images: FLUX.1 schnell. Used when a step has no saved models, or picked as key `quilark`. Only those models can be saved for it. Caps: 25 texts and 4 images per workspace per UTC day. Budget (Cloudflare docs, 2026-12-20): Workers Free has 10,000 Neurons/day per account and further calls fail (no bill); ~41 Neurons per draft (Gemma 4 reasons first: 375 output tokens for one line, measured live) → ~240 drafts/day across all users, ~58 per image → ~170 images/day. When the shared allowance runs out, users see "busy, try later or add your own key".
  - Usage: `ai_usage` (migration 0010) counts calls and reported tokens per key per month; AI keys shows it. Automations sum per key and write once per item (cron subrequest budget).
  - Keywords / Hide words are word chips with tap-to-add suggestions: common words from the source's latest 200 headlines (`GET /api/sources/terms`, own or public sources only) plus starter words per catalogue topic; Hide words suggests common filler (sponsored, podcast…).
  - Prompts: "Write your own" / New starts from a blank template.
  - Telegram channels can post with @quilark_Bot instead of the user's own bot: "me" = the linked chat; a channel/group only if the linked Telegram account is its creator/admin and the bot is in it (admin for channels). The channel is tied to that link (`owner`); after an unlink or relink it refuses to post.
  - Not done (needs a decision): platform-owned developer apps for X/LinkedIn/Meta so users just "Sign in" (see open items).
- **Admin panel and shared sign-in apps (Dec 20, fifth pass; not deployed, not committed).**
  - Admin = the account whose email equals the `ADMIN_EMAIL` Worker secret (trimmed, any case). A secret, not a var, so the address isn't in the public repo; with no email verification, register the admin account **before** setting it. Everyone else gets 404 from `/api/admin/*` and `/admin` sends them home. `/api/me` adds `isAdmin`.
  - `/admin`: Today (users, posts 24 h, queue, free-AI Neurons estimate), switches (close sign-ups, pause Quilark free), sign-in apps per network, users (search, delete with email typed).
  - Shared apps (`platform_app`, migration 0011): own app wins, else Quilark's when on. The sign-in stores `app_source` on state → grant → channel (`config.appSource`), so refreshes use the same app. Each post through a shared app takes one slot from a per-workspace and a global daily cap (UTC); a post that fails gives both back. Turning an app off stops new sign-ins and its posts.
  - X sign-in (`xoauth`, OAuth 2.0 + PKCE, verifier derived from the secret state). The key-based X channel is now "X (API keys)". X pay-per-use (third-party sources, Dec 2026): ~$0.015 a post, ~$0.20 with a link, billed to the app owner. Defaults for X: 5 a user, 50 total a day.
  - Review fixes from commit eea5b21: free model gets a 1,500-token floor (Gemma 4 reasoning could empty "Try it" at 400 and long drafts at 900); a failed free-model call no longer uses a daily slot; OpenRouter's declared text output beats the name guess; Telegram channels via the Quilark bot re-check that the user is still an admin before each post.
  - To ship: `npx wrangler d1 migrations apply quilark --env production --remote`, `npx wrangler secret put ADMIN_EMAIL --env production`, build, deploy. Each network's app still needs creating in its console with the redirect URL shown in Admin; Meta, TikTok and LinkedIn review apps before strangers can use them.
- Not done yet: claude-security full scan (needs the Workflow tool: enable "Dynamic workflows" in /config, new session). npm audit: 0 in production deps.
- **Sixth pass (Dec 20): finishing everything left.** Commits 167c0a9 … this one, all on `main`.
  - Email (Resend): a 6-digit confirm code and password reset are built but **off** until the `RESEND_API_KEY` secret and `EMAIL_FROM` var are set. With email on, the admin must also have a verified address. Links only ever point at `BETTER_AUTH_URL`.
  - Health: a third cron (`4 * * * *`, one short run an hour) writes heartbeats, reads Cloudflare usage (GraphQL Analytics, cached 10 min) and sends the admin's linked Telegram a notice at 50/75/90 % of a free limit, when a cron has been silent for over 20 minutes, or at 10+ failed posts an hour (once a day per alert). Admin › Health shows the same. Usage needs the `CF_API_TOKEN` secret (Account Analytics: Read) and `CF_ACCOUNT_ID` (var or secret); without them the panel says so.
  - Meta: `POST /api/meta/data-deletion` and `/api/meta/deauthorize` verify `signed_request` with each shared Meta app's secret, remove that person's channels, and return a status code the person can look up at `/data-deletion?code=`. App-review kit: `docs/app-review/README.md`.
  - Activity page (`/activity`): audit log, sent/failed posts and automation runs, merged, 40 at a time. A free-model daily limit now marks a run "capped" instead of counting toward the auto-pause.
  - Home: six setup steps (Telegram and automations optional), then weekly stats. Inbox: swipe right to save, left to dismiss (touch only; buttons do the same).
  - X images: both X kinds upload through `POST https://api.x.com/2/media/upload` (multipart, `media_category=tweet_image`, up to 4) and attach `media.media_ids`. Sign-in now asks for the `media` scope. Checked against docs.x.com on 2026-12-20, not yet against the live API: the first real post with an image is the test. For the key-based kind, OAuth 1.0a on the v2 upload is per X's docs; if X refuses it, the error says to post without an image.
  - Plans (migration 0012): `workspace.plan` is `free` or `pro`, set in Admin › Users. Pro: 75 free drafts and 12 free images a day (Free: 25 and 4), and 5× the per-workspace cap on shared sign-in apps. No payment yet: a provider can later write the same column. Pro users still share the account-wide 10,000 Neurons a day, so keep Pro accounts few, or pause Quilark free when Health warns.
  - Security pass: Gitleaks history clean; the only `gitleaks dir` hits are the gitignored `apps/api/.dev.vars`. npm audit: 4 moderate, all in `workbox-build` (build time only, via vite-plugin-pwa; the suggested fix is a breaking downgrade), accepted. Manual review of admin, Meta, activity, email, health and shared-app code: one fix (an undecodable Meta signature gave 500, now 400).
  - Bot protection: workers.dev addresses can't use Bot Fight Mode or WAF rules (they need a zone). After the custom domain: turn on Bot Fight Mode and a rate-limit rule on `/api/auth/*`. Until then: the app's own D1 rate limits, sign-up switch, and Health alerts.
  - New settings: secrets `ADMIN_EMAIL`, optional `RESEND_API_KEY`, `CF_API_TOKEN`; vars `EMAIL_FROM`, `CF_ACCOUNT_ID`.

- **Seventh pass (Dec 20): review of the sixth pass, usage on, X decision.**
  - Admin › Health usage is on: an account-owned API token `quilark-health-analytics-read` (Account Analytics: Read only) is the `CF_API_TOKEN` secret, and `CF_ACCOUNT_ID` is set as a secret too (keeps the id out of the public repo). Live query checked.
  - X: no X API for now. Posts for X are copied from Telegram or the app and pasted by hand (Copy / Open X already exist). twitterapi.io may come later; X connectors stay in the code, unused.
  - Review fixes: (1) the free model's shared allowance running out, or the admin pausing it, no longer auto-pauses rules (only the per-workspace cap was handled); (2) a chain with a broken own key plus a capped free model now fails and pauses as it should, instead of looking capped forever (`ProviderError.failures` carries each link's error); (3) two refreshes at once (cron + Check) no longer kill a channel whose platform rotates refresh tokens: the loser uses what the winner saved; (4) Activity names "Admin: changed a plan".
  - Telegram channels (Dec 20): Add channel › Telegram has three choices: Bot inbox (your chat with @quilark_Bot), Channel (a channel/group you run, via @quilark_Bot), Own bot (Pro only: free plans get 403; own-bot channels made before keep posting). Linking Telegram adds a "Telegram inbox" channel on its own (`ensureInboxChannel`); a relink moves it to the new chat, and a second inbox is refused (409). Own bots add no load (one sendMessage a post, no webhook), so Pro-only is a product choice.
  - Facebook page pick: the person-id lookup (for Meta deletion) now times out after 5 s; its test is stubbed (it was flaky, hitting the network).
  - Models page: each step folds to a one-line summary; saved steps start folded; Save folds.
  - **Automation switches (Dec 20).** Each rule has "Unslop the text" (on by default, existing rules too: migration 0013) and "Add an image" (off). Unslop rewrites a draft only when the lint finds something, keeps the rewrite only if it scores no worse, and does at most 3 platforms per item; a failed rewrite keeps the draft and notes it. With images on, the run goes back to `pending` with its draft attached and the **next** tick draws the image (style `editorial-photo`), then asks or posts; a failed image never fails the run. Image posts reach Instagram/Pinterest/TikTok on autopilot.
  - Subrequest budget (free plan, 50 per run, D1 counts): measured in tests with own keys, one platform: 22 (draft + Unslop) and 21 (image tick); a test fails above 45. Free-model calls cache the pause switch and plan per chain, so each costs 1 D1 + the AI call; 5 platforms on the free model with 3 rewrites is ~40 by estimate (not measured: tests have no AI binding).
  - Cost: Unslop adds up to one AI call per platform, so free-model users get about half as many automatic posts a day; an image is ~58 Neurons.
  - Home: "Create an automation" is now a required step; Telegram comes before channels (linking adds the inbox).
  - **Cross-check (Dec 20, review of the Telegram/models/automation passes), all fixed with tests:** the image tick could post a draft already published from Studio, ran after the rule was turned off, and overwrote an image the user attached; Unslop could swap a draft that fit for one over the network's limit; a rewrite could take the last free call a later draft needed and lose the whole item (now all drafts first, then up to 3 rewrites, worst first); automatic images filled the 40-file Studio library within days; an interrupted image tick went silent (now falls back to asking, and the stuck-run sweep sends the Telegram message).
  - Automatic images use only the user's own image keys (never Quilark free); the rule's AI image needs an own image model. They are `media.auto = 1` (migration 0014): their own allowance of 15 per workspace, outside the 40-file library, and pruned hourly after 3 days unless a queued post or a waiting draft uses them.
  - Help guides at `/help/guides/:slug` (`routes/Guide.tsx`): Get an AI key (built from `PROVIDERS`: key page, free note, pricing link), Pick a Write model, Unslop, Pick an image model, How automations work. Advice is by model tier, not by price; pricing links checked 2026-12-20. Linked from Help, and inside the (?) tips on Models and Automations.
  - To ship: `npx wrangler d1 migrations apply quilark --env production --remote` (0014), then build and deploy.

- **Publish, word suggestions, My flow (Dec 21).** Publishing by hand: a channel with no text of its own now sends the first written version that fits (`publishText` in core, used by the sheet and `queueDraft`); before, only webhooks did, so Telegram showed "No text" when only X was written. Automations still use only channels that have their own text. If nothing is written, the sheet says so and offers "Write it now"; its errors show inside the sheet.
  - Match / skip words are chips with suggestions from fixed lists (`packages/core/src/sources/suggest.ts`, no AI calls), the rule's name and the user's headlines. Lists hold 20 words, as the server does.
  - `/flow` ("My flow": More menu, sidebar, Home) shows each rule's steps in order. Help tips inside sheets now open on top of them. Nothing to migrate.

- **Staying connected, app inside Telegram, website pictures (Dec 21).**
  - Why links dropped: bot messages carried a tappable `/stop` that unlinked at once, and blocking the bot deleted the link. Now only Settings › Unlink (with a confirm, logged in Activity) unlinks. A blocked bot sets `tg_link.blocked_at`; sending pauses and resumes when the user taps Start.
  - Why people looked signed out: a failed `/api/me` counted as signed out (now a "Can't connect" screen), and API calls renewed the session without renewing the cookie (now only `/api/auth/get-session` renews). A busy network during a token refresh retries instead of saying "connect it again".
  - Mini App: menu buttons, Edit and the chat's Open button load `/open?to=/path` in Telegram. `/api/auth/sign-in/telegram` checks Telegram's signature (10 min) and signs in only when the chat is linked to exactly one account. Whoever holds that Telegram account can open the Quilark account. Telegram Web can't show it: our pages refuse to load in frames, on purpose.
  - Pictures from a page: Studio › Image › Website (`/api/images/site`), and per rule Image = None / From story / AI (`rule.image_from`). Credited as "Image: site". Google News links only forward, so those stories use the feed's picture, if any.
  - Studio: delete is on the drafts list. Help topics are tiles on phones and tablets.
  - Migration 0015. The bot's menu updates itself on the next automation tick after a deploy.

- **Live My flow, buttons in Telegram (Dec 21).** No migration.
  - Why Inbox stories got no draft: the Inbox shows every story, a rule takes only new stories with its match words. The live rule wanted "crypto" and none of the 6 stories since it was made had that word.
  - `/flow` shows each step's stories, runs and posts of the last 24 hours (`GET /api/automations/:id/flow`, `data/flow.ts`), with why a story was passed over. It asks again every 30 s while on screen (at most ~120 requests an hour per open page). "Write it" puts any story through the rule (`POST /api/automations/:id/stories/:item`); the daily limit still applies.
  - Telegram: waiting drafts have Copy and Unslop too; posts in the user's own chat have Copy, Regenerate, Unslop and Edit (`data/inbox-post.ts`). The message changes in place and keeps its picture. Text over 256 characters is sent back as a tap-to-copy block (Telegram's limit for copy buttons). Never on public channels.
  - A run now keeps why it has no image. Some sites (CryptoPotato) block automated visitors, so "From story" finds nothing there.
  - GitHub runs the hourly fetch late: every 3.5 to 7 hours in practice (Dec 19-21).

- **My flow as a chart, Autopilot never asks, bigger pictures (Dec 21).** No migration.
  - `/flow` is a chart (`components/FlowChart.tsx`): sources with their counts, the rule's steps, side exits (passed over, not written, text only, not posted), a Queue step, and channels with how many posts each got. Tap a box for its stories. Lines are measured from the boxes; a dash runs when a number changes and keeps going while something is on its way.
  - Autopilot no longer turns a held draft into an approval. Over the slop limit or too long: rewritten on the next ticks, twice at most (up to 2 extra writes per story), then dropped as "Not posted". Interrupted runs try again the same way. A draft no channel can take fails, with one Telegram message. "Queued" notices are not sent when the post itself goes to the user's own chat within minutes.
  - Missing picture: CryptoPotato's PNG was 1,548,146 bytes, over the 1.5 MB cap. The cap for automatic pictures is now 1.9 MB (a D1 row holds 2 MB); a bigger or refused one is kept as a link (`media.kind = 'stock'`, provider `web`) that Telegram loads itself. If Telegram can't, the text goes out alone. Blockworks sends no picture in its feed and blocks its pages, so its stories stay text only.
  - Studio › Publish picks the channel by itself when there is only one.

- **Side panel, post previews, headline cards, fresher news (Dec 21).** No migration.
  - `/flow`: a box, or "Step list", opens a side panel with every step as a list (`FlowList.tsx`). Queued and posted rows show the finished post with its picture ("See post").
  - Headline cards: Image = From story, but no picture could be taken: `makeHeadlineCard` photographs `cardHtml` with Cloudflare Browser Run (`BROWSER`, production only; free for 10 minutes a day; capped at 60 cards a day for the whole app). If that fails the post goes out as text.
  - Pictures inside an article are used when the page names none as its own and the feed has none.
  - Feeds: a fourth cron (`FEED_CRON`, every 5 min, 288 runs a day) reads one shared source not read for 55 minutes, up to 300 KB. That covers about 12 sources an hour; more sources lean on GitHub, which is now asked three times an hour. Failures there aren't recorded. Free CPU is 10 ms a run, so watch the Worker's "exceeded CPU" count.
  - Telegram: posts in the user's own chat also have "Read story".

- **Accounts that start in Telegram (Dec 21).** No migration.
  - Tapping Start, or opening the app from the bot, makes an account, workspace and Telegram inbox (`data/telegram-account.ts`). No email or password. "Close sign-ups" in Admin stops this too.
  - Identity is an `account` row (`providerId = 'telegram'`), apart from `tg_link`: with no email, Unlink stops messages, not sign-in (it is the only way in); with an email it removes both and signs out other devices. `user.email` holds `tg<id>@telegram.invalid`, which `/api/me` returns as null and no one can sign up with.
  - Settings › Add email sets an email and password once, so the same account opens on the website. An email that already has an account is refused.
  - Linking a website account to a Telegram that already has its own: an untouched one is removed, one with work, an email or Pro is kept and linking is refused. No merging.
  - `/open` asks which account to use when the session belongs to another Telegram account on the same phone.

- **Posts per day, reconnecting (Dec 21).** No migration.
  - A rule's daily number is typed by the user, 1 to 50 (`MAX_DAILY_CAP`), with no preset in the form. The automation cron writes one draft every 5 minutes for all users (288 a day), so many high numbers share that.
  - Session checks give up after 10 s, and the "Can't connect" screen tries again every 15 s.
  - Cloudflare Web Analytics is off through a zone configuration rule (`disable_rum`); the zone's own setting said off but the script was still added.

- **Telegram sign-in hardening (Dec 21).** No migration. From a security review of the change above.
  - The web app takes `tgWebAppData` only inside a Telegram app (its bridge object is in the page) and only when there is exactly one. Sessions are never swapped, and Telegram never linked, without a tap that names the account. `/api/telegram/link/app` accepts data for 10 minutes (was 24 hours).
  - `/start CODE` changes nothing: the bot shows the masked email and waits for Connect (`link:CODE`) or No (`nolink:CODE`). Codes from an account with no email work only for its own Telegram person.
  - Email is proven with a typed 6-digit code (`data/email-code.ts`: 10 min, one use, 10 tries and 5 sends an hour), never a link, so nobody can confirm a stranger's account by tapping. With email on, Add email stores nothing until the code is right. With it off, addresses stay unconfirmed and `ADMIN_EMAIL` is refused.
  - A password reset removes Telegram sign-in and link and all sessions, and marks the address confirmed.
- Dec 22: Telegram chat posts and drafts show and copy only the words (`chatText`: no links, no image credits); Read story carries the link. Bot menu is now Latest post (resends the newest chat post) and Post now (writes the newest matched story at once, inside the daily limit); the app opens from the Open button beside the message box.
- Dec 22, Copy a style (`packages/core/src/studio/voice.ts`, `routes/voices.ts`, migration 0016, web `routes/Voices.tsx` under Prompts › Style): paste 3–20 posts (split on empty lines, links dropped), the Write chain returns a style card (one AI call, rate-limited 10/hour), the user edits and saves it (10 per workspace). Pick it per automation (`rule.voice_id`, ON DELETE SET NULL) or in Studio (kept per device). Drafts get the card plus up to 3 examples (~1,500 chars) and are told to copy the style, never words, names or handles; Unslop gets the card; the slop score ignores emoji when the card uses them. Telegram Regenerate/Unslop use the rule's style. Not done: no import from X (paid API, scraping breaks X's rules).
- Dec 22, bot went quiet: Gemma 4's thinking used the whole token budget and returned nothing, three times, which paused a rule. Now Gemma runs with `chat_template_kwargs.enable_thinking: false` (measured live: 66 output tokens instead of 582, ~5 Neurons instead of 19), an empty answer tries Llama 3.1 8B once, and a still-empty answer is refunded and counts as busy (never pauses a rule). Separately, "Daily limit of 3 reached" runs are the rule's own posts-per-day setting, not a fault.
- Dec 22, daily limit: stories past a rule's posts per day used to be dropped (one rule matched 34 and posted 3). Now they wait ("Waiting." reason, status still `capped`); a tick with nothing pending writes the newest waiting story from the last 12 h when the rule's 24 h count has room (1 extra D1 query on idle ticks). Older ones show "Too old to post now" (computed on read, no write). The first hold in 24 h sends one Telegram note with a "Raise the limit" button (`rule.cap_noted_at`, migration 0017).
- Dec 22, scale pass (capacity worked out with Cloudflare docs of that day + live usage):
  - **Subrequests:** the free plan allows 50 *outside* subrequests per invocation and 1,000 to Cloudflare services (D1 included). Checked live: a throwaway Worker ran 200 D1 queries in one request. The older note above ("D1 queries count toward the 50") is out of date.
  - Scans read only new items: index `item(source_id, fetched_at)` (migration 0018). Before, each scan read every stored item of the workspace's sources (30 days).
  - Matches past the daily limit are held in the scan itself (newest get the room), so they no longer use a tick. 15 rules scanned per tick (was 3).
  - Automation tick: `TICK.heavy` drafts/image steps (≤ ~14 outside calls each) and 10 steps in all; a run is never taken twice in one tick. **heavy is 1 in production**: after the regex fixes a draft or image step still measured ~39–41 ms CPU live, and 3 per tick measured ~2.3× one locally (~90–120 ms). Over the CPU limit Cloudflare cuts the invocation (runs fail, the account isn't paused); it has tolerated ~40 ms so far. Raise to 3 on Workers Paid, or after profiling the draft path (`wrangler dev` + inspector). Tests run with `TICK` at 1/1 (test/setup.ts). Publisher: stays at 2 posts per tick (576/day): one send also measured 42 ms CPU live. 4 fits the outside-call budget (worst case ~11 each) on Workers Paid.
  - **CPU:** a drafting tick measured 77 ms CPU (free limit 10 ms; tolerated so far). Cause: the slop lint compiled ~100 Unicode regexes per call (98 ms cold, measured in Node), and keyword matching compiled one per item × word. Now one cached phrase regex (3 ms cold) and cached word regexes. Re-measure with `wrangler tail --format json` (cpuTime) after changes to drafting.
  - CPU pass 2 (profiled in workerd: `vitest --inspect --no-file-parallelism` + a CDP Profiler script, CPU summed between idle gaps). Half of a warm draft's CPU was the D1 client's own JS (~0.5–1 ms per query). Draft tick 33 → 20 D1 calls: `loadChains` reads Write + Unslop chains in one query and decrypts each key once; draftRun's four checks and queueDraft's three reads are one `batch` each; decide writes the run and draft status together. `localMinutes` keeps one Intl.DateTimeFormat per zone. Local CPU: first draft 92 → ~27 ms, warm draft 18 → 12 ms, 3 drafts in a tick 72 → ~26 ms.
  - Prod CPU after pass 2 (wrangler tail, 14:25–14:42 UTC): one send 19–27 ms (was 42), image step 12–35, draft-to-queued step 51–54, idle ticks 0–7; all outcomes ok. Heavy steps still exceed the free 10 ms, so TICK.heavy stays 1.
  - Every-minute crons (Dec 22): publisher `* * * * *`, automations `0-59 * * * *` (two strings because `controller.cron` is the exact config string). ~2,880 cron runs/day + feed 288 + health 24, about 3% of the free 100k requests; heartbeats write ~2,880 rows/day of the free 100k. Throughput: 1 heavy automation step and 2 sends a minute, about 5× the 5-minute schedule (~70 active users with pictures, approximate).
  - Priority (Dec 22): `workspace.priority` (migration 0019), set per user in Admin › Users. Priority workspaces are scanned, drafted, picked from Waiting and sent first; everyone else keeps first-come order.
  - Priority share (Dec 22): Admin › Users › Priority share (default 80%, app_setting `priority_share`). In that share of minutes priority users go first; in the rest everyone else goes first; a group with nothing waiting gives its slot away. Minute × 37 mod 100 < share, so any 100 minutes hold exactly the share, spread out. Applies to writing (claimPending/claimWaiting) and sending; scans stay priority-first.
  - Capacity estimate (typical user: 1 rule, 10 posts/day, pictures on, free AI): ~7 users before; ~14 now (~28 with pictures off), since held stories no longer use ticks; ~80 with `TICK.heavy` 3 (then the free AI's 10,000 Neurons/day is the limit; own-key users don't use it).

- **X accounts as a source (Dec 23).** No migration.
  - twitterapi.io closed for good on 2026-12-19 (its site says so; calls return 410), so X posts are read with the **official X API** using the user's own app Bearer token. Built as providers (`packages/core/src/sources/x.ts`, `X_PROVIDERS`, stored in `source.api`): another reader plugs in with one entry plus its request/parse branch, and the sheet shows a "Read with" picker once there are two.
  - Sources › X accounts: up to 10 handles at a time (`@name`, `name` or x.com links), `POST /api/sources/x`. Each handle is looked up once to get its id (the timeline needs it; survives renames). One token per workspace: adding with a new token, or replacing it in Edit on any X source, updates all of them.
  - Each X account is a private keyed source (`catalog_id = 'x-account'`, title `@name`), checked hourly by the publisher cron like the other keyed APIs (`refreshKeyedSources`, 1 a tick). The newest post id is kept in `etag` and sent as `since_id`, so only new posts come back; replies and reposts are left out; at most 20 per check. Post time comes from the id (no date field needed). Pictures use `expansions=attachments.media_keys&media.fields=…`; those names are from docs.x.com and weren't tried live, so a 400 retries once without them.
  - Cost (docs.x.com pricing, Dec 2026, billed to the user's X app): ~$0.005 per post read, ~$0.01 per account lookup, same post not billed twice in a UTC day, no free read tier. 5 accounts × 10 posts a day ≈ $7.50/month; checks with nothing new cost nothing; worst case 20 posts × 24 checks = $2.40/day per very busy account. Free-plan load: no new cron, at most one outside call per check (two on the 400 retry).
  - Not tried against the live X API yet: the first real add and check is the test. Unknown-account answers are read as "no `data`" or 404 (docs don't say which X sends).
  - Rewriting other people's posts: rules rewrite in the user's words; the sheet's (?) says to add your own take, not copy.
  - Review fixes (Dec 23): paused sources are no longer checked by the hourly cron (X bills per read); duplicates are found by account id, so a renamed account can't be added twice; a 400 now also retries without since_id; a 200 that only carries `errors` (protected or suspended account) marks the source failed; X calls never follow redirects, and `safeFetch` drops authorization, API-key and cookie headers on any cross-origin redirect. Idle publisher ticks check 3 keyed sources (busy ticks 1): about 60 to 180 keyed checks an hour shared by all users, so past ~150 keyed sources app-wide, checks run less often than hourly.

## Open items for later phases
- Shared sign-in apps: code done (see fifth pass). Left: create Meta, TikTok and LinkedIn apps in their consoles, get them reviewed, paste them in Admin. X: skipped for now (manual posting).
- Admin: link Telegram in Settings so health alerts arrive.
- Custom domain is on (Dec 21): Worker custom domain `quilark.xyz` in `wrangler.jsonc`; www and http forward to it (zone settings). Next: Bot Fight Mode and an auth rate-limit rule. New network apps use `https://quilark.xyz/api/oauth/callback/<network>`. The registration is at Name.com (bought through Vercel); it can move to Cloudflare Registrar from about 19 Feb 2027.
- Turn email on: Resend key + `EMAIL_FROM` on the custom domain.
- Payments for Pro (Stripe or Lemon Squeezy) writing `workspace.plan`.
- TikTok privacy picker if TikTok's audit asks for it; free FLUX images are always square.
- Stock search isn't in the browser E2E (it would hit live APIs); unit and API tests cover it with stubs.
- Name decided 2026-12-19: **Quilark** (relaylark.com/quilark.com checked unregistered at the .com registry that day; trademark not checked). Brand strings renamed; internal package scope stays `@autopilot/*`; the auto-posting rule mode keeps the name "Autopilot". Webhook headers are now `x-quilark-signature` / `x-quilark-timestamp`.
- Repo: `ItsRayz121/SocialMediaWAutomation` (public, empty until the first push). Cloudflare: a dedicated account with nothing else on it (checked 2026-12-19); it has no workers.dev subdomain yet.
- Before launch: `SITE.contact`, then stir steps 8–13 on the landing page.
- Not deployed. Needs a new Cloudflare account, a real D1 id in `wrangler.jsonc`, `wrangler secret put VAULT_KEY / BETTER_AUTH_SECRET / INGEST_SECRET` (and optional stock keys, `APP_URL` if the public address differs from `BETTER_AUTH_URL`, `TG_BOT_TOKEN`, `TG_WEBHOOK_SECRET`; var `TG_BOT_USERNAME`), and on GitHub: variable `INGEST_URL` + secret `INGEST_SECRET`.
- Git author is set locally to the ItsRayz121 noreply address; confirm the GitHub account before the first push.
