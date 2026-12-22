import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  localMinutes, nextAllowed, inQuiet, isTimeZone, validateRule, parseCallback, callbackData, approvalKeyboard, chatText, postKeyboard, approvalText,
  tgCall, TelegramError, parseStart, hhmm,
} from '../src/index';

afterEach(() => vi.unstubAllGlobals());

const TG = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0';
// 2026-12-19 12:00 UTC
const NOON = Date.UTC(2026, 11, 19, 12, 0, 0);

describe('quiet hours', () => {
  it('reads local minutes in a time zone', () => {
    expect(localMinutes(NOON, 'UTC')).toBe(720);
    expect(localMinutes(NOON, 'Asia/Karachi')).toBe(17 * 60); // UTC+5
    expect(localMinutes(NOON, 'America/New_York')).toBe(7 * 60); // UTC-5 in December
  });

  it('knows real zones', () => {
    expect(isTimeZone('Europe/Berlin')).toBe(true);
    expect(isTimeZone('Mars/Base')).toBe(false);
    expect(isTimeZone('')).toBe(false);
  });

  it('detects quiet windows, including ones that wrap midnight', () => {
    expect(inQuiet(720, { start: 600, end: 780 })).toBe(true);
    expect(inQuiet(780, { start: 600, end: 780 })).toBe(false); // end is exclusive
    expect(inQuiet(23 * 60, { start: 22 * 60, end: 7 * 60 })).toBe(true);
    expect(inQuiet(3 * 60, { start: 22 * 60, end: 7 * 60 })).toBe(true);
    expect(inQuiet(12 * 60, { start: 22 * 60, end: 7 * 60 })).toBe(false);
    expect(inQuiet(500, null)).toBe(false);
    expect(inQuiet(500, { start: 300, end: 300 })).toBe(false); // same start and end = off
  });

  it('moves a time out of quiet hours to the end of the window', () => {
    // 12:00 UTC is inside 11:00–14:00 → 14:00 the same day
    expect(nextAllowed(NOON, { start: 660, end: 840 }, 'UTC')).toBe(Date.UTC(2026, 11, 19, 14, 0));
    // Karachi 17:00 inside 16:00–08:00 → next day 08:00 local = 03:00 UTC
    expect(nextAllowed(NOON, { start: 960, end: 480 }, 'Asia/Karachi')).toBe(Date.UTC(2026, 11, 20, 3, 0));
    // not quiet → unchanged
    expect(nextAllowed(NOON, { start: 0, end: 60 }, 'UTC')).toBe(NOON);
    expect(nextAllowed(NOON, null, 'UTC')).toBe(NOON);
  });

  it('formats minutes as HH:MM', () => {
    expect(hhmm(0)).toBe('00:00');
    expect(hhmm(22 * 60 + 5)).toBe('22:05');
  });
});

describe('rules', () => {
  const base = { name: 'AI news', channelIds: ['ch_1'], promptId: 'news-summary', include: 'ai, openai', mode: 'approve', tz: 'UTC' };

  it('accepts a minimal rule and fills defaults', () => {
    const r = validateRule(base);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rule).toMatchObject({
      name: 'AI news', enabled: true, sourceIds: [], include: ['ai', 'openai'], exclude: [], channelIds: ['ch_1'],
      mode: 'approve', dailyCap: 3, quiet: null, tz: 'UTC', maxSlop: 30,
    });
  });

  it('refuses bad input with a short reason', () => {
    const bad = (over: Record<string, unknown>) => { const r = validateRule({ ...base, ...over }); return r.ok ? '' : r.error; };
    expect(bad({ name: '' })).toMatch(/name/i);
    expect(bad({ channelIds: [] })).toMatch(/channel/i);
    expect(bad({ channelIds: ['a', 'b', 'c', 'd', 'e', 'f'] })).toMatch(/channel/i);
    expect(bad({ mode: 'yolo' })).toMatch(/mode/i);
    expect(bad({ dailyCap: 0 })).toMatch(/day/i);
    expect(bad({ dailyCap: 51 })).toMatch(/day/i);
    expect(bad({ dailyCap: 50 })).toBe('');
    expect(bad({ tz: 'Nowhere/Land' })).toMatch(/time zone/i);
    expect(bad({ quietStart: 1500, quietEnd: 60 })).toMatch(/quiet/i);
    expect(bad({ maxSlop: 101 })).toMatch(/slop/i);
    expect(bad({ promptId: '' })).toMatch(/prompt/i);
  });

  it('keeps quiet hours when both ends are set', () => {
    const r = validateRule({ ...base, quietStart: 22 * 60, quietEnd: 7 * 60 });
    expect(r.ok && r.rule.quiet).toEqual({ start: 1320, end: 420 });
  });
});

