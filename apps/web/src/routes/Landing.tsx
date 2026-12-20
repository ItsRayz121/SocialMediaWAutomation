import { Check, ChevronLeft, Send, Wand2 } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link } from 'react-router';
import { SITE } from '../lib/site';
import '../styles/landing.css';

/** What signed-out visitors see at "/". Static: no API calls, so crawlers cost nothing. */
export function Landing() {
  const root = useRef<HTMLDivElement>(null);
  useReveal(root);
  return (
    <div className="lp" ref={root}>
      <Topbar />
      <main id="main">
        <Hero />
        <Steps />
        <Networks />
        <Questions />
        <Finale />
      </main>
      <Footer />
    </div>
  );
}

const reduced = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Adds .is-in to every .reveal block once it enters the screen. */
function useReveal(root: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const els = root.current?.querySelectorAll<HTMLElement>('.reveal') ?? [];
    if (reduced() || !('IntersectionObserver' in window)) { els.forEach((e) => e.classList.add('is-in')); return; }
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) { e.target.classList.add('is-in'); io.unobserve(e.target); }
    }, { rootMargin: '0px 0px -8% 0px' });
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, [root]);
}

/** True once the element has been on screen (at the given share). */
function useSeen<T extends HTMLElement>(threshold = 0.35) {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!('IntersectionObserver' in window)) { setSeen(true); return; }
    const io = new IntersectionObserver(([e]) => { if (e?.isIntersecting) { setSeen(true); io.disconnect(); } }, { threshold });
    io.observe(el);
    return () => io.disconnect();
  }, [threshold]);
  return [ref, seen] as const;
}

function Topbar() {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 0);
    on();
    window.addEventListener('scroll', on, { passive: true });
    const wide = window.matchMedia('(min-width: 1024px)');
    const close = (e: MediaQueryListEvent) => { if (e.matches) setOpen(false); };
    wide.addEventListener('change', close);
    return () => { window.removeEventListener('scroll', on); wide.removeEventListener('change', close); };
  }, []);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', esc);
    document.documentElement.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', esc); document.documentElement.style.overflow = ''; };
  }, [open]);
  const shut = () => setOpen(false);
  return (
    <div className="scope-header">
      <header className={`topbar${scrolled ? ' is-scrolled' : ''}${open ? ' is-open' : ''}`}>
        <div className="topbar__inner">
          <div className="topbar__row">
            <a className="brand" href="#main" aria-label={`${SITE.name}, top of page`} onClick={shut}>
              <img src="/icons/icon.svg" alt="" width="28" height="28" />{SITE.name}
            </a>
            <nav className="topbar__nav" aria-label="Page">
              <a className="topbar__link" href="#how">How it works</a>
              <a className="topbar__link" href="#networks">Networks</a>
              <a className="topbar__link" href="#questions">Questions</a>
              <Link className="topbar__link" to="/help">Help</Link>
            </nav>
            <div className="topbar__actions">
              <Link className="topbar__link topbar__signin" to="/sign-in">Sign in</Link>
              <Link className="pill" to="/sign-up">Create account</Link>
            </div>
            <button className="topbar__burger" type="button" aria-label={open ? 'Close the menu' : 'Open the menu'} aria-expanded={open} aria-controls="lp-menu" onClick={() => setOpen((o) => !o)}><span /></button>
          </div>
        </div>
        <div className="topbar__panel" id="lp-menu" hidden={!open}>
          <nav className="panel__nav" aria-label="Page">
            <a className="topbar__link" href="#how" onClick={shut}>How it works</a>
            <a className="topbar__link" href="#networks" onClick={shut}>Networks</a>
            <a className="topbar__link" href="#questions" onClick={shut}>Questions</a>
            <Link className="topbar__link" to="/help">Help</Link>
          </nav>
          <div className="panel__auth">
            <Link className="topbar__link topbar__signin" to="/sign-in">Sign in</Link>
            <Link className="pill pill--lime" to="/sign-up">Create a free account</Link>
          </div>
          <div className="panel__more">
            <Link to="/privacy">Privacy</Link>
            <Link to="/terms">Terms</Link>
            <a href={SITE.contact} rel="noopener">Contact: {SITE.contactLabel}</a>
          </div>
        </div>
        <div className="topbar__glow" aria-hidden="true" />
      </header>
    </div>
  );
}

