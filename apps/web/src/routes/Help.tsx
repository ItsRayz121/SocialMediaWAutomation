import { CHANNEL_KINDS, OAUTH_PROVIDERS, type ChannelKind } from '@autopilot/core';
import { Bot, ChevronRight, ExternalLink, Image, Newspaper, PenLine, Radio, Rocket, Send, UserRound, Workflow } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useSession } from '../lib/session';
import { SITE } from '../lib/site';
import '../styles/help.css';
import { GUIDES } from './Guide';

/**
 * Public help docs at /help. Channel setup is generated from the same connector definitions the app uses,
 * so the steps can't drift from the forms.
 */
const TOPICS = [
  { id: 'start', title: 'Get started', icon: Rocket },
  { id: 'sources', title: 'Sources', icon: Newspaper },
  { id: 'drafts', title: 'Drafts', icon: PenLine },
  { id: 'images', title: 'Images', icon: Image },
  { id: 'channels', title: 'Channels', icon: Radio },
  { id: 'queue', title: 'Publishing', icon: Send },
  { id: 'automations', title: 'Automations', icon: Workflow },
  { id: 'ai', title: 'AI models', icon: Bot },
  { id: 'account', title: 'Account', icon: UserRound },
];

const PASTE: ChannelKind[] = ['telegram', 'discord', 'slack', 'bluesky', 'mastodon', 'x', 'whatsapp', 'webhook', 'postiz'];
const SIGN_IN = Object.values(OAUTH_PROVIDERS);
/** Networks with a colour mark in /brand. */
const LOGO = new Set(['telegram', 'discord', 'slack', 'bluesky', 'mastodon', 'x', 'whatsapp', 'linkedin', 'facebook', 'instagram', 'threads', 'reddit', 'pinterest', 'tiktok']);
const Logo = ({ id: raw }: { id: string }) => { const id = raw === 'xoauth' ? 'x' : raw; return LOGO.has(id) ? <img src={`/brand/${id}.svg`} alt="" width={20} height={20} loading="lazy" /> : null; };

