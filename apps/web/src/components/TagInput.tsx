import { Plus, X } from 'lucide-react';
import { useId, useState, type KeyboardEvent } from 'react';

const norm = (w: string) => w.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 60);

/**
 * Words as removable chips, typed (Enter or comma adds) or picked from suggestions. Posts as one comma-separated
 * field named `name`, so plain form submits keep working.
 */
export function TagInput({ id: idProp, name, label, defaultValue = [], suggestions = [], max = 30 }: {
  id?: string; name: string; label: string; defaultValue?: string[]; suggestions?: string[]; max?: number;
}) {
  const ownId = useId();
  const id = idProp ?? ownId; // Field passes its label's id
  const [tags, setTags] = useState<string[]>(() => [...new Set(defaultValue.map(norm).filter(Boolean))]);
  const [draft, setDraft] = useState('');

  const add = (raw: string) => {
    const parts = raw.split(',').map(norm).filter(Boolean);
    if (parts.length) setTags((t) => [...new Set([...t, ...parts])].slice(0, max));
    setDraft('');
  };
  const remove = (w: string) => setTags((t) => t.filter((x) => x !== w));
  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if ((e.key === 'Enter' || e.key === ',') && draft.trim()) { e.preventDefault(); add(draft); }
    else if (e.key === 'Enter') e.preventDefault(); // never submit the form from an empty word box
    else if (e.key === 'Backspace' && !draft && tags.length) remove(tags[tags.length - 1]!);
  }
  const picks = suggestions.map(norm).filter((w, i, a) => w && !tags.includes(w) && a.indexOf(w) === i).slice(0, 10);

  return (
    <div className="tags">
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
          onBlur={() => draft.trim() && add(draft)}
          placeholder={tags.length ? 'Add a word' : 'Type a word, press Enter'}
          aria-label={label}
          autoCapitalize="off"
          spellCheck={false}
          maxLength={60}
          enterKeyHint="done"
        />
      </div>
      {picks.length > 0 && tags.length < max && (
        <div className="tags-suggest" role="group" aria-label={`Suggested for ${label}`}>
          {picks.map((w) => (
            <button key={w} type="button" className="chip-btn tag-pick" onClick={() => add(w)}><Plus aria-hidden /><span dir="auto">{w}</span></button>
          ))}
        </div>
      )}
    </div>
  );
}
