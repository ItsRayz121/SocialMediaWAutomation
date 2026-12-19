import { defineConfig } from 'vitest/config';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';

export default defineConfig(async () => {
  const migrations = await readD1Migrations('./migrations');
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            // Test-only throwaway values, generated per run.
            VAULT_KEY: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64'),
            INGEST_SECRET: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64'),
            BETTER_AUTH_SECRET: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64'),
            // Fake companion bot, only ever answered by stubbed fetch.
            TG_BOT_TOKEN: '999999999:TESTBOTTOKENxxxxxxxxxxxxxxxxxxxxxxx',
            TG_WEBHOOK_SECRET: Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('hex'),
            TG_BOT_USERNAME: 'quilark_test_bot',
          },
        },
      }),
    ],
    test: { setupFiles: ['./test/setup.ts'] },
  };
});
