import { CARD_THEMES, wrapText, type CardTheme } from '@autopilot/core';

export const MAX_UPLOAD = 1_500_000;

export interface CardSpec { w: number; h: number; title: string; kicker: string; footer: string; theme: CardTheme }

/** Draws a text card. Font sizes scale with the shorter edge so every preset reads the same. */
export function drawCard(canvas: HTMLCanvasElement, s: CardSpec) {
  canvas.width = s.w;
  canvas.height = s.h;
  const ctx = canvas.getContext('2d')!;
  const unit = Math.min(s.w, s.h);
  const pad = Math.round(unit * 0.08);
  const font = getComputedStyle(document.body).fontFamily || 'system-ui, sans-serif';
  ctx.fillStyle = s.theme.bg;
  ctx.fillRect(0, 0, s.w, s.h);
  // Accent rule on the left edge: the one decorative element.
  ctx.fillStyle = s.theme.accent;
  ctx.fillRect(pad, pad, Math.round(unit * 0.012), s.h - pad * 2);
  const x = pad + Math.round(unit * 0.05);
  const maxW = s.w - x - pad;
  let y = pad;
  if (s.kicker.trim()) {
    ctx.font = `650 ${Math.round(unit * 0.05)}px ${font}`;
    ctx.fillStyle = s.theme.accent;
    ctx.textBaseline = 'top';
    ctx.fillText(wrapText(s.kicker, (t) => ctx.measureText(t).width, maxW, 1)[0] ?? '', x, y);
    y += Math.round(unit * 0.1);
  }
  // Largest title size that fits in the space left above the footer.
  const footerH = s.footer.trim() ? Math.round(unit * 0.08) : 0;
  const room = s.h - y - pad - footerH;
  for (let size = Math.round(unit * 0.12); size >= Math.round(unit * 0.045); size -= 2) {
    ctx.font = `700 ${size}px ${font}`;
    const lh = Math.round(size * 1.15);
    const lines = wrapText(s.title, (t) => ctx.measureText(t).width, maxW, Math.max(1, Math.floor(room / lh)));
    if (lines.length * lh <= room || size <= Math.round(unit * 0.045) + 1) {
      ctx.fillStyle = s.theme.ink;
      ctx.textBaseline = 'top';
      // Headline sits on the bottom edge (above the footer): kicker top, story bottom.
      const top = s.h - pad - footerH - (footerH ? Math.round(unit * 0.03) : 0) - lines.length * lh;
      lines.forEach((l, i) => ctx.fillText(l, x, Math.max(y, top) + i * lh));
      break;
    }
  }
  if (footerH) {
    ctx.font = `500 ${Math.round(unit * 0.034)}px ${font}`;
    ctx.fillStyle = s.theme.muted;
    ctx.textBaseline = 'bottom';
    ctx.fillText(wrapText(s.footer, (t) => ctx.measureText(t).width, maxW, 1)[0] ?? '', x, s.h - pad);
  }
}

function toBlob(canvas: HTMLCanvasElement, type: string, q?: number) {
  return new Promise<Blob | null>((r) => canvas.toBlob(r, type, q));
}

/** PNG when it fits, otherwise WebP at falling quality. */
export async function canvasToUpload(canvas: HTMLCanvasElement): Promise<Blob> {
  const png = await toBlob(canvas, 'image/png');
  if (png && png.size <= MAX_UPLOAD) return png;
  for (const q of [0.92, 0.85, 0.75, 0.6]) {
    const b = await toBlob(canvas, 'image/webp', q);
    if (b && b.size <= MAX_UPLOAD && b.type === 'image/webp') return b;
  }
  const jpg = await toBlob(canvas, 'image/jpeg', 0.8);
  if (jpg && jpg.size <= MAX_UPLOAD) return jpg;
  throw new Error('Could not make the image small enough.');
}

/** Shrinks a picked photo to fit the upload cap; small files go through untouched. */
export async function shrinkFile(file: File): Promise<Blob> {
  if (file.size <= MAX_UPLOAD && /^image\/(png|jpeg|webp|gif)$/.test(file.type)) return file;
  const bmp = await createImageBitmap(file);
  let scale = Math.min(1, 2048 / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  for (let i = 0; i < 4; i++) {
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    try { return await canvasToUpload(canvas); } catch { scale *= 0.7; }
  }
  throw new Error('Image is too large.');
}

/** A web page's picture, fetched through our server. */
export const siteFileUrl = (url: string) => `/api/images/site/file?url=${encodeURIComponent(url)}`;

/** Saves a picture found on a web page: fetched through our server, shrunk here if it is large. */
export async function saveSiteImage(url: string, alt: string, from: string) {
  const res = await fetch(siteFileUrl(url), { credentials: 'same-origin' });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? 'Could not get that picture.');
  const blob = await res.blob();
  return uploadBlob(await shrinkFile(new File([blob], 'image', { type: blob.type })), 'upload', alt, from);
}

export async function uploadBlob(blob: Blob, kind: 'upload' | 'card', alt: string, from = '') {
  const res = await fetch(`/api/media/upload?kind=${kind}&alt=${encodeURIComponent(alt.slice(0, 200))}${from ? `&from=${encodeURIComponent(from)}` : ''}`, {
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': blob.type || 'application/octet-stream' }, body: blob,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error ?? 'Upload failed.');
  return data;
}

export { CARD_THEMES };
