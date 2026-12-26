import { lazy, StrictMode, Suspense, useEffect, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Navigate, useLocation } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { ToastProvider } from './components/Toast';
import { SessionProvider, useSession } from './lib/session';
import { Offline } from './components/Offline';
import { UpdateBar } from './components/UpdateBar';
import { captureTelegram } from './lib/telegram';
import { watchForUpdates } from './lib/update';
import './styles/app.css';

captureTelegram(); // before the router reads the URL
watchForUpdates();

// The app shell, Home and sign-in load on demand. Signed-out visitors to "/" never get here: the Worker serves
// them the prebuilt landing page (landing.html) instead.
const AppShell = lazy(() => import('./components/AppShell').then((m) => ({ default: m.AppShell })));
const Home = lazy(() => import('./routes/Home').then((m) => ({ default: m.Home })));
const Auth = lazy(() => import('./routes/Auth').then((m) => ({ default: m.Auth })));

function Guard({ children }: { children: ReactNode }) {
  const { me, loading, offline } = useSession();
  const { pathname } = useLocation();
  if (loading) return null;
  if (me) return <Suspense fallback={null}>{children}</Suspense>;
  if (offline && !me) return <Offline />; // someone mid-draft keeps their screen
  // Signed-out visitors get the landing page at "/", sign-in everywhere else.
  return pathname === '/' ? <ToLanding /> : <Navigate to="/sign-in" replace />;
}

/**
 * Signed out at "/" inside the app (just signed out, or the session ended): reload so the Worker serves the landing
 * page. It picks by cookie, so a leftover cookie is cleared first; if the reload still lands here, go to sign-in.
 */
function ToLanding() {
  const { signOut } = useSession();
  // A timestamp, not a flag: it can't stick, and StrictMode's double render reads the same answer.
  const last = Number(sessionStorage.getItem('lp-reload') ?? 0);
  const tried = Date.now() - last < 10_000;
  useEffect(() => {
    if (tried) return;
    sessionStorage.setItem('lp-reload', String(Date.now()));
    void signOut().finally(() => location.replace('/'));
  }, [tried, signOut]);
  return tried ? <Navigate to="/sign-in" replace /> : null;
}

const Blank = () => null;

// Each screen loads on first visit.
const page = (load: () => Promise<Record<string, unknown>>, name: string) => async () => ({ Component: (await load())[name] as () => ReactNode });

const router = createBrowserRouter([
  { path: '/sign-in', element: <Suspense fallback={null}><Auth mode="sign-in" /></Suspense> },
  { path: '/sign-up', element: <Suspense fallback={null}><Auth mode="sign-up" /></Suspense> },
  { path: '/forgot-password', lazy: page(() => import('./routes/Auth'), 'ForgotPassword') },
  { path: '/reset-password', lazy: page(() => import('./routes/Auth'), 'ResetPassword') },
  { path: '/open', lazy: page(() => import('./routes/Open'), 'Open') },
  { path: '/privacy', lazy: page(() => import('./routes/Legal'), 'Privacy') },
  { path: '/terms', lazy: page(() => import('./routes/Legal'), 'Terms') },
  { path: '/data-deletion', lazy: page(() => import('./routes/Legal'), 'DataDeletion') },
  { path: '/help', lazy: page(() => import('./routes/Help'), 'Help') },
  { path: '/help/guides/:slug', lazy: page(() => import('./routes/Guide'), 'Guide') },
  {
    element: <Guard><AppShell /></Guard>,
    HydrateFallback: Blank, // nothing to show while a lazy screen loads on first paint
    children: [
      // Component-level lazy, not route-level: a route's lazy() runs on match, before Guard knows the visitor is signed out.
      { path: '/', element: <Suspense fallback={null}><Home /></Suspense> },
      { path: '/keys', lazy: page(() => import('./routes/Keys'), 'Keys') },
      { path: '/models', lazy: page(() => import('./routes/Models'), 'Models') },
      { path: '/inbox', lazy: page(() => import('./routes/Inbox'), 'Inbox') },
      { path: '/sources', lazy: page(() => import('./routes/Sources'), 'Sources') },
      { path: '/studio', lazy: page(() => import('./routes/Studio'), 'Studio') },
      { path: '/studio/:id', lazy: page(() => import('./routes/Studio'), 'DraftEditor') },
      { path: '/prompts', lazy: page(() => import('./routes/Prompts'), 'Prompts') },
      { path: '/queue', lazy: page(() => import('./routes/Queue'), 'Queue') },
      { path: '/channels', lazy: page(() => import('./routes/Channels'), 'Channels') },
      { path: '/automations', lazy: page(() => import('./routes/Automations'), 'Automations') },
      { path: '/flow', lazy: page(() => import('./routes/Flow'), 'Flow') },
      { path: '/activity', lazy: page(() => import('./routes/Activity'), 'Activity') },
      { path: '/settings', lazy: page(() => import('./routes/Settings'), 'Settings') },
      { path: '/admin', lazy: page(() => import('./routes/Admin'), 'Admin') },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SessionProvider>
      <ToastProvider>
        <RouterProvider router={router} />
        <UpdateBar />
      </ToastProvider>
    </SessionProvider>
  </StrictMode>,
);
