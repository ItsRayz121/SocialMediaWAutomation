# Content Autopilot — Design

Status: draft for approval · 2026-12-19 · working name, rename later
Supersedes the crypto-only scope in `docs/PLAN.md` (kept for history; its security and free-tier sections still apply where not overridden here).

---

## 1. Intent

A free, all-in-one tool that takes anyone from **"where do I get content?"** to **"it's posted everywhere, and it doesn't read like AI"**, on any topic.

Chain: **find sources → pull items → AI draft → unslop → image → preview per platform → schedule or post → know if it failed.**

Why it should exist (research, 2026-12-19, mostly vendor sources so treat as directional):
- Schedulers charge per channel or per user (Buffer ~$5–6/channel, Hootsuite ~$99/user). We are free, no channel limits.
- Integrations break and posts fail quietly. We make failure loud and recoverable.
- Every platform wants a different format. We auto-format and preview each one.
- Most social managers work alone (Metricool 2026: 59%). One person must be able to run it from a phone.
- AI posts read as generic. Unslop is built into the pipeline, not an afterthought.
- Nobody bundles a source catalogue. Existing tools assume you already have content.

Who: creators, small businesses, community managers, niche news accounts. Free for everyone at launch.

## 2. Goals, non-goals, anti-goals

**Goals**
- Searchable catalogue of ready sources (RSS, sites, APIs) across topics; one click to connect. Users can add their own.
- Every source, AI provider and image provider labelled **Free / Free with key / Paid**. User chooses.
- Bring your own AI key, any provider. Separate model per step.
- Built-in professional prompt library for text and images, with unslop rules baked in and editable.
- Post to as many platforms as possible: native connectors for free/open platforms, a **Postiz bridge** for everything Postiz supports, and a manual **share fallback** for every platform.
- Schedule, queue, calendar, retries, failure alerts.
- Runs at **$0** on free tiers for us. Users pay only for what they choose (their own AI keys, X API).

**Non-goals (for now)**
- Billing, paid plans, teams with roles beyond owner + members.
- Analytics beyond "posted / failed / link".
- Video editing. (Uploading a user-provided video to YouTube/TikTok is in scope later.)
- Hosting Postiz for users.

**Anti-goals (would be a failure even if it works)**
- Any leak of a user's API key or social token: to the browser, logs, repo, error reports, or another user.
- Our free accounts getting paused because of bot traffic or background jobs.
- Output that reads as AI slop or copies articles verbatim.
- A generic purple-gradient "AI SaaS" look.

## 3. Constraints

- $0 infrastructure. Free tiers only; must stay under limits with bots and crawlers hitting public pages.
- Free-tier hosting rules in `~/.claude/CLAUDE.md` apply: scheduled work outside the web host where possible, no fan-out per request, cache public pages, own isolated account.
- Platform API gates we can't remove (verify each before building its connector; these change):
  - **X:** pay-per-use API. User brings their own X developer app/credits, or uses the share fallback.
  - **Meta (Instagram, Facebook Pages, Threads):** app review, business accounts.
  - **LinkedIn:** app approval; tokens expire (~60 days).
  - **Reddit:** new API apps need approval.
  - **YouTube:** uploads from unverified apps stay private until audit; ~6 uploads/day default quota per project.
  - **TikTok:** unaudited apps post private only.
  - **WhatsApp:** no API to post to Status or Channels. Business Cloud API messages only to opted-in users, plus share links.
- Copyright: summarise in own words, always credit and link the source, never copy article text or images unless licence allows.

## 4. Approaches considered

| | Approach | Trade-off |
|---|---|---|
| A | Fork Postiz (AGPL), add our pipeline | 30+ platforms day one, but Postiz needs 6–9 containers (Postgres, Redis, Temporal, Elasticsearch), tested at 2 GB / 2 vCPU. No reliable free host. Large codebase to own. |
| **B** | **Own lightweight app on free serverless, Postiz as optional bridge** | **Picked.** We own the unique part (sources, prompts, unslop, images). Native connectors for free platforms. Users with Postiz (self-hosted or cloud) paste an API key and get its platforms. Postiz public API limit ~90 creates/hour. |
| C | Own app, no Postiz | Same as B with fewer platforms early. |

