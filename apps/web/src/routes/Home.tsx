import { Bell, Check, ChevronRight, Clock, Power, Route } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { HelpTip } from '../components/HelpTip';
import { InstallButton } from '../components/InstallButton';
import { api, type AiKey, type AutomationRun, type PlatformAi, type QueuedPost, type Rule, type TelegramStatus } from '../lib/api';
import { clock } from '../lib/time';

const WEEK = 7 * 86_400_000;

export function Home() {
  const [keys, setKeys] = useState<AiKey[] | null>(null);
  const [freeAi, setFreeAi] = useState(false);
  const [sources, setSources] = useState<number>(0);
  const [channels, setChannels] = useState(0);
  const [posts, setPosts] = useState<QueuedPost[]>([]);
  const [waiting, setWaiting] = useState(0);
  const [ruleList, setRuleList] = useState<Rule[]>([]);
  const rules = ruleList.length;
  const [telegram, setTelegram] = useState(false);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    void Promise.all([
      api<{ channels: unknown[] }>('/api/channels').then((r) => setChannels(r.channels.length)).catch(() => {}),
      api<{ posts: QueuedPost[] }>('/api/posts').then((r) => setPosts(r.posts)).catch(() => {}),
      api<{ rules: Rule[]; runs: AutomationRun[] }>('/api/automations').then((r) => { setRuleList(r.rules); setWaiting(r.runs.filter((x) => x.status === 'awaiting').length); }).catch(() => {}),
      api<{ keys: AiKey[] }>('/api/keys').then((r) => setKeys(r.keys)).catch(() => setKeys([])),
      api<PlatformAi>('/api/platform-ai').then((r) => setFreeAi(r.available)).catch(() => {}),
      api<{ sources: unknown[] }>('/api/sources').then((r) => setSources(r.sources.length)).catch(() => setSources(0)),
      api<TelegramStatus>('/api/telegram').then((r) => setTelegram(!!r.linked)).catch(() => {}),
    ]).finally(() => setLoaded(true));
  }, []);
  const sent = posts.filter((p) => p.status === 'sent');
  const steps = [
    { label: 'Connect a source', to: '/sources', done: sources > 0 },
    { label: freeAi ? 'Pick an AI (free one built in)' : 'Add an AI key', to: freeAi ? '/models' : '/keys', done: (keys?.length ?? 0) > 0 || freeAi },
    // Linking Telegram adds a "Telegram inbox" channel, so it comes before channels.
    { label: 'Link Telegram for drafts', to: '/settings', done: telegram, optional: true },
    { label: 'Connect a channel', to: '/channels', done: channels > 0 },
    { label: 'Create an automation', to: '/automations', done: rules > 0 },
    { label: 'Publish your first post', to: '/studio', done: sent.length > 0 },
  ];
  const done = steps.filter((s) => s.done).length;
  const allDone = loaded && done === steps.length;
  const week = Date.now() - WEEK;
  // Why nothing arrives: every rule is off, or each one that is on has a wait before its next story.
  const on = ruleList.filter((r) => r.enabled);
  const next = on.length && on.every((r) => r.nextAt) ? on.reduce((a, b) => (a.nextAt! <= b.nextAt! ? a : b)) : null;

  return (
    <>
      <div className="page-head">
        <h1>
          {allDone ? 'Home' : 'Get set up'}
          {!allDone && <HelpTip label="Setup">An automation drafts new stories for you and sends them to Telegram or your channels. Free options exist for every step.</HelpTip>}
        </h1>
      </div>
      {waiting > 0 && (
        <Link className="notice" to="/automations"><Bell aria-hidden /><span className="num">{waiting} {waiting === 1 ? 'draft needs' : 'drafts need'} you</span></Link>
      )}
      {rules > 0 && !on.length && (
        <Link className="notice" to="/automations"><Power aria-hidden /><span>{ruleList.some((r) => r.pausedReason) ? 'Automation paused. See why' : 'Automation is off. Turn it on'}</span></Link>
      )}
      {next && (
        <Link className="notice" to="/automations"><Clock aria-hidden /><span className="num">Next {next.mode === 'auto' ? 'post' : 'draft'} around {clock(next.nextAt!)}</span></Link>
      )}
      {allDone ? (
        <dl className="stats">
          <div><dt>Sent this week</dt><dd className="num">{sent.filter((p) => p.updatedAt > week).length}</dd></div>
          <div><dt>Queued</dt><dd className="num">{posts.filter((p) => p.status === 'queued' || p.status === 'sending').length}</dd></div>
          <div><dt>Failed</dt><dd className="num">{posts.filter((p) => p.status === 'failed').length}</dd><dd className="small"><Link to="/queue">Queue</Link></dd></div>
          <div><dt>Rules</dt><dd className="num">{rules}</dd><dd className="small"><Link to="/activity">Activity</Link></dd></div>
        </dl>
      ) : (
        <>
          <p className="small muted num">{done} of {steps.length} done</p>
          <div className="progress" aria-hidden><i style={{ width: `${(done / steps.length) * 100}%` }} /></div>
          <ol className="steps">
            {steps.map((s) => (
              <li key={s.label}>
                <Link className={`step${s.done ? ' done' : ''}`} to={s.to}>
                  <span className="step-box">{s.done && <Check aria-hidden />}</span>
                  <span className="step-text"><span>{s.label}</span>{s.optional && !s.done && <span className="small muted"> · optional</span>}</span>
                  {!s.done && <ChevronRight aria-hidden className="muted" />}
                </Link>
              </li>
            ))}
          </ol>
        </>
      )}
      <div className="section-gap row row-wrap"><Link className="btn btn-quiet" to="/flow"><Route aria-hidden />See my flow</Link><InstallButton /></div>
    </>
  );
}
