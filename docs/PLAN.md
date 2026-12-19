# Crypto Newsroom Copilot — Product & Technical Plan

Status: draft v1 · 2026-12-15 · working name, rename later

Turns crypto news (CoinDesk, Cointelegraph, Coin Bureau, plus any source a user adds) into fact-checked, on-brand posts and images for X, Telegram, LinkedIn, Threads, Bluesky, Instagram and Facebook. Users choose their own spend, from a $0 manual mode to fully automatic posting.

---

## 1. Honest market read

### Competitors (as of Dec 2026; prices are vendor claims, not checked)

| Product | What it does | Price | Threat |
|---|---|---|---|
| n8n template "crypto news → X & Telegram with AI" | CryptoPanic → LLM → auto-post every 90 min | free (self-host) | High: anyone technical can copy the core loop for free |
| OpenTweet | RSS → AI-rewritten tweets, auto-publish or review-first | ~$19.99/mo | High: same core loop as ours, but X-only and not crypto-specific |
| X Actu | RSS → X news bot | free tier: 5 tweets/mo, 1 source | Medium |
| Postiz | Open-source scheduler, 30+ networks, AI captions and images | free self-host, cloud ~$29/mo | Medium: strong on scheduling, generic on content |
| Publer / Buffer / Hootsuite / SocialBee | General schedulers with RSS automations | from ~$5/mo per channel | Low on content, high on scheduling |
| Typefully / Hypefury / Tweet Hunter | X writing and growth tools | ~$10–50/mo | Low: no news pipeline |

**Verdict:** "RSS → AI tweet → schedule" is already a commodity. Building another scheduler would lose, because Buffer, Postiz and Publer have years of head start on social integrations. The space that's still open is a **crypto-native newsroom**: deciding what matters, getting the facts right, posting first, and Telegram, where crypto audiences actually live.

### Is it scalable as a business?

- **As a SaaS:** the niche is real but small and tied to the market cycle. Crypto creators, small crypto media and project community managers buy in bull markets and cancel in bear markets. A realistic target is a profitable small SaaS ($9–29/mo plans, hundreds of users), not a venture-scale company. Infra cost per user stays tiny because users bring their own AI keys and news fetching is shared across all users.
- **As your own marketing engine:** this is the strongest case. Run 1–2 crypto news accounts (X + a Telegram channel) on it, grow an audience, and monetise through sponsorships, newsletter or affiliate links. That proves the product works and makes it easier to sell later.
- **Recommendation:** build it multi-user from day one (cheap to do now, expensive to add later), but launch it first as your own newsroom. Open sign-ups once your own accounts show results.

### Risks to plan for

1. **X API pricing and policy.** X is pay-per-use only (~$0.015 a post, ~$0.20 a post with a link) and can change pricing again. Never make X the only output.
2. **Copyright.** Summarise in your own words, always credit the source, never copy article text or photos.
3. **Accuracy.** A hallucinated number in crypto news ("ETF approved", wrong price) damages credibility immediately. This is why fact-checking is a core feature (§2).
4. **Financial-content rules.** No price predictions or "buy" language. Every post gets a compliance check.
5. **Holding users' secrets.** Users' API keys and social tokens must be encrypted and handled carefully (§6).
6. **Free-tier terms.** Vercel Hobby is **non-commercial only**, so it can't host the product once it earns money. The stack below avoids it.

---

## 2. What makes us different

1. **Story clustering, not headline lists.** When 3 outlets cover the same event it becomes one story, and the number of outlets covering it is a strong importance signal. Duplicates disappear.
2. **Fact-checked drafts.** Every number, name and claim in a draft is matched back to the source text and highlighted. Anything the source doesn't support is flagged red and blocks auto-posting. No competitor found does this.
3. **Market context for free.** Detects tickers, adds cashtags ($BTC) and optional live price context ("BTC −3.2% 24h") from free market-data APIs, shown on the image card.
4. **Telegram-first workflow.** Breaking stories arrive as Telegram messages with drafts and buttons for Approve / Edit / Regenerate / Schedule / Skip. You can run the whole newsroom from a phone, and post automatically to your own Telegram channel at no cost.
5. **$0 mode that actually works.** Presets for free AI tiers (Gemini, Groq, OpenRouter free models, Cloudflare Workers AI), free image cards, free auto-posting to Telegram, Bluesky, Discord and Mastodon, and one-click manual posting to X.
6. **Bring your own key, any provider.** Any LLM provider or router, any image model, changeable per step (ranking, drafting, de-slop, images), with a live cost meter per post.
7. **House style rules.** A de-slop pass with an editable list of banned phrases, a tone profile learned from the user's past posts, and per-platform rules.
8. **Brand cards built in.** Templated headline cards in the user's colours, logo and fonts, exported at every platform size, free and consistent. AI images are optional.

---

## 3. Product scope

### Core flow
```
Sources ─► Fetch ─► Cluster ─► Rank ─► Draft (short/long/thread/platform)
        ─► Fact-check ─► De-slop ─► Image (card | AI) ─► Review
        ─► Schedule / Auto-post ─► Track results
```

