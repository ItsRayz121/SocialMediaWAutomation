import { runOnce } from './run';
import { nodeFetchText } from './safe-fetch';

const base = (process.env.INGEST_URL ?? '').replace(/\/+$/, '');
const secret = process.env.INGEST_SECRET ?? '';

if (!base || !secret) {
  console.log('fetcher not configured (INGEST_URL / INGEST_SECRET); nothing to do');
  process.exit(0);
}

runOnce({
  base,
  secret,
  fetchText: (url, headers) => nodeFetchText(url, { headers }),
  request: async (method, url, headers, body) => {
    const res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(30_000) });
    return { status: res.status, text: await res.text() };
  },
  log: (m) => console.log(m),
}).catch((e) => {
  // Message only: never print request bodies or headers.
  console.error('fetcher failed:', e instanceof Error ? e.message : 'error');
  process.exit(1);
});