The user picked B: "we will become more unique in it."

## 5. Product

### 5.1 Information architecture
1. **Home / Inbox** — new items from connected sources, filtered by the user's keywords; "Draft this" on each.
2. **Studio** — compose: source panel, AI draft, unslop, image, per-platform previews, schedule.
3. **Queue** — calendar + list, drag to reschedule, status (scheduled / posting / posted / failed).
4. **Sources** — catalogue search + "My sources", health, add-your-own wizard.
5. **Prompts** — library (text + image), fork and edit, unslop rules.
6. **Channels** — connected accounts, automation level per channel, Postiz bridge.
7. **AI & Keys** — providers, keys, model per step, fallbacks, test.
8. **Automations** — rules: "when a source has an item matching X → draft → (ask me on Telegram | auto-post to Y)".
9. **Activity** — history, failures with reason and retry, audit log.
10. **Settings** — profile, brand kit (colours, logo, fonts for cards), workspace members, delete account.

### 5.2 Source catalogue
- Curated catalogue shipped as versioned JSON in the repo (`catalog/sources/*.json`): name, URL, type (`rss` | `api` | `page`), topic tags, language, region, cost (`free` | `free_key` | `paid`), auth fields schema, licence note.
- Seed it with broad coverage: general news, tech, AI, business/finance, crypto, science, health, sports, gaming, design, marketing, entertainment, local/regional news by country, plus generic adapters:
  - Any RSS/Atom URL
  - Google News search RSS for a keyword (check terms), Reddit subreddit RSS, YouTube channel RSS, Hacker News API, GDELT
  - Keyed news APIs (examples to verify: NewsAPI, GNews, NewsData.io, Mediastack, The Guardian Open Platform, NYT) — user's own key
- Search by name/topic/language; "Connect" adds it to the workspace with optional keyword filters.
- **Add your own wizard:** paste URL → RSS autodiscovery → common feed paths → sitemap → readable page list. Shows result type, previews last 5 items, then saves. Blocked/paywalled sources are explained, not added.
- Catalogue sources are fetched **once for everyone**; user-only sources are fetched per source, not per user.

### 5.3 AI layer
- Providers: OpenAI, Anthropic, Google Gemini, Groq, Mistral, xAI, DeepSeek, OpenRouter, Together, Fireworks, Cloudflare Workers AI, Ollama/LM Studio (local, browser-direct only), and any OpenAI-compatible base URL.
- Key manager: add, label, test, rotate, delete. Shown masked after save; never returned to the browser.
- Model list loaded live from the provider where possible. Model per step: **Draft**, **Unslop**, **Image**.
- Fallback chain per step. "Free preset" wizard that sets up free tiers (limits vary; shown approximate with links to check).

### 5.4 Prompt library and unslop
- Text prompts per goal × platform: news summary, hot take, thread, LinkedIn post, Telegram digest, Reddit-style discussion post, YouTube description, product announcement, etc. Variables: `{source_title}`, `{source_summary}`, `{source_url}`, `{tone}`, `{audience}`, `{platform_limits}`.
- Image prompts: editorial photo, flat illustration, infographic card, quote card, etc., with negative prompts that avoid AI-look tells.
- **Unslop has two parts:**
  1. **Lint (deterministic, free, instant):** banned phrases list ("delve", "in today's fast-paced world", "game-changer", …), em-dash overuse, emoji spam, hashtag stuffing, rule-of-three patterns, opener/closer clichés, length vs platform limit. Shows a **slop score** and highlights.
  2. **Rewrite (LLM, optional):** a rewrite prompt fed the lint findings and the user's house style.
- Users can fork any prompt and edit the banned list. Library ships in repo (`catalog/prompts/`), user edits stored per workspace.
- The humanizer/unslop skill guidance is the source for the rules; written into the catalogue, not called at runtime.

