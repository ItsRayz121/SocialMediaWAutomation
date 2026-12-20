import { lazy, StrictMode, Suspense, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Navigate, useLocation } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { ToastProvider } from './components/Toast';
import { SessionProvider, useSession } from './lib/session';
import './styles/app.css';

// A signed-out visit to "/" shows the landing page: fetch its chunk now, alongside the session check,
// instead of after it. The app shell, Home and sign-in load on demand so the landing stays light.
const loadLanding = () => import('./routes/Landing');
if (location.pathname === '/') void loadLanding();
const Landing = lazy(() => loadLanding().then((m) => ({ default: m.Landing })));
const AppShell = lazy(() => import('./components/AppShell').then((m) => ({ default: m.AppShell })));
const Home = lazy(() => import('./routes/Home').then((m) => ({ default: m.Home })));
const Auth = lazy(() => import('./routes/Auth').then((m) => ({ default: m.Auth })));

function Guard({ children }: { children: ReactNode }) {
  const { me, loading } = useSession();
  const { pathname } = useLocation();
  if (loading) return null;
  if (me) return <Suspense fallback={null}>{children}</Suspense>;
  // Signed-out visitors get the landing page at "/", sign-in everywhere else.
  return pathname === '/' ? <Suspense fallback={null}><Landing /></Suspense> : <Navigate to="/sign-in" replace />;
}

const Blank = () => null;

// Each screen loads on first visit.
const page = (load: () => Promise<Record<string, unknown>>, name: string) => async () => ({ Component: (await load())[name] as () => ReactNode });

const router = createBrowserRouter([
  { path: '/sign-in', element: <Suspense fallback={null}><Auth mode="sign-in" /></Suspense> },
  { path: '/sign-up', element: <Suspense fallback={null}><Auth mode="sign-up" /></Suspense> },
  { path: '/privacy', lazy: page(() => import('./routes/Legal'), 'Privacy') },
  { path: '/terms', lazy: page(() => import('./routes/Legal'), 'Terms') },
  { path: '/data-deletion', lazy: page(() => import('./routes/Legal'), 'DataDeletion') },
  { path: '/help', lazy: page(() => import('./routes/Help'), 'Help') },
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
      { path: '/settings', lazy: page(() => import('./routes/Settings'), 'Settings') },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SessionProvider>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </SessionProvider>
  </StrictMode>,
);
