# Phase 6: Automations and the Telegram bot

Spec sections 5.7 (automation levels) and 5.8 (Telegram companion bot), phase 6.1–6.2.

## What was built

**6.1 Telegram companion bot**
- One bot owned by the app (`TG_BOT_TOKEN`, `TG_WEBHOOK_SECRET` as Worker secrets, `TG_BOT_USERNAME` as a var). If they are missing, the feature shows "Not set up on this server" and nothing else changes.
- Linking: Settings → Link Telegram makes a 10-character one-time code (10 min, single use, stored only as SHA-256). The user taps the `t.me/<bot>?start=<code>` link; the webhook links that private chat to the workspace. `/stop` unlinks. Group chats are ignored.
- Webhook `POST /api/telegram/webhook`: checks `x-telegram-bot-api-secret-token` in constant time, always answers 200 (Telegram doesn't redeliver), and runs slow work (rewrite, retry) in `waitUntil`.
- Buttons act only when the tapping chat is the chat linked to that workspace.
- Messages are plain text (no `parse_mode`), so feed text can't inject markup.
- Alerts: a post that fails for good sends "Post failed · channel + reason" with a Retry button. A rule that fails 3 times in a row is paused, with one alert. A blocked bot (403) drops the link.
- Register after deploy: `TG_BOT_TOKEN=… TG_WEBHOOK_SECRET=… node scripts/telegram-webhook.mjs https://app`.

**6.2 Automation rules**
- A rule = sources (empty = all) + match/skip words + prompt + 1–5 channels + mode (Ask me / Autopilot) + drafts per day (1–20, rolling 24 h) + quiet hours with time zone + slop limit. Max 10 rules per workspace.
- A new rule only reacts to items that arrive after it's created (or turned back on), never the backlog.
- Autopilot posts only when every version is under the slop limit and within the platform limit; otherwise it waits for approval with the reason. Posts are moved out of quiet hours.
- Approvals in the app (Automations → Needs you) or on Telegram: Approve, In 1 hour, Regenerate (max 3), Skip, Edit (opens Studio; Telegram shows it only for https app URLs).

## Budget (Cloudflare Workers free plan, checked 2026-12-19)
- 50 subrequests per invocation, **and D1 queries count**. Found during this phase: Phase 5's publisher could go over in the worst case (3 Bluesky posts × 4 stock images). It now sends 2 posts and refreshes 1 keyed source per tick (~40 worst case).
- Automation runs on a second cron trigger (minutes 2, 7, 12 …) so it gets its own 50. Per tick: scan up to 3 rules, draft 1 item (≤2 chain links × ≤3 platforms = ≤6 AI calls). Worst case ~35.
- Crons: 2 of the 5 free triggers, 576 invocations/day in total, against 100,000 requests/day. An idle automation tick is 3 small D1 queries.
- Throughput limit: about 288 automated drafts/day across all users, and 576 posts/day. Enough for launch; Workers Paid raises the subrequest cap if needed.

## Files
- core: `packages/core/src/automation/{rules,telegram}.ts` (+ tests)
- api: `migrations/0007_automation.sql`, `src/data/{queue,automation,telegram}.ts`, `src/routes/{automations,telegram}.ts` (+ `test/automation.test.ts`). The queue/send code moved from `routes/publish.ts` to `data/queue.ts`.
- web: `routes/Automations.tsx`, `routes/Settings.tsx`, Home checklist now covers channel + first post.
