import { Send } from 'lucide-react';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { api, ApiError, type PublicConfig } from '../lib/api';
import { useSession } from '../lib/session';
import { telegramInitData } from '../lib/telegram';

export function Auth({ mode }: { mode: 'sign-in' | 'sign-up' }) {
  const { me, refresh } = useSession();
  const nav = useNavigate();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const cfg = usePublicConfig();
  const [params] = useSearchParams();
  if (me) return <Navigate to="/" replace />;
  const up = mode === 'sign-up';
  const closed = up && cfg?.signupsOpen === false;

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const email = String(f.get('email') ?? '').trim();
    const password = String(f.get('password') ?? '');
    setBusy(true);
    setError('');
    try {
      await api(`/api/auth/${up ? 'sign-up' : 'sign-in'}/email`, {
        method: 'POST',
        json: up ? { email, password, name: String(f.get('name') ?? '').trim() || email.split('@')[0] } : { email, password },
      });
      await refresh();
      nav('/');
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? 'Wrong email or password.' : err instanceof Error ? err.message : 'Try again.');
    } finally {
      setBusy(false);
    }
  }

  /** Inside Telegram: one tap, no form. It makes the account the first time. */
  async function withTelegram() {
    setBusy(true);
    setError('');
    try {
      await api('/api/auth/sign-in/telegram', { method: 'POST', json: { initData: telegramInitData() } });
      await refresh();
      nav('/');
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? `${err.message} Or close the app and open it again.` : err instanceof Error ? err.message : 'Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth">
      <form className="auth-card" onSubmit={submit} noValidate={false}>
        <img className="auth-mark" src="/icons/icon.svg" alt="" />
        <h1>{up ? 'Create your account' : 'Sign in'}</h1>
        {up && (
          <label className="field">
            <span className="field-label">Name</span>
            <input className="input" name="name" autoComplete="name" />
          </label>
        )}
        <label className="field">
          <span className="field-label">Email</span>
          <input className="input" name="email" type="email" required autoComplete="email" inputMode="email" />
        </label>
        <label className="field">
          <span className="field-label">Password</span>
          <input className="input" name="password" type="password" required minLength={up ? 10 : undefined} autoComplete={up ? 'new-password' : 'current-password'} />
          {up && <span className="field-hint">10+ characters</span>}
        </label>
        {!up && params.get('reset') && <p className="small" role="status">Password changed. Sign in with the new one.</p>}
        {!up && cfg?.email && <p className="small"><Link to="/forgot-password">Forgot password?</Link></p>}
        {closed && <p className="field-error" role="status">Sign-ups are closed for now.</p>}
        {error && <p className="field-error" role="alert">{error}</p>}
        <button className="btn btn-primary btn-block" disabled={busy || closed}>{busy ? 'Please wait…' : up ? 'Create account' : 'Sign in'}</button>
        {telegramInitData()
          ? <button type="button" className="btn btn-quiet btn-block" onClick={withTelegram} disabled={busy}><Send aria-hidden />Continue with Telegram</button>
          : cfg?.bot && <a className="btn btn-quiet btn-block" href={`https://t.me/${cfg.bot}?start`} target="_blank" rel="noopener noreferrer"><Send aria-hidden />Use it in Telegram</a>}
        <p className="small muted">
          {up ? <>Have an account? <Link to="/sign-in">Sign in</Link></> : <>New here? <Link to="/sign-up">Create an account</Link></>}
        </p>
        <p className="small muted legal-links"><Link to="/privacy">Privacy</Link> · <Link to="/terms">Terms</Link></p>
      </form>
    </main>
  );
}

/** Whether account email works and sign-ups are open. Cached by the browser for a minute. */
function usePublicConfig() {
  const [cfg, setCfg] = useState<PublicConfig | null>(null);
  useEffect(() => { api<PublicConfig>('/api/public/config').then(setCfg, () => undefined); }, []);
  return cfg;
}

function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="auth">
      <div className="auth-card">
        <img className="auth-mark" src="/icons/icon.svg" alt="" />
        <h1>{title}</h1>
        {children}
        <p className="small muted"><Link to="/sign-in">Back to sign in</Link></p>
      </div>
    </main>
  );
}

/** Asks for a reset link. Always says "sent" so it can't be used to find out which emails have accounts. */
export function ForgotPassword() {
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const email = String(new FormData(e.currentTarget).get('email') ?? '').trim();
    setBusy(true);
    setError('');
    try {
      await api('/api/auth/request-password-reset', { method: 'POST', json: { email, redirectTo: `${window.location.origin}/reset-password` } });
      setSent(true);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 429 ? 'Too many tries. Wait an hour.' : err instanceof Error ? err.message : 'Try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthCard title="Reset password">
      {sent ? <p role="status">If that email has an account, a link is on its way. It works for one hour.</p> : (
        <form className="stack" onSubmit={submit}>
          <label className="field">
            <span className="field-label">Email</span>
            <input className="input" name="email" type="email" required autoComplete="email" inputMode="email" />
          </label>
          {error && <p className="field-error" role="alert">{error}</p>}
          <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Sending…' : 'Send link'}</button>
        </form>
      )}
    </AuthCard>
  );
}

/** Where the emailed link lands (Better Auth adds ?token=…, or ?error=INVALID_TOKEN when it expired). */
export function ResetPassword() {
  const [params] = useSearchParams();
  const nav = useNavigate();
  const token = params.get('token') ?? '';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(params.get('error') ? 'That link expired. Ask for a new one.' : '');
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const newPassword = String(f.get('password') ?? '');
    if (newPassword !== String(f.get('again') ?? '')) { setError('The passwords don’t match.'); return; }
    setBusy(true);
    setError('');
    try {
      await api('/api/auth/reset-password', { method: 'POST', json: { newPassword, token } });
      nav('/sign-in?reset=1', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That link expired. Ask for a new one.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthCard title="New password">
      {!token ? <p>That link is missing its code. <Link to="/forgot-password">Ask for a new one</Link>.</p> : (
        <form className="stack" onSubmit={submit}>
          <label className="field">
            <span className="field-label">New password</span>
            <input className="input" name="password" type="password" required minLength={10} autoComplete="new-password" />
            <span className="field-hint">10+ characters</span>
          </label>
          <label className="field">
            <span className="field-label">Again</span>
            <input className="input" name="again" type="password" required minLength={10} autoComplete="new-password" />
          </label>
          <p className="small muted">This signs out every device and unlinks Telegram. Link it again in Settings.</p>
          {error && <p className="field-error" role="alert">{error}</p>}
          <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Saving…' : 'Save password'}</button>
        </form>
      )}
    </AuthCard>
  );
}
