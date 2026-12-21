import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, SESSION_LOST, type Me } from './api';

interface SessionCtx {
  me: Me | null;
  loading: boolean;
  /** The server couldn't be reached, so we don't know whether anyone is signed in. Never treat it as signed out. */
  offline: boolean;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
}
const Ctx = createContext<SessionCtx | null>(null);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A stuck connection gives up after this, so the app retries instead of showing nothing. */
const patience = () => ({ signal: AbortSignal.timeout(10_000) });

async function whoAmI(): Promise<Me | null> {
  // Ask the auth server first: it answers 200 + null when signed out, so visitors see no 401 in the console.
  const s = await api<{ session?: unknown } | null>('/api/auth/get-session', patience()).catch(() => undefined);
  if (s === null) return null;
  try {
    return await api<Me>('/api/me', patience());
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return null;
    throw e;
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState(false);
  const refresh = useCallback(async () => {
    try {
      setMe(await whoAmI().catch(async () => { await wait(1200); return whoAmI(); })); // one retry rides out a blip
      setOffline(false);
    } catch {
      setOffline(true);
    } finally {
      setLoading(false);
    }
  }, []);
  const signOut = useCallback(async () => {
    await api('/api/auth/sign-out', { method: 'POST', json: {} }).catch(() => undefined);
    setMe(null);
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  // A call answered "sign in required": check once, so an ended session goes to sign-in instead of failing silently.
  useEffect(() => {
    const check = () => void refresh();
    window.addEventListener(SESSION_LOST, check);
    return () => window.removeEventListener(SESSION_LOST, check);
  }, [refresh]);
  useEffect(() => {
    if (!offline) return;
    const back = () => void refresh();
    window.addEventListener('online', back);
    // Keep trying while the "Can't connect" screen is up, so it clears by itself.
    const again = window.setInterval(() => { if (!document.hidden) back(); }, 15_000);
    return () => { window.removeEventListener('online', back); window.clearInterval(again); };
  }, [offline, refresh]);
  return <Ctx.Provider value={{ me, loading, offline, refresh, signOut }}>{children}</Ctx.Provider>;
}

export function useSession() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession outside provider');
  return v;
}