describe('telegram helpers', () => {
  it('round-trips callback data within 64 bytes', () => {
    const id = `ar_${'a'.repeat(32)}`;
    const d = callbackData('ok', id);
    expect(new TextEncoder().encode(d).length).toBeLessThanOrEqual(64);
    expect(parseCallback(d)).toEqual({ action: 'ok', id });
    expect(parseCallback('nope')).toBeNull();
    expect(parseCallback('zz:ar_1')).toBeNull();
    expect(parseCallback(`ok:${'x'.repeat(80)}`)).toBeNull();
  });

  it('builds the approval keyboard, with Edit only for https app links', () => {
    const kb = approvalKeyboard('ar_1', 'dr_1', 'https://app.example');
    const labels = kb.inline_keyboard.flat().map((b: any) => b.text);
    expect(labels).toEqual(['Approve', 'In 1 hour', 'Copy', 'Regenerate', 'Unslop', 'Edit', 'Skip']);
    expect(kb.inline_keyboard.flat().find((b: any) => b.text === 'Edit')).toMatchObject({ web_app: { url: 'https://app.example/open?to=%2Fstudio%2Fdr_1' } });
    const local = approvalKeyboard('ar_1', 'dr_1', 'http://localhost:8787');
    expect(local.inline_keyboard.flat().map((b: any) => b.text)).not.toContain('Edit');
    expect(approvalKeyboard('ar_1', 'dr_1', 'https://app.example', 'x', 'https://s.example/a').inline_keyboard[2]!.map((b: any) => b.text)).toEqual(['Edit', 'Read story', 'Skip']);
  });

  it('copies short text straight from the button, and asks the bot for long text', () => {
    expect(postKeyboard('po_1', 'dr_1', 'https://app.example', 'x', 'https://news.example/a').inline_keyboard[1]).toMatchObject([{ text: 'Edit' }, { text: 'Read story', url: 'https://news.example/a' }]);
    expect(JSON.stringify(postKeyboard('po_1', 'dr_1', 'https://app.example', 'x', 'javascript:alert(1)'))).not.toContain('Read story');
    const copy = (text: string) => postKeyboard('po_1', 'dr_1', 'https://app.example', text).inline_keyboard[0]![0];
    expect(copy('x'.repeat(256))).toEqual({ text: 'Copy', copy_text: { text: 'x'.repeat(256) } });
    expect(copy('x'.repeat(257))).toEqual({ text: 'Copy', callback_data: 'pc:po_1' });
  });

  it('writes a plain-text approval message that fits Telegram', () => {
    const t = approvalText({ rule: 'AI news', title: 'Big story', text: 'x'.repeat(5000), slop: 12, platforms: ['x', 'bluesky'], url: 'https://s.example/a' });
    expect(t.length).toBeLessThanOrEqual(4096);
    expect(t).toContain('AI news');
    expect(t).toContain('Big story');
    expect(t).toContain('Slop 12');
    expect(t).toContain('X, Bluesky');
    const s = approvalText({ rule: 'R', title: 'T', text: 'News here https://s.example/a', slop: 0, platforms: ['x'], url: 'https://s.example/a' });
    expect(s).not.toContain('https://');
  });

  it('parses /start codes', () => {
    expect(parseStart('/start ABCD2345EF')).toBe('ABCD2345EF');
    expect(parseStart('/start@MyBot ABCD2345EF')).toBe('ABCD2345EF');
    expect(parseStart('/start')).toBe('');
    expect(parseStart('hello')).toBeNull();
  });

  it('calls the Bot API and never leaks the token in errors', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      calls.push(String(u));
      return new Response(JSON.stringify({ ok: false, description: `Unauthorized for bot${TG}` }), { status: 401 });
    }));
    const err = await tgCall(TG, 'sendMessage', { chat_id: 1, text: 'hi' }).catch((e) => e);
    expect(err).toBeInstanceOf(TelegramError);
    expect(err.message).not.toContain(TG);
    expect(calls[0]).toBe(`https://api.telegram.org/bot${TG}/sendMessage`);
  });

  it('returns the result on success', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, result: { message_id: 9 } }))));
    expect(await tgCall(TG, 'sendMessage', { chat_id: 1, text: 'hi' })).toEqual({ message_id: 9 });
  });
});

describe('chatText', () => {
  it('drops links and image credits, keeps the words', () => {
    const post = 'Bitcoin tops $100k.\n\nRead more: https://news.example/a?x=1\nETFs saw inflows (https://t.co/x).\n\nImage: news.example\nPhoto: Ann Lee / Unsplash (Unsplash License)';
    expect(chatText(post)).toBe('Bitcoin tops $100k.\n\nETFs saw inflows.');
    expect(chatText('Plain post, no links.')).toBe('Plain post, no links.');
    expect(chatText('Image / Openverse (CC BY 4.0)')).toBe('');
    expect(chatText('Line one www.site.com end\nImage: is a word here')).toBe('Line one end\nImage: is a word here');
  });
  it('copies the clean text from the Copy button', () => {
    expect(postKeyboard('po_1', 'dr_1', 'https://app.example', 'Hi https://a.example').inline_keyboard[0]![0]!.copy_text).toEqual({ text: 'Hi' });
  });
});
