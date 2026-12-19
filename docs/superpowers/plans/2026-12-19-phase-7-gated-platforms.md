# Phase 7: gated platforms (record)

Built 2026-12-19, TDD, on top of Phase 6 in the same working tree.

## What
- `packages/core/src/publish/oauth.ts`: providers (authorize URL, scopes, console links, setup text), code exchange with long-lived upgrades (Facebook, Instagram, Threads), refresh (Instagram, Threads, Reddit, Pinterest continuous, TikTok), account listing (pages, boards, user), `hardExpiry`, `parseSubreddit`.
- `packages/core/src/publish/gated.ts`: posting for LinkedIn (image upload only to *.linkedin.com), Facebook page (feed/photos with page token), Instagram (container → wait → publish), Threads, Reddit (self post, title = first line), Pinterest (board, image URL), TikTok (creator info → photo direct post), WhatsApp template.
- `packages/core/src/publish/media-url.ts`: signed one-hour image links.
- `packages/core/src/publish/http.ts`: shared transport (`send`, `PublishError`), now with a header callback.
- API: migration `0008_oauth.sql` (oauth_app, oauth_state, oauth_grant, channel token columns), `data/oauth.ts` (redirect URI, app lookup, `freshSecret`, `watchExpiry`, signed URLs), `routes/oauth.ts` (apps CRUD, start, callback, grants), `routes/account.ts` (delete account), `/m/*` image route; queue: image-required check, `public` image mode, refresh before send, expiry watch on idle publisher ticks.
- Web: Channels sign-in setup sheet, account picker (`?grant=`), error notice (`?oauth=`), expiry note + Reconnect; Settings → Delete account; public Privacy / Terms / Delete data pages.

## Tests
- core +24 (`test/oauth.test.ts`), api +13 (`test/oauth.test.ts`); mutation-checked (user binding on callback, refresh before send).
- Browser smoke: LinkedIn app setup, error notice, expired grant, delete-account confirm, public legal pages at 375 px.

## Free-tier impact
- No new cron. Expiry watch: 1 D1 query on idle publisher ticks (+ refresh/notify about once per channel per expiry).
- `/m/*`: one D1 read per image fetch, only with a valid signature; fetched by platforms when posting.
