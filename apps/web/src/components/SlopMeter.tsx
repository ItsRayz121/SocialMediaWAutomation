import { slopLabel, type LintResult } from '@autopilot/core';
import { HelpTip } from './HelpTip';

/** Score bar plus the list of problems. Lint runs in the browser on every keystroke. */
export function SlopMeter({ lint }: { lint: LintResult }) {
  const label = slopLabel(lint.score);
  const tone = label === 'Clean' ? 'ok' : label === 'Light' ? 'mid' : 'bad';
  return (
    <div className="slop">
      <div className="slop-head">
        <span className="slop-label">Slop</span>
        <HelpTip label="Slop score">Checks for phrases and habits that make text read as machine-written. Lower is better. Unslop rewrites it with your unslop model.</HelpTip>
        <span className={`slop-score slop-${tone} num`}>{lint.score}</span>
        <span className="muted small">{label}</span>
      </div>
      <div className="slop-bar" aria-hidden><i className={`slop-${tone}`} style={{ width: `${Math.max(2, lint.score)}%` }} /></div>
      {lint.findings.length > 0 && (
        <ul className="slop-list">
          {lint.findings.slice(0, 8).map((f, i) => (
            <li key={`${f.rule}-${f.start}-${i}`}>
              {f.excerpt && <mark>{f.excerpt}</mark>}
              <span>{f.message}</span>
            </li>
          ))}
          {lint.findings.length > 8 && <li className="muted">+{lint.findings.length - 8} more</li>}
        </ul>
      )}
    </div>
  );
}

/** Small score chip for lists. */
export function SlopChip({ score }: { score: number }) {
  const label = slopLabel(score);
  const tone = label === 'Clean' ? 'ok' : label === 'Light' ? 'mid' : 'bad';
  return <span className={`slop-chip slop-${tone} num`} title={`Slop ${score} (${label})`}>Slop {score}</span>;
}
