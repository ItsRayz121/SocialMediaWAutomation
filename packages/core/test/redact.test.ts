import { describe, it, expect } from 'vitest';
import { redact } from '../src/redact';

describe('redact', () => {
  const key = ['sk', 'proj', 'ABCDEFGH12345678'].join('-'); // fake, split so scanners skip it
  it('removes the full secret', () => {
    expect(redact(`bad key ${key} given`, [key])).toBe('bad key [redacted] given');
  });
  it('removes a long prefix the provider echoed', () => {
    expect(redact('Incorrect API key provided: sk-proj-ABCD****5678', [key])).not.toContain('sk-proj-ABCD');
  });
  it('removes a long suffix the provider echoed', () => {
    expect(redact('key ending EFGH12345678 invalid', [key])).not.toContain('EFGH12345678');
  });
  it('ignores empty or short secrets', () => {
    expect(redact('hello world', ['', 'ab'])).toBe('hello world');
  });
});
