import { ChevronDown } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import type { Step, StepId } from './FlowSteps';

/** Every step as a list, one open at a time: the detail behind the chart. */
export function FlowList({ steps, open, onOpen, loaded }: { steps: Step[]; open: StepId | null; onOpen: (id: StepId | null) => void; loaded: boolean }) {
  const root = useRef<HTMLOListElement>(null);
  useEffect(() => { if (open) root.current?.querySelector(`[data-step="${open}"]`)?.scrollIntoView({ block: 'start' }); }, [open]);
  return (
    <ol className="flow-items" ref={root}>
      {steps.map((s) => {
        const Icon = s.icon;
        const shown = s.id === open;
        return (
          <li key={s.id} data-step={s.id}>
            <button className={`flow-node${s.off ? ' off' : ''}`} aria-expanded={shown} aria-controls={`flow-${s.id}`} onClick={() => onOpen(shown ? null : s.id)}>
              <Icon aria-hidden />
              <span className="flow-text"><strong>{s.title}</strong><span className="small muted">{s.detail}</span></span>
              {s.count && <span className={`flow-count num${s.tone ? ` ${s.tone}` : ''}`}>{s.count}</span>}
              <ChevronDown aria-hidden className="step-chev" />
            </button>
            <div className="flow-body" id={`flow-${s.id}`} hidden={!shown}>
              {shown && (s.body || <p className="small muted">{loaded ? 'Nothing here in the last 24 hours' : 'Loading…'}</p>)}
              <Link className="btn btn-quiet btn-sm" to={s.to}>Change: {s.change}</Link>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