/* ── Hero ─────────────────────────────────────────────────────────────── */

const TITLE: { w: string; mark?: boolean }[] = [
  { w: 'Turn' }, { w: 'the' }, { w: 'news' }, { w: 'into' }, { w: 'posts' }, { w: 'that' }, { w: 'don’t' },
  { w: 'sound\u00a0', mark: true }, { w: 'like\u00a0', mark: true }, { w: 'a\u00a0', mark: true }, { w: 'bot.', mark: true },
];

const TITLE_TEXT = TITLE.map((t) => t.w.replace('\u00a0', ' ').trim()).join(' ');

function Hero() {
  const [ready, setReady] = useState(false);
  useEffect(() => { const id = requestAnimationFrame(() => setReady(true)); return () => cancelAnimationFrame(id); }, []);
  return (
    <div className="scope-hero">
    <section className={`hero${ready ? ' is-in' : ''}`} aria-labelledby="hero-title">
      <div className="hero__in">
        <div className="hero__head">
          <h1 id="hero-title" className="hero__title" aria-label={TITLE_TEXT}>
            {TITLE.map((t, i) => (
              <span key={i} className={`hero__word js-tip${t.mark ? ' hero__mark' : ''}`} style={{ '--i': i } as CSSProperties}>{t.w}</span>
            ))}
          </h1>
          <p className="hero__sub js-blur-down">
            Pick the feeds you follow. {SITE.name} writes a version for each network, flags the phrases that make a post read as machine-written, and posts when you approve. Free, with your own AI key.
          </p>
          <div className="hero__ctas js-blur-down">
            <Link className="btn btn--dark" to="/sign-up" data-main-action>Create a free account</Link>
            <a className="btn btn--grey" href="#how">See how it works</a>
          </div>
        </div>
        <Demo started={ready} />
      </div>
    </section>
    </div>
  );
}

/* The draft in the demo. The findings and scores are what the app's own lint returns for this text. */
const FINDINGS: { excerpt: string; msg: string; flag: number }[] = [
  { excerpt: 'In today’s fast-paced world', msg: 'Sounds machine-written', flag: 0 },
  { excerpt: 'In today’s', msg: 'Clichéd opening. Start with the news.', flag: 0 },
  { excerpt: 'It’s not just a cleaner — it’s', msg: '“Not just X, it’s Y” is a stock pattern.', flag: 1 },
  { excerpt: 'game-changer', msg: 'Sounds machine-written', flag: 1 },
  { excerpt: 'What do you think?', msg: 'Stock sign-off. End on a fact or a real question.', flag: 2 },
];
const SCORE_AFTER = [58, 34, 10, 0]; // after 0, 1, 2, 3 phrases are fixed
const LAST = 10;
// Pause before each step, in ms: mark ×3, press Unslop, strike ×3, Telegram, press Approve, reply.
const BEATS = [900, 450, 450, 900, 700, 650, 650, 1000, 1500, 450];