export function Help() {
  const { me } = useSession();
  const origin = typeof window !== 'undefined' ? window.location.origin : '';

  // Land on the right topic when opened with a #hash (React renders after the browser tried to scroll).
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (id) document.getElementById(id)?.scrollIntoView();
  }, []);

  return (
    <div className="help">
      <nav className="legal-nav help-nav" aria-label="Site">
        <Link to="/" className="help-brand"><img src="/icons/icon.svg" alt="" width={24} height={24} />{SITE.name}</Link>
        <span className="spacer" />
        {me ? <Link to="/">Back to the app</Link> : <><Link to="/sign-in">Sign in</Link><Link className="btn btn-primary help-cta" to="/sign-up">Create account</Link></>}
      </nav>

      <header className="help-head">
        <h1>Help</h1>
        <p className="help-lede">Setup, and how each part works.</p>
      </header>

      <main className="help-body">
        <nav className="help-toc" aria-label="Topics">
          <ol>{TOPICS.map((t) => <li key={t.id}><a href={`#${t.id}`}><t.icon aria-hidden />{t.title}</a></li>)}</ol>
          <h2 className="help-toc-h" id="guides">Guides</h2>
          <ul>{GUIDES.map((g) => <li key={g.slug}><Link to={`/help/guides/${g.slug}`}><span className="help-guide"><b>{g.title}</b><span className="help-guide-lede">{g.lede}</span></span><ChevronRight aria-hidden /></Link></li>)}</ul>
        </nav>

        <article className="help-doc">
          <Topic id="start" title="Get started">
            <p>Five steps from a new account to your first post.</p>
            <ol className="help-steps">
              <li><b>AI is ready.</b> {SITE.name} free writes drafts with no key, up to a daily limit. For more, go to <Link to="/keys">AI keys</Link> and paste a key from any provider you use. Groq, Google Gemini, OpenRouter and Cloudflare Workers AI have free tiers.</li>
              <li><b>Pick your models.</b> In <Link to="/models">Models</Link>, search the models your key offers for each step: Write, Unslop and Images. Only models that fit the step are listed. Tap the lightning icon to test one. Add a backup in case the first one fails.</li>
              <li><b>Follow some sources.</b> In <Link to="/sources">Sources</Link>, pick from the catalogue or paste a link. New items arrive in your <Link to="/inbox">Inbox</Link>.</li>
              <li><b>Write a draft.</b> Tap Draft on an Inbox item. {SITE.name} writes a version for each network you pick, in <Link to="/studio">Studio</Link>.</li>
              <li><b>Connect a channel and publish.</b> Add one in <Link to="/channels">Channels</Link>, then Publish from the draft. No channel yet? Share by hand from any draft.</li>
            </ol>
            <p>Want it to run on its own? Set up a rule in <Link to="/automations">Automations</Link> once the steps above work.</p>
          </Topic>

          <Topic id="sources" title="Sources and Inbox">
            <ul>
              <li><b>Catalogue:</b> about 185 checked news sites and feeds by topic, plus searches for Google News, Reddit, YouTube channels, Substack, Medium, Mastodon tags, Hacker News and GDELT.</li>
              <li><b>Add URL:</b> paste a feed or a site address. If the site has a feed, {SITE.name} finds it.</li>
              <li><b>News APIs</b> (The Guardian, NewsAPI, GNews, NewsData.io) need a free key from that service. Their free plans have limits; each one says what they are when you set it up.</li>
              <li>Public sources are checked every hour. A dot beside each source shows whether its last check worked.</li>
              <li>Inbox items are kept for 30 days. Save an item to keep it.</li>
              <li>Pause a source to stop new items without losing the ones you saved.</li>
            </ul>
          </Topic>

          <Topic id="drafts" title="Drafts and the slop score">
            <ul>
              <li><b>One draft per item.</b> Drafting an item that already has a draft opens the existing one.</li>
              <li><b>Versions:</b> pick the networks at the top of the draft. Each version has its own text and its own length limit (X 280, Bluesky 300, LinkedIn 3,000 and so on). The counter turns red when you go over.</li>
              <li><b>Write</b> uses the prompt you pick. Make your own in <Link to="/prompts">Prompts</Link>, or copy and change a built-in one.</li>
              <li><b>House style</b> (in Prompts) holds rules the AI follows every time: spelling, words you like, how you sign off. You can also add your own banned words.</li>
              <li>Drafts save on their own as you type. If the same draft is open in two tabs, the tab that saves second loads the latest version instead of overwriting it.</li>
            </ul>
            <h3>The slop score</h3>
            <p>It counts habits that make a post sound machine-written. It runs in your browser as you type:</p>
            <ul>
              <li>stock words and phrases such as <mark>delve</mark>, <mark>game-changer</mark>, <mark>seamless</mark>, plus your own banned words;</li>
              <li>clichéd openers (“In today’s world”, “Ever wondered”) and sign-offs (“Thoughts?”, “Stay tuned”);</li>
              <li>“It’s not just X, it’s Y”, lists of three again and again, too many em dashes, emoji, hashtags or exclamation marks;</li>
              <li>going over the network’s length limit.</li>
            </ul>
            <ul>
              <li><b>Under 10</b> clean · <b>10–29</b> light · <b>30–59</b> sloppy · <b>60+</b> heavy.</li>
              <li><b>Unslop</b> rewrites it with your Unslop model. <b>Undo</b> brings your text back.</li>
            </ul>
          </Topic>

          <Topic id="images" title="Images">
            <ul>
              <li><b>Stock:</b> search Openverse and Wikimedia Commons, plus Pexels, Pixabay and Unsplash when the server has their keys. Each pick keeps its creator, licence and credit line.</li>
              <li><b>Website:</b> the pictures on the story’s own page, or on any page you paste. They belong to that site, so check you may use them.</li>
              <li><b>Cards:</b> make a text card in your colours, sized for each network.</li>
              <li><b>AI images:</b> a few a day with {SITE.name} free, or with your own key and the image model you picked in Models.</li>
              <li><b>Uploads:</b> PNG, JPEG, WebP or GIF up to 1.5 MB each, 40 files at a time. Files are removed after 30 days unless a scheduled post uses them.</li>
              <li>Instagram, Pinterest and TikTok need an image to post. Instagram needs a JPEG.</li>
            </ul>
          </Topic>

          <Topic id="channels" title="Channels">
            <ul>
              <li>A <b>channel</b> is one account or place you post to.</li>
              <li>Keys are <b>checked</b> when you save, then <b>encrypted</b>. Never shown again.</li>
              <li><b>Slack and webhooks</b> can’t be checked without posting: send yourself a test.</li>
            </ul>

            <h3>Paste a key or link</h3>
            <div className="help-cards">
              {PASTE.map((k) => {
                const c = CHANNEL_KINDS[k];
                return (
                  <section className="help-card" key={k} id={`ch-${k}`} aria-labelledby={`ch-${k}-t`}>
                    <h4 id={`ch-${k}-t`}><Logo id={k} />{c.name}</h4>
                    <dl>
                      {c.fields.map((f) => (
                        <div key={f.name}>
                          <dt>{f.label}{f.optional ? <span className="muted"> (optional)</span> : null}</dt>
                          {f.help ? <dd>{f.help}</dd> : null}
                        </div>
                      ))}
                    </dl>
                  </section>
                );
              })}
            </div>

            <h3>Sign in with your own developer app</h3>
            <p>These use a <b>free developer app you create</b>. No platform review needed for your own accounts.</p>
            <ol className="help-steps">
              <li>Create the app in the platform’s developer console (links below).</li>
              <li>In {SITE.name}, go to Channels › Add, pick the platform and paste the app’s ID and secret.</li>
              <li>Copy the redirect URL {SITE.name} shows you into the app’s settings. It looks like <code className="help-code">{origin || 'https://your-app'}/api/oauth/callback/linkedin</code>.</li>
              <li>Tap Sign in, approve, then pick the page, board or account to post to.</li>
            </ol>
            <div className="help-cards">
              {SIGN_IN.map((p) => (
                <section className="help-card" key={p.id} id={`ch-${p.id}`} aria-labelledby={`ch-${p.id}-t`}>
                  <h4 id={`ch-${p.id}-t`}><Logo id={p.id} />{p.name}</h4>
                  <p>{p.setup}</p>
                  <a className="help-ext" href={p.console} target="_blank" rel="noopener noreferrer">Developer console<ExternalLink aria-hidden /><span className="sr-only"> (opens in a new tab)</span></a>
                </section>
              ))}
            </div>
            <p>YouTube descriptions are written in Studio but posted by hand: copy the text.</p>

            <h3>Share by hand</h3>
            <ul>
              <li><b>Copy</b> any draft.</li>
              <li><b>Open it</b> in X, Threads, Bluesky, Telegram or WhatsApp. LinkedIn, Facebook, Reddit and Pinterest need a link in the post.</li>
              <li><b>Share</b> from your phone’s Share sheet.</li>
            </ul>
          </Topic>

          <Topic id="queue" title="Publishing and the queue">
            <ul>
              <li><b>Publish</b> from a draft: post now or pick a time. Text and images are copied when you queue, so later edits don’t change a scheduled post.</li>
              <li>The <Link to="/queue">Queue</Link> shows what is scheduled, sent and failed.</li>
              <li>If a network is busy or down, {SITE.name} tries again after 2, 10 and 30 minutes, then marks the post Failed with the reason. Errors like a wrong token fail at once.</li>
              <li>Scheduled posts go out within about 5 minutes of their time.</li>
            </ul>
          </Topic>

          <Topic id="automations" title="Automations and Telegram">
            <p>A rule watches your sources and drafts posts from new items on its own.</p>
            <ul>
              <li><b>Ask me:</b> you approve each draft in the app or on Telegram.</li>
              <li><b>Autopilot:</b> it posts on its own and never asks. A draft over your slop limit (30 unless you change it) or the network’s length limit is rewritten up to twice, then dropped. My flow shows why.</li>
              <li><b>Posts per day</b> is the most a rule writes in 24 hours. You choose it, from 1 to 50. Each one uses your AI quota. They are spread over the day: other stories wait, and the newest goes out next.</li>
              <li><b>Quiet hours</b> hold posts until the window ends, in the time zone you pick.</li>
              <li>Rules only react to items that arrive after you create the rule or turn it back on.</li>
              <li>After 3 drafting failures in a row, the rule pauses and tells you once.</li>
              <li><b>Unslop the text</b> (on by default) rewrites drafts that read like AI. <b>Image</b> adds the story’s own picture, or one drawn with your own image key, a few minutes after the text.</li>
              <li>The whole flow, step by step: <Link to="/help/guides/automation-flow">How automations work</Link>.</li>
            </ul>
            <h3>Telegram</h3>
            <ul>
              <li><b>Start in Telegram:</b> open the bot and tap Start. Your account is made for you, with no email or password. To use the website too, add an email in <Link to="/settings">Settings</Link>.</li>
              <li><b>Already have a website account?</b> <Link to="/settings">Settings</Link> › Link Telegram, then tap Start and <b>Connect</b> in the bot. Only connect if the email it shows is yours.</li>
              <li><b>Drafts arrive</b> with Approve, In 1 hour, Regenerate and Skip.</li>
              <li><b>Failed posts</b> send an alert with Retry.</li>
              <li><b>Open {SITE.name} in Telegram:</b> tap <b>Open</b> beside the message box, or send the bot any message for its menu. You’re signed in automatically. Use the phone or desktop app: Telegram in a browser can’t show it.</li>
              <li><b>Unlink:</b> <Link to="/settings">Settings</Link> › Unlink. If your account has an email, this also stops that Telegram from opening it. If you block the bot, messages pause; tap Start to bring them back.</li>
            </ul>
          </Topic>

          <Topic id="ai" title="AI keys and models">
            <ul>
              <li>Supported: OpenAI, Anthropic, Google Gemini, Groq, Mistral, xAI, DeepSeek, OpenRouter, Together AI, Fireworks, Cloudflare Workers AI, or any OpenAI-compatible endpoint.</li>
              <li><b>{SITE.name} free</b> needs no key: a built-in model with a daily limit per workspace (25 drafts and 4 images), reset at 00:00 UTC.</li>
              <li>Each step (Write, Unslop, Images) has a chain of models. If the first fails, the next one runs. Models lists only what fits each step, marks free ones, and has a Free only filter. Free marks are a guide: providers change their free tiers often.</li>
              <li>AI keys shows how many calls and tokens each key used this month, as the provider reports them.</li>
              <li>Keys are encrypted before they are stored, never shown again and never put into prompts. Text from feeds is passed to the AI as quoted material it is told not to follow.</li>
              <li>Any cost of using the AI is on your account with that provider.</li>
              <li>Guides: <Link to="/help/guides/ai-keys">get an AI key</Link>, <Link to="/help/guides/write-models">Write models</Link>, <Link to="/help/guides/unslop">Unslop</Link>, <Link to="/help/guides/image-models">image models</Link>.</li>
            </ul>
          </Topic>

          <Topic id="account" title="Your account and data">
            <ul>
              <li><b>Delete account:</b> Settings › Delete account, then type your email. Your account and everything in it are removed.</li>
              <li>No ads and no tracking. What we keep and why is in the <Link to="/privacy">privacy policy</Link>; how to delete data without signing in is on <Link to="/data-deletion">Delete your data</Link>.</li>
              <li>Install {SITE.name} on your phone from your browser’s menu (Add to Home Screen) for a full-screen app.</li>
            </ul>
          </Topic>
        </article>
      </main>

      <footer className="help-foot">
        <Link to="/privacy">Privacy</Link>
        <Link to="/terms">Terms</Link>
        <Link to="/data-deletion">Delete data</Link>
        <a href={SITE.contact} rel="noopener">Contact</a>
      </footer>
    </div>
  );
}

function Topic({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="help-topic" id={id} aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>{title}</h2>
      {children}
    </section>
  );
}