### 5.5 Images
- **Free stock search:** Openverse, Wikimedia Commons, Pexels, Pixabay, Unsplash (each with licence + attribution shown, attribution auto-added where required; API keys for stock are app-level, rate-limited per user).
- **Template cards:** rendered in the browser (no server CPU) from brand kit; exported at each platform size.
- **AI images:** BYOK providers (OpenAI, Gemini/Imagen, FLUX via fal/Replicate/Together/BFL, Ideogram, Stability, user's own Cloudflare Workers AI token). We do **not** share our own AI quota.
- Upload your own image.
- Size presets: X 1600×900 · LinkedIn 1200×627 · Facebook 1200×630 · Instagram 1080×1350 / 1080×1080 · Threads 1080×1350 · Stories 1080×1920 · Telegram 1280×720 · Bluesky 1200×675 · Pinterest 1000×1500 · YouTube thumb 1280×720.

### 5.6 Channels
Every channel implements one connector interface: `connect`, `refresh`, `validate(post)`, `publish(post)`, `delete?`, `limits`.

| Tier | Platforms | How |
|---|---|---|
| Native, free, no review | Telegram (bot → channel/group), Discord (webhook), Bluesky, Mastodon, Slack (webhook), generic webhook | Phase 5 |
| Native, user's own credits | X (OAuth 2 PKCE; user's own X app keys) | Phase 5 |
| Bridge | **Postiz** (self-hosted URL or cloud) → all its connected channels | Phase 5 |
| Native, gated | LinkedIn, Facebook Pages, Instagram, Threads, Reddit, YouTube, TikTok, Pinterest | Phase 7 |
| Messages only | WhatsApp (share link; Business Cloud API to opted-in lists if user has it) | Phase 7 |
| Fallback for all | **Share:** opens the platform's compose/share URL with text filled in + downloads the image, then the user marks it posted | Phase 5 |

**Bring your own app:** for gated platforms, users may paste their own developer app credentials, so they aren't blocked on our app review. Our own app reviews are applied for in parallel.

### 5.7 Scheduling and publishing
- Queue with per-channel time slots, timezone-aware, best-time defaults (simple, editable).
- Publisher runs every 5 min; posts due items; retries with backoff (3 tries); then marks failed and alerts (in-app + Telegram + email optional later).
- Token-expiry watcher warns 7 days before LinkedIn/Meta tokens expire.
- Automation levels per channel: **Manual** (share fallback) · **Approve** (Telegram/in-app approve, then posts) · **Scheduled** · **Autopilot** (rules post automatically; daily caps, quiet hours, slop-score threshold must pass).

### 5.8 Telegram companion bot
New matching items and drafts arrive with buttons: Approve · Edit · Regenerate · Schedule · Skip. Failure alerts. Link account via one-time code.

## 6. Design direction

**User rules (2026-12-19, top priority):**
- **Mobile first.** Most use will be on phones. Design and test at 375 px first, then scale up.
- **Installable (PWA).** Web app manifest, icons, service worker (app shell cached, API never cached), install prompt button, standalone display, safe-area padding, works offline for viewing drafts.
- **Short text only.** Labels and one-line hints. Any explanation goes behind a **help icon (?)** that opens a small popover (tap on mobile, hover/focus on desktop, accessible via keyboard and screen reader). No paragraphs of explanation on screens.

- Skills: ui-ux-pro-max + frontend-design for the system, saas-ux-patterns for app patterns, ux-designer for forms/accessibility (WCAG 2.2 AA), unslop + ui-seven-rules as final pass, stir for the public landing page only, humanizer for UI copy, transitions-dev / Emil's skills for motion.
- Calm editorial tool, not an "AI SaaS" look: warm paper light mode, graphite dark mode, one accent colour, Lucide icons, no gradients/glows/emoji, no nested cards, functional motion only, `prefers-reduced-motion` honoured.
- Desktop: sidebar + three-pane Studio (source | editor | previews). Tablet: two panes. Mobile: bottom tabs (Inbox · Studio · Queue · Channels · More), swipe triage.
- Patterns: skeletons, optimistic actions with undo, autosave, empty states with first action, command palette (⌘K), onboarding checklist (connect a source → add AI key or free preset → connect a channel → publish first post), confirm destructive actions.
- Verified at 375 / 768 / 1440 px with Playwright on every UI phase.

