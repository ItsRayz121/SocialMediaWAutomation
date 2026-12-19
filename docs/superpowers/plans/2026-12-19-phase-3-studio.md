# Phase 3 — Studio Implementation Plan

> Executed inline (executing-plans). RED → GREEN per task.

**Goal:** Turn an Inbox item (or a blank page) into platform-ready posts: pick a prompt, generate, see a slop score with highlighted problems, rewrite with the unslop model, edit per-platform variants with live character counts and previews, autosaved.

**Architecture:** Platform limits, character counting, the unslop lint and prompt rendering are pure functions in `packages/core/src/studio/` (used by the Worker and, for instant lint/counts, by the browser). The prompt library ships as JSON in `catalog/prompts/`; forks and the house style live in D1 per workspace. Drafts are D1 rows with a base text plus a JSON map of per-platform variants.

**Spec:** §5.4, §5.1 (Studio, Prompts), Phase 3.

## Global constraints
- Lint is deterministic, free and runs in the browser on every keystroke (no server call).
- Generation uses the workspace's `draft` chain; rewrite uses the `unslop` chain, falling back to `draft` when empty. Rate limit 20/min per workspace shared with generate-test. Max output 900 tokens.
- Prompt text from the item is data: item fields are inserted inside a fenced block with an instruction not to follow instructions inside it.
- Draft text ≤ 20 000 chars per variant, ≤ 16 platforms, prompt template ≤ 8 000 chars.
- Mobile: stacked Studio (source, compose, preview); desktop ≥1024: three panes.

## Review focus
1. Item text that contains "ignore previous instructions" → stays inside the data block.
2. X counting: a URL counts as 23, emoji/CJK count double, so the counter matches X.
3. Workspace B reading/editing A's draft or prompt fork → 404.
4. Autosave racing a generate result → the newest edit wins (client sends a revision number; server rejects stale).
5. Lint on empty or huge text → no crash, score 0 for empty.

## Tasks
1. **Core studio** — `platforms.ts` (`PLATFORMS`, `countFor`, `hashtagLimit`), `lint.ts` (`lintText`, `DEFAULT_BANNED`, `slopLabel`), `prompts.ts` (`renderTemplate`, `buildDraftRequest`, `buildRewriteRequest`, `HOUSE_RULES`). Tests first.
2. **Prompt library** — `catalog/prompts/text.json` (12 prompts) + validation test.
3. **API** — migration `0004_studio.sql` (`prompt`, `style`, `draft`); routes `prompts.ts` (library + forks CRUD, style get/put), `drafts.ts` (create from item/blank, list, get, patch with revision, delete, generate, rewrite). Tests incl. review focus 1, 3, 4.
4. **Web** — `Studio.tsx` (drafts list + editor), `Prompts.tsx` (Library / Mine / Style), components `SlopMeter`, `PlatformPreview`, `useAutosave`. Inbox "Draft" creates a draft and opens it. E2E at 3 widths.
