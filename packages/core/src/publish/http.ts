import { redact } from '../redact';

export class PublishError extends Error {
  constructor(public status: number, message: string, public retryable: boolean) {
    super(message);
    this.name = 'PublishError';
  }
}

// ---------- transport ----------

const TIMEOUT_MS = 20_000;

export async function send(url: string, init: RequestInit, secrets: string[], opts: { redirect?: boolean; onHeaders?: (h: Headers) => void } = {}): Promise<any> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, redirect: opts.redirect === false ? 'manual' : init.redirect, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new PublishError(0, redact(`Could not reach the service: ${e instanceof Error ? e.message : 'network error'}`, secrets), true);
  }
  if (res.status >= 300 && res.status < 400) throw new PublishError(res.status, 'The address redirected. Use the final address.', false);
  opts.onHeaders?.(res.headers);
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok || (data && typeof data === 'object' && data.ok === false)) {
    const raw = typeof data === 'object' && data
      ? data.description ?? data.error_description ?? data.error?.message ?? data.message ?? data.detail ?? data.error ?? data.title
      : data;
    const msg = redact(String(raw || `HTTP ${res.status}`).slice(0, 300), secrets);
    throw new PublishError(res.status, msg, res.status === 429 || res.status >= 500);
  }
  return data;
}

