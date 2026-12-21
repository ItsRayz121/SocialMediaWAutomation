import { useState } from 'react';
import { useSession } from '../lib/session';

/** The server couldn't be reached. Not the sign-in page: a lost connection never signs anyone out. */
export function Offline() {
  const { refresh } = useSession();
  const [busy, setBusy] = useState(false);
  return (
    <div className="auth"><div className="panel empty">
      <h1>Can’t connect</h1>
      <p className="muted">This doesn’t sign you out. Trying again by itself.</p>
      <button className="btn btn-primary" disabled={busy} onClick={() => { setBusy(true); void refresh().finally(() => setBusy(false)); }}>{busy ? 'Trying…' : 'Try again'}</button>
    </div></div>
  );
}
