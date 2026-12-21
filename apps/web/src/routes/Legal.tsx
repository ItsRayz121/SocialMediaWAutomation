import { useEffect, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { SITE } from '../lib/site';

function Page({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="legal">
      <nav className="legal-nav" aria-label="Legal">
        <Link to="/">{SITE.name}</Link>
        <span className="spacer" />
        <Link to="/privacy">Privacy</Link>
        <Link to="/terms">Terms</Link>
        <Link to="/data-deletion">Delete data</Link>
      </nav>
      <article>
        <h1>{title}</h1>
        <p className="muted small">Last updated {SITE.updated}</p>
        {children}
      </article>
    </main>
  );
}

const Contact = () => <a href={SITE.contact} rel="noopener">{SITE.contactLabel}</a>;

export function Privacy() {
  return (
    <Page title="Privacy">
      <p>{SITE.name} helps you turn news and feeds into posts and publish them to accounts you connect. This page says what we keep and why.</p>
      <h2>What we keep</h2>
      <ul>
        <li>Your account: name, email and a hashed password.</li>
        <li>What you make here: sources, saved items, prompts, drafts, images you upload, rules and the post queue.</li>
        <li>Keys and tokens you add (AI keys, channel tokens, developer apps, sign-in tokens). They are encrypted with AES-256-GCM before they are stored and are never shown again or sent to your browser.</li>
        <li>If you start in Telegram or link it: your Telegram ID, name and username. An account that starts there needs no email or password.</li>
        <li>A short log of account actions (for example "channel added") to help with security.</li>
      </ul>
      <h2>Who else sees it</h2>
      <ul>
        <li>The AI provider you pick, with your own key, gets the text needed to write a draft.</li>
        <li>The platforms you connect (for example LinkedIn, Telegram or Reddit) get the posts you send them.</li>
        <li>Image search sends your search words to the stock image provider.</li>
        <li>Our host, Cloudflare, runs the service and stores the database.</li>
      </ul>
      <p>We don't sell data, show ads or use tracking cookies. The only cookie is the one that keeps you signed in.</p>
      <h2>Data from connected platforms</h2>
      <p>When you sign in with a platform, we keep only the token needed to post for you and the account name you picked. We don't read your feed, messages or followers. You can disconnect at any time in Channels or in the platform's own settings.</p>
      <h2>How long</h2>
      <p>We keep your data until you delete it or your account. Deleting your account removes it from the live database at once. Our host's short-term database backups may hold a copy until they roll off.</p>
      <h2>Your choices</h2>
      <p>You can remove any key, channel or draft, and delete your whole account in Settings. See <Link to="/data-deletion">Delete your data</Link>. Questions: <Contact />.</p>
    </Page>
  );
}

export function Terms() {
  return (
    <Page title="Terms">
      <p>By using {SITE.name} you agree to these terms.</p>
      <h2>Your content and accounts</h2>
      <ul>
        <li>You are responsible for what you post and for following each platform's rules, including rules on automated posting.</li>
        <li>Only connect accounts you own or are allowed to manage, and only use sources you are allowed to use.</li>
        <li>AI can be wrong. Check drafts before they go out, or set limits on Autopilot rules.</li>
      </ul>
      <h2>Your keys and costs</h2>
      <p>You bring your own AI keys and developer apps. Any charges from those providers are between you and them.</p>
      <h2>Fair use</h2>
      <p>Don't use the service for spam, harassment, scraping that breaks a site's terms, or anything illegal. We may limit or close accounts that do.</p>
      <h2>No warranty</h2>
      <p>The service is provided as is. Platforms change their rules and APIs, and posts can fail or be removed. We aren't liable for lost posts, account actions by platforms, or indirect losses.</p>
      <h2>Changes</h2>
      <p>We may update these terms and will change the date above when we do. Questions: <Contact />.</p>
    </Page>
  );
}

/** When Meta sends a deletion request, the person gets a link here with ?code=… to see that it was done. */
function DeletionStatus({ code }: { code: string }) {
  const [state, setState] = useState<'loading' | 'done' | 'unknown'>('loading');
  const [at, setAt] = useState(0);
  useEffect(() => {
    fetch(`/api/public/deletion/${encodeURIComponent(code)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { at?: number } | null) => { if (d?.at) { setAt(d.at); setState('done'); } else setState('unknown'); }, () => setState('unknown'));
  }, [code]);
  return (
    <p className="notice" role="status">
      {state === 'loading' ? 'Checking your request…' : state === 'done'
        ? `Request ${code}: done on ${new Date(at).toLocaleDateString()}. Channels connected through that Meta account were removed.`
        : `We can't find request ${code}. Check the code, or contact us below.`}
    </p>
  );
}

export function DataDeletion() {
  const [params] = useSearchParams();
  const code = params.get('code');
  return (
    <Page title="Delete your data">
      {code && <DeletionStatus code={code} />}
      <h2>Delete everything</h2>
      <ol>
        <li>Sign in and open Settings.</li>
        <li>Under Delete account, type your email and confirm.</li>
      </ol>
      <p>This removes your account, workspace, keys, channels, sign-in tokens, drafts, images, rules and Telegram link right away.</p>
      <h2>Remove one platform</h2>
      <p>Open Channels and remove the channel. To also revoke access on the platform's side, remove the app in that platform's settings (for example Facebook › Settings › Apps and websites). When you remove {SITE.name} there, Meta tells us and we delete the channels it made for you.</p>
      <h2>Can't sign in?</h2>
      <p>Open an issue on <Contact /> saying you need an account deleted. Don't post your email or other personal details there: we'll reply and arrange it privately.</p>
    </Page>
  );
}