## 7. Architecture ($0)

| Part | Choice | Why |
|---|---|---|
| Web app | React + Vite + TypeScript SPA on **Cloudflare Pages** | static, free, commercial use allowed, nothing for bots to burn |
| API | **Hono on Cloudflare Workers** | free tier, I/O-bound calls don't count as CPU |
| Database | **Cloudflare D1** (SQLite) | no compute-hours to burn, no pausing; removes the Neon "cron keeps compute awake" problem from the old plan |
| Media | Cloudflare R2 (free 10 GB; may require a card on file — check) **or** Cloudinary free if not | builder decides after checking |
| Auth | Better Auth on Workers + D1 (email/password + magic link + Google/GitHub OAuth) | free, self-contained |
| Source fetching | **GitHub Actions** scheduled hourly + "refresh now" (workflow_dispatch). Fetches **public sources only**, posts batches to a signed Worker `/ingest` endpoint | heavy parsing outside Workers' CPU limit; public repo = free minutes |
| Publisher | Cloudflare Cron Trigger every 5 min; reads due posts from D1, exits fast if none | light |
| Telegram | webhook → Worker | instant, free |
| Cards | rendered in browser | zero server CPU |
| Repo | monorepo (pnpm workspaces): `apps/web`, `apps/api`, `packages/core` (connectors, AI layer, unslop lint, types), `catalog/`, `.github/workflows/` | |

Old plan's Neon choice is replaced by D1 because the 5-minute publisher would keep Neon compute awake (~over its free CU-hours).

### 7.1 Free-tier budget (approximate — re-check provider pages before deploy)
- **Workers free:** ~100k requests/day, 10 ms CPU/request. Publisher 288 runs/day + Telegram + app use by first ~100 active users ≈ low thousands/day (<10%).
- **D1 free:** ~5M rows read/day, ~100k rows written/day, 5 GB. Hourly ingest of ~300 catalogue sources × ~10 new items ≈ ~70k writes/day worst case → **too close**; so ingest dedupes by hash before writing and only stores items newer than last fetch (expected ~5–15k writes/day). Items pruned after 30 days.
- **GitHub Actions:** free for public repos. If kept private: 2,000 min/month → hourly 2-min run ≈ 1,440 min (72%), too close; use every 2 h or make the repo public.
- **Pages:** static, unlimited requests.
- **Cron Triggers:** free plan allows a small number per account (~5); we use 2.
- Isolation: a **new Cloudflare account** and new GitHub repo just for this project.

## 8. Security (no leakage)

1. **Secrets live in one place.** User AI keys and social tokens are encrypted with AES-256-GCM (per-record random IV, key-version field for rotation). The master key exists only as a Worker secret. GitHub Actions never sees user secrets; it only fetches public sources.
2. **Never to the browser.** API responses return masked previews only. Server-side code calls providers. (Exception: local Ollama/LM Studio, which the browser calls directly and we never store.)
3. **Never in logs.** A redaction layer wraps logging and error responses; no request bodies logged on secret routes.
4. **Tenant isolation.** Every query is scoped by `workspace_id` through one data-access layer; tests prove cross-workspace access fails.
5. **SSRF protection** for user-added source URLs and webhooks: https only (http allowed for RSS with warning), block private/loopback/link-local/metadata IP ranges, size + time limits, no redirects to blocked ranges.
6. **Auth hardening:** OAuth state + PKCE, CSRF tokens for cookie auth, secure/HttpOnly/SameSite cookies, rate limits on login and key-test endpoints, Telegram webhook secret token, signed `/ingest` (HMAC + timestamp).
7. **Browser hardening:** strict CSP, no third-party scripts, `X-Frame-Options: DENY`, sanitise any HTML from feeds before display.
8. **Repo hygiene:** `.gitignore` for `.env*`/`.dev.vars`, Gitleaks pre-commit hook + CI job, `npm audit` in CI, `/security-review` before every push, claude-security full scan before launch.
9. **Deletion:** delete key/channel/account = hard delete + audit entry. Account deletion removes all workspace data.