function Demo({ started }: { started: boolean }) {
  const [ref, seen] = useSeen<HTMLDivElement>(0.3);
  const [s, setS] = useState(0);
  const [run, setRun] = useState(0);

  useEffect(() => {
    if (!started || !seen) return;
    if (reduced()) { setS(LAST); return; }
    setS(0);
    const timers: number[] = [];
    let t = 600; // let the window land first
    BEATS.forEach((d, i) => { t += d; timers.push(window.setTimeout(() => setS(i + 1), t)); });
    return () => timers.forEach(clearTimeout);
  }, [started, seen, run]);

  const marked = (f: number) => s >= f + 1;
  const struck = (f: number) => s >= f + 5;
  const fixedCount = Math.max(0, Math.min(3, s - 4));
  const score = SCORE_AFTER[fixedCount]!;
  const tone = score < 10 ? 'ok' : score < 30 ? 'mid' : 'bad';
  const word = score < 10 ? 'Clean' : score < 30 ? 'Light' : score < 60 ? 'Sloppy' : 'Heavy';
  const fixing = s === 4 || s === 5 || s === 6;

  const flag = (f: number, text: string) => (
    <span className={`flag${marked(f) ? ' is-marked' : ''}${struck(f) ? ' is-struck' : ''}${s >= LAST ? ' is-done' : ''}`}>{text}</span>
  );

  return (
    <div className="demo js-win" ref={ref}>
      <figure className="app" aria-label="Quilark's editor: a draft whose machine-sounding phrases are flagged and removed, slop score 58 down to 0">
        <div className="app__bar" aria-hidden>
          <span className="app__lights"><span /><span /><span /></span>
          <span className="app__back"><ChevronLeft /></span>
          <span className="app__title">City trials robot street sweepers</span>
          <span className="app__saved">Saved</span>
          <span className="app__btn app__btn-go"><Send />Publish</span>
        </div>
        <div className="app__grid" aria-hidden>
          <div className="app__compose">
            <div className="app__seg"><span aria-current="true">X</span><span>LinkedIn</span><span>Bluesky</span></div>
            <div className="app__editor">
              <p className="app__text">
                {flag(0, 'In today’s fast-paced world, ')}
                <span className={`cap${struck(0) ? ' is-on' : ''}`}><span className="cap__lo">t</span><i aria-hidden>T</i></span>hree robot sweepers start night shifts downtown next week.{' '}
                {flag(1, 'It’s not just a cleaner — it’s a game-changer for the city.')}{' '}
                The council wants to know if they cut noise and cost before buying more.{' '}
                {flag(2, 'What do you think?')}
              </p>
              <div className="app__foot">
                <span className="app__count">{s >= 7 ? '132' : '240'} / 280</span>
                <span className={`app__btn${s === 4 ? ' is-pressed' : ''}`}><Wand2 />{fixing ? 'Fixing…' : 'Unslop'}</span>
              </div>
            </div>
          </div>
          <div className="app__side">
            <div className="meter__head">
              <span className="meter__label">Slop</span>
              <span className={`meter__score tone-${tone}`}><span className="meter__num" key={score}>{score}</span></span>
              <span className="meter__word">{word}</span>
            </div>
            <div className="meter__bar"><i className={`tone-${tone}`} style={{ transform: `scaleX(${Math.max(0.02, score / 100)})` }} /></div>
            <ul className="meter__list">
              {FINDINGS.map((f) => (
                <li key={f.excerpt + f.msg} className={struck(f.flag) ? 'is-fixed' : ''}><mark>{f.excerpt}</mark><span>{f.msg}</span></li>
              ))}
            </ul>
            <p className="meter__more">Runs in your browser as you type. Lower is better.</p>
          </div>
        </div>
      </figure>
      <div className={`tg${s >= 8 ? ' is-on' : ''}`} aria-hidden>
        <div className="tg__bubble">
          <p className="tg__from"><img src="/brand/telegram.svg" alt="" width="14" height="14" />New draft · Robot news</p>
          <p className="tg__title">City trials robot street sweepers</p>
          <p>Three robot sweepers start night shifts downtown next week. The council wants to know if they cut noise and cost before buying more.</p>
          <p className="tg__meta">Slop 0 · X, LinkedIn, Bluesky</p>
        </div>
        <div className="tg__keys">
          <span className={s === 9 ? 'is-pressed' : ''}>Approve</span><span>In 1 hour</span><span>Regenerate</span><span>Skip</span>
        </div>
        <p className={`tg__reply${s >= LAST ? ' is-on' : ''}`}><Check />Approved. Posts within 5 min.</p>
      </div>
      <button type="button" className={`demo__replay${s >= LAST ? ' is-on' : ''}`} onClick={() => setRun((r) => r + 1)} tabIndex={s >= LAST ? 0 : -1} aria-hidden={s < LAST}>
        Replay
      </button>
    </div>
  );
}

/* ── How it works ─────────────────────────────────────────────────────── */

function Steps() {
  return (
    <div className="scope-steps">
      <section className="perks" id="how" aria-labelledby="how-title">
        <div className="perks__in">
          <div className="perks__head reveal">
            <h2 id="how-title" className="h2">From feed to post in three steps</h2>
            <p className="lead">Set it up once. Then approve from your phone, or let a rule post for you.</p>
          </div>
          <div className="perks__grid">
            <SourcesCard />
            <VersionsCard />
            <QueueCard />
          </div>
        </div>
      </section>
    </div>
  );
}

function Perk({ title, text, children, i, refEl, seen }: { title: string; text: string; children: ReactNode; i: number; refEl: React.Ref<HTMLElement>; seen: boolean }) {
  return (
    <article className={`perk reveal${seen ? ' is-in' : ''}`} style={{ '--stagger': i } as CSSProperties} ref={refEl}>
      <h3>{title}</h3>
      <p>{text}</p>
      <div className="perk__stage" aria-hidden><div className="panel perk__panel">{children}</div></div>
    </article>
  );
}

