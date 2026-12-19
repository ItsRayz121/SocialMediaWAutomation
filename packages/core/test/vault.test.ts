import { describe, it, expect } from 'vitest';
import { encryptSecret, decryptSecret, maskSecret } from '../src/vault';

const keyB64 = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 1)));
const otherB64 = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)));

describe('vault', () => {
  it('round-trips a secret', async () => {
    const blob = await encryptSecret('sk-test-1234567890', keyB64);
    expect(blob.startsWith('v1.')).toBe(true);
    expect(blob).not.toContain('sk-test');
    expect(await decryptSecret(blob, { 1: keyB64 })).toBe('sk-test-1234567890');
  });
  it('uses a fresh IV each time', async () => {
    const a = await encryptSecret('same', keyB64);
    const b = await encryptSecret('same', keyB64);
    expect(a).not.toBe(b);
  });
  it('rejects tampered ciphertext', async () => {
    const blob = await encryptSecret('secret-value', keyB64);
    const parts = blob.split('.');
    const ct = parts[2]!;
    const flipped = (ct[0] === 'A' ? 'B' : 'A') + ct.slice(1);
    await expect(decryptSecret(`${parts[0]}.${parts[1]}.${flipped}`, { 1: keyB64 })).rejects.toThrow();
  });
  it('rejects the wrong master key', async () => {
    const blob = await encryptSecret('secret-value', keyB64);
    await expect(decryptSecret(blob, { 1: otherB64 })).rejects.toThrow();
  });
  it('supports key versions for rotation', async () => {
    const blob = await encryptSecret('rotated', otherB64, 2);
    expect(blob.startsWith('v2.')).toBe(true);
    expect(await decryptSecret(blob, { 1: keyB64, 2: otherB64 })).toBe('rotated');
  });
  it('rejects a master key that is not 32 bytes', async () => {
    await expect(encryptSecret('x', btoa('short'))).rejects.toThrow(/32 bytes/);
  });
});

describe('maskSecret', () => {
  it('shows first 3 and last 4', () => {
    expect(maskSecret('sk-abcdefghijka9F2')).toBe('sk-…a9F2');
  });
  it('hides short secrets fully', () => {
    expect(maskSecret('abc123')).toBe('••••');
  });
});
