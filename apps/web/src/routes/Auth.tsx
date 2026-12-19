import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { api, ApiError } from '../lib/api';
import { useSession } from '../lib/session';

export function Auth({ mode }: { mode: 'sign-in' | 'sign-up' }) {
  const { me, refresh } = useSession();
  const nav = useNavigate();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (me) return <Navigate to="/" replace />;
  const up = mode === 'sign-up';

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
        {error && <p className="field-error" role="alert">{error}</p>}
        <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Please wait…' : up ? 'Create account' : 'Sign in'}</button>
        <p className="small muted">
          {up ? <>Have an account? <Link to="/sign-in">Sign in</Link></> : <>New here? <Link to="/sign-up">Create an account</Link></>}
        </p>
        <p className="small muted legal-links"><Link to="/privacy">Privacy</Link> · <Link to="/terms">Terms</Link></p>
      </form>
    </main>
  );
}