const SOURCES = [
  { name: 'City Hall newsroom', where: 'RSS' },
  { name: 'r/robotics', where: 'Reddit' },
  { name: 'Hacker News: “robots”', where: 'Search' },
  { name: 'The Verge', where: 'RSS' },
];

function SourcesCard() {
  const [ref, seen] = useSeen<HTMLElement>();
  const [ok, setOk] = useState(0);
  useEffect(() => {
    if (!seen) return;
    if (reduced()) { setOk(SOURCES.length); return; }
    const ids = SOURCES.map((_, i) => window.setTimeout(() => setOk(i + 1), 500 + i * 260));
    return () => ids.forEach(clearTimeout);
  }, [seen]);
  return (
    <Perk i={0} refEl={ref} seen={seen} title="Follow what you read" text="News sites, RSS, Reddit, Hacker News, YouTube and more. Checked every hour.">
      {SOURCES.map((x, i) => (
        <div className="perk__row" key={x.name}>
          <span className={`dot${i < ok ? ' is-ok' : ''}`} />
          <b>{x.name}</b>
          <small>{i < ok ? 'Updated now' : x.where}</small>
        </div>
      ))}
    </Perk>
  );
}

const VERSIONS = [
  { p: 'X', n: '132 / 280', w: 0.47 },
  { p: 'LinkedIn', n: '612 / 3000', w: 0.2 },
  { p: 'Bluesky', n: '141 / 300', w: 0.47 },
];

function VersionsCard() {
  const [ref, seen] = useSeen<HTMLElement>();
  return (
    <Perk i={1} refEl={ref} seen={seen} title="Get a version per network" text="Each one fits that network’s limit and your house style, with its slop score beside it.">
      <div className="perk__tabs"><span>City trials robot street sweepers</span></div>
      {VERSIONS.map((v, i) => (
        <div className="perk__ver" key={v.p}>
          <em>{v.p}</em>
          <span className="fill"><i style={{ '--w': v.w, '--i': i } as CSSProperties} /></span>
          <small>{v.n}</small>
        </div>
      ))}
      <div className="perk__lines"><i style={{ width: '92%' }} /><i style={{ width: '74%' }} /></div>
    </Perk>
  );
}

function QueueCard() {
  const [ref, seen] = useSeen<HTMLElement>();
  const [sent, setSent] = useState(false);
  useEffect(() => {
    if (!seen) return;
    if (reduced()) { setSent(true); return; }
    const id = window.setTimeout(() => setSent(true), 1300);
    return () => clearTimeout(id);
  }, [seen]);
  return (
    <Perk i={2} refEl={ref} seen={seen} title="Approve, or let a rule post" text="Tap Approve in the app or in Telegram. Rules keep to your daily cap and quiet hours.">
      <div className="perk__row"><b>X</b><small>Today 18:00</small><span className={`perk__state${sent ? ' is-sent' : ''}`}>{sent ? 'Sent' : 'Queued'}</span></div>
      <div className="perk__row"><b>Bluesky</b><small>Today 18:00</small><span className={`perk__state${sent ? ' is-sent' : ''}`}>{sent ? 'Sent' : 'Queued'}</span></div>
      <div className="perk__row"><b>LinkedIn</b><small>Tomorrow 08:00</small><span className="perk__state">Quiet hours</span></div>
      <div className="perk__row"><b>Telegram</b><small>Today 17:42</small><span className="perk__state is-sent">Sent</span></div>
    </Perk>
  );
}

/* ── Networks ─────────────────────────────────────────────────────────── */

