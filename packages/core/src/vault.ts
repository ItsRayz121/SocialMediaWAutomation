// AES-256-GCM encryption for user secrets (API keys, OAuth tokens).
// Format: v<keyVersion>.<ivBase64>.<ciphertextBase64>

const b64 = {
  enc(bytes: Uint8Array): string {
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s);
  },
  dec(str: string): Uint8Array<ArrayBuffer> {
    const s = atob(str);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  },
};

async function importKey(masterKeyB64: string): Promise<CryptoKey> {
  const raw = b64.dec(masterKeyB64);
  if (raw.length !== 32) throw new Error('Master key must be 32 bytes (base64).');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encryptSecret(plain: string, masterKeyB64: string, keyVersion = 1): Promise<string> {
  const key = await importKey(masterKeyB64);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plain)));
  return `v${keyVersion}.${b64.enc(iv)}.${b64.enc(ct)}`;
}

export async function decryptSecret(blob: string, keys: Record<number, string>): Promise<string> {
  const [v, ivB64, ctB64] = blob.split('.');
  const version = Number(v?.slice(1));
  const masterKeyB64 = keys[version];
  if (!masterKeyB64 || !ivB64 || !ctB64) throw new Error('Cannot decrypt: unknown key version or bad format.');
  const key = await importKey(masterKeyB64);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64.dec(ivB64) }, key, b64.dec(ctB64));
  return new TextDecoder().decode(plain);
}

export function maskSecret(s: string): string {
  if (s.length < 10) return '••••';
  return `${s.slice(0, 3)}…${s.slice(-4)}`;
}
