import { Download } from 'lucide-react';
import { useInstall } from '../lib/install';
import { HelpTip } from './HelpTip';

export function InstallButton({ variant = 'quiet' }: { variant?: 'quiet' | 'nav' }) {
  const { canPrompt, installed, ios, install } = useInstall();
  if (installed) return null;
  if (canPrompt) {
    return (
      <button className={variant === 'nav' ? 'nav-link' : 'btn btn-quiet'} onClick={install}>
        <Download aria-hidden /> Install app
      </button>
    );
  }
  if (ios) {
    return (
      <span className="row small muted">
        Install app
        <HelpTip label="Install on iPhone">Tap Share, then “Add to Home Screen”.</HelpTip>
      </span>
    );
  }
  return null;
}