type Net = { name: string; logos: string[]; how: string; need: string; hand?: boolean };
const NETS: Net[] = [
  { name: 'Telegram', logos: ['telegram'], how: 'Your own bot', need: 'A bot token from @BotFather, with the bot added to your channel as an admin' },
  { name: 'Discord, Slack', logos: ['discord', 'slack'], how: 'Webhook', need: 'A channel webhook URL' },
  { name: 'Bluesky', logos: ['bluesky'], how: 'App password', need: 'An app password from Bluesky settings' },
  { name: 'Mastodon', logos: ['mastodon'], how: 'Access token', need: 'A token from your server' },
  { name: 'X', logos: ['x'], how: 'Your own X app', need: 'API keys from the X developer site. X may bill you for API use.' },
  { name: 'LinkedIn, Facebook Pages, Instagram, Threads, Reddit, Pinterest, TikTok', logos: ['linkedin', 'facebook', 'instagram', 'threads', 'reddit', 'pinterest', 'tiktok'], how: 'Sign in', need: 'A free developer app of your own. No platform review to post to your own accounts.' },
  { name: 'WhatsApp', logos: ['whatsapp'], how: 'Business template', need: 'A WhatsApp Business number and an approved template' },
  { name: 'Any other site', logos: [], how: 'Webhook or Postiz', need: 'A URL that accepts posts, or a Postiz account' },
  { name: 'No setup at all', logos: [], how: 'Share by hand', need: 'Nothing. Copy, open the app, or use your phone’s Share sheet.', hand: true },
];

