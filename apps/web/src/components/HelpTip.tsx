import * as Popover from '@radix-ui/react-popover';
import { CircleHelp } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';

// All explanations live here, behind a (?) icon. Never as paragraphs on the page.
export function HelpTip({ label, children }: { label: string; children: ReactNode }) {
  const btn = useRef<HTMLButtonElement>(null);
  // Inside a sheet (a modal <dialog>) the tip must live in that dialog, or it opens behind it.
  const [host, setHost] = useState<HTMLElement | null>(null);
  return (
    <Popover.Root onOpenChange={(open) => { if (open) setHost(btn.current?.closest('dialog') ?? null); }}>
      <Popover.Trigger ref={btn} className="help-btn" aria-label={`Help: ${label}`}>
        <CircleHelp aria-hidden />
      </Popover.Trigger>
      <Popover.Portal container={host}>
        <Popover.Content className="help-pop" side="bottom" align="start" sideOffset={4} collisionPadding={16}>
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
