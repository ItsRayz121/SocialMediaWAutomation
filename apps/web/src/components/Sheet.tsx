import { X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';

export function Sheet({ open, onClose, title, side, children }: {
  open: boolean; onClose: () => void; title: string; /** Docks to the right edge on wide screens. */ side?: boolean; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className={`sheet${side ? ' sheet-side' : ''}`}
      aria-label={title}
      onClose={onClose}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}
    >
      <div className="sheet-grip" aria-hidden />
      <div className="sheet-head">
        <h2>{title}</h2>
        <button className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close"><X /></button>
      </div>
      <div className="sheet-body">{open ? children : null}</div>
    </dialog>
  );
}
