import { BROAD_WORDS, SKIP_WORDS } from '@autopilot/core';
import { Check, Clock, Pencil, Plus, RefreshCw, Send, Workflow, X } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { Field } from '../components/Field';
import { HelpTip } from '../components/HelpTip';
import { Sheet } from '../components/Sheet';
import { SlopChip } from '../components/SlopMeter';
import { TagInput } from '../components/TagInput';
import { useToast } from '../components/Toast';
import { api, type AutomationRun, type Channel, type MySource, type Prompt, type Rule, type TelegramStatus, type Voice } from '../lib/api';
import { ago, clock, keywords } from '../lib/time';

const STATUS: Record<AutomationRun['status'], { label: string; tone: 'ok' | 'bad' | 'mid' }> = {
  pending: { label: 'Waiting', tone: 'mid' },
  drafting: { label: 'Writing', tone: 'mid' },
  awaiting: { label: 'Needs you', tone: 'mid' },
  queued: { label: 'Queued', tone: 'ok' },
  skipped: { label: 'Skipped', tone: 'mid' },
  capped: { label: 'Held', tone: 'mid' },
  failed: { label: 'Failed', tone: 'bad' },
};

export function Automations() {
  const toast = useToast();
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [runs, setRuns] = useState<AutomationRun[]>([]);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [sources, setSources] = useState<MySource[]>([]);
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [tg, setTg] = useState<TelegramStatus | null>(null);
  const [editing, setEditing] = useState<Rule | 'new' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = () => api<{ rules: Rule[]; runs: AutomationRun[] }>('/api/automations').then((r) => { setRules(r.rules); setRuns(r.runs); });
  useEffect(() => {
    void load();
    api<{ channels: Channel[] }>('/api/channels').then((r) => setChannels(r.channels)).catch(() => {});
    api<{ sources: MySource[] }>('/api/sources').then((r) => setSources(r.sources)).catch(() => {});
    api<{ library: Prompt[]; mine: Prompt[] }>('/api/prompts').then((r) => setPrompts([...r.mine, ...r.library])).catch(() => {});
    api<TelegramStatus>('/api/telegram').then(setTg).catch(() => {});
  }, []);

  const waiting = runs.filter((r) => r.status === 'awaiting');
  const recent = runs.filter((r) => r.status !== 'awaiting').slice(0, 20);

  async function act(run: AutomationRun, action: 'approve' | 'later' | 'skip' | 'regenerate') {
    setBusy(run.id);
    try {
      const r = await api<{ text: string }>(`/api/automations/runs/${run.id}/${action}`, { method: 'POST', json: {} });
      toast(r.text);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Failed.', true);
    } finally {
      setBusy(null);
      void load();
    }
  }

  async function toggle(rule: Rule) {
    try {
      await api(`/api/automations/${rule.id}/enabled`, { method: 'POST', json: { enabled: !rule.enabled } });
      toast(rule.enabled ? 'Rule off.' : 'Rule on.');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Failed.', true);
    }
    void load();
  }

  const ready = channels.length > 0;
  return (
    <>
      <div className="page-head">
        <h1>
          Automations
          <HelpTip label="About automations">
            A rule watches your sources. When a new item matches, it writes a draft with your AI key, then asks you or posts on its own. <Link to="/help/guides/automation-flow">How it works</Link>
          </HelpTip>
        </h1>
        {rules && rules.length > 0 && <button className="btn btn-primary" onClick={() => setEditing('new')}><Plus aria-hidden />New rule</button>}
      </div>

      {tg && tg.ready && !tg.linked && rules && rules.length > 0 && (
        <Link className="notice" to="/settings"><Send aria-hidden /><span>Get approvals on Telegram</span></Link>
      )}

      {waiting.length > 0 && (
        <section aria-labelledby="needs-you" className="section-block">
          <h2 id="needs-you" className="day-head">Needs you <span className="count-badge num">{waiting.length}</span></h2>
          <ul className="list panel">
            {waiting.map((r) => (
              <li key={r.id} className="list-row run-row">
                <div className="list-main">
                  <div className="list-title">{r.itemTitle}</div>
                  <div className="list-sub">
                    <span>{r.ruleName}</span>
                    {r.slop !== null && <SlopChip score={r.slop} />}
                    <span>{ago(r.createdAt)}</span>
                  </div>
                  {r.reason && <p className="small muted">{r.reason}</p>}
                  <div className="row row-wrap run-actions">
                    <button className="btn btn-primary btn-sm" disabled={busy === r.id} onClick={() => act(r, 'approve')}><Check aria-hidden />Approve</button>
                    <button className="btn btn-quiet btn-sm" disabled={busy === r.id} onClick={() => act(r, 'later')}><Clock aria-hidden />In 1 hour</button>
                    {r.draftId && <Link className="btn btn-quiet btn-sm" to={`/studio/${r.draftId}`}><Pencil aria-hidden />Edit</Link>}
                    <span className="spacer" />
                    <button className="btn btn-ghost btn-icon" disabled={busy === r.id || r.regen >= 3} onClick={() => act(r, 'regenerate')} aria-label="Write again"><RefreshCw aria-hidden /></button>
                    <button className="btn btn-ghost btn-icon" disabled={busy === r.id} onClick={() => act(r, 'skip')} aria-label="Skip"><X aria-hidden /></button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {rules === null ? (
        <div className="panel empty muted" aria-busy="true">Loading…</div>
      ) : rules.length === 0 ? (
        <div className="panel empty">
          <Workflow aria-hidden />
          <h2>No rules yet</h2>
          <p className="muted">New items in, drafts out</p>
          {ready
            ? <button className="btn btn-primary" onClick={() => setEditing('new')}><Plus aria-hidden />New rule</button>
            : <Link className="btn btn-primary" to="/channels">Add a channel first</Link>}
        </div>
      ) : (
        <section aria-labelledby="rules-head" className="section-block">
          <h2 id="rules-head" className="day-head">Rules</h2>
          <ul className="list panel">
            {rules.map((r) => (
              <li key={r.id} className="list-row">
                <button className="list-main linkrow" onClick={() => setEditing(r)}>
                  <div className="list-title">{r.name}</div>
                  <div className="list-sub">
                    <span>{r.mode === 'auto' ? 'Autopilot' : 'Ask me'}</span>
                    <span className="num">{r.dailyCap}/day</span>
                    {r.instant && <span>Right away</span>}
                    <span>{r.include.length ? r.include.slice(0, 3).join(', ') : 'Any item'}</span>
                  </div>
                  {r.enabled && !!r.nextAt && <p className="small muted num">Next {r.mode === 'auto' ? 'post' : 'draft'} around {clock(r.nextAt)}</p>}
                  {!r.enabled && !r.pausedReason && <p className="small muted">Off: nothing is written</p>}
                  {r.pausedReason && <p className="field-error">Paused: {r.pausedReason}</p>}
                </button>
                <label className="switch">
                  <input type="checkbox" role="switch" checked={r.enabled} onChange={() => toggle(r)} aria-label={`${r.name} on`} />
                  <span aria-hidden />
                </label>
              </li>
            ))}
          </ul>
        </section>
      )}

      {recent.length > 0 && (
        <section aria-labelledby="recent-head" className="section-block">
          <h2 id="recent-head" className="day-head">Recent</h2>
          <ul className="list panel">
            {recent.map((r) => (
              <li key={r.id} className="list-row">
                <div className="list-main">
                  <div className="list-title">{r.draftId ? <Link to={`/studio/${r.draftId}`}>{r.itemTitle}</Link> : r.itemTitle}</div>
                  <div className="list-sub">
                    <span className="row"><span className={`dot dot-${STATUS[r.status].tone}`} aria-hidden />{STATUS[r.status].label}</span>
                    <span>{r.ruleName}</span>
                    <span>{ago(r.updatedAt)}</span>
                  </div>
                  {r.status === 'failed' && r.reason && <p className="field-error">{r.reason}</p>}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Sheet open={editing !== null} onClose={() => setEditing(null)} title={editing === 'new' ? 'New rule' : 'Edit rule'}>
        {editing !== null && (
          <RuleForm
            rule={editing === 'new' ? null : editing} channels={channels} sources={sources} prompts={prompts}
            onDone={async (msg) => { setEditing(null); toast(msg); await load(); }}
          />
        )}
      </Sheet>
    </>
  );
}

const toTime = (m: number | undefined) => (m === undefined ? '' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
const fromTime = (s: string) => {
  const m = /^(\d{2}):(\d{2})$/.exec(s);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const localTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const zones = (() => {
  try { return (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf('timeZone'); } catch { return ['UTC']; }
})();

function RuleForm({ rule, channels, sources, prompts, onDone }: {
  rule: Rule | null; channels: Channel[]; sources: MySource[]; prompts: Prompt[]; onDone: (msg: string) => void;
}) {
  const [mode, setMode] = useState<Rule['mode']>(rule?.mode ?? 'approve');
  const [picked, setPicked] = useState<string[]>(rule?.channelIds ?? (channels[0] ? [channels[0].id] : []));
  const [srcs, setSrcs] = useState<string[]>(rule?.sourceIds ?? []);
  const [name, setName] = useState(rule?.name ?? '');
  // Words that come up in the user's own latest headlines.
  const [terms, setTerms] = useState<string[]>([]);
  useEffect(() => { api<{ terms: string[] }>('/api/sources/terms').then((r) => setTerms(r.terms)).catch(() => undefined); }, []);
  const words = useMemo(() => [...BROAD_WORDS, ...terms], [terms]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [image, setImage] = useState<'off' | 'site' | 'ai'>(rule?.image ? rule.imageFrom : 'off');
  // Automatic images use only the user's own image keys (Quilark free is for Studio). null = still loading.
  const [ownImage, setOwnImage] = useState<boolean | null>(null);
  useEffect(() => {
    api<{ chain: { keyId: string }[] }>('/api/model-settings/image').then((r) => setOwnImage(r.chain.some((l) => l.keyId !== 'quilark')), () => setOwnImage(false));
  }, []);
  const textPrompts = useMemo(() => prompts.filter((p) => p.template), [prompts]);
  const [voices, setVoices] = useState<Voice[]>([]);
  useEffect(() => { api<{ voices: Voice[] }>('/api/voices').then((r) => setVoices(r.voices)).catch(() => undefined); }, []);
  const flip = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    const qs = fromTime(f.quietStart ?? '');
    const qe = fromTime(f.quietEnd ?? '');
    const body = {
      name: f.name, enabled: rule?.enabled ?? true, include: keywords(f.include ?? ''), exclude: keywords(f.exclude ?? ''), promptId: f.promptId, voiceId: f.voiceId || null,
      channelIds: picked, mode,
      // Sources removed since have no checkbox to untick, and the server refuses them.
      sourceIds: sources.length ? srcs.filter((id) => sources.some((s) => s.id === id)) : srcs, dailyCap: Number(f.dailyCap), tz: f.tz || 'UTC', instant: f.instant === 'on',
      quietStart: qs, quietEnd: qe, maxSlop: mode === 'auto' ? Number(f.maxSlop) : rule?.maxSlop ?? 30,
      unslop: f.unslop === 'on', image: image !== 'off', imageFrom: image === 'off' ? rule?.imageFrom ?? 'site' : image,
    };
    setBusy(true);
    setError('');
    try {
      if (rule) await api(`/api/automations/${rule.id}`, { method: 'PUT', json: body });
      else await api('/api/automations', { method: 'POST', json: body });
      onDone(rule ? 'Rule saved.' : 'Rule added. It reacts to new items from now on.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!rule) return;
    await api(`/api/automations/${rule.id}`, { method: 'DELETE' });
    onDone('Rule deleted.');
  }

  return (
    <form className="stack" onSubmit={submit}>
      <Field label="Name"><input className="input" name="name" required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="AI news" /></Field>
      <Field label="Match words" help="A story matches if its title or summary has any of these. More words, more stories. Empty matches every story.">
        <TagInput name="include" label="Match words" defaultValue={rule?.include} suggestions={words} context={name} />
      </Field>
      <Field label="Skip words" help="Items with any of these are ignored.">
        <TagInput name="exclude" label="Skip words" defaultValue={rule?.exclude} suggestions={SKIP_WORDS} />
      </Field>

      <fieldset className="fieldset">
        <legend className="field-label">Sources <HelpTip label="Sources">None picked = all your sources.</HelpTip></legend>
        {sources.length === 0 ? <p className="small muted"><Link to="/sources">Connect a source</Link></p> : sources.map((s) => (
          <label key={s.id} className="check-row">
            <input type="checkbox" checked={srcs.includes(s.id)} onChange={() => setSrcs(flip(srcs, s.id))} />
            <span>{s.label}</span>
          </label>
        ))}
      </fieldset>

      <Field label="Prompt">
        <select className="select" name="promptId" defaultValue={rule?.promptId ?? 'news-summary'} required>
          {textPrompts.map((p) => <option key={p.id} value={p.id}>{p.name}{p.builtIn ? '' : ' (yours)'}</option>)}
        </select>
      </Field>

      <Field label="Style" help={<>Write like an account you copied in <Link to="/prompts">Prompts</Link> › Style, or in your own house style.</>}>
        <select className="select" name="voiceId" defaultValue={rule?.voiceId ?? ''}>
          <option value="">House style</option>
          {voices.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </select>
      </Field>

      <fieldset className="fieldset">
        <legend className="field-label">Post to</legend>
        {channels.length === 0 ? <p className="small muted"><Link to="/channels">Add a channel</Link></p> : channels.map((c) => (
          <label key={c.id} className="check-row">
            <input type="checkbox" checked={picked.includes(c.id)} onChange={() => setPicked(flip(picked, c.id))} disabled={!picked.includes(c.id) && picked.length >= 5} />
            <span>{c.label}</span>
          </label>
        ))}
      </fieldset>

      <div className="field">
        <div className="field-label">
          <span id="mode-label">When a draft is ready</span>
          <HelpTip label="Mode">Ask me: you approve in the app or on Telegram. Autopilot: it never asks. A draft over the slop limit is rewritten up to twice, then dropped.</HelpTip>
        </div>
        <div className="seg" role="radiogroup" aria-labelledby="mode-label">
          <button type="button" role="radio" aria-checked={mode === 'approve'} aria-selected={mode === 'approve'} onClick={() => setMode('approve')}>Ask me</button>
          <button type="button" role="radio" aria-checked={mode === 'auto'} aria-selected={mode === 'auto'} onClick={() => setMode('auto')}>Autopilot</button>
        </div>
      </div>

      <div className="grid-2">
        <Field label="Posts per day" hint="You choose: 1 to 50" help="The most this rule writes in 24 hours, spread out unless “Right away” is on: 6 a day is one about every 4 hours. Other stories wait, and the newest goes out next. Each post uses your AI quota: Quilark free covers 25 a day for all your rules together, and Unslop uses one more each. Add your own key for more.">
          <input className="input num" name="dailyCap" type="number" min={1} max={50} defaultValue={rule?.dailyCap} placeholder="e.g. 10" inputMode="numeric" required />
        </Field>
        {mode === 'auto' && (
          <Field label="Slop limit" help="0 clean … 100 heavy. Above this, the draft is rewritten up to twice, then dropped.">
            <input className="input num" name="maxSlop" type="number" min={0} max={100} defaultValue={rule?.maxSlop ?? 30} required />
          </Field>
        )}
      </div>

      <label className="check-row">
        <input type="checkbox" name="instant" defaultChecked={rule?.instant ?? false} />
        <span>Right away</span>
        <HelpTip label="Right away">Writes each new story as soon as it arrives, instead of spreading posts over the day. Best for X accounts with instant alerts. The daily limit and quiet hours still apply.</HelpTip>
      </label>

      <fieldset className="fieldset">
        <legend className="field-label">Before it reaches you</legend>
        <label className="check-row">
          <input type="checkbox" name="unslop" defaultChecked={rule?.unslop ?? true} />
          <span>Unslop the text</span>
          <HelpTip label="Unslop">Rewrites drafts that read like AI or copy the original’s wording, with your Unslop models. Can use one more AI call per network.</HelpTip>
        </label>
      </fieldset>

      <div className="field">
        <div className="field-label">
          <span id="image-label">Image</span>
          <HelpTip label="Image">From story: the official picture on the story’s page, free, with a credit line when it fits. No picture there? A card with the headline. AI: drawn with your own image key. Added a few minutes after the text. Instagram, Pinterest and TikTok need one.</HelpTip>
        </div>
        <div className="seg" role="radiogroup" aria-labelledby="image-label">
          {([['off', 'None'], ['site', 'From story'], ['ai', 'AI']] as const).map(([v, text]) => (
            <button key={v} type="button" role="radio" aria-checked={image === v} aria-selected={image === v} onClick={() => setImage(v)}>{text}</button>
          ))}
        </div>
        {image === 'ai' && ownImage === false && <p className="field-error">Needs your own image model. <Link to="/models">Models</Link></p>}
      </div>

      <div className="field">
        <div className="field-label"><span>Quiet hours</span><HelpTip label="Quiet hours">No posts go out in this window. They wait until it ends.</HelpTip></div>
        <div className="grid-2">
          <input className="input num" type="time" name="quietStart" aria-label="Quiet from" defaultValue={toTime(rule?.quiet?.start)} />
          <input className="input num" type="time" name="quietEnd" aria-label="Quiet until" defaultValue={toTime(rule?.quiet?.end)} />
        </div>
      </div>
      <Field label="Time zone">
        <select className="select" name="tz" defaultValue={rule?.tz ?? localTz()}>
          {[...new Set([rule?.tz ?? localTz(), localTz(), 'UTC', ...zones])].map((z) => <option key={z} value={z}>{z}</option>)}
        </select>
      </Field>

      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="row">
        {rule && !confirmDelete && <button type="button" className="btn btn-quiet" onClick={() => setConfirmDelete(true)}>Delete</button>}
        {rule && confirmDelete && <button type="button" className="btn btn-danger" onClick={remove}>Delete rule</button>}
        <span className="spacer" />
        <button className="btn btn-primary" disabled={busy || !picked.length}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </form>
  );
}
