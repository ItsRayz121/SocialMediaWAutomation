import { Bell, Check, ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { HelpTip } from '../components/HelpTip';
import { InstallButton } from '../components/InstallButton';
import { api, type AiKey, type AutomationRun, type QueuedPost } from '../lib/api';

export function Home() {
  const [keys, setKeys] = useState<AiKey[] | null>(null);
  const [sources, setSources] = useState<number>(0);
  const [channels, setChannels] = useState(0);
  const [sent, setSent] = useState(false);
  const [waiting, setWaiting] = useState(0);
  useEffect(() => {
    api<{ channels: unknown[] }>('/api/channels').then((r) => setChannels(r.channels.length)).catch(() => {});
    api<{ posts: QueuedPost[] }>('/api/posts').then((r) => setSent(r.posts.some((p) => p.status === 'sent'))).catch(() => {});
    api<{ runs: AutomationRun[] }>('/api/automations').then((r) => setWaiting(r.runs.filter((x) => x.status === 'awaiting').length)).catch(() => {});
    api<{ keys: AiKey[] }>('/api/keys').then((r) => setKeys(r.keys)).catch(() => setKeys([]));
    api<{ sources: unknown[] }>('/api/sources').then((r) => setSources(r.sources.length)).catch(() => setSources(0));
  }, []);
  const steps = [
    { label: 'Connect a source', to: '/sources', done: sources > 0 },
    { label: 'Add an AI key', to: '/keys', done: (keys?.length ?? 0) > 0 },
    { label: 'Connect a channel', to: '/channels', done: channels > 0 },
    { label: 'Publish your first post', to: '/studio', done: sent },
  ];
  const done = steps.filter((s) => s.done).length;

  return (
    <>
      <div className="page-head">
        <h1>
          Get set up
          <HelpTip label="Setup">Four steps to your first post. Free options exist for every step.</HelpTip>
        </h1>
      </div>
      {waiting > 0 && (
        <Link className="notice" to="/automations"><Bell aria-hidden /><span className="num">{waiting} {waiting === 1 ? 'draft needs' : 'drafts need'} you</span></Link>
      )}
      <p className="small muted num">{done} of {steps.length} done</p>
      <div className="progress" aria-hidden><i style={{ width: `${(done / steps.length) * 100}%` }} /></div>
      <ol className="steps">
        {steps.map((s) => {
          const inner = (
            <>
              <span className="step-box">{s.done && <Check aria-hidden />}</span>
              <span className="step-text"><span>{s.label}</span></span>
              {!s.done && <ChevronRight aria-hidden className="muted" />}
            </>
          );
          return <li key={s.label}><Link className={`step${s.done ? ' done' : ''}`} to={s.to}>{inner}</Link></li>;
        })}
      </ol>
      <div className="section-gap"><InstallButton /></div>
    </>
  );
}
