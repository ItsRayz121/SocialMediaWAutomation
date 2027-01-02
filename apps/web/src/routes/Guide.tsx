import { IMAGE_PROVIDERS, PROVIDERS, type ProviderId } from '@autopilot/core';
import { ExternalLink } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { useSession } from '../lib/session';
import { SITE } from '../lib/site';
import '../styles/help.css';

/**
 * Longer help articles at /help/guides/:slug. Provider names, key pages and free-tier notes come from the same
 * PROVIDERS table the app uses, so they can't drift from the AI keys form. Model advice is by tier, not by price:
 * prices change monthly, so each provider's own pricing page is linked instead. Checked 2026-12-20.
 */
export const GUIDES = [
  { slug: 'ai-keys', title: 'Get an AI key', lede: 'Where to get a key for each provider, and how to add it.' },
  { slug: 'write-models', title: 'Pick a Write model', lede: 'Which models write good posts, free and paid.' },
  { slug: 'unslop', title: 'Unslop: posts that don’t read like AI', lede: 'What the slop score checks and which model to use.' },
  { slug: 'image-models', title: 'Pick an image model', lede: 'Cheap and good options for pictures.' },
  { slug: 'automation-flow', title: 'How automations work', lede: 'From a new story to a post, step by step.' },
] as const;

const CHECKED = 'December 2026';

/** Each provider's own pricing or model list. Checked 2026-12-20. */
const PRICING: Partial<Record<ProviderId, string>> = {
  openai: 'https://openai.com/api/pricing/',
  anthropic: 'https://www.anthropic.com/pricing',
  gemini: 'https://ai.google.dev/gemini-api/docs/pricing',
  groq: 'https://groq.com/pricing',
  mistral: 'https://mistral.ai/pricing',
  xai: 'https://docs.x.ai/docs/models',
  deepseek: 'https://api-docs.deepseek.com/quick_start/pricing',
  openrouter: 'https://openrouter.ai/models',
  together: 'https://www.together.ai/pricing',
  fireworks: 'https://fireworks.ai/pricing',
  cloudflare: 'https://developers.cloudflare.com/workers-ai/platform/pricing/',
};

const Ext = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} target="_blank" rel="noopener noreferrer">{children}<ExternalLink aria-hidden className="ext" /></a>
);

export function Guide() {
  const { slug } = useParams();
  const { me } = useSession();
  const g = GUIDES.find((x) => x.slug === slug);
  useEffect(() => { window.scrollTo(0, 0); if (g) document.title = `${g.title} · ${SITE.name}`; }, [g]);

  return (
    <div className="help">
      <nav className="legal-nav help-nav" aria-label="Site">
        <Link to="/" className="help-brand"><img src="/icons/icon.svg" alt="" width={24} height={24} />{SITE.name}</Link>
        <span className="spacer" />
        <Link to="/help">All help</Link>
        {me ? <Link to="/">Back to the app</Link> : <Link to="/sign-in">Sign in</Link>}
      </nav>
      {!g ? (
        <main className="help-body guide"><article className="help-doc"><h1>Not found</h1><p><Link to="/help">All help</Link></p></article></main>
      ) : (
        <>
          <header className="help-head">
            <p className="guide-kicker"><Link to="/help#guides">Guides</Link></p>
            <h1>{g.title}</h1>
            <p className="help-lede">{g.lede}</p>
          </header>
          <main className="help-body guide">
            <article className="help-doc">
              {g.slug === 'ai-keys' && <AiKeys />}
              {g.slug === 'write-models' && <WriteModels />}
              {g.slug === 'unslop' && <Unslop />}
              {g.slug === 'image-models' && <ImageModels />}
              {g.slug === 'automation-flow' && <AutomationFlow />}
              <p className="guide-note">Checked {CHECKED}. Providers change models, prices and free limits often, so check their pages before you rely on a number.</p>
              <nav className="guide-more" aria-label="More guides">
                <h2>More guides</h2>
                <ul>{GUIDES.filter((x) => x.slug !== g.slug).map((x) => <li key={x.slug}><Link to={`/help/guides/${x.slug}`}>{x.title}</Link></li>)}</ul>
              </nav>
            </article>
          </main>
        </>
      )}
    </div>
  );
}

