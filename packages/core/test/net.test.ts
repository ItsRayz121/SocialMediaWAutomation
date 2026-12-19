import { describe, it, expect } from 'vitest';
import { assertPublicUrl, UnsafeUrlError } from '../src/net';

const blocked = [
  'http://api.example.com',
  'https://127.0.0.1',
  'https://10.0.0.5/v1',
  'https://172.16.3.4',
  'https://192.168.1.1',
  'https://169.254.169.254/latest',
  'https://100.64.0.1',
  'https://0.0.0.0',
  'https://[::1]',
  'https://[fd00::1]',
  'https://[fe80::1]',
  'https://[::ffff:127.0.0.1]',
  'https://localhost:8080',
  'https://printer.local',
  'https://metadata.google.internal',
  'ftp://example.com',
  'not a url',
  'https://user:pass@example.com',
];
const allowed = ['https://api.openai.com/v1', 'https://openrouter.ai/api/v1', 'https://8.8.8.8'];

describe('assertPublicUrl', () => {
  for (const u of blocked) it(`blocks ${u}`, () => expect(() => assertPublicUrl(u)).toThrow(UnsafeUrlError));
  for (const u of allowed) it(`allows ${u}`, () => expect(() => assertPublicUrl(u)).not.toThrow());
  it('allows http only when asked', () => {
    expect(() => assertPublicUrl('http://example.com/feed', { allowHttp: true })).not.toThrow();
  });
});
