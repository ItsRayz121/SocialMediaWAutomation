import { ArrowDown, ChevronDown } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { stepsFor, type FlowData, type StepId } from '../components/FlowSteps';
import { HelpTip } from '../components/HelpTip';
import { useToast } from '../components/Toast';
import { api, type Channel, type FlowLive, type FlowStory, type MySource, type Prompt, type Rule, type TelegramStatus } from '../lib/api';

/** How often the page asks for fresh numbers. It only asks while it is on screen. */
const REFRESH_MS = 30_000;

/** The user's own pipeline, top to bottom: the settings of each step, and what is in it right now. */
export function Flow() {
  const toast = useToast();
  const [d, setD] = useState<FlowData | null>(null);
  const [failed, setFailed] = useState(false);
  const [picked, setPicked] = useState('');
  const [live, setLive] = useState<Record<string, FlowLive>>({});
  const [stale, setStale] = useState(false);
  // Words match is where stories stop most often, so it starts open.
  const [open, setOpen] = useState<StepId[]>(['words']);
  const [writing, setWriting] = useState<string | null>(null);
  useEffect(() => {
    Promise.all([
      api<{ rules: Rule[] }>('/api/automations'), api<{ sources: MySource[] }>('/api/sources'), api<{ channels: Channel[] }>('/api/channels'),
      api<{ library: Prompt[]; mine: Prompt[] }>('/api/prompts'), api<TelegramStatus>('/api/telegram'),
    ]).then(([a, s, c, p, t]) => setD({ rules: a.rules, sources: s.sources, channels: c.channels, prompts: [...p.mine, ...p.library], telegram: !!t.linked }))
      .catch(() => setFailed(true));
  }, []);

  const ruleId = (d?.rules.find((r) => r.id === picked) ?? d?.rules[0])?.id;
  const refresh = useCallback(async (id: string) => {
    try {
      const next = await api<FlowLive>(`/api/automations/${id}/flow`);
      setLive((all) => ({ ...all, [id]: next }));
      setStale(false);
    } catch {
      setStale(true); // keep the last numbers on screen and try again
    }
  }, []);
  useEffect(() => {
    if (!ruleId) return;
    const tick = () => { if (!document.hidden) void refresh(ruleId); };
    tick();
    const timer = setInterval(tick, REFRESH_MS);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [ruleId, refresh]);

  const now = (ruleId && live[ruleId]) || null;
  const rule = now?.rule ?? d?.rules.find((r) => r.id === ruleId);

  async function write(s: FlowStory) {
    if (!ruleId) return;
    setWriting(s.id);
    try {
      toast((await api<{ text: string }>(`/api/automations/${ruleId}/stories/${encodeURIComponent(s.id)}`, { method: 'POST', json: {} })).text);
      setOpen((o) => (o.includes('write') ? o : [...o, 'write']));
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Failed.', true);
    }
    await refresh(ruleId);
    setWriting(null);
  }

  return (
    <>
      <div className="page-head">
        <h1>My flow<HelpTip label="My flow">Your stories from the last 24 hours, step by step. It updates by itself while open. Tap a step to see what is in it. Write it turns any story into a post. <Link to="/help/guides/automation-flow">Full guide</Link></HelpTip></h1>
      </div>
      {failed ? <div className="panel empty"><p className="muted">Could not load. Reload to try again.</p></div>
        : !d ? <div className="panel empty muted" aria-busy="true">Loading…</div>
        : !rule ? (
          <div className="panel empty">
            <h2>Nothing runs by itself yet</h2>
            <p className="muted">An automation writes and sends posts for you</p>
            <Link className="btn btn-primary" to="/automations">Create an automation</Link>
          </div>
        ) : (
          <>
            {d.rules.length > 1 && (
              <div className="chips-scroll" role="group" aria-label="Automation">
                {d.rules.map((r) => <button key={r.id} className="chip-btn tag-pick" aria-pressed={r.id === rule.id} onClick={() => setPicked(r.id)}>{r.name}</button>)}
              </div>
            )}
            {(!rule.enabled || rule.pausedReason) && (
              <Link className="notice" to="/automations"><span>{rule.pausedReason ? `Paused: ${rule.pausedReason}` : `${rule.name} is off`}</span></Link>
            )}
            <p className="small muted flow-live">{stale ? 'Can’t refresh. Trying again.' : 'Live · last 24 hours'}</p>
            <ol className="flow">
              {stepsFor(rule, d, now, write, writing).map((s, i) => {
                const Icon = s.icon;
                const shown = open.includes(s.id);
                return (
                  <li key={s.id}>
                    {i > 0 && <ArrowDown aria-hidden className="flow-arrow" />}
                    <div className={`flow-card${s.off ? ' off' : ''}${s.you ? ' you' : ''}`}>
                      <button className="step flow-step" aria-expanded={shown} aria-controls={`flow-${s.id}`} onClick={() => setOpen(shown ? open.filter((x) => x !== s.id) : [...open, s.id])}>
                        <Icon aria-hidden />
                        <span className="flow-text"><strong>{s.title}</strong><span className="small muted">{s.detail}</span></span>
                        {s.count && <span className={`flow-count num${s.tone ? ` ${s.tone}` : ''}`}>{s.count}</span>}
                        <ChevronDown aria-hidden className="step-chev" />
                      </button>
                      <div className="flow-body" id={`flow-${s.id}`} hidden={!shown}>
                        {s.body || <p className="small muted">{now ? 'Nothing here in the last 24 hours' : 'Loading…'}</p>}
                        <Link className="small" to={s.to}>Change: {s.change}</Link>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>
          </>
        )}
    </>
  );
}
