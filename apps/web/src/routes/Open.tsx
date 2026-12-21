import { useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Offline } from '../components/Offline';
import { api } from '../lib/api';
import { useSession } from '../lib/session';
import { telegramInitData, telegramUserId } from '../lib/telegram';

/** Where the bot's buttons land (/open?to=/settings): signs this Telegram person in (making their account the first time), then shows that screen. */
export function Open() {
  const { me, loading, offline, refresh } = useSession();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const tried = useRef(false);
  const want = params.get('to') ?? '/';
  const to = /^\/[\w/-]*$/.test(want) && !want.startsWith('//') ? want : '/';

  useEffect(() => {
    if (loading || offline) return;
    // Two Telegram accounts on one phone share cookies: never show one person the other's account.
    const tg = telegramUserId();
    const other = !!me?.user.telegramId && !!tg && me.user.telegramId !== tg;
    if (me && (!other || tried.current)) { nav(to, { replace: true }); return; }
    if (tried.current) return;
    tried.current = true;
    const initData = telegramInitData();
    const signIn = initData ? api('/api/auth/sign-in/telegram', { method: 'POST', json: { initData } }).then(refresh) : Promise.reject(new Error('Not in Telegram'));
    signIn.catch(() => nav(me ? to : '/sign-in', { replace: true }));
  }, [me, loading, offline, refresh, nav, to]);

  if (offline && !me) return <Offline />;
  return <div className="auth"><p className="muted" aria-busy="true">Opening Quilark…</p></div>;
}