## 9. Phases

Each phase ends with: tests passing, Playwright check at 3 widths for UI work, `/code-review`, Gitleaks clean.

**Phase 0 — Foundation**
- 0.1 Git repo, pnpm monorepo, TypeScript, lint/format, Vitest, Playwright
- 0.2 Security baseline: gitignore, Gitleaks hook + CI, secret-handling helpers (encrypt/decrypt, redaction), CSP headers
- 0.3 D1 schema + migrations, data-access layer with workspace scoping
- 0.4 Auth (Better Auth), workspaces, onboarding checklist shell
- 0.5 Design system: tokens, type, colours light/dark, core components, app shell (sidebar/bottom tabs)

**Phase 1 — AI & Keys**
- 1.1 Key vault (CRUD, mask, test)
- 1.2 Provider layer (OpenAI-compatible, Anthropic, Gemini adapters) + live model lists
- 1.3 Model per step + fallback chain + free preset wizard

**Phase 2 — Sources**
- 2.1 Catalogue format + seed (~150–300 sources across topics) + search UI
- 2.2 Connect / keyword filters / My sources
- 2.3 Fetcher (Actions) + signed ingest + dedupe + pruning
- 2.4 Add-your-own wizard with SSRF guard
- 2.5 Inbox UI

**Phase 3 — Studio**
- 3.1 Prompt library (text) + fork/edit
- 3.2 Draft generation from an item or blank
- 3.3 Unslop lint + slop score + rewrite pass
- 3.4 Per-platform variants, character limits, live previews, autosave

**Phase 4 — Images**
- 4.1 Stock search with licence/attribution
- 4.2 Template cards in browser, all sizes
- 4.3 AI image providers + image prompt library
- 4.4 Media storage (R2 or Cloudinary)

**Phase 5 — Channels & Publishing**
- 5.1 Connector interface + share fallback for all platforms
- 5.2 Telegram, Discord, Slack, webhook
- 5.3 Bluesky, Mastodon
- 5.4 X (user's own app)
- 5.5 Postiz bridge
- 5.6 Queue + calendar + publisher cron + retries + failure alerts

**Phase 6 — Automations & Telegram bot**
- 6.1 Telegram bot linking, alerts, approve buttons
- 6.2 Automation rules, caps, quiet hours, slop threshold

**Phase 7 — Gated platforms**
- 7.1 Bring-your-own-app credentials flow
- 7.2 LinkedIn, Facebook Pages, Instagram, Threads
- 7.3 Reddit, YouTube, TikTok, Pinterest
- 7.4 WhatsApp share + Business Cloud API (opt-in lists)
- 7.5 Privacy policy / terms / data deletion pages (needed for app reviews)

**Phase 8 — Launch**
- 8.1 Landing page (stir), docs/help
- 8.2 Lighthouse, accessibility audit, break-ui stress test
- 8.3 Security: `/security-review`, Gitleaks history, claude-security full scan
- 8.4 Deploy to new Cloudflare account (on user's request), usage check day 1 and day 7

## 10. Builder calls (decided by Claude, user can override)
- Cloudflare (Pages + Workers + D1) instead of Vercel + Supabase, for commercial-safe free hosting and no pausing.
- D1 instead of Neon.
- Actions never touch user secrets.
- Catalogue and prompt library live in the repo as JSON, so the community can add sources by pull request.
- Ollama/LM Studio supported browser-direct only.
- We don't share our own AI or image quotas with users.

## 11. Left to the builder
- Exact libraries (feed parser, sanitiser, calendar component, card renderer).
- R2 vs Cloudinary after checking card requirement.
- Exact seed list of catalogue sources (verify each feed works and terms allow use).
- Exact current limits for each provider (check docs at build time, via Context7 for libraries).

## 12. Open questions for the user
1. Product name.
2. Public (open-source) GitHub repo? Recommended: yes — free unlimited Actions, community can add sources. Secrets are never in the repo either way.
3. Which GitHub account and a new Cloudflare account to use.
