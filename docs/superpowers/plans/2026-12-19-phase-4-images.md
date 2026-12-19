# Phase 4: Images

**Goal:** Every draft can carry up to 4 images: stock photos with credit, text cards made in the browser, AI images with the user's key, or uploads.

**Architecture:** Pure logic in `packages/core/src/images` (stock request/parse, host allow-list, byte sniffing, BYOK image generation, card text wrap). API in `apps/api/src/routes/media.ts` with a D1 `media` + `media_blob` store. Web: `ImagePicker` sheet (Stock / Card / AI / Upload) in the Studio editor.

## Tasks (as built)
1. Core: `STOCK_PROVIDERS`, `buildStockRequest`, `parseStock`, `stockHostAllowed`, `attributionLine`, `sniffImage`, `generateImage`, `IMAGE_PROVIDERS`, `buildImagePrompt`, `wrapText`, `CARD_THEMES`, `cardSizeFor`. Tests: `test/images.test.ts`, `test/card.test.ts`.
2. Migration `0005_media.sql`: `media`, `media_blob`, `draft.media_json`.
3. API: `GET /images/providers`, `GET /images/stock`, `GET/POST /media/*` (stock, upload, generate, file, delete), draft PATCH `media` (≤4, same workspace), image step accepts only image-capable keys, 30-day prune on ingest. Tests: `test/media.test.ts` (13), body-limit 413 in `test/hardening.test.ts`.
4. Web: `lib/image.ts` (canvas card, shrink, upload), `components/ImagePicker.tsx`, Studio image strip + credit lines, preview shows the first image, Models "Images" step.
5. E2E: card, upload, reload persistence, remove, SVG refusal.

## Limits
- 1.5 MB per file, 40 files / 30 MB per workspace, 300 MB total, 30-day expiry.
- Rate limits per workspace: stock search 30/min, uploads 30/10 min, AI images 10/10 min.
