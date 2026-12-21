import {
  Bot, CalendarClock, History, CircleHelp, Home, Inbox, KeyRound, LogOut, Menu, Newspaper, PenLine, Radio, Settings, Route, ShieldCheck, Sparkles, Workflow,
} from 'lucide-react';
import { useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useSession } from '../lib/session';
import { InstallButton } from './InstallButton';
import { SITE } from '../lib/site';
import { Sheet } from './Sheet';

type Item = { to: string; label: string; icon: typeof Home; soon?: boolean };

const MAIN: Item[] = [
  { to: '/', label: 'Home', icon: Home },
  { to: '/inbox', label: 'Inbox', icon: Inbox },
  { to: '/studio', label: 'Studio', icon: PenLine },
  { to: '/queue', label: 'Queue', icon: CalendarClock },
];
const CONTENT: Item[] = [
  { to: '/sources', label: 'Sources', icon: Newspaper },
  { to: '/channels', label: 'Channels', icon: Radio },
  { to: '/automations', label: 'Automations', icon: Workflow },
  { to: '/prompts', label: 'Prompts', icon: Sparkles },
  { to: '/activity', label: 'Activity', icon: History },
];
const AI: Item[] = [
  { to: '/keys', label: 'AI keys', icon: KeyRound },
  { to: '/models', label: 'Models', icon: Bot },
];
const FLOW: Item = { to: '/flow', label: 'My flow', icon: Route };
const HELP: Item = { to: '/help', label: 'Help', icon: CircleHelp };
const ADMIN: Item = { to: '/admin', label: 'Admin', icon: ShieldCheck };
const MORE: Item[] = [...CONTENT, ...AI, { to: '/settings', label: 'Settings', icon: Settings }, FLOW, HELP];

function NavItem({ item, onClick }: { item: Item; onClick?: () => void }) {
  const Icon = item.icon;
  return (
    <NavLink to={item.to} end={item.to === '/'} className="nav-link" onClick={onClick}>
      <Icon aria-hidden /> {item.label}
      {item.soon && <span className="chip">Soon</span>}
    </NavLink>
  );
}

export function AppShell() {
  const { signOut, me } = useSession();
  const more_ = me?.isAdmin ? [...MORE, ADMIN] : MORE;
  const nav = useNavigate();
  const { pathname } = useLocation();
  const [more, setMore] = useState(false);
  const moreActive = more_.some((i) => pathname.startsWith(i.to));
  const out = async () => { await signOut(); nav('/sign-in'); };

  return (
    <div className="shell">
      <aside className="sidebar" aria-label="Main">
        <div className="brand"><img src="/icons/icon.svg" alt="" /> {SITE.name}</div>
        <nav className="nav-group">{MAIN.map((i) => <NavItem key={i.to} item={i} />)}</nav>
        <nav className="nav-group" aria-label="Content">{CONTENT.map((i) => <NavItem key={i.to} item={i} />)}</nav>
        <nav className="nav-group" aria-label="AI">{AI.map((i) => <NavItem key={i.to} item={i} />)}</nav>
        <div className="sidebar-foot">
          <InstallButton variant="nav" />
          <NavItem item={{ to: '/settings', label: 'Settings', icon: Settings }} />
          <NavItem item={FLOW} />
          <NavItem item={HELP} />
          {me?.isAdmin && <NavItem item={ADMIN} />}
          <button className="nav-link" onClick={out}><LogOut aria-hidden /> Sign out</button>
        </div>
      </aside>

      <main className="shell-main"><Outlet /></main>

      <nav className="tabbar" aria-label="Main">
        {MAIN.map((i) => {
          const Icon = i.icon;
          return <NavLink key={i.to} to={i.to} end={i.to === '/'} className="tab"><Icon aria-hidden />{i.label}</NavLink>;
        })}
        <button className={`tab${moreActive ? ' active' : ''}`} onClick={() => setMore(true)} aria-haspopup="dialog">
          <Menu aria-hidden />More
        </button>
      </nav>

      <Sheet open={more} onClose={() => setMore(false)} title="More">
        <div className="nav-group">
          {more_.map((i) => <NavItem key={i.to} item={i} onClick={() => setMore(false)} />)}
          <InstallButton variant="nav" />
          <button className="nav-link" onClick={out}><LogOut aria-hidden /> Sign out</button>
        </div>
      </Sheet>
    </div>
  );
}
