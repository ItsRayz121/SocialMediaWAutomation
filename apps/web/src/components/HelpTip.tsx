import * as Popover from '@radix-ui/react-popover';
import { CircleHelp } from 'lucide-react';
import type { ReactNode } from 'react';

// All explanations live here, behind a (?) icon. Never as paragraphs on the page.
export function HelpTip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Popover.Root>
      <Popover.Trigger className="help-btn" aria-label={`Help: ${label}`}>
        <CircleHelp aria-hidden />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="help-pop" side="bottom" align="start" sideOffset={4} collisionPadding={16}>
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
