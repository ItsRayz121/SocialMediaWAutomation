import { lazy, StrictMode, Suspense, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Navigate, useLocation } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { AppShell } from './components/AppShell';
import { ToastProvider } from './components/Toast';
import { SessionProvider, useSession } from './lib/session';
import { Auth } from './routes/Auth';
import { Home } from './routes/Home';
import './styles/app.css';

const Landing = lazy(() => import('./routes/Landing').then((m) => ({ default: m.Landing })));

function Guard({ children }: { children: ReactNode }) {
  const { me, loading } = useSession();
  const { pathname } = useLocation();
  if (loading) return null;
  if (me) return <>{children}</>;
  // Signed-out visitors get the landing page at "/", sign-in everywhere else.
  return pathname === '/' ? <Suspense fallback={null}><Landing /></Suspense> : <Navigate to="/sign-in" replace />;
}

// Each screen loads on first visit; Home and sign-in ship in the main chunk.
const page = (load: () => Promise<Record<string, unknown>>, name: string) => async () => ({ Component: (await load())[name] as () => ReactNode });

const router = createBrowserRouter([
  { path: '/sign-in', element: <Auth mode="sign-in" /> },
  { path: '/sign-up', element: <Auth mode="sign-up" /> },
  { path: '/privacy', lazy: page(() => import('./routes/Legal'), 'Privacy') },
  { path: '/terms', lazy: page(() => import('./routes/Legal'), 'Terms') },
  { path: '/data-deletion', lazy: page(() => import('./routes/Legal'), 'DataDeletion') },
  { path: '/help', lazy: page(() => import('./routes/Help'), 'Help') },
  {
    element: <Guard><AppShell /></Guard>,
    children: [
      { path: '/', element: <Home /> },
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
