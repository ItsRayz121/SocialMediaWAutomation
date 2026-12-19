# Phase 0–1: Foundation + AI & Keys Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A mobile-first, installable web app with sign-up/login, workspaces, and an encrypted AI key vault with provider adapters, model-per-step settings and fallbacks.

**Architecture:** npm-workspaces monorepo. `packages/core` holds pure TypeScript logic (crypto vault, redaction, SSRF guard, AI provider adapters) tested with Vitest in Node. `apps/api` is a Hono app on Cloudflare Workers with D1, tested with `@cloudflare/vitest-pool-workers`. `apps/web` is a React + Vite SPA with PWA, tested with Playwright at 375/768/1440 px.

**Tech Stack:** Node 26, npm workspaces, TypeScript, Hono 5, Wrangler 4, D1, Better Auth 1.7, React 19, Vite 8, react-router 8, vite-plugin-pwa 2, lucide-react, @radix-ui/react-popover, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-19-content-autopilot-design.md`

## Global Constraints

- $0 infra; no network calls to paid services in tests (mock `fetch`).
- User secrets: AES-256-GCM, random 12-byte IV per record, `keyVersion` stored; master key only from Worker secret `VAULT_KEY` (base64, 32 bytes). Never returned to the browser, never logged.
- Every DB query on user data is filtered by `workspace_id`; wrong workspace → 404 (not 403).
- Mobile first: design at 375 px first. Bottom tab bar < 1024 px, sidebar ≥ 1024 px. Safe-area padding.
- Short UI text only. Explanations go in `<HelpTip>` (? icon popover), never paragraphs on screen.
- No emoji, no gradients/glows, Lucide icons, one accent colour, `prefers-reduced-motion` honoured.
- `.env*`, `.dev.vars`, `*.pem` gitignored; Gitleaks clean before every commit.

## Review Focus

1. Pasted key with spaces/newlines → trimmed before save; empty after trim → 400.
2. Provider error bodies that echo the key (e.g. "Incorrect API key sk-abc…") → the key is redacted from every error we return or log.
3. Another workspace's key id in URL → 404, never data.
4. Custom OpenAI-compatible base URL pointing at localhost / 10.x / 169.254.x / metadata host → rejected on the server.
5. Provider down / 429 on step model → next model in fallback chain is used; all fail → clear error listing which failed, no secret.

---

### Task 1: Monorepo + security baseline

**Files:** Create `package.json` (workspaces `apps/*`, `packages/*`), `tsconfig.base.json`, `.gitignore`, `.gitleaks.toml` (default rules), `.githooks/pre-commit` (runs `gitleaks git --staged`), `.github/workflows/ci.yml` (install, typecheck, test, gitleaks, `npm audit --audit-level=high`), `README.md` (short).

- [ ] `git init`, set `core.hooksPath .githooks`.
- [ ] Verify: commit a dummy file containing a fake AWS key pattern → hook blocks it. Remove it.
- [ ] Commit `chore: monorepo and security baseline`.

### Task 2: core — vault, redaction, SSRF guard

**Files:** `packages/core/src/vault.ts`, `redact.ts`, `net.ts`; tests in `packages/core/test/`.

**Produces:**
- `encryptSecret(plain: string, masterKeyB64: string, keyVersion = 1): Promise<string>` → `"v1.<ivB64>.<ctB64>"`
- `decryptSecret(blob: string, keys: Record<number,string>): Promise<string>`
- `maskSecret(s: string): string` → first 3 + `…` + last 4 (`sk-…a9F2`); length < 10 → `••••`
- `redact(text: string, secrets: string[]): string` — replaces each secret and any ≥8-char prefix of it with `[redacted]`
- `assertPublicUrl(url: string): void` — throws `UnsafeUrlError` unless `https:` (or `http:` when `allowHttp`) and hostname not localhost/`*.local`/private/loopback/link-local/CGNAT/IPv6 ULA/`metadata.google.internal`, literal-IP checked

Tests: round-trip; tampered ciphertext throws; wrong key throws; two encryptions of same text differ; mask cases; redact removes full key and prefix; SSRF table (`http://127.0.0.1`, `https://10.0.0.5`, `https://169.254.169.254`, `https://[::1]`, `https://localhost`, `https://api.openai.com` allowed).

### Task 3: core — AI provider layer

**Files:** `packages/core/src/ai/providers.ts` (registry), `ai/openai-compatible.ts`, `ai/anthropic.ts`, `ai/gemini.ts`, `ai/run.ts`; tests.

**Produces:**
- `type ProviderId` = `openai | anthropic | gemini | groq | mistral | xai | deepseek | openrouter | together | fireworks | cloudflare | custom`
- `PROVIDERS: Record<ProviderId, { name; kind: 'openai'|'anthropic'|'gemini'; baseUrl?; cost: 'free'|'free_key'|'paid'; freeNote?; keyUrl }>`
- `listModels(p: ProviderConfig): Promise<{id: string; label: string}[]>`
- `generateText(p: ProviderConfig, req: {model; system?; prompt; maxTokens?; temperature?}): Promise<{text; usage?}>`
- `runWithFallback(chain: {cfg: ProviderConfig; model: string}[], req): Promise<{text; used: {provider; model}; failures: {provider; model; error}[]}>`
- `ProviderError { status; message }` with message passed through `redact` with the key.
- `ProviderConfig = { provider: ProviderId; apiKey: string; baseUrl?: string; accountId?: string }`; custom baseUrl passed through `assertPublicUrl`.

Tests (mocked fetch): each kind builds correct URL + auth header; parses text; 401 → ProviderError without key text; fallback skips 429 and returns second; all fail → error lists failures.

### Task 4: API skeleton + D1 schema + auth

**Files:** `apps/api/wrangler.jsonc` (D1 binding `DB`, vars), `apps/api/migrations/0001_init.sql`, `apps/api/src/index.ts`, `src/security-headers.ts`, `src/auth.ts`, `src/db.ts`; tests via vitest-pool-workers.

Schema: Better Auth tables (`user`, `session`, `account`, `verification`) + `workspace(id, name, owner_id, created_at)`, `workspace_member(workspace_id, user_id, role)`, `ai_key(id, workspace_id, provider, label, ciphertext, key_version, masked, base_url, account_id, created_at, last_tested_at, last_test_ok)`, `model_setting(workspace_id, step, chain_json)`, `audit_log(id, workspace_id, user_id, action, target, at)`.

- Better Auth email+password, cookie sessions, `trustedOrigins` from env. On sign-up hook: create workspace + owner membership.
- Middleware `requireWorkspace` → `c.var.workspaceId`.
- Security headers on every response: CSP `default-src 'none'; frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`.
- Tests: sign-up creates workspace; unauthenticated `/api/me` → 401; headers present.

### Task 5: Key vault + model settings API

**Files:** `apps/api/src/routes/keys.ts`, `routes/models.ts`, `routes/providers.ts`; tests.

Routes: `GET /api/providers` (registry, no secrets) · `GET /api/keys` (masked only) · `POST /api/keys {provider,label,apiKey,baseUrl?,accountId?}` · `PATCH /api/keys/:id {label?, apiKey?}` · `DELETE /api/keys/:id` · `POST /api/keys/:id/test` (calls `listModels`, rate-limited 10/min/workspace) · `GET /api/keys/:id/models` · `GET/PUT /api/model-settings/:step` (`step` ∈ `draft|unslop|image`, chain of `{keyId, model}` max 4) · `POST /api/generate-test {step, prompt}`.

Tests: response JSON never contains the plain key (assert across all routes); trimmed input; cross-workspace → 404; delete writes audit row; private base URL → 400; chain with foreign keyId → 400.

### Task 6: Web — design system, shell, HelpTip, PWA

**Files:** `apps/web/` Vite app: `src/styles/tokens.css`, `src/components/{AppShell,BottomTabs,Sidebar,HelpTip,Button,Field,Sheet,Toast,InstallButton}.tsx`, `vite.config.ts` (PWA: manifest name/short_name, `display: standalone`, theme colours, icons 192/512/maskable; Workbox caches app shell only, `navigateFallbackDenylist: [/^\/api/]`), `public/icons/*`.

- Direction via ui-ux-pro-max + frontend-design, then unslop + ui-seven-rules pass.
- `HelpTip({ children, label })` — 44 px tap target, Radix Popover, `aria-label`.
- `InstallButton` — listens for `beforeinstallprompt`; iOS shows HelpTip with "Share → Add to Home Screen".
- Playwright: screenshots at 375/768/1440; bottom tabs visible < 1024, sidebar ≥ 1024; manifest served; no horizontal scroll at 375.

### Task 7: Web — auth, onboarding, AI & Keys screens

**Files:** `src/routes/{SignIn,SignUp,Home,Keys,Models,Placeholder}.tsx`, `src/lib/api.ts`.

- Sign in / up (email + password), session check, redirect.
- Home: onboarding checklist (Add AI key · Connect source · Connect channel · First post), later steps disabled with "Soon".
- Keys: list (provider, label, masked, status dot), add sheet (provider picker showing Free/Free with key/Paid chip, key field type=password, HelpTip with "Where to get a key" link), test, rename, rotate, delete with confirm.
- Models: per step pick key + model, reorder fallback (up/down buttons, not drag on mobile), "Try it" box.
- Playwright: full flow against `wrangler dev` with mocked provider (MSW-free: API test route uses a `FAKE_PROVIDER` env only in dev); 375 px first.

### Task 8: Phase gate

- [ ] `npm test` all green, typecheck clean.
- [ ] `gitleaks git` + `gitleaks dir` clean; `npm audit --audit-level=high` clean.
- [ ] `/code-review`; fix findings.
- [ ] Screenshots at 3 widths reviewed.
- [ ] Commit; report to user. No push or deploy without request.
