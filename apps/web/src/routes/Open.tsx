import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Offline } from '../components/Offline';
import { api } from '../lib/api';
import { useSession } from '../lib/session';
import { telegramInitData, telegramPerson } from '../lib/telegram';

/** Where the bot's buttons land (/open?to=/settings): signs this Telegram person in (making their account the first time), then shows that screen. */
export function Open() {
  const { me, loading, offline, refresh } = useSession();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const tried = useRef(false);
  const want = params.get('to') ?? '/';
  const to = /^\/[\w/-]*$/.test(want) && !want.startsWith('//') ? want : '/';

  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);

  const signIn = useCallback(async () => {
    const initData = telegramInitData();
    if (!initData) throw new Error('Not in Telegram');
    await api('/api/auth/sign-in/telegram', { method: 'POST', json: { initData } });
    await refresh();
  }, [refresh]);

  useEffect(() => {
    if (loading || offline) return;
    // Two Telegram accounts on one phone share cookies. Ask which one: a session is never swapped on its own.
    const tg = telegramPerson();
    if (me) {
      if (!tried.current && me.user.telegramId && tg && me.user.telegramId !== tg.id) setAsking(true);
      else nav(to, { replace: true });
      return;
    }
    if (tried.current) return;
    tried.current = true;
    signIn().catch(() => nav('/sign-in', { replace: true }));
  }, [me, loading, offline, signIn, nav, to]);

  function change() {
    setBusy(true);
    tried.current = true;
    signIn().then(() => nav(to, { replace: true }), () => nav('/sign-in', { replace: true }));
  }

  if (offline && !me) return <Offline />;
  if (asking && me) {
    return (
      <div className="auth"><div className="panel empty">
        <h1>Which account?</h1>
        <p className="muted">You’re signed in as {me.user.email ?? me.user.name}.</p>
        <button className="btn btn-primary" disabled={busy} onClick={change}>{busy ? 'Opening…' : `Switch to ${telegramPerson()?.label}`}</button>
        <button className="btn btn-quiet" disabled={busy} onClick={() => nav(to, { replace: true })}>Stay signed in</button>
      </div></div>
    );
  }
  return <div className="auth"><p className="muted" aria-busy="true">Opening Quilark…</p></div>;
}
