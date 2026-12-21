import { PLATFORMS, type PlatformId } from '../studio/platforms';

export interface CardTheme { id: string; name: string; bg: string; ink: string; accent: string; muted: string }

// Calm, high-contrast pairs (each ink/bg pair is above 7:1).
export const CARD_THEMES: CardTheme[] = [
  { id: 'paper', name: 'Paper', bg: '#f4f6f3', ink: '#18201d', accent: '#1e6b55', muted: '#4a5550' },
  { id: 'pine', name: 'Pine', bg: '#173f33', ink: '#f4f6f3', accent: '#f3e66a', muted: '#c4d6cd' },
  { id: 'ink', name: 'Ink', bg: '#1b1d22', ink: '#f2f2ee', accent: '#8fd3c1', muted: '#b4b7bd' },
  { id: 'marker', name: 'Marker', bg: '#f3e66a', ink: '#1b1d1a', accent: '#1e6b55', muted: '#3d3f2c' },
  { id: 'brick', name: 'Brick', bg: '#7a2e22', ink: '#fbf3ee', accent: '#ffd8a8', muted: '#efcfc4' },
];

export const cardSizeFor = (p: PlatformId): [number, number] => PLATFORMS[p].image;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A headline card as a page, for the server to photograph (automations). Studio draws its own on a canvas. */
export function cardHtml(o: { title: string; kicker: string; theme?: CardTheme }): string {
  const t = o.theme ?? CARD_THEMES[1]!;
  const n = o.title.length;
  const size = n <= 50 ? 84 : n <= 90 ? 70 : n <= 140 ? 58 : 48;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>
*{box-sizing:border-box;margin:0}body{width:1200px;height:675px;padding:64px;background:${t.bg};color:${t.ink};font-family:Inter,"Helvetica Neue",Arial,"Noto Sans",sans-serif;overflow:hidden}
div{height:100%;padding-left:40px;border-left:8px solid ${t.accent};display:flex;flex-direction:column;justify-content:space-between}
p{font-size:32px;font-weight:600;color:${t.accent}}h1{font-size:${size}px;line-height:1.14;letter-spacing:-.02em;font-weight:700;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:6;overflow:hidden}
</style></head><body><div><p>${esc(o.kicker)}</p><h1 dir="auto">${esc(o.title.slice(0, 300))}</h1></div></body></html>`;
}

/** Word wrap for canvas text. `measure` returns the drawn width of a string. */
export function wrapText(text: string, measure: (s: string) => number, maxWidth: number, maxLines: number): string[] {
  const out: string[] = [];
  const pushWord = (line: string, word: string): string => {
    const tryLine = line ? `${line} ${word}` : word;
    if (measure(tryLine) <= maxWidth) return tryLine;
    if (line) out.push(line);
    // A word wider than the line is split by characters.
    let rest = word;
    while (measure(rest) > maxWidth && rest.length > 1) {
      let n = rest.length - 1;
      while (n > 1 && measure(rest.slice(0, n)) > maxWidth) n--;
      out.push(rest.slice(0, n));
      rest = rest.slice(n);
    }
    return rest;
  };
  for (const para of text.split('\n')) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    let line = '';
    for (const w of words) line = pushWord(line, w);
    if (line) out.push(line);
  }
  if (out.length <= maxLines) return out;
  const kept = out.slice(0, maxLines);
  let last = kept[maxLines - 1]!;
  while (last && measure(`${last}…`) > maxWidth) last = last.slice(0, -1).trimEnd();
  kept[maxLines - 1] = `${last}…`;
  return kept;
}
