import { completeWords, relatedWords } from '@autopilot/core';
import { Plus, X } from 'lucide-react';
import { useId, useMemo, useState, type FocusEvent, type KeyboardEvent } from 'react';

// The server keeps 20 words of 40 characters per list.
const norm = (w: string) => w.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 40);
const FEW = 12;
/** "AI news" → ai and its related words. Words that lead nowhere ("news") are dropped. */
const fromName = (t: string) => t.toLowerCase().split(/[^\p{L}\p{N}]+/u).flatMap((w) => { const r = relatedWords([w]); return r.length ? [w, ...r] : []; });

/**
 * Words as removable chips, typed (Enter or comma adds) or picked from suggestions. Suggestions follow what is being
 * typed, then the words already picked, then `context` (a rule's name), then `suggestions`. Posts as one
 * comma-separated field named `name`, so plain form submits keep working.
 */
export function TagInput({ id: idProp, name, label, defaultValue = [], suggestions = [], context = '', max = 20 }: {
  id?: string; name: string; label: string; defaultValue?: string[]; suggestions?: string[]; context?: string; max?: number;
}) {
  const ownId = useId();
  const id = idProp ?? ownId; // Field passes its label's id
  const [tags, setTags] = useState<string[]>(() => [...new Set(defaultValue.map(norm).filter(Boolean))]);
  const [draft, setDraft] = useState('');
  const [all, setAll] = useState(false);

  const add = (raw: string) => {
    const parts = raw.split(',').map(norm).filter(Boolean);
    if (parts.length) setTags((t) => [...new Set([...t, ...parts])].slice(0, max));
    setDraft('');
    setAll(false);
  };
  const remove = (w: string) => setTags((t) => t.filter((x) => x !== w));
  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if ((e.key === 'Enter' || e.key === ',') && draft.trim()) { e.preventDefault(); add(draft); }
    else if (e.key === 'Enter') e.preventDefault(); // never submit the form from an empty word box
    else if (e.key === 'Backspace' && !draft && tags.length) remove(tags[tags.length - 1]!);
  }
  // Leaving the whole control keeps a typed word; moving to a suggestion must not (it would add the half-typed one too).
  function onBlur(e: FocusEvent<HTMLDivElement>) {
    if (!e.currentTarget.contains(e.relatedTarget) && draft.trim()) add(draft);
  }

  const typed = norm(draft);
  const picks = useMemo(() => {
    const list = typed
      ? [typed, ...completeWords(typed, suggestions)] // the typed word itself first: tapping is easier than Enter on a phone
      : [...relatedWords([...tags].reverse()), ...fromName(context), ...suggestions];
    return [...new Set(list.map(norm))].filter((w) => w && !tags.includes(w));
  }, [typed, tags, context, suggestions]);
  const shown = all ? picks : picks.slice(0, FEW);

  return (
    <div className="tags" onBlur={onBlur}>
      <input type="hidden" name={name} value={tags.join(', ')} />
      <div className="tags-box">
        {tags.map((w) => (
          <span key={w} className="tag">
            <span dir="auto">{w}</span>
            <button type="button" className="tag-x" onClick={() => remove(w)} aria-label={`Remove ${w}`}><X aria-hidden /></button>
          </span>
        ))}
        <input
          id={id}
          className="tags-input"
          value={draft}
          onChange={(e) => (e.target.value.includes(',') ? add(e.target.value) : setDraft(e.target.value))}
          onKeyDown={onKey}
          placeholder={tags.length ? 'Add a word' : 'Type a word'}
          aria-label={label}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          maxLength={40}
          enterKeyHint="done"
        />
      </div>
      {tags.length >= max ? <p className="small muted">{max} words is the limit.</p> : shown.length > 0 && (
        // Keep focus in the box while tapping, so the phone keyboard stays open for the next word.
        <div className="tags-suggest" role="group" aria-label={`Suggested for ${label}`} onMouseDown={(e) => e.preventDefault()}>
          {shown.map((w) => (
            <button key={w} type="button" className="chip-btn tag-pick" onClick={() => add(w)}><Plus aria-hidden /><span dir="auto">{w}</span></button>
          ))}
          {picks.length > FEW && (
            <button type="button" className="chip-btn tag-more" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Fewer' : `${picks.length - FEW} more`}</button>
          )}
        </div>
      )}
    </div>
  );
}
