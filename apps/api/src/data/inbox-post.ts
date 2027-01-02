import { chatText, countFor, lintText, PLATFORMS, postKeyboard, ProviderError, publishText, tgCall, voiceUsesEmoji, wordLimit, type PlatformId } from '@autopilot/core';
import type { Env } from '../env';
import { now } from '../ids';
import { getStyle } from '../routes/studio';
import { getVoice } from '../routes/voices';
import { ALREADY_CLEAN, NO_BETTER, storyCost, unslopOnce, writeVariants } from './automation';
import { isInbox, withCredits, type ChannelRow, type MediaRow, type PostRow } from './queue';
import { appUrl } from './telegram';

const CAPTION_MAX = 1024;
// Drafts written by hand in Studio may have no prompt.
const DEFAULT_PROMPT = 'news-summary';

/**
 * Regenerate and Unslop under a post in the user's own chat. The message changes in place and its picture stays; when
 * it can't be edited (the new text is too long for a caption), the new version arrives as its own message.
 * Returns what to tell the user when nothing changed, or null.
 */
export async function rewritePost(
  env: Env, ws: string, postId: string, how: 'regenerate' | 'unslop', msg: { chatId: string | number; messageId?: number; photo: boolean },
): Promise<string | null> {
  const p = await env.DB.prepare("SELECT * FROM post WHERE id = ? AND workspace_id = ? AND status = 'sent'").bind(postId, ws).first<PostRow>();
  const ch = p && await env.DB.prepare('SELECT kind, config_json FROM channel WHERE id = ?').bind(p.channel_id).first<Pick<ChannelRow, 'kind' | 'config_json'>>();
  if (!p || !ch || !isInbox(ch)) return 'That post is gone.';
  const d = await env.DB.prepare('SELECT variants_json, platforms_json, media_json, source_title, source_url, source_summary, prompt_id FROM draft WHERE id = ? AND workspace_id = ?').bind(p.draft_id, ws)
    .first<{ variants_json: string; platforms_json: string; media_json: string; source_title: string | null; source_url: string | null; source_summary: string | null; prompt_id: string | null }>();
  if (!d) return 'Its draft was deleted.';
  const platform = p.platform;
  const variants = JSON.parse(d.variants_json) as Record<string, string>;
  // Written by an automation: its copied style, if it has one.
  const voiceId = (await env.DB.prepare('SELECT u.voice_id FROM automation_run r JOIN rule u ON u.id = r.rule_id WHERE r.draft_id = ? LIMIT 1').bind(p.draft_id).first<{ voice_id: string | null }>())?.voice_id ?? null;
  let text: string;
  try {
    if (how === 'regenerate') {
      if (!d.source_title) return 'There’s no story behind this post to write from. Tap Edit to change it.';
      const item = { title: d.source_title, summary: d.source_summary ?? '', url: d.source_url ?? '' };
      text = (await writeVariants(env, ws, { prompt_id: d.prompt_id ?? DEFAULT_PROMPT, unslop: 1, voice_id: voiceId }, [platform], item)).variants[platform] ?? '';
      if (!text) return 'Nothing came back. Try again.';
      if (countFor(platform, text) > PLATFORMS[platform].limit) return 'The new version was too long. Try again.';
    } else {
      const current = publishText(platform, variants, JSON.parse(d.platforms_json) as PlatformId[])?.text;
      if (!current) return 'Its text was deleted.';
      const voice = await getVoice(env, ws, voiceId);
      const story = { title: d.source_title, summary: d.source_summary };
      const source = { ...story, limit: voice || !story.title ? null : wordLimit(d.prompt_id, story) };
      const { score } = lintText(current, { platform, banned: (await getStyle(env, ws)).banned, allowEmoji: voiceUsesEmoji(voice) });
      if (storyCost(score, current, source) === 0) return ALREADY_CLEAN;
      const r = await unslopOnce(env, ws, platform, current, source, voice);
      if (!r) return NO_BETTER;
      text = r.text;
    }
  } catch (e) {
    return e instanceof ProviderError ? e.message : 'Could not rewrite it. Try again.';
  }
  const ids = JSON.parse(p.media_json) as string[];
  const media = ids.length
    ? (await env.DB.prepare(`SELECT id, kind, mime, url, alt, provider, attribution FROM media WHERE workspace_id = ? AND id IN (${ids.map(() => '?').join(',')})`).bind(ws, ...ids).all<MediaRow>()).results
    : [];
  const full = withCredits(text, platform, media);
  await env.DB.batch([
    env.DB.prepare('UPDATE draft SET variants_json = json_set(variants_json, ?, ?), revision = revision + 1, updated_at = ? WHERE id = ?').bind(`$."${platform}"`, text, now(), p.draft_id),
    env.DB.prepare('UPDATE post SET text = ?, updated_at = ? WHERE id = ?').bind(full, now(), p.id),
  ]);

  const token = env.TG_BOT_TOKEN!;
  const shown = chatText(full) || full;
  const common = { chat_id: msg.chatId, reply_markup: postKeyboard(p.id, p.draft_id, appUrl(env), shown, d.source_url) };
  if (msg.messageId && (!msg.photo || shown.length <= CAPTION_MAX)) {
    try {
      await tgCall(token, msg.photo ? 'editMessageCaption' : 'editMessageText', { ...common, message_id: msg.messageId, ...(msg.photo ? { caption: shown } : { text: shown.slice(0, 4096) }) });
      return null;
    } catch { /* too old or unchanged: send it as a new message */ }
  }
  await tgCall(token, 'sendMessage', { ...common, text: shown.slice(0, 4096) });
  return null;
}
