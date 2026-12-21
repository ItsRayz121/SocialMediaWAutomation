import { ArrowDown, Filter, ImagePlus, Newspaper, PenLine, Radio, UserCheck, Wand2, Zap, type LucideIcon } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { HelpTip } from '../components/HelpTip';
import { api, type Channel, type MySource, type Prompt, type Rule, type TelegramStatus } from '../lib/api';

type Data = { rules: Rule[]; sources: MySource[]; channels: Channel[]; prompts: Prompt[]; telegram: boolean };
type Step = { icon: LucideIcon; title: string; detail: ReactNode; to: string; off?: boolean; you?: boolean };

const time = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const some = (names: string[], n = 3) => (names.length > n ? `${names.slice(0, n).join(', ')} +${names.length - n}` : names.join(', '));

function stepsFor(rule: Rule, d: Data): Step[] {
  const sources = rule.sourceIds.length ? d.sources.filter((s) => rule.sourceIds.includes(s.id)) : d.sources;
  const channels = d.channels.filter((c) => rule.channelIds.includes(c.id));
  const auto = rule.mode === 'auto';
  return [
    { icon: Newspaper, title: 'New story arrives', detail: sources.length ? some(sources.map((s) => s.label)) : 'No source yet', to: '/sources', off: !sources.length },
    {
      icon: Filter, title: 'Words match', to: '/automations',
      detail: <>{rule.include.length ? some(rule.include, 5) : 'Any story'}{rule.exclude.length > 0 && <> · skips {some(rule.exclude)}</>}</>,
    },
    { icon: PenLine, title: 'Post is written', detail: `${d.prompts.find((p) => p.id === rule.promptId)?.name ?? 'Your prompt'} · up to ${rule.dailyCap} a day`, to: '/prompts' },
    { icon: Wand2, title: 'Unslop', detail: rule.unslop ? 'Rewrites text that reads like AI' : 'Off', to: '/automations', off: !rule.unslop },
    { icon: ImagePlus, title: 'Image', detail: !rule.image ? 'Off' : rule.imageFrom === 'site' ? 'The story’s own picture' : 'Drawn by your AI image model', to: '/automations', off: !rule.image },
    auto
      ? { icon: Zap, title: 'Autopilot', detail: `Nothing to tap. Asks you only if slop is over ${rule.maxSlop} or the text is too long`, to: '/automations' }
      : { icon: UserCheck, title: 'You approve', detail: d.telegram ? 'One tap in Telegram, or in Automations' : 'In Automations. Link Telegram to approve there', to: d.telegram ? '/automations' : '/settings', you: true },
    {
      icon: Radio, title: 'It is posted', to: '/channels', off: !channels.length,
      detail: <>{channels.length ? some(channels.map((c) => c.label)) : 'No channel yet'}{rule.quiet && <> · quiet {time(rule.quiet.start)}–{time(rule.quiet.end)}</>}</>,
    },
  ];
}

/** The user's own pipeline, top to bottom, read from their rules. */
export function Flow() {
  const [d, setD] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);
  const [picked, setPicked] = useState('');
  useEffect(() => {
    Promise.all([
      api<{ rules: Rule[] }>('/api/automations'), api<{ sources: MySource[] }>('/api/sources'), api<{ channels: Channel[] }>('/api/channels'),
      api<{ library: Prompt[]; mine: Prompt[] }>('/api/prompts'), api<TelegramStatus>('/api/telegram'),
    ]).then(([a, s, c, p, t]) => setD({ rules: a.rules, sources: s.sources, channels: c.channels, prompts: [...p.mine, ...p.library], telegram: !!t.linked }))
      .catch(() => setFailed(true));
  }, []);

  const rule = d?.rules.find((r) => r.id === picked) ?? d?.rules[0];
  return (
    <>
      <div className="page-head">
        <h1>My flow<HelpTip label="My flow">What happens to a story, from your sources to your channels. Tap a step to change it. <Link to="/help/guides/automation-flow">Full guide</Link></HelpTip></h1>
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
            <ol className="flow">
              {stepsFor(rule, d).map((s, i) => {
                const Icon = s.icon;
                return (
                  <li key={s.title}>
                    {i > 0 && <ArrowDown aria-hidden className="flow-arrow" />}
                    <Link to={s.to} className={`step flow-step${s.off ? ' off' : ''}${s.you ? ' you' : ''}`}>
                      <Icon aria-hidden />
                      <span className="flow-text"><strong>{s.title}</strong><span className="small muted">{s.detail}</span></span>
                    </Link>
                  </li>
                );
              })}
            </ol>
          </>
        )}
    </>
  );
}
