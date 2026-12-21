// Running inside Telegram as a Mini App. Telegram puts signed data about who opened the app in the URL hash. We read it
// ourselves instead of loading Telegram's script: our CSP allows only our own scripts, and this is all we need.

const KEY = 'tg-app';

type Bridge = { postEvent: (type: string, data: string) => void };

/** What a Telegram app puts into the page. A normal browser has neither, and a link can't add them. */
const bridgeOf = () => (window as unknown as { TelegramWebviewProxy?: Bridge }).TelegramWebviewProxy;
const insideTelegram = () => typeof bridgeOf()?.postEvent === 'function' || 'notify' in ((window.external ?? {}) as object);

/**
 * Call once at start-up, before the router reads the URL. The signature says whose Telegram the data is, not that this
 * person is using this browser: anyone can put their own data in a link. So it only counts inside a Telegram app, once.
 */
export function captureTelegram() {
  if (!location.hash.includes('tgWebAppData=')) return;
  const all = new URLSearchParams(location.hash.slice(1)).getAll('tgWebAppData');
  history.replaceState(history.state, '', location.pathname + location.search);
  if (!insideTelegram() || all.length !== 1 || !all[0]) return;
  try { sessionStorage.setItem(KEY, all[0]); } catch { /* storage blocked: sign-in by form still works */ }
  const send = (type: string, body: unknown = {}) => { try { bridgeOf()?.postEvent(type, JSON.stringify(body)); } catch { /* older Telegram */ } };
  send('web_app_ready');
  send('web_app_expand');
  // Scrolling a long page down must not close the app.
  send('web_app_setup_swipe_behavior', { allow_vertical_swipe: false });
}

/** Telegram's signed data, or null outside Telegram. */
export function telegramInitData(): string | null {
  try { return sessionStorage.getItem(KEY); } catch { return null; }
}

/** Who that data says it is. Only for showing and comparing: the server checks the signature. */
export function telegramPerson(): { id: string; label: string } | null {
  try {
    const u = JSON.parse(new URLSearchParams(telegramInitData() ?? '').get('user') ?? '') as { id?: number; username?: string; first_name?: string };
    if (!u.id) return null;
    return { id: String(u.id), label: (u.username ? `@${u.username}` : u.first_name || 'this Telegram account').slice(0, 40) };
  } catch { return null; }
}
