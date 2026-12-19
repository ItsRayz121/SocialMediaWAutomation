// Registers the companion bot's webhook after a deploy.
// Usage (values come from your shell, never from files in the repo):
//   TG_BOT_TOKEN=... TG_WEBHOOK_SECRET=... node scripts/telegram-webhook.mjs https://your-app.example
const app = process.argv[2];
const token = process.env.TG_BOT_TOKEN;
const secret = process.env.TG_WEBHOOK_SECRET;

if (!app || !/^https:\/\//.test(app)) throw new Error('Pass the app address, starting with https://');
if (!token || !secret) throw new Error('Set TG_BOT_TOKEN and TG_WEBHOOK_SECRET in the environment.');
if (!/^[A-Za-z0-9_-]{32,256}$/.test(secret)) throw new Error('TG_WEBHOOK_SECRET must be 32–256 letters, digits, _ or -.');

async function call(method, body) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json();
  // Print only Telegram's description, never the token.
  console.log(method, data.ok ? 'ok' : `failed: ${String(data.description).replaceAll(token, '[token]')}`);
  if (!data.ok) process.exitCode = 1;
}

await call('setWebhook', {
  url: `${app.replace(/\/+$/, '')}/api/telegram/webhook`,
  secret_token: secret,
  allowed_updates: ['message', 'callback_query'],
  drop_pending_updates: true,
});
await call('setMyCommands', {
  commands: [
    { command: 'start', description: 'Link this chat' },
    { command: 'stop', description: 'Unlink this chat' },
    { command: 'help', description: 'What this bot does' },
  ],
});
