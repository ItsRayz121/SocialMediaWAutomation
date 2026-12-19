// SSRF guard for any URL a user gives us (custom AI base URL, RSS feed, webhook).
export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeUrlError';
  }
}

const BLOCKED_HOSTS = [/^localhost$/, /\.localhost$/, /\.local$/, /\.internal$/, /^metadata$/];

function ipv4Blocked(host: string): boolean | null {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

function ipv6Blocked(host: string): boolean | null {
  if (!host.startsWith('[')) return null;
  const h = host.slice(1, -1).toLowerCase();
  if (h === '::' || h === '::1') return true;
  if (/^f[cd]/.test(h) || /^fe[89ab]/.test(h) || /^ff/.test(h)) return true;
  const mapped = h.match(/^::ffff:(.+)$/);
  if (mapped) {
    const tail = mapped[1]!;
    if (tail.includes('.')) return ipv4Blocked(tail) ?? true;
    return true; // hex-form mapped address: block, never needed
  }
  return false;
}

export function assertPublicUrl(raw: string, opts: { allowHttp?: boolean } = {}): void {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError('Not a valid URL.');
  }
  if (url.protocol !== 'https:' && !(opts.allowHttp && url.protocol === 'http:')) {
    throw new UnsafeUrlError('Only https URLs are allowed.');
  }
  if (url.username || url.password) throw new UnsafeUrlError('URLs with credentials are not allowed.');
  const host = url.hostname.toLowerCase();
  const v6 = ipv6Blocked(host);
  if (v6 !== null) {
    if (v6) throw new UnsafeUrlError('Private address not allowed.');
    return;
  }
  const v4 = ipv4Blocked(host);
  if (v4) throw new UnsafeUrlError('Private address not allowed.');
  if (v4 === null && BLOCKED_HOSTS.some((re) => re.test(host))) throw new UnsafeUrlError('Private host not allowed.');
}

/** For an address a hostname resolved to (Node fetcher). Anything unparseable counts as private. */
export function isPrivateIp(ip: string): boolean {
  if (ip.includes(':')) return ipv6Blocked(`[${ip}]`) ?? true;
  return ipv4Blocked(ip) ?? true;
}
