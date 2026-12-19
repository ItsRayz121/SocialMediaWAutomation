import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Navigate } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { AppShell } from './components/AppShell';
import { ToastProvider } from './components/Toast';
import { SessionProvider, useSession } from './lib/session';
import { Auth } from './routes/Auth';
import { Home } from './routes/Home';
import { Inbox } from './routes/Inbox';
import { Sources } from './routes/Sources';
import { DraftEditor, Studio } from './routes/Studio';
import { Prompts } from './routes/Prompts';
import { Queue } from './routes/Queue';
import { Channels } from './routes/Channels';
import { Keys } from './routes/Keys';
import { Models } from './routes/Models';
import { Soon } from './routes/Soon';
import './styles/app.css';

function Guard({ children }: { children: ReactNode }) {
  const { me, loading } = useSession();
  if (loading) return null;
  return me ? <>{children}</> : <Navigate to="/sign-in" replace />;
}

const soon = (path: string, title: string) => ({ path, element: <Soon title={title} /> });

const router = createBrowserRouter([
  { path: '/sign-in', element: <Auth mode="sign-in" /> },
  { path: '/sign-up', element: <Auth mode="sign-up" /> },
  {
    element: <Guard><AppShell /></Guard>,
    children: [
      { path: '/', element: <Home /> },
      { path: '/keys', element: <Keys /> },
      { path: '/models', element: <Models /> },
      { path: '/inbox', element: <Inbox /> },
      { path: '/sources', element: <Sources /> },
      { path: '/studio', element: <Studio /> },
      { path: '/studio/:id', element: <DraftEditor /> },
      { path: '/prompts', element: <Prompts /> },
      { path: '/queue', element: <Queue /> },
      { path: '/channels', element: <Channels /> },
      soon('/settings', 'Settings'),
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