function AiKeys() {
  const order: ProviderId[] = ['gemini', 'groq', 'openrouter', 'mistral', 'cloudflare', 'openai', 'anthropic', 'xai', 'deepseek', 'together', 'fireworks'];
  return (
    <>
      <section className="help-topic">
        <h2>You may not need one</h2>
        <p>{SITE.name} free works with no key: a built-in model with a daily limit per workspace. Add your own key when you want more posts a day, a stronger model, or images in automations.</p>
      </section>
      <section className="help-topic">
        <h2>Add a key in {SITE.name}</h2>
        <ol>
          <li>Create the key on the provider’s site (links below). Copy it right away: most sites show it only once.</li>
          <li>In {SITE.name}, open <b>AI keys</b> › <b>Add</b>, pick the provider and paste the key.</li>
          <li>Open <b>Models</b>, pick a model for Write (and Unslop or Images if you like), then tap the test button next to it.</li>
        </ol>
        <p>Keys are encrypted before they are stored, never shown again and never put into prompts. Any cost is on your account with that provider; set a monthly spending limit there if it offers one.</p>
      </section>
      <section className="help-topic">
        <h2>Providers</h2>
        <div className="guide-table" role="table" aria-label="AI providers">
          {order.map((id) => {
            const p = PROVIDERS[id];
            return (
              <div className="guide-row" role="row" key={id}>
                <div role="cell" className="guide-name"><b>{p.name}</b><span className={`chip ${p.cost === 'free_key' ? 'chip-free' : ''}`}>{p.cost === 'free_key' ? 'Free tier' : 'Paid'}</span></div>
                <div role="cell" className="small">
                  {p.freeNote && <span>{p.freeNote} </span>}
                  {IMAGE_PROVIDERS.includes(id) && <span>Also makes images. </span>}
                  {id === 'cloudflare' && <span>Needs your account ID too, and a token with Workers AI permission. </span>}
                </div>
                <div role="cell" className="guide-links small">
                  {p.keyUrl && <Ext href={p.keyUrl}>Get a key</Ext>}
                  {PRICING[id] && <Ext href={PRICING[id]!}>Prices</Ext>}
                </div>
              </div>
            );
          })}
        </div>
        <p><b>Custom:</b> any service that speaks the OpenAI API (a local server, a gateway). Paste its base URL and key.</p>
      </section>
      <section className="help-topic">
        <h2>Which one first?</h2>
        <ul>
          <li><b>Free and simple:</b> Google Gemini or Groq. Both have free tiers; Gemini’s free tier may use your prompts to improve Google’s products.</li>
          <li><b>Many models with one key:</b> OpenRouter. Models ending in <code>:free</code> cost nothing, with a small daily cap.</li>
          <li><b>Best writing:</b> Anthropic (Claude) or OpenAI. Paid, and usually worth it for posts you publish under your name.</li>
          <li><b>Images:</b> OpenAI, Google Gemini, xAI, Together AI or your own Cloudflare account. See <Link to="/help/guides/image-models">Pick an image model</Link>.</li>
        </ul>
      </section>
    </>
  );
}

function WriteModels() {
  return (
    <>
      <section className="help-topic">
        <h2>What Write does</h2>
        <p>Write turns a story from your Inbox into a post for each network, using your prompt, tone and house style. It runs in Studio and in automations. Short posts don’t need a big model; a fast, cheap one is usually enough.</p>
      </section>
      <section className="help-topic">
        <h2>Good picks by budget</h2>
        <ul>
          <li><b>Free:</b> {SITE.name} free (no key). Or a Gemini “Flash” model, a Groq model, or an OpenRouter <code>:free</code> model. Good for news summaries; free tiers have daily caps and can be slow at busy times.</li>
          <li><b>Cheap:</b> the small or “mini” tier from OpenAI, Anthropic’s Haiku tier, DeepSeek, or Mistral’s small models. Cost per post is a small fraction of a cent at typical post lengths.</li>
          <li><b>Best quality:</b> the main models from Anthropic (Claude Sonnet tier) or OpenAI. Worth it for LinkedIn posts, threads and anything long.</li>
        </ul>
        <p>Model names change every few months. In Models, the list shows only models that write text, marks free ones, and has a <b>Free only</b> filter.</p>
      </section>
      <section className="help-topic">
        <h2>Use a backup</h2>
        <p>Each step can have up to four models. If the first fails (limit reached, provider down), the next one runs. A common setup: a free model first, a cheap paid one as the backup.</p>
      </section>
      <section className="help-topic">
        <h2>Check before you rely on it</h2>
        <ul>
          <li>Tap the test button next to a model: it sends a tiny request and shows how long it took.</li>
          <li>Use <b>Try it</b> under the step to see a real answer.</li>
          <li><b>AI keys</b> shows calls and tokens per key this month, as the provider reports them.</li>
        </ul>
      </section>
    </>
  );
}

