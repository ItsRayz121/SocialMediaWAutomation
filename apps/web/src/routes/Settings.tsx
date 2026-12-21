import { ExternalLink, LogOut, Mail, Send, Trash2, Unlink } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { Field } from '../components/Field';
import { Sheet } from '../components/Sheet';
import { HelpTip } from '../components/HelpTip';
import { useToast } from '../components/Toast';
import { api, type TelegramStatus } from '../lib/api';
import { useSession } from '../lib/session';
import { telegramInitData, telegramPerson } from '../lib/telegram';
import { ago } from '../lib/time';

export function Settings() {
  const { me, signOut } = useSession();
  const nav = useNavigate();
  const [deleting, setDeleting] = useState(false);
  return (
    <>
      <div className="page-head"><h1>Settings</h1></div>
      <div className="stack">
        <TelegramCard />
        <section className="panel settings-card" aria-labelledby="acct-head">
          <h2 id="acct-head">Account</h2>
          <div className="list-sub"><span>{me?.user.name}</span><span>{me?.user.email ?? 'Telegram account'}</span><span>{me?.workspace.plan === 'pro' ? 'Pro plan' : 'Free plan'}</span></div>
          {me && !me.user.email && <AddEmail />}
          {me?.emailOn && me.user.email && me.user.emailVerified === false && <VerifyEmail email={me.user.email} />}
          <div className="row">
            <button className="btn btn-quiet" onClick={async () => { await signOut(); nav('/sign-in'); }}><LogOut aria-hidden />Sign out</button>
            <span className="spacer" />
            <button className="btn btn-ghost danger-text" onClick={() => setDeleting(true)}><Trash2 aria-hidden />Delete account</button>
          </div>
          <div className="list-sub legal-links"><Link to="/privacy">Privacy</Link><Link to="/terms">Terms</Link></div>
        </section>
      </div>
      <Sheet open={deleting} onClose={() => setDeleting(false)} title="Delete account?">
        {deleting && <DeleteAccount email={me?.user.email ?? null} onCancel={() => setDeleting(false)} onDone={() => { window.location.assign('/sign-in'); }} />}
      </Sheet>
    </>
  );
}

function TelegramCard() {
  const toast = useToast();
  const { me } = useSession();
  const [st, setSt] = useState<TelegramStatus | null>(null);
  const [code, setCode] = useState<{ code: string; url: string | null; expiresAt: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [linking, setLinking] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  const load = () => api<TelegramStatus>('/api/telegram').then((s) => { setSt(s); return s; });
  useEffect(() => { void load(); return () => window.clearInterval(timer.current); }, []);

  async function link() {
    setBusy(true);
    try {
      const initData = telegramInitData();
      if (initData) { // open inside Telegram: it says who this is, so no code
        if (!linking) { setLinking(true); return; } // show whose Telegram it is first
        setLinking(false);
        await api('/api/telegram/link/app', { method: 'POST', json: { initData } });
        await load();
        toast('Telegram linked.');
        return;
      }
      const r = await api<{ code: string; url: string | null; expiresAt: number }>('/api/telegram/link', { method: 'POST', json: {} });
      setCode(r);
      // Watch for the link to land (the user taps Start in Telegram), up to the code's lifetime.
      window.clearInterval(timer.current);
      timer.current = window.setInterval(async () => {
        const s = await load().catch(() => null);
        if (s?.linked || Date.now() > r.expiresAt) {
          window.clearInterval(timer.current);
          setCode(null);
          if (s?.linked) toast('Telegram linked.');
        }
      }, 3000);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Failed.', true);
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    try {
      await api('/api/telegram/test', { method: 'POST', json: {} });
      toast('Sent. Check Telegram.');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Failed.', true);
    }
  }

  async function unlink() {
    setConfirming(false);
    await api('/api/telegram/link', { method: 'DELETE' });
    toast('Unlinked.');
    void load();
  }

  return (
    <section className="panel settings-card" aria-labelledby="tg-head">
      <h2 id="tg-head">
        <Send aria-hidden className="muted" />Telegram
        <HelpTip label="Telegram">Get new drafts with Approve and Skip buttons, and an alert when a post fails.</HelpTip>
      </h2>
      {st === null ? <p className="small muted" aria-busy="true">Loading…</p>
        : !st.ready ? (
          <p className="small muted row">
            Not set up on this server
            <HelpTip label="Server setup">The server owner sets TG_BOT_TOKEN and TG_WEBHOOK_SECRET. See the deploy notes.</HelpTip>
          </p>
        ) : st.linked ? (
          <>
            <div className="list-sub">
              <span className="row"><span className={`dot ${st.linked.blocked ? 'dot-bad' : 'dot-ok'}`} aria-hidden />{st.linked.blocked ? 'Bot stopped in Telegram' : 'Linked'}</span>
              {st.linked.username && <span>{st.linked.username}</span>}
              <span>{ago(st.linked.linkedAt)}</span>
            </div>
            {confirming ? (
              <>
                <p className="small">Drafts and Telegram posts stop until you link again.{me?.user.email && ' That Telegram can’t open this account any more, and your other devices are signed out.'}</p>
                <div className="row">
                  <button className="btn btn-quiet" onClick={() => setConfirming(false)}>Keep linked</button>
                  <span className="spacer" />
                  <button className="btn btn-danger" onClick={unlink}>Unlink</button>
                </div>
              </>
            ) : (
              <div className="row">
                {st.linked.blocked && st.bot
                  ? <a className="btn btn-primary" href={`https://t.me/${st.bot}?start`} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden />Open bot, tap Start</a>
                  : <button className="btn btn-quiet" onClick={test}>Send test</button>}
                <span className="spacer" />
                <button className="btn btn-ghost" onClick={() => setConfirming(true)}><Unlink aria-hidden />Unlink</button>
              </div>
            )}
          </>
        ) : code ? (
          <>
            <div className="code-box num" aria-label="Link code">{code.code}</div>
            {code.url && <a className="btn btn-primary btn-block" href={code.url} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden />Open Telegram</a>}
            <p className="small muted">Or send <span className="num">/start {code.code}</span>{st.bot ? ` to @${st.bot}` : ''}. Then tap Connect. Expires in 10 min.</p>
          </>
        ) : linking ? (
          <>
            <p className="small">Link {telegramPerson()?.label}? That Telegram will be able to open this account.</p>
            <div className="row">
              <button className="btn btn-quiet" onClick={() => setLinking(false)}>Cancel</button>
              <span className="spacer" />
              <button className="btn btn-primary" onClick={link} disabled={busy}>Link</button>
            </div>
          </>
        ) : (
          <>
            {st.signIn && <p className="small">Messages are off, but your Telegram can still open this account.</p>}
            <div className="row">
              <button className="btn btn-primary" onClick={link} disabled={busy}>Link Telegram</button>
              {st.signIn && <><span className="spacer" /><button className="btn btn-ghost" onClick={unlink}>Remove access</button></>}
            </div>
          </>
        )}
    </section>
  );
}

function DeleteAccount({ email, onCancel, onDone }: { email: string | null; onCancel: () => void; onDone: () => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/api/account', { method: 'DELETE', json: { confirm: new FormData(e.currentTarget).get('confirm') } });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete.');
      setBusy(false);
    }
  }
  return (
    <form className="stack" onSubmit={submit}>
      <p>Everything goes: channels, keys, drafts, images, rules and the Telegram link. This can't be undone.</p>
      <Field label={`Type ${email ?? 'DELETE'} to confirm`}>
        <input className="input" name="confirm" type={email ? 'email' : 'text'} required autoComplete="off" spellCheck={false} autoCapitalize="off" />
      </Field>
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="row">
        <button type="button" className="btn btn-quiet" onClick={onCancel}>Cancel</button>
        <span className="spacer" />
        <button className="btn btn-danger" disabled={busy}>{busy ? 'Deleting…' : 'Delete account'}</button>
      </div>
    </form>
  );
}

