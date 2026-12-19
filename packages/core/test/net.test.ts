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

import { isPrivateIp } from '../src/net';
describe('isPrivateIp (resolved addresses)', () => {
  it('blocks private, loopback, link-local, mapped and unparseable addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.0.1', '172.16.5.5', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', 'garbage']) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
  });
  it('allows public addresses', () => {
    for (const ip of ['93.184.216.34', '1.1.1.1', '2606:4700:4700::1111']) expect(isPrivateIp(ip), ip).toBe(false);
  });
});
