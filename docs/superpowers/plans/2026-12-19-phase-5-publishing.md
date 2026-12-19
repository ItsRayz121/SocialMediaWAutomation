# Phase 5: Channels and publishing

**Goal:** Post a draft now or at a set time to connected channels, with retries, and share by hand anywhere else.

**Architecture:** Connectors live in `packages/core/src/publish` (validate, check, publish; OAuth 1.0a signer; share links; `variantFor`). The API (`apps/api/src/routes/publish.ts`) seals channel secrets, copies text and images into the `post` queue, sends "now" posts inline, and runs `runScheduled` from a Workers Cron Trigger every 5 minutes.

## Tasks (as built)
1. Core connectors and tests (`test/publish.test.ts`, 14): OAuth 1.0a against the X docs example, per-kind validation, Telegram (text, photo by link or upload, media groups, long captions), Discord, Slack, Bluesky (session, blob upload, link facets), Mastodon (media, idempotency key), X, webhook (HMAC, no redirects), Postiz, retryable vs permanent errors with secrets redacted.
2. Migration `0006_publish.sql`: `channel`, `post`.
3. API routes and tests (`test/publish.test.ts`, 10): channels CRUD with a check, publish now or later, limits, images, cancel, retry, cron with backoff, stuck-post recovery, webhook text fallback. Mutation-checked (retry, recovery and limit checks each break a test).
4. Web: Channels page, Queue page (Upcoming / Sent / Failed by day), Publish sheet in Studio with share-by-hand.
5. E2E: bad token refused, webhook channel added, scheduled from Studio, shown in Queue, canceled.

## Limits
- 20 channels and 500 queued posts per workspace; 10 channels per publish; scheduling up to a year ahead.
- Rate limits per workspace: channel add/check 10 per 10 min, publish/retry 30 per 10 min.