const CodeInput = () => (
  <Field label="Code" hint="6 digits from the email">
    <input className="input num" name="code" required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} autoFocus />
  </Field>
);

/** For accounts that started in Telegram: an email and password, so they also open on the website. Optional. */
function AddEmail() {
  const toast = useToast();
  const { me, refresh } = useSession();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Set once a code is on its way: the address and password wait here until the code proves the address.
  const [sent, setSent] = useState<{ email: string; password: string } | null>(null);
  const close = () => { setOpen(false); setSent(null); setError(''); };
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const it = sent ?? { email: String(f.get('email') ?? '').trim(), password: String(f.get('password') ?? '') };
    setBusy(true);
    setError('');
    try {
      if (me?.emailOn && !sent) {
        await api('/api/account/email/code', { method: 'POST', json: { email: it.email } });
        setSent(it);
      } else {
        await api('/api/account/email', { method: 'POST', json: { ...it, code: f.get('code') } });
        toast('Email added. You can sign in on the website too.');
        await refresh();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="row">
        <button className="btn btn-quiet" onClick={() => setOpen(true)}><Mail aria-hidden />Add email</button>
        <HelpTip label="Add email">Optional. Lets you sign in on the website with this same account. Telegram keeps working.</HelpTip>
      </div>
      <Sheet open={open} onClose={close} title="Add email">
        {open && (
          <form className="stack" onSubmit={submit} key={sent ? 'code' : 'email'}>
            {sent ? (
              <>
                <p className="small">Code sent to {sent.email}.</p>
                <CodeInput />
              </>
            ) : (
              <>
                <Field label="Email"><input className="input" name="email" type="email" required autoComplete="email" inputMode="email" /></Field>
                <Field label="Password" hint="10+ characters"><input className="input" name="password" type="password" required minLength={10} maxLength={128} autoComplete="new-password" /></Field>
              </>
            )}
            {error && <p className="field-error" role="alert">{error}</p>}
            <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Please wait…' : me?.emailOn && !sent ? 'Send code' : 'Save'}</button>
            {sent && <button type="button" className="btn btn-quiet btn-block" onClick={() => { setSent(null); setError(''); }} disabled={busy}>Change email</button>}
          </form>
        )}
      </Sheet>
    </>
  );
}

/** Shown while the address isn't confirmed (only when the server can send email). */
function VerifyEmail({ email }: { email: string }) {
  const toast = useToast();
  const { refresh } = useSession();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : 'Try again.'); } finally { setBusy(false); }
  }
  const send = () => run(async () => { await api('/api/account/email/code', { method: 'POST', json: {} }); setOpen(true); });
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = new FormData(e.currentTarget).get('code');
    void run(async () => {
      await api('/api/account/email/verify', { method: 'POST', json: { code } });
      toast('Email confirmed.');
      await refresh();
    });
  }
  return (
    <>
      <p className="notice row">
        Email not confirmed.
        <button type="button" className="linklike" onClick={send} disabled={busy}>{busy && !open ? 'Sending…' : 'Send code'}</button>
      </p>
      {error && !open && <p className="field-error" role="alert">{error}</p>}
      <Sheet open={open} onClose={() => { setOpen(false); setError(''); }} title="Confirm email">
        {open && (
          <form className="stack" onSubmit={submit}>
            <p className="small">Code sent to {email}.</p>
            <CodeInput />
            {error && <p className="field-error" role="alert">{error}</p>}
            <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Please wait…' : 'Confirm'}</button>
          </form>
        )}
      </Sheet>
    </>
  );
}