### Automation levels (per user, per platform)
| Level | Behaviour | Cost |
|---|---|---|
| 0 — Manual | Drafts in the inbox; copy, or one-click "open in X" | $0 |
| 1 — Assisted | Telegram alerts with approve buttons; free platforms post automatically after approval | $0 |
| 2 — Scheduled | Approved posts go into a queue with best-time slots; X through the user's own API credits | ~$0.015/X post |
| 3 — Autopilot | Stories above an importance threshold that pass the fact-check post automatically, with limits and quiet hours | same |

### Add-a-source wizard
1. User pastes a URL.
2. The system probes it in order: RSS/Atom autodiscovery → common feed paths (`/feed`, `/rss`) → news sitemap → readable HTML list page → known APIs.
3. Result shown as **Free (feed)**, **Free (page read)**, **Needs API key** (shows key and config fields, plus a "Test" button) or **Blocked / paywalled** (explained, not added).
4. Preview of the last 5 items before saving, with a polling interval (default 60 min, lower for paid plans).

### AI settings (fully editable)
- **Providers:** OpenAI, Anthropic, Google Gemini, Groq, Mistral, xAI, DeepSeek, OpenRouter, Together, Fireworks, Cloudflare Workers AI, Ollama or LM Studio (local), and any OpenAI-compatible base URL (covers most routers).
- **Key management:** add, label, test, edit, rotate, delete. The key is shown masked (`sk-…a9F2`) after saving and never sent back to the browser.
- **Model picker:** loaded live from each provider's model list, with price and context window where available. Separate model per step: *Rank* (cheap), *Draft* (quality), *De-slop* (cheap), *Image*.
- **Fallback chain:** if model A fails or hits rate limits, try B, then C. Free tiers fall back to other free tiers.
- **Image providers:** OpenAI image, Google Imagen / Gemini image, FLUX (BFL, fal, Replicate, Together), Cloudflare Workers AI FLUX schnell (free daily quota), Ideogram (good text rendering), Stability. Plus **Template card** (no AI).
- **Budget guard:** monthly spend cap per key, with a warning at 80%.

### Image sizes (presets)
X 1600×900 · LinkedIn 1200×627 · Facebook 1200×630 · Instagram 1080×1350 / 1080×1080 · Threads 1080×1350 · Stories/Reels 1080×1920 · Telegram 1280×720 · Bluesky 1200×675.

