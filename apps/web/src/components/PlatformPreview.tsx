import { PLATFORMS } from '@autopilot/core';
import { useState } from 'react';
import type { PlatformId } from '../lib/api';

// Where each platform folds long text behind "more" (approximate, for preview only).
const FOLD: Partial<Record<PlatformId, number>> = { linkedin: 210, instagram: 125, facebook: 480, tiktok: 100, youtube: 160 };
const CHAT: PlatformId[] = ['telegram', 'whatsapp', 'discord', 'slack'];

export function PlatformPreview({ platform, text, name, image }: { platform: PlatformId; text: string; name: string; image?: string }) {
  const [open, setOpen] = useState(false);
  const fold = FOLD[platform];
  const folded = !open && fold !== undefined && text.length > fold;
  const shown = folded ? text.slice(0, fold).trimEnd() : text;
  const url = text.match(/https?:\/\/[^\s]+/)?.[0];
  let host = '';
  try { host = url ? new URL(url).hostname.replace(/^www\./, '') : ''; } catch { /* not a URL */ }
  const chat = CHAT.includes(platform);

  return (
    <figure className={`preview ${chat ? 'preview-chat' : ''}`} aria-label={`${PLATFORMS[platform].name} preview`}>
      <figcaption className="preview-head">
        <span className="avatar" aria-hidden>{name.slice(0, 1).toUpperCase()}</span>
        <span><strong>{name}</strong><span className="muted small"> · {PLATFORMS[platform].name}</span></span>
      </figcaption>
      {text.trim() ? (
        <p className="preview-text">
          {shown}
          {folded && <>… <button className="linklike" onClick={() => setOpen(true)}>more</button></>}
        </p>
      ) : (
        <p className="preview-text muted">Your post shows here.</p>
      )}
      {image ? <img className="preview-img" src={image} alt="" referrerPolicy="no-referrer" /> : host && <div className="preview-link"><span className="muted small">{host}</span></div>}
    </figure>
  );
}
