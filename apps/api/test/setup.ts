import { applyD1Migrations, env } from 'cloudflare:test';
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
// Most tests step through the automation one run per tick; the multi-run tick has its own tests (TICK resets per file).
import { TICK } from '../src/data/automation';
Object.assign(TICK, { heavy: 1, steps: 1, spread: false });