function Networks() {
  return (
    <div className="scope-networks">
      <section className="versus" id="networks" aria-labelledby="nets-title">
        <div className="versus__head reveal">
          <p className="eyebrow">Where it posts</p>
          <h2 id="nets-title" className="h2">14 networks, and anywhere else by hand</h2>
          <p className="lede">What each one needs, before you start.</p>
        </div>
        <div className="versus__box reveal zoom">
          <table>
            <thead><tr><th scope="col">Network</th><th scope="col"><b>How it connects</b></th><th scope="col" className="us"><b>What you need</b></th></tr></thead>
            <tbody>
              {NETS.map((n) => (
                <tr key={n.name} className={n.hand ? 'sum' : undefined}>
                  <td>
                    <span className="net">
                      {n.logos.length > 0 && (
                        <span className="net__logos">{n.logos.map((l) => <span className="net__logo" key={l}><img src={`/brand/${l}.svg`} alt="" width="16" height="16" loading="lazy" /></span>)}</span>
                      )}
                      <span>{n.name}</span>
                    </span>
                  </td>
                  <td>{n.how}</td>
                  <td className="us">{n.need}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="versus__more reveal"><span className="versus__slot"><Link to="/help#channels">Setup steps for each network</Link></span></div>
        <p className="versus__note">Network names and logos belong to their owners. {SITE.name} isn’t made or endorsed by any of them.</p>
      </section>
    </div>
  );
}

/* ── Questions ────────────────────────────────────────────────────────── */

const QA: { q: string; a: ReactNode }[] = [
  {
    q: 'What is the slop score?',
    a: <>
      <p>A count of the habits that make a post read as machine-written: stock words like <mark>delve</mark> or <mark>game-changer</mark>, openers like “In today’s world”, “It’s not just X, it’s Y”, sign-offs like “Thoughts?”, and piles of hashtags, emoji or exclamation marks.</p>
      <div className="hint"><b>Scale</b><div>Each find adds points. Under 10 is clean, 60 and over is heavy.</div></div>
      <p>It runs in your browser as you type, and Unslop rewrites the draft with your AI model.</p>
    </>,
  },
  {
    q: 'What does it cost?',
    a: <p>{SITE.name} is free. Drafts are written with your own AI key, so any AI cost is between you and your provider. Groq, Google Gemini and Cloudflare Workers AI have free tiers. X may charge for API access on your own developer account.</p>,
  },
  {
    q: 'Will it post without asking me?',
    a: <p>Only if you turn on Autopilot for a rule. Then it posts only when every version is under your slop limit and the network’s length limit, and within your daily cap and quiet hours. Otherwise it sends you the draft to approve.</p>,
  },
  {
    q: 'Which AI can I use?',
    a: <p>OpenAI, Anthropic, Google Gemini, Groq, Mistral, xAI, DeepSeek, OpenRouter, Together AI, Fireworks, Cloudflare Workers AI, or any OpenAI-compatible endpoint. You can set a backup model for when the first one fails.</p>,
  },
  {
    q: 'Where are my keys kept?',
    a: <p>Keys and tokens are encrypted before they are stored and are never shown again, not even to you. They are never put into AI prompts. You can remove any of them at any time.</p>,
  },
  {
    q: 'Can I delete everything?',
    a: <p>Yes. In Settings, <b>Delete account</b> removes your account and everything in it: sources, drafts, images, keys, channels and rules. No ads, no tracking.</p>,
  },
];

function Questions() {
  const [open, setOpen] = useState<Set<number>>(() => new Set([0]));
  const toggle = (i: number) => setOpen((o) => { const n = new Set(o); if (n.has(i)) n.delete(i); else n.add(i); return n; });
  return (
    <div className="scope-questions">
      <section className="faq" id="questions" aria-labelledby="faq-title">
        <h2 id="faq-title" className="eyebrow">Questions</h2>
        <div className="faq__box">
          <ul>
            {QA.map((x, i) => {
              const on = open.has(i);
              return (
                <li className={`faq__item reveal${on ? ' is-open' : ''}`} key={x.q} style={{ '--stagger': Math.min(i, 4) } as CSSProperties}>
                  <h3 className="faq__h">
                    <button type="button" className="faq__q" id={`faq-q-${i}`} aria-expanded={on} aria-controls={`faq-a-${i}`} onClick={() => toggle(i)}>
                      <span className="faq__label">{x.q}</span>
                      <span className="faq__chev" aria-hidden><svg width="12" height="7" fill="none"><path stroke="currentColor" d="m1 1 4.27 4.29a1 1 0 0 0 1.41 0L11 1" /></svg></span>
                    </button>
                  </h3>
                  <div className="faq__a" id={`faq-a-${i}`} role="region" aria-labelledby={`faq-q-${i}`}>{x.a}</div>
                </li>
              );
            })}
          </ul>
        </div>
        <p className="faq__more">More in <Link to="/help">Help</Link>.</p>
      </section>
    </div>
  );
}

function Finale() {
  return (
    <div className="scope-closing">
      <section className="finale" aria-labelledby="finale-title">
        <div className="finale__glow" aria-hidden />
        <div className="finale__in">
          <p className="finale__kicker">Free, with your own AI key</p>
          <h2 id="finale-title">Your next post, minus the filler.</h2>
          <p className="finale__text">Bring the feeds you read and the networks you already use. Approve from your phone.</p>
          <div className="finale__acts">
            <Link className="finale__go" to="/sign-up">Create a free account</Link>
            <Link className="finale__see" to="/help">Read the guide</Link>
          </div>
          <p className="finale__fine">Already have one? <Link to="/sign-in">Sign in</Link></p>
        </div>
      </section>
    </div>
  );
}

function Footer() {
  return (
    <div className="scope-footer">
      <footer className="footer">
        <div className="wrap footer__inner">
          <div className="footer__grid">
            <div className="footer__about">
              <a className="brand" href="#main" aria-label={`${SITE.name}, top of page`}>
                <img className="brand__mark" src="/icons/icon.svg" alt="" width="24" height="24" />
                <span className="brand__word">{SITE.name}</span>
              </a>
              <p className="footer__pitch">{SITE.name} turns the news you follow into posts for every network, and flags AI filler before anything goes out. Say it “quill-lark”.</p>
            </div>
            <nav className="footer__col" aria-labelledby="foot-product">
              <h2 className="footer__heading" id="foot-product">Product</h2>
              <ul>
                <li><a href="#how">How it works</a></li>
                <li><a href="#networks">Networks</a></li>
                <li><a href="#questions">Questions</a></li>
              </ul>
            </nav>
            <nav className="footer__col" aria-labelledby="foot-start">
              <h2 className="footer__heading" id="foot-start">Get started</h2>
              <ul>
                <li><Link to="/sign-up">Create an account</Link></li>
                <li><Link to="/sign-in">Sign in</Link></li>
                <li><Link to="/help">Help</Link></li>
              </ul>
            </nav>
            <nav className="footer__col" aria-labelledby="foot-legal">
              <h2 className="footer__heading" id="foot-legal">Your data</h2>
              <ul>
                <li><Link to="/privacy">Privacy</Link></li>
                <li><Link to="/data-deletion">Delete your data</Link></li>
              </ul>
            </nav>
          </div>
          <div className="footer__base">
            <p className="footer__copy">© 2026 {SITE.name}</p>
            <div className="footer__legal"><Link to="/terms">Terms</Link><Link to="/privacy">Privacy</Link></div>
            <p className="footer__aside">A question or a bug? <a href={SITE.contact} rel="noopener">Open an issue on {SITE.contactLabel}</a>.</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
