# Build status

Spec: `docs/superpowers/specs/2026-12-19-content-autopilot-design.md`

| Phase | State | Plan |
|---|---|---|
| 0 Foundation | done (branch `phase-0-1`) | `docs/superpowers/plans/2026-12-19-phase-0-1-foundation-ai-keys.md` |
| 1 AI & Keys | done (branch `phase-0-1`) | same |
| 2 Sources | next | to write |
| 3–8 | not started | — |

## Run locally
1. `npm install`
2. `apps/api/.dev.vars` (gitignored) with `VAULT_KEY` and `BETTER_AUTH_SECRET` — see `apps/api/.dev.vars.example`
3. `npx wrangler d1 migrations apply DB --local` in `apps/api`
4. `npm run build -w apps/web`, then `npx wrangler dev` in `apps/api` → http://localhost:8787
   (or `npm run dev:api` + `npm run dev:web` → http://localhost:5173 with hot reload)

## Checks
- `npm test` (core 50, api 16), `npm run typecheck`
- Browser smoke test: `python apps/web/e2e/smoke.py <screenshot-dir>` with the dev server running
- Pre-commit Gitleaks hook is on (`git config core.hooksPath .githooks`)

## Open items for later phases
- Email verification needs an email provider (free tier) — decide in Phase 6/8.
- Phase 2 fetcher runs in GitHub Actions: re-check SSRF there (DNS can resolve to private IPs).
- Not deployed. Needs a new Cloudflare account, a real D1 database id in `wrangler.jsonc`, and `wrangler secret put VAULT_KEY` / `BETTER_AUTH_SECRET`.
- Git author is set locally to the ItsRayz121 noreply address; confirm the GitHub account before the first push.
