import { useId, type ReactElement, type ReactNode } from 'react';
import { cloneElement } from 'react';
import { HelpTip } from './HelpTip';

// Label is tied to the input by id; the help icon sits outside the <label> so it never steals the label.
export function Field({ label, help, hint, children }: { label: ReactNode; help?: ReactNode; hint?: ReactNode; children: ReactElement<{ id?: string }> }) {
  const id = useId();
  return (
    <div className="field">
      <div className="field-label">
        <label htmlFor={id}>{label}</label>
        {help && <HelpTip label={typeof label === 'string' ? label : 'Help'}>{help}</HelpTip>}
      </div>
      {cloneElement(children, { id })}
      {hint && <span className="field-hint">{hint}</span>}
    </div>
  );
}