function Unslop() {
  return (
    <>
      <section className="help-topic">
        <h2>The slop score</h2>
        <p>Every draft gets a score from 0 (clean) to 100 (reads like AI). It is checked in your browser, free and instant. It looks for:</p>
        <ul>
          <li>Words and phrases AI overuses (“delve”, “tapestry”, “in today’s fast-paced world”, “game-changer”…), plus your own banned words from Style.</li>
          <li>Stock openers and sign-offs, lists of three, “it’s not just X, it’s Y”, em dashes, and too many emoji, hashtags or exclamation marks.</li>
          <li>Posts over the network’s length limit.</li>
        </ul>
      </section>
      <section className="help-topic">
        <h2>What Unslop does</h2>
        <p>Unslop sends the draft and the exact problems found back to an AI, with the rule to reword every sentence, keep every fact, link and number, and add nothing new. Phrases copied from the original story (five or more words in a row) are listed for rewording too. You see the score before and after.</p>
        <ul>
          <li><b>In Studio:</b> tap Unslop on any version.</li>
          <li><b>In automations:</b> on by default (“Unslop the text” in the rule). It runs when the score is above 0 or the draft copies phrases from the story or is too long for a summary (about 60% of the story’s words), keeps the rewrite only if it is no worse and still fits the network, and does at most three networks per story. If it fails, the original draft goes on and the message says so.</li>
        </ul>
      </section>
      <section className="help-topic">
        <h2>Which model</h2>
        <ul>
          <li>Rewriting a short post is an easy job: a fast, cheap model is fine. With no Unslop model set, Write’s models are used.</li>
          <li>Use a <b>different model</b> from Write if you can. A second model catches habits the first one has.</li>
          <li>On {SITE.name} free, each rewrite counts as one of your daily free drafts, so Unslop roughly halves how many automatic posts you get a day.</li>
        </ul>
      </section>
    </>
  );
}

function ImageModels() {
  return (
    <>
      <section className="help-topic">
        <h2>Where images come from</h2>
        <ul>
          <li><b>Stock:</b> Openverse, Wikimedia, Pexels, Pixabay and Unsplash in Studio. Free, real photos, with the credit line added.</li>
          <li><b>Cards:</b> text on a background, drawn in your browser at each network’s size. Free.</li>
          <li><b>AI:</b> your Images models, in 10 styles (editorial photo, flat illustration…).</li>
        </ul>
      </section>
      <section className="help-topic">
        <h2>AI image models by budget</h2>
        <ul>
          <li><b>Free:</b> {SITE.name} free in Studio (FLUX.1 schnell, a few a day, always square). Or your own Cloudflare account: FLUX models there use its daily free allowance.</li>
          <li><b>Cheapest paid:</b> FLUX “schnell”-class models on Together AI, usually well under one cent an image. Fast and good for illustrations and backgrounds.</li>
          <li><b>Good value:</b> OpenAI’s image model at low or medium quality, or Google’s Imagen “Fast” tier through a Gemini key. Better with faces, hands and text in the picture.</li>
          <li><b>Best quality:</b> the high-quality settings of the same models. Several times the price; rarely needed for social posts.</li>
        </ul>
        <p>Image models that can draw are listed only for OpenAI, Google Gemini, xAI, Together AI, Cloudflare and custom endpoints.</p>
      </section>
      <section className="help-topic">
        <h2>In automations</h2>
        <p>In a rule, set <b>Image</b> to <b>From story</b> to use the official picture on the story’s page: free, no key, with a credit line when it fits. Or pick <b>AI</b>, which needs an image model with your own key ({SITE.name} free isn’t used for automatic images). The picture is drawn a few minutes after the text, in the editorial photo style. If it fails, the post goes without one. Instagram, Pinterest and TikTok need an image, so they’re skipped when there isn’t one.</p>
      </section>
      <section className="help-topic">
        <h2>Good to know</h2>
        <ul>
          <li>AI images can get facts wrong. For news about real people or events, a stock photo is often the honest choice.</li>
          <li>Each style has a list of things to avoid (text, logos, extra fingers), sent with every request.</li>
          <li>Testing an image model only checks that the key can see it: a test picture would cost money.</li>
        </ul>
      </section>
    </>
  );
}

