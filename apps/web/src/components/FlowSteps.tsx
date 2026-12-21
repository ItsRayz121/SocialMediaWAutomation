import { Clock, Filter, ImagePlus, Newspaper, PenLine, Radio, UserCheck, Wand2, Zap, type LucideIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { Channel, FlowLive, FlowRun, FlowStory, MySource, Prompt, Rule } from '../lib/api';
import { ago } from '../lib/time';
import { PlatformPreview } from './PlatformPreview';
import { SlopChip } from './SlopMeter';

export type FlowData = { rules: Rule[]; sources: MySource[]; channels: Channel[]; prompts: Prompt[]; telegram: boolean };
export type StepId = 'new' | 'words' | 'write' | 'unslop' | 'image' | 'decide' | 'queue' | 'post';
export type Step = {
  id: StepId; icon: LucideIcon; title: string; detail: ReactNode; to: string; change: string; off?: boolean; you?: boolean;
  count?: string; tone?: 'now' | 'bad'; body?: ReactNode;
  /** Something is moving through this step right now. */
  busy?: boolean;
  /** Where stories leave the flow at this step. */
  exit?: { label: string; count: number };
  /** Sources and channels: one row each. */
  parts?: { id: string; label: string; count?: number; bad?: boolean }[];
};

const FEW = 4;
const time = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const some = (names: string[], n = 3) => (names.length > n ? `${names.slice(0, n).join(', ')} +${names.length - n}` : names.join(', '));
const busy = (r: FlowRun) => r.status === 'pending' || r.status === 'drafting';

/** A titled list that starts short. */
function Group<T extends { id: string }>({ title, total, items, row }: { title: string; total?: number; items: T[]; row: (x: T) => ReactNode }) {
  const [all, setAll] = useState(false);
  if (!items.length) return null;
  const more = items.length - FEW;
  return (
    <div>
      <p className="flow-group">{title} <span className="muted num">{total ?? items.length}</span></p>
      <ul className="flow-list">{(all ? items : items.slice(0, FEW)).map((x) => <li key={x.id}>{row(x)}</li>)}</ul>
      {more > 0 && <button className="btn btn-quiet btn-sm" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show ${more} more`}</button>}
    </div>
  );
}

function RunRow({ r, note, chip }: { r: FlowRun; note?: ReactNode; chip?: boolean }) {
  return (
    <div className="list-main">
      <div className="list-title" dir="auto">{r.draftId ? <Link to={`/studio/${r.draftId}`}>{r.title}</Link> : r.title}</div>
      <div className="list-sub">{chip && r.slop !== null && <SlopChip score={r.slop} />}{note && <span>{note}</span>}<span>{ago(r.at)}</span></div>
    </div>
  );
}

type Post = FlowRun['posts'][number] & { title: string; draftId: string | null };

/** A queued or sent post, with a look at the finished thing. */
function PostRow({ p, first }: { p: Post; first: boolean }) {
  const [open, setOpen] = useState(first);
  return (
    <div className="list-main">
      <div className="list-title" dir="auto">{p.draftId ? <Link to={`/studio/${p.draftId}`}>{p.title}</Link> : p.title}</div>
      <div className="list-sub">
        <span>{p.channel}</span><span>{p.status === 'queued' && p.at <= Date.now() ? 'within 5 min' : ago(p.at)}</span>
        {p.url && <a href={p.url} target="_blank" rel="noopener noreferrer">Open</a>}
        <button className="linklike" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide post' : 'See post'}</button>
      </div>
      {p.error && <p className="field-error">{p.error}</p>}
      {open && <PlatformPreview platform={p.platform} text={p.text} name={p.channel} image={p.image ?? undefined} />}
    </div>
  );
}

function StoryRow({ s, onWrite, writing }: { s: FlowStory; onWrite?: (s: FlowStory) => void; writing?: boolean }) {
  return (
    <>
      <div className="list-main">
        <div className="list-title" dir="auto"><a href={s.url} target="_blank" rel="noopener noreferrer">{s.title}</a></div>
        <div className="list-sub"><span>{s.source}</span>{s.note && <span>{s.note}</span>}<span>{ago(s.at)}</span></div>
      </div>
      {onWrite && !s.taken && (
        <button className="btn btn-quiet btn-sm" disabled={writing} onClick={() => onWrite(s)} aria-label={`Write it: ${s.title}`}><PenLine aria-hidden />Write it</button>
      )}
    </>
  );
}

/** Every step of a rule: its settings, and what it holds right now (`live`, null until the first answer). */
export function stepsFor(rule: Rule, d: FlowData, live: FlowLive | null, write: (s: FlowStory) => void, writing: string | null): Step[] {
  const sources = rule.sourceIds.length ? d.sources.filter((s) => rule.sourceIds.includes(s.id)) : d.sources;
  const channels = d.channels.filter((c) => rule.channelIds.includes(c.id));
  const auto = rule.mode === 'auto';
  const runs = live?.runs ?? [];
  const c = live?.counts;
  const story = (s: FlowStory) => <StoryRow s={s} onWrite={rule.enabled ? write : undefined} writing={writing === s.id} />;

  const toWrite = runs.filter((r) => busy(r) && !r.draftId);
  const written = runs.filter((r) => r.draftId);
  const stopped = runs.filter((r) => !r.draftId && !busy(r));
  const scored = written.filter((r) => r.slop !== null);
  // Autopilot writes a held draft again: it has its image step behind it.
  const redo = auto ? written.filter((r) => busy(r) && /over|interrupted|failed/i.test(r.reason ?? '')) : [];
  const drawing = rule.image ? written.filter((r) => busy(r) && !r.hasImage && !redo.includes(r)) : [];
  const pictured = written.filter((r) => r.hasImage);
  const bare = written.filter((r) => !r.hasImage && !busy(r));
  const waiting = runs.filter((r) => r.status === 'awaiting');
  const refused = written.filter((r) => r.status === 'skipped' || r.status === 'failed');
  const posts = runs.flatMap((r) => r.posts.map((p) => ({ ...p, title: r.title, draftId: r.draftId })));
  const queued = posts.filter((p) => p.status === 'queued' || p.status === 'sending');
  const sent = posts.filter((p) => p.status === 'sent');
  const failed = posts.filter((p) => p.status === 'failed');
  const newest = queued[0]?.id ?? sent[0]?.id;
  const postRow = (p: Post) => <PostRow p={p} first={p.id === newest || p.id === sent[0]?.id} />;

  return [
    {
      id: 'new', icon: Newspaper, title: 'Stories', parts: sources.map((s) => ({ id: s.id, label: s.label, count: live ? live.bySource[s.id] ?? 0 : undefined })), to: '/sources', change: 'Sources', off: !sources.length,
      detail: sources.length ? <>{sources.length} source{sources.length === 1 ? '' : 's'}{live?.checkedAt ? <> · checked {ago(live.checkedAt)}</> : null}</> : 'No source yet',
      count: c && String(c.stories),
      body: c && c.stories > 0 && <Group title="Newest" total={c.stories} items={live!.stories} row={(s) => <StoryRow s={s} />} />,
    },
    {
      id: 'words', icon: Filter, title: 'Words match', to: '/automations', change: 'Match words',
      detail: <>{rule.include.length ? some(rule.include, 5) : 'Any story'}{rule.exclude.length > 0 && <> · skips {some(rule.exclude)}</>}</>,
      count: c && String(c.matched), exit: c && { label: 'Passed over', count: c.missed },
      body: c && c.stories > 0 && (
        <>
          <Group title="Matched" total={c.matched} items={live!.matched} row={story} />
          <Group title="Passed over" total={c.missed} items={live!.missed} row={story} />
          {live!.hints.length > 0 && <p className="small muted">Common in passed-over stories: {live!.hints.join(', ')}. Add one to match more.</p>}
        </>
      ),
    },
    {
      id: 'write', icon: PenLine, title: 'Post is written', to: '/prompts', change: 'Prompts',
      detail: `${d.prompts.find((p) => p.id === rule.promptId)?.name ?? 'Your prompt'} · up to ${rule.dailyCap} a day`,
      count: live ? (toWrite.length ? `Writing ${toWrite.length}` : `${live.draftedToday} of ${rule.dailyCap}`) : undefined, tone: toWrite.length ? 'now' : undefined,
      busy: toWrite.length > 0, exit: live ? { label: 'Not written', count: stopped.length } : undefined,
      body: runs.length > 0 && (
        <>
          <Group title="To be written" items={toWrite} row={(r) => <RunRow r={r} note={r.status === 'drafting' ? 'Writing now' : 'Next in line'} />} />
          <Group title="Written" items={written} row={(r) => <RunRow r={r} />} />
          <Group title="Stopped" items={stopped} row={(r) => <RunRow r={r} note={r.reason ?? 'Skipped'} />} />
        </>
      ),
    },
    {
      id: 'unslop', icon: Wand2, title: 'Unslop', to: '/automations', change: 'Unslop', off: !rule.unslop,
      detail: rule.unslop ? 'Rewrites text that reads like AI' : 'Off',
      count: live && rule.unslop ? `${scored.length} checked` : undefined,
      body: rule.unslop && scored.length > 0 && <Group title="Final score" items={scored} row={(r) => <RunRow r={r} chip />} />,
    },
    {
      id: 'image', icon: ImagePlus, title: 'Image', to: '/automations', change: 'Image', off: !rule.image,
      detail: !rule.image ? 'Off' : rule.imageFrom === 'site' ? 'The story’s picture, or a headline card' : 'Drawn by your AI image model',
      count: live && (rule.image || pictured.length) ? (drawing.length ? `Adding ${drawing.length}` : `${pictured.length} of ${written.length}`) : undefined,
      tone: drawing.length ? 'now' : undefined, busy: drawing.length > 0, exit: live && rule.image ? { label: 'Text only', count: bare.length } : undefined,
      body: (rule.image || pictured.length > 0) && written.length > 0 && (
        <>
          <Group title="Getting an image" items={drawing} row={(r) => <RunRow r={r} note="Within 5 minutes" />} />
          <Group title="With an image" items={pictured} row={(r) => <RunRow r={r} />} />
          <Group title="Text only" items={bare} row={(r) => <RunRow r={r} note={r.reason?.includes('No image') && r.reason} />} />
        </>
      ),
    },
    {
      id: 'decide', icon: auto ? Zap : UserCheck, title: auto ? 'Autopilot' : 'You approve', you: waiting.length > 0,
      to: auto || d.telegram ? '/automations' : '/settings', change: auto || d.telegram ? 'Mode' : 'Link Telegram',
      detail: auto ? `Posts by itself at slop ${rule.maxSlop} or less`
        : d.telegram ? 'One tap in Telegram, or in Automations' : 'In Automations. Link Telegram to approve there',
      count: live ? (waiting.length ? `${waiting.length} need${waiting.length === 1 ? 's' : ''} you` : redo.length ? `Rewriting ${redo.length}` : `${runs.filter((r) => r.status === 'queued').length} passed`) : undefined,
      tone: waiting.length || redo.length ? 'now' : undefined, busy: redo.length > 0,
      exit: live ? { label: auto ? 'Not posted' : 'Rejected', count: refused.length } : undefined,
      body: waiting.length + refused.length + redo.length > 0 && (
        <>
          <Group title="Being rewritten" items={redo} row={(r) => <RunRow r={r} note={r.reason} chip />} />
          <Group title="Needs you" items={waiting} row={(r) => <RunRow r={r} note={r.reason} chip />} />
          {waiting.length > 0 && <Link className="btn btn-primary btn-sm" to="/automations">Approve or skip</Link>}
          <Group title={auto ? 'Not posted' : 'Rejected'} items={refused} row={(r) => <RunRow r={r} note={r.reason} />} />
        </>
      ),
    },
    {
      id: 'queue', icon: Clock, title: 'Queue', to: '/queue', change: 'Queue',
      detail: rule.quiet ? <>Quiet {time(rule.quiet.start)}–{time(rule.quiet.end)}</> : 'Goes out within 5 minutes',
      count: live ? (queued.length ? `${queued.length} queued` : 'Empty') : undefined, tone: queued.length ? 'now' : undefined, busy: queued.length > 0,
      body: queued.length > 0 && <Group title="Queued" items={queued} row={postRow} />,
    },
    {
      id: 'post', icon: Radio, title: 'Posted', to: '/channels', change: 'Channels', off: !channels.length,
      detail: channels.length ? `${channels.length} channel${channels.length === 1 ? '' : 's'}` : 'No channel yet',
      parts: channels.map((x) => ({ id: x.id, label: x.label, count: live ? sent.filter((p) => p.channelId === x.id).length : undefined, bad: failed.some((p) => p.channelId === x.id) })),
      count: live ? (failed.length ? `${failed.length} failed` : String(sent.length)) : undefined,
      tone: failed.length ? 'bad' : undefined,
      body: posts.length > 0 && (
        <>
          <Group title="Failed" items={failed} row={postRow} />
          <Group title="Posted" items={sent} row={postRow} />
        </>
      ),
    },
  ];
}
