import { useLayoutEffect, useRef, useState } from 'react';
import type { Step, StepId } from './FlowSteps';

interface Edge { from: string; to: string; exit?: boolean; busy?: boolean; /** The line pulses once when this changes. */ n: string }
type Line = Edge & { d: string; tip: string };

/** A curve from one box to the next: sideways when they sit side by side, downwards when they are stacked. */
function lineBetween(a: DOMRect, b: DOMRect, o: DOMRect): Pick<Line, 'd' | 'tip'> {
  const beside = b.left >= a.right - 1;
  // Stacked boxes of different widths share the narrower one's middle, so the line stays straight.
  const thin = a.width < b.width ? a : b;
  const x = thin.left + thin.width / 2 - o.left;
  const [x1, y1, x2, y2] = beside
    ? [a.right - o.left, a.top + a.height / 2 - o.top, b.left - o.left, b.top + b.height / 2 - o.top]
    : [x, a.bottom - o.top, x, b.top - o.top];
  if (beside) {
    // Bend only at the end, so a long line runs under the boxes between and not behind them.
    const bend = Math.max(x1, x2 - 56);
    const mid = (bend + x2) / 2;
    return { d: `M${x1} ${y1}H${bend}C${mid} ${y1} ${mid} ${y2} ${x2 - 5} ${y2}`, tip: `M${x2 - 7} ${y2 - 4}L${x2} ${y2}L${x2 - 7} ${y2 + 4}Z` };
  }
  return { d: `M${x1} ${y1}V${y2 - 5}`, tip: `M${x2 - 4} ${y2 - 7}L${x2} ${y2}L${x2 + 4} ${y2 - 7}Z` };
}

function Node({ s, onOpen }: { s: Step; onOpen: (id: StepId) => void }) {
  const Icon = s.icon;
  return (
    <button data-node={s.id} className={`flow-node${s.off ? ' off' : ''}${s.you || s.busy ? ' on' : ''}`} aria-haspopup="dialog" onClick={() => onOpen(s.id)}>
      <Icon aria-hidden />
      <span className="flow-text"><strong>{s.title}</strong><span className="small muted">{s.detail}</span></span>
      {s.count && <span className={`flow-count num${s.tone ? ` ${s.tone}` : ''}`}>{s.count}</span>}
    </button>
  );
}

/** Sources or channels: one box with a row for each. */
function Ends({ s, onOpen }: { s: Step; onOpen: (id: StepId) => void }) {
  return (
    <div className={`flow-group-box flow-${s.id}`} data-box={s.id}>
      <Node s={s} onOpen={onOpen} />
      {!!s.parts?.length && (
        <ul className="flow-parts">
          {s.parts.map((p) => (
            <li key={p.id}><span title={p.label}>{p.label}</span><span className={`num${p.bad ? ' flow-count bad' : p.count ? '' : ' zero'}`}>{p.bad ? 'Failed' : p.count ?? '–'}</span></li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The pipeline as a chart. Phones get one column, wider screens sources › steps › channels. */
export function FlowChart({ name, steps, onOpen }: { name: string; steps: Step[]; onOpen: (id: StepId) => void }) {
  const root = useRef<HTMLDivElement>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const first = steps[0]!;
  const last = steps[steps.length - 1]!;
  const middle = steps.slice(1, -1);

  const edges: Edge[] = [
    ...steps.slice(1).map((s, i) => {
      const from = steps[i]!;
      // What is on its way into a step, or out of the queue.
      return { from: from.id, to: s.id, busy: s === last ? from.busy : s.busy && s.id !== 'queue', n: `${from.count ?? ''}` };
    }),
    ...middle.filter((s) => s.exit).map((s) => ({ from: s.id, to: `${s.id}-exit`, exit: true, n: `${s.exit!.count}` })),
  ];
  const key = JSON.stringify(edges);

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const find = (id: string) => el.querySelector(`[data-node="${id}"]`);
    // Stacked, a line leaves from under the whole box; side by side, from its heading.
    const box = (id: string) => el.querySelector(`[data-box="${id}"]`) ?? find(id);
    const draw = () => {
      const o = el.getBoundingClientRect();
      setLines((JSON.parse(key) as Edge[]).flatMap((e) => {
        let a = find(e.from)?.getBoundingClientRect();
        let b = find(e.to)?.getBoundingClientRect();
        if (a && b && b.left < a.right) { a = box(e.from)!.getBoundingClientRect(); b = box(e.to)!.getBoundingClientRect(); }
        return a?.width && b?.width ? [{ ...e, ...lineBetween(a, b, o) }] : []; // exits are hidden on phones
      }));
    };
    draw();
    const seen = new ResizeObserver(draw);
    seen.observe(el);
    el.querySelectorAll('[data-node], [data-box]').forEach((n) => seen.observe(n));
    return () => seen.disconnect();
  }, [key]);

  return (
    <div className="flow-wrap"><div className="flow" ref={root}>
      <svg className="flow-lines" aria-hidden>
        {lines.map((l) => (
          <g key={`${l.from}>${l.to}`}>
            <path d={l.d} className={`flow-line${l.exit ? ' exit' : ''}${l.busy ? ' busy' : ''}`} />
            <path d={l.tip} className={`flow-tip${l.busy ? ' busy' : ''}`} />
            {!l.exit && l.n && <path key={`${l.n}${l.busy ? '!' : ''}`} d={l.d} pathLength={1} className={`flow-pulse${l.busy ? ' busy' : ''}`} />}
          </g>
        ))}
      </svg>
      <Ends s={first} onOpen={onOpen} />
      <ol className="flow-steps" aria-label={name}>
        {middle.map((s) => (
          <li key={s.id}>
            <Node s={s} onOpen={onOpen} />
            {s.exit && (
              <button data-node={`${s.id}-exit`} className="flow-exit small" aria-haspopup="dialog" onClick={() => onOpen(s.id)}>
                <strong className="num">{s.exit.count}</strong>{s.exit.label}
              </button>
            )}
          </li>
        ))}
      </ol>
      <Ends s={last} onOpen={onOpen} />
    </div></div>
  );
}