### Platforms
| Platform | Auto-post | Cost | Gate |
|---|---|---|---|
| Telegram channel/group | yes (Bot API) | free | none |
| Bluesky | yes | free | none |
| Discord | yes (webhook) | free | none |
| Mastodon | yes | free | none |
| X | yes (user's API credits) or one-click manual | pay-per-use | developer account |
| Threads | yes | free | Meta App Review |
| LinkedIn | yes | free | app approval, 60-day tokens |
| Instagram / Facebook Pages | yes | free | Meta App Review, business account |

Launch with Telegram, Bluesky, Discord, X manual and X API. Add Meta and LinkedIn once their app reviews pass; those reviews take weeks, so apply early.

---

## 4. Design

Design skills (ui-ux-pro-max, frontend-design, saas-ux-patterns, ux-designer, unslop, ui-seven-rules) get applied during the design phase. This section sets the direction.

### Visual direction: "wire-service newsroom"
- Feels like a calm editorial tool (Reuters terminal meets Linear), not a crypto casino. No neon gradients, glows or purple AI styling.
- Light mode: warm off-white paper with near-black ink. Dark mode: deep graphite.
- One accent colour (signal amber) used only for *breaking* and primary actions. Green and red only for market data.
- Type: a sharp grotesk for UI, a monospace for tickers, timestamps and counts.
- Lucide line icons, no emoji. A clear spacing scale. No cards nested inside cards.
- Motion is functional only: new stories slide into the inbox, an approve swipe, the queue reorders. No looping animations, and `prefers-reduced-motion` is respected.

### Information architecture
1. **Inbox** — ranked stories (cluster cards: headline, outlet count, age, importance, tickers)
2. **Story** — sources side by side, fact-check panel, draft variants, live platform previews, image
3. **Queue** — calendar and list of scheduled and posted items, drag to reschedule
4. **Sources** — list, health (last fetch, errors), add-source wizard
5. **Channels** — connected social accounts, automation level per platform
6. **AI & Keys** — providers, keys, models per step, fallbacks, budget meter
7. **Brand kit** — logo, colours, fonts, card templates, house style and banned phrases
8. **Activity** — post history, simple results, cost per post, audit log

### Desktop (≥1280px)
Three panes: **story list | draft editor | live previews** (X, Telegram and LinkedIn mockups rendered at true width). Keyboard-first: `J/K` to move, `A` approve, `E` edit, `R` regenerate, `S` schedule, `⌘K` command palette.

### Tablet (768–1279px)
Two panes: list | editor, with previews in a drawer.

### Mobile (≤767px)
- Bottom tab bar: Inbox · Queue · Compose · Sources · More.
- Inbox as a triage stack: swipe right to approve, left to skip, tap to edit. Large touch targets and safe-area padding.
- The Telegram bot works as a companion app for fast approval while away from the dashboard.

### UX patterns to include
Skeleton loading, optimistic approve/skip with undo toast, autosave of draft edits, empty states with a first action ("Add your first source"), clear error recovery ("CoinDesk feed failed 3× — retry / pause"), confirmation for deleting keys and disconnecting channels, onboarding checklist (add source → add AI key or pick a free preset → connect a channel → approve your first post).

---

## 5. Architecture ($0, commercial use allowed, nothing pauses)

| Part | Choice | Why |
|---|---|---|
| Web app | React + Vite SPA on **Cloudflare Pages** | static hosting is free and commercial use is allowed. No server rendering, so bots can't burn compute |
| API | **Hono on Cloudflare Workers** (free: 100k requests/day, 10 ms CPU/request) | CRUD and AI calls are mostly network wait, which doesn't count as CPU |
| Database | **Neon Postgres** (free: 100 CU-hours/month, 1 GB/project, scales to zero, wakes automatically) | never pauses, unlike Supabase's 7-day pause |
| Auth | Better Auth (or Neon Auth) | free, self-contained |
| Pipeline (fetch → cluster → rank → draft) | **GitHub Actions** scheduled workflow + "Fetch now" button (manual run trigger) | handles heavy parsing and AI fan-out, which would exceed Workers' 10 ms CPU limit |
| Publishing due posts | Cloudflare Cron Trigger every 5–10 min (light: query due posts, call platform APIs) | free, small CPU use |
| Telegram bot | Webhook → Worker | free, instant |
| Image cards | Rendered **in the browser** (satori / canvas) and uploaded | zero server CPU |
| Image storage | Cloudflare R2 (free 10 GB, may need a card on file — check) or Cloudinary free | to decide |
| AI | User's keys (BYOK) through a provider-agnostic SDK layer | users pay their own AI costs; free presets available |

### Free-tier budget (single user)
- **Neon:** a pipeline run every 30 min wakes compute ~48×/day × ~5 min = ~4 h/day ≈ **30 CU-hours/month** at 0.25 CU (30% of 100). **Every 15 min would keep compute always on, ≈180 CU-hours, over the limit**, so the pipeline runs every 30 min or less often.
- **GitHub Actions:** a private repo gets 2,000 min/month. Hourly runs ≈ 720 min (36%); every 30 min ≈ 1,440 min (72%, too close). Choose **hourly + manual "Fetch now"**, or make the repo public (Actions are free on public repos).
- **Workers:** dashboard plus a 5-min publisher cron ≈ a few thousand requests/day, under 5% of 100k.
- **AI ($0 mode):** Groq free (~1,000 requests/day on some models), OpenRouter `:free` (50/day), Gemini free tier (limits vary per model; Google may use free-tier data to improve its products, so tell users). Cloudflare Workers AI: 10,000 neurons/day, roughly 150+ FLUX schnell images/day. All numbers are approximate and must be checked on each provider's page before launch.
- **Multi-user:** news is fetched once per source for everyone, and AI runs on each user's key. The free stack should hold the first tens of users. When revenue starts, Workers Paid (~$5/mo) and a paid Neon plan come first.

### Data model (core tables)
`users · workspaces · sources · fetch_runs · articles · stories (clusters) · story_articles · drafts · fact_checks · images · channels (encrypted tokens) · ai_keys (encrypted) · model_settings · schedules · posts · usage_ledger · audit_log`

Articles older than 30 days are pruned to stay under 1 GB.

---

## 6. Security (non-negotiable)

- API keys and OAuth tokens encrypted at rest with AES-256-GCM. The encryption key lives in Worker secrets, never in the database.
- Keys are decrypted only on the server, at call time, never returned to the browser and never logged.
- Deleting a key or channel is a hard delete plus an audit-log entry.
- Per-user rate limits, Telegram webhook secret token, OAuth state/PKCE, CSRF protection.
- Before every push and deploy: Gitleaks, `npm audit`, `/security-review`.

---

## 7. Roadmap

| Phase | Deliverable | Rough effort |
|---|---|---|
| 0 | Repo, design system, auth, DB schema, AI provider layer + key manager | 1 week |
| 1 — MVP | 3 sources → clustering → ranking → drafts (short/long) → de-slop → inbox (desktop + mobile), manual X / copy | 1–2 weeks |
| 2 | Fact-check panel, brand cards in all sizes, Telegram bot (alerts + approve + channel posting) | 1–2 weeks |
| 3 | Scheduler + queue, X API posting, Bluesky, Discord, Mastodon | 1–2 weeks |
| 4 | Add-source wizard, AI image providers, budget meter, fallbacks | 1–2 weeks |
| 5 | Threads, LinkedIn, Instagram, Facebook (after app reviews), analytics, multi-user sign-up, billing | 2–3 weeks |

Effort figures are rough guesses for focused work. Test on real users before Phase 5.

---

## 8. Open decisions

1. Product name and brand.
2. Personal newsroom first, or public SaaS sign-ups from launch?
3. Public (open-source) repo for free unlimited Actions, or private with hourly runs?
4. Which X and Telegram accounts to run it on first.
