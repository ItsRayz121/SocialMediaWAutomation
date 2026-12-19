// Feed text is untrusted. We never render feed HTML: everything becomes plain text here.

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–',
  hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©',
  reg: '®', trade: '™', euro: '€', pound: '£', yen: '¥', middot: '·', bull: '•',
  laquo: '«', raquo: '»', deg: '°', times: '×', eacute: 'é', egrave: 'è',
  aacute: 'á', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', uuml: 'ü',
  ouml: 'ö', auml: 'ä', ccedil: 'ç', szlig: 'ß',
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '';
      return String.fromCodePoint(code);
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

function stripTags(s: string): string {
  return s
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|iframe|noscript|template|svg|object)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<(script|style|iframe|noscript|template|svg|object)\b[\s\S]*$/gi, ' ')
    .replace(/<\/?[a-z!/][^>]*>/gi, ' ');
}

/** HTML or text → safe plain text. Runs twice so entity-encoded markup is also removed. */
export function toPlainText(input: string): string {
  const once = decodeEntities(stripTags(input));
  const twice = /<[a-z!/]/i.test(once) ? decodeEntities(stripTags(once)) : once;
  return twice.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
}

export function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > max * 0.5 ? cut.slice(0, sp) : cut).replace(/[\s,.;:–—-]+$/, '')}…`;
}

export function safeHttpUrl(raw: string | undefined | null, base?: string): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(decodeEntities(raw.trim()), base);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}
