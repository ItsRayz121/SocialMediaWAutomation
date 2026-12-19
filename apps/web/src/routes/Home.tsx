import { Check, ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { HelpTip } from '../components/HelpTip';
import { InstallButton } from '../components/InstallButton';
import { api, type AiKey } from '../lib/api';

export function Home() {
  const [keys, setKeys] = useState<AiKey[] | null>(null);
  const [sources, setSources] = useState<number>(0);
  useEffect(() => {
    api<{ keys: AiKey[] }>('/api/keys').then((r) => setKeys(r.keys)).catch(() => setKeys([]));
    api<{ sources: unknown[] }>('/api/sources').then((r) => setSources(r.sources.length)).catch(() => setSources(0));
  }, []);
  const steps = [
    { label: 'Connect a source', to: '/sources', done: sources > 0 },
    { label: 'Add an AI key', to: '/keys', done: (keys?.length ?? 0) > 0 },
    { label: 'Connect a channel', soon: true },
    { label: 'Publish your first post', soon: true },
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
      <p className="small muted num">{done} of {steps.length} done</p>
      <div className="progress" aria-hidden><i style={{ width: `${(done / steps.length) * 100}%` }} /></div>
      <ol className="steps">
        {steps.map((s) => {
          const inner = (
            <>
              <span className="step-box">{s.done && <Check aria-hidden />}</span>
              <span className="step-text"><span>{s.label}</span></span>
              {s.soon ? <span className="chip">Soon</span> : !s.done && <ChevronRight aria-hidden className="muted" />}
            </>
          );
          const cls = `step${s.done ? ' done' : ''}${s.soon ? ' soon' : ''}`;
          return <li key={s.label}>{s.to && !s.soon ? <Link className={cls} to={s.to}>{inner}</Link> : <div className={cls}>{inner}</div>}</li>;
        })}
      </ol>
      <div className="section-gap"><InstallButton /></div>
    </>
  );
}
