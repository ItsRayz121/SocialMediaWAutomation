import { Check, KeyRound, Rss, Send, Sparkles } from 'lucide-react';
import { Link } from 'react-router';
import { SITE } from '../lib/site';

const CHANNELS = ['Telegram', 'Discord', 'Slack', 'Bluesky', 'Mastodon', 'X', 'LinkedIn', 'Facebook Pages', 'Instagram', 'Threads', 'Reddit', 'Pinterest', 'TikTok', 'WhatsApp', 'Webhooks'];

/** What signed-out visitors see at "/". Static: no API calls, so crawlers cost nothing. */
export function Landing() {
  return (
    <div className="landing">
      <header className="landing-bar">
        <span className="landing-name"><img src="/icons/icon.svg" alt="" width="28" height="28" />{SITE.name}</span>
        <span className="spacer" />
        <Link className="btn btn-quiet" to="/sign-in">Sign in</Link>
      </header>

      <main>
        <section className="landing-hero" aria-labelledby="hero-title">
          <div className="landing-copy">
            <h1 id="hero-title">Your feeds in.<br />Posts out.</h1>
            <p className="landing-lede">
              Pick the news you follow. {SITE.name} drafts a post for each channel, flags AI filler, and posts when you tap Approve, or on its own within the limits you set.
            </p>
            <div className="row landing-cta">
              <Link className="btn btn-primary" to="/sign-up">Create a free account</Link>
              <Link className="linklike" to="/sign-in">I have an account</Link>
            </div>
          </div>
          {/* The real approval message the Telegram bot sends, drawn in code. */}
          <figure className="tg-demo" aria-label="Example: a draft waiting for approval in Telegram">
            <div className="tg-bubble">
              <p className="tg-head">New draft · Robot news</p>
              <p className="tg-title">City trials robot street sweepers</p>
              <p>Three robot sweepers start night shifts downtown next week. The city wants to know if they cut noise and cost before buying more.</p>
              <p className="tg-meta">Slop 12 · X, LinkedIn, Bluesky</p>
            </div>
            <div className="tg-keys" aria-hidden>
              <span>Approve</span><span>In 1 hour</span><span>Regenerate</span><span>Skip</span>
            </div>
            <figcaption className="small muted">What lands in your Telegram</figcaption>
          </figure>
        </section>

        <section className="landing-steps" aria-labelledby="how-title">
          <h2 id="how-title">How it works</h2>
          <ol>
            <li><Rss aria-hidden /><div><strong>Follow sources</strong><p>RSS, sites, Reddit, Hacker News and more, checked every hour.</p></div></li>
            <li><Sparkles aria-hidden /><div><strong>Get drafts</strong><p>One version per platform, in your house style, with a score for stock AI phrasing.</p></div></li>
            <li><Send aria-hidden /><div><strong>Post or schedule</strong><p>Approve in the app or from Telegram. Rules can post for you, with daily caps and quiet hours.</p></div></li>
          </ol>
        </section>

        <section className="landing-channels" aria-labelledby="ch-title">
          <h2 id="ch-title">Posts to</h2>
          <ul>{CHANNELS.map((c) => <li key={c}>{c}</li>)}</ul>
          <p className="small muted">Some platforms need a free developer app of your own. No channel? Share by hand from any draft.</p>
        </section>

        <section className="landing-keys" aria-labelledby="keys-title">
          <KeyRound aria-hidden />
          <div>
            <h2 id="keys-title">Your keys stay yours</h2>
            <ul>
              <li><Check aria-hidden />Use your own AI key. Groq, Gemini and others have free tiers.</li>
              <li><Check aria-hidden />Keys and tokens are encrypted and never shown again.</li>
              <li><Check aria-hidden />No ads, no tracking, delete everything in one step.</li>
            </ul>
          </div>
        </section>
      </main>

      <footer className="landing-foot">
        <Link to="/privacy">Privacy</Link>
        <Link to="/terms">Terms</Link>
        <Link to="/data-deletion">Delete data</Link>
      </footer>
    </div>
  );
}
