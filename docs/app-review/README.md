# App review kit for Quilark's shared sign-in apps

Use this when creating Quilark's own developer app on each network and submitting it for review. When an app is
approved, paste its ID and secret in **Admin › Sign-in apps** and turn it on.

Replace `https://APP` with the live address (the custom domain once it's set: change it **before** registering
apps, because every redirect URL contains it).

## URLs every review asks for

| What | URL |
|---|---|
| Privacy policy | `https://APP/privacy` |
| Terms of service | `https://APP/terms` |
| Data deletion instructions | `https://APP/data-deletion` |
| Meta data deletion callback | `https://APP/api/meta/data-deletion` |
| Meta deauthorize callback | `https://APP/api/meta/deauthorize` |
| Redirect (callback) URL | `https://APP/api/oauth/callback/<platform>`: copy it from Admin › Sign-in apps |
| App icon | `apps/web/public/icons/icon.svg` (export a 1024×1024 PNG) |

Before submitting: `SITE.contact` in `apps/web/src/lib/site.ts` must be a working contact (Meta checks it).

## Test account for reviewers

Reviewers need to sign in. Make a Quilark account just for them (for example `review@<your domain>`), add one source,
one draft and nothing private. Put its email and password in the review form's "test credentials" field, never in
this repo.

## Screencast script (all networks)

Record on a phone-sized window, 1–2 minutes, no cuts:

1. Open `https://APP`, sign in with the test account.
2. Channels › Add channel › pick the network › **Sign in with <network>**.
3. The network's consent screen: show every permission being granted.
4. Back in Quilark, pick the page / account / board.
5. Studio › open the draft › Publish › pick the new channel › Post now.
6. Open the post on the network to show it arrived.
7. Channels › remove the channel (shows how a user disconnects).

## X (`xoauth`)

- Console: https://developer.x.com/en/portal/dashboard. Project → App → User authentication settings: OAuth 2.0,
  type **Web App**, permissions **Read and write**, callback = redirect URL, website = `https://APP`.
- Scopes requested: `tweet.read tweet.write users.read media offline.access` (`media` lets posts carry images; X sign-ins made before it was added need a reconnect to post images).
- No review, but **pay-per-use**: buy credits and set a monthly spending limit in the console. About $0.015 a post and
  $0.20 a post with a link (third-party sources, Dec 2026; check X's pricing page). Keep Admin's daily caps low.

## Meta: Facebook Pages, Instagram, Threads

One Meta Business app can hold all three use cases. Business verification is needed for Advanced Access.

| Product | Permissions | Why (paste into the review) |
|---|---|---|
| Facebook Login for Business | `pages_show_list` | Let the user pick which Page Quilark posts to. |
| | `pages_read_engagement` | Read the Page name and token needed to post as the Page. |
| | `pages_manage_posts` | Publish the posts the user writes and approves in Quilark to their Page. |
| Instagram API with Instagram Login | `instagram_business_basic` | Show the connected professional account's username. |
| | `instagram_business_content_publish` | Publish the image posts the user approves to their own account. |
| Threads API | `threads_basic`, `threads_content_publish` | Show the username; publish the user's approved posts. |

- App settings › Basic: privacy, terms, data deletion callback URL (above), app icon, category "Business and pages".
- Facebook Login settings: Valid OAuth Redirect URIs = the facebook redirect URL; Deauthorize callback URL (above).
- Say clearly: Quilark posts only content the user wrote or approved, only to accounts they own or manage, never reads
  followers or messages, and deletes tokens when the user removes the channel or the app.

## LinkedIn

- Console: https://www.linkedin.com/developers/apps. Needs a LinkedIn Page to own the app (create one for Quilark).
- Products: **Sign In with LinkedIn using OpenID Connect** and **Share on LinkedIn** (both self-serve, usually instant).
- Scopes: `openid profile w_member_social`. Posting to company pages needs the Community Management API, which is a
  separate review; Quilark posts to the member's own profile only.
- Tokens last 60 days and can't be refreshed on this tier; Quilark warns on Telegram 7 days before.

## Reddit

- https://www.reddit.com/prefs/apps › create app › type **web app**, redirect uri = the reddit redirect URL.
- Commercial use of the Data API needs Reddit's approval: fill in the API access request form and describe posting the
  user's own submissions to subreddits they choose. Free tier limit is 100 queries a minute per client id.

## Pinterest

- https://developers.pinterest.com/apps/ › Connect app. Trial access first (posts are visible only to you), then
  request **Standard access** with the screencast. Scopes: `boards:read boards:write pins:read pins:write`.

## TikTok

- https://developers.tiktok.com/apps › add **Login Kit** and **Content Posting API** (Direct Post).
- Verify the domain (URL properties) so TikTok can pull images from `https://APP/m/...`.
- Until the audit passes, posts are private (visible only to the poster). The audit wants the screencast plus the
  UX rules from TikTok's Content Sharing Guidelines: show the creator's nickname, a privacy level picker and the
  "music usage confirmation" text. Quilark asks TikTok which privacy levels the creator may use and picks public when
  allowed, else the first option TikTok offers (`SELF_ONLY` for unaudited apps). The audit may ask for a picker
  instead: that's an open item.
