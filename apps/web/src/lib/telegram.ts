// Running inside Telegram as a Mini App. Telegram puts signed data about who opened the app in the URL hash. We read it
// ourselves instead of loading Telegram's script: our CSP allows only our own scripts, and this is all we need.

const KEY = 'tg-init';

type Bridge = { postEvent: (type: string, data: string) => void };

/** Call once at start-up, before the router reads the URL. */
export function captureTelegram() {
  if (!location.hash.includes('tgWebAppData=')) return;
  const data = new URLSearchParams(location.hash.slice(1)).get('tgWebAppData');
  try { if (data) sessionStorage.setItem(KEY, data); } catch { /* storage blocked: sign-in by form still works */ }
  history.replaceState(history.state, '', location.pathname + location.search);
  const bridge = (window as unknown as { TelegramWebviewProxy?: Bridge }).TelegramWebviewProxy;
  const send = (type: string, body: unknown = {}) => { try { bridge?.postEvent(type, JSON.stringify(body)); } catch { /* older Telegram */ } };
  send('web_app_ready');
  send('web_app_expand');
  // Scrolling a long page down must not close the app.
  send('web_app_setup_swipe_behavior', { allow_vertical_swipe: false });
}

/** Telegram's signed data, or null outside Telegram. */
export function telegramInitData(): string | null {
  try { return sessionStorage.getItem(KEY); } catch { return null; }
}

/** The Telegram id in that data. Only for comparing with the signed-in account: the server checks the signature. */
export function telegramUserId(): string | null {
  try { return String(JSON.parse(new URLSearchParams(telegramInitData() ?? '').get('user') ?? '').id ?? '') || null; } catch { return null; }
}
