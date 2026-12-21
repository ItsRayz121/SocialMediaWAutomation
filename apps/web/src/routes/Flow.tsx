import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { FlowChart } from '../components/FlowChart';
import { stepsFor, type FlowData, type StepId } from '../components/FlowSteps';
import { HelpTip } from '../components/HelpTip';
import { Sheet } from '../components/Sheet';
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
  const [open, setOpen] = useState<StepId | null>(null);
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
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Failed.', true);
    }
    await refresh(ruleId);
    setWriting(null);
  }

  const steps = d && rule ? stepsFor(rule, d, now, write, writing) : [];
  const shown = steps.find((s) => s.id === open);

  return (
    <div className="flow-page">
      <div className="page-head">
        <h1>My flow<HelpTip label="My flow">Your stories from the last 24 hours, from source to post. The numbers update by themselves while this is open, and a line moves while something is on its way. Tap any box to see what is in it. Write it, inside Words match, turns any story into a post. <Link to="/help/guides/automation-flow">Full guide</Link></HelpTip></h1>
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
            <FlowChart name={rule.name} steps={steps} onOpen={setOpen} />
            <Sheet open={!!shown} onClose={() => setOpen(null)} title={shown?.title ?? ''}>
              {shown && (
                <div className="flow-body">
                  <p className="small muted">{shown.detail}</p>
                  {shown.body || <p className="small muted">{now ? 'Nothing here in the last 24 hours' : 'Loading…'}</p>}
                  <Link className="btn btn-quiet btn-sm" to={shown.to}>Change: {shown.change}</Link>
                </div>
              )}
            </Sheet>
          </>
        )}
    </div>
  );
}