function AutomationFlow() {
  return (
    <>
      <section className="help-topic">
        <h2>The flow</h2>
        <ol className="guide-steps">
          <li><b>New stories arrive.</b> Your sources are checked about once an hour. Stories land in the Inbox.</li>
          <li><b>A rule matches.</b> Each rule watches its sources for its match words and skips its skip words. It only reacts to stories that arrive after you create it or turn it back on. To use any other story, open <b>My flow</b> › Words match and tap <b>Write it</b>.</li>
          <li><b>Write.</b> About once a minute, one matched story is drafted for each network in the rule, with the rule’s prompt and your Write models.</li>
          <li><b>Unslop</b> (if on). Drafts that score above 0, copy the story’s wording or run too long are rewritten and kept only if they get better and still fit.</li>
          <li><b>Image</b> (if on). A minute or so later, the story’s own picture is attached (or a card with its headline when it has none), or one is drawn with your image model.</li>
          <li><b>Ask me or Autopilot.</b>
            <ul>
              <li><b>Ask me:</b> the post arrives in your Telegram chat with the {SITE.name} bot (and in Automations) with buttons: Approve, In 1 hour, Copy, Regenerate (up to 3 times), Unslop, Skip, and Edit to open it in Studio.</li>
              <li><b>Autopilot:</b> it posts by itself and never asks. A draft over your slop limit, or too long, is rewritten up to twice (each rewrite is another AI call), then dropped. My flow shows why.</li>
            </ul>
          </li>
          <li><b>Post.</b> Queued posts go out within five minutes, outside your quiet hours. Failed ones retry after 2, 10 and 30 minutes, then you get a message with a Retry button. Posts in your Telegram inbox have Copy, Regenerate and Unslop under them.</li>
        </ol>
      </section>
      <section className="help-topic">
        <h2>Set it up once</h2>
        <ol>
          <li>Connect sources (<b>Sources</b>).</li>
          <li>Pick models, or keep {SITE.name} free (<b>Models</b>).</li>
          <li>Link Telegram (<b>Settings</b>). This also adds a <b>Telegram inbox</b> channel: posts sent there arrive in your chat, ready to copy anywhere, X included.</li>
          <li>Connect the networks you post to (<b>Channels</b>).</li>
          <li>Create a rule (<b>Automations</b>): sources, match words, prompt, channels, Ask me or Autopilot, posts per day, Unslop, image, quiet hours.</li>
        </ol>
        <p>After that you don’t need to open {SITE.name}: drafts come to Telegram, and you approve with one tap or let Autopilot post.</p>
      </section>
      <section className="help-topic">
        <h2>Timing and limits</h2>
        <ul>
          <li>A story usually reaches you within about an hour of being published: up to an hour to be fetched, then a few minutes to draft, plus about five more with an image.</li>
          <li>Each rule drafts at most its <b>posts per day</b>: you pick the number, 1 to 50, counted over the last 24 hours and spread out (6 a day is one about every 4 hours). Other stories wait; at the next turn, the newest one from the last 12 hours goes out. <b>Post now</b> in the bot doesn’t wait. Telegram tells you once a day when the limit is hit.</li>
          <li>{SITE.name} free has a daily limit per workspace, reset at 00:00 UTC. When it’s used up, runs show “limit reached” and the rule keeps going the next day; it is never paused for that.</li>
          <li>Three drafting failures in a row (a broken key, a deleted prompt) pause the rule, with one message saying why.</li>
        </ul>
      </section>
      <section className="help-topic">
        <h2>Keeping it from reading like a bot</h2>
        <ul>
          <li>Start with <b>Ask me</b>. Move a rule to Autopilot once its drafts rarely need edits.</li>
          <li>Keep posts per day low, use quiet hours, and write a house style in <b>Style</b> (words you never use, how you sound).</li>
          <li>Leave Unslop on, and set a strict slop limit for Autopilot (20–30).</li>
        </ul>
      </section>
    </>
  );
}
