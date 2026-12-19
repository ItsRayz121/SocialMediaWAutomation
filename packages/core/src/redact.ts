// Remove secrets, and long fragments of them, from any text we return or log.
const MIN_FRAGMENT = 8;

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (!secret || secret.length < MIN_FRAGMENT) continue;
    out = out.split(secret).join('[redacted]');
    // Any run of >= MIN_FRAGMENT consecutive chars of the secret (prefix, suffix or middle).
    const pieces = new Set<string>();
    for (let i = 0; i + MIN_FRAGMENT <= secret.length; i++) pieces.add(secret.slice(i, i + MIN_FRAGMENT));
    for (const p of pieces) {
      const re = new RegExp(`\\S*${escape(p)}\\S*`, 'g');
      out = out.replace(re, '[redacted]');
    }
  }
  return out;
}
