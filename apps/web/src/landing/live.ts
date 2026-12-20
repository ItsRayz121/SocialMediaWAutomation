// Motion and controls for the static landing page (the markup comes from routes/Landing.tsx at build time).
// Plain DOM, no React: this file is the only script a signed-out visitor downloads.
import '../styles/app.css';
import '../styles/landing.css';

const $ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector<T>(sel);
const $$ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => [...root.querySelectorAll<T>(sel)];
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const canWatch = 'IntersectionObserver' in window;

/** Calls fn once, when el has been on screen at the given share. */
function onSeen(el: Element, fn: () => void, threshold = 0.35, rootMargin?: string) {
  if (!canWatch) { fn(); return; }
  const io = new IntersectionObserver(([e]) => { if (e?.isIntersecting) { io.disconnect(); fn(); } }, { threshold, rootMargin });
  io.observe(el);
}

/* ── Header: shadow once scrolled, phone menu ─────────────────────────── */
function topbar() {
  const bar = $('[data-topbar]');
  const burger = $<HTMLButtonElement>('[data-burger]');
  const panel = $('#lp-menu');
  if (!bar || !burger || !panel) return;
  const onScroll = () => bar.classList.toggle('is-scrolled', scrollY > 0);
  onScroll();
  addEventListener('scroll', onScroll, { passive: true });

  const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') set(false); };
  function set(open: boolean) {
    bar!.classList.toggle('is-open', open);
    burger!.setAttribute('aria-expanded', String(open));
    burger!.setAttribute('aria-label', open ? 'Close the menu' : 'Open the menu');
    panel!.hidden = !open;
    document.documentElement.style.overflow = open ? 'hidden' : '';
    if (open) document.addEventListener('keydown', esc); else document.removeEventListener('keydown', esc);
  }
  burger.addEventListener('click', () => set(!bar.classList.contains('is-open')));
  $$('[data-shut]').forEach((a) => a.addEventListener('click', () => set(false)));
  matchMedia('(min-width: 1024px)').addEventListener('change', (e) => { if (e.matches) set(false); });
}

/* ── Blocks that rise in once on screen ───────────────────────────────── */
function reveals() {
  const els = $$('.reveal:not([data-seen])');
  if (reduced || !canWatch) { els.forEach((e) => e.classList.add('is-in')); return; }
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { e.target.classList.add('is-in'); io.unobserve(e.target); }
  }, { rootMargin: '0px 0px -8% 0px' });
  els.forEach((e) => io.observe(e));
}

/* ── Hero demo: flags marked, Unslop pressed, flags struck, Telegram, Approve ── */
const SCORE_AFTER = [58, 34, 10, 0]; // after 0, 1, 2, 3 phrases are fixed
const LAST = 10;
// Pause before each step, in ms: mark ×3, press Unslop, strike ×3, Telegram, press Approve, reply.
const BEATS = [900, 450, 450, 900, 700, 650, 650, 1000, 1500, 450];

function demo(started: Promise<void>) {
  const root = $('[data-demo]');
  if (!root) return;
  const q = (sel: string) => $(sel, root)!;
  const flags = $$('[data-flag]', root);
  const fixes = $$('[data-fix]', root);
  const cap = q('[data-cap]'), count = q('[data-count]'), unslop = q('[data-unslop]'), label = q('[data-unslop-label]');
  const scoreEl = q('[data-score]'), word = q('[data-word]'), bar = q('[data-bar]');
  const tg = q('[data-tg]'), approve = q('[data-approve]'), reply = q('[data-reply]');
  const replay = q('[data-replay]') as HTMLButtonElement;
  let shown = SCORE_AFTER[0]!;

  function draw(s: number) {
    const struck = (f: number) => s >= f + 5;
    for (const el of flags) {
      const f = Number(el.dataset.flag);
      el.classList.toggle('is-marked', s >= f + 1);
      el.classList.toggle('is-struck', struck(f));
      el.classList.toggle('is-done', s >= LAST);
    }
    for (const el of fixes) el.classList.toggle('is-fixed', struck(Number(el.dataset.fix)));
    cap.classList.toggle('is-on', struck(0));
    count.textContent = s >= 7 ? '132 / 280' : '240 / 280';
    unslop.classList.toggle('is-pressed', s === 4);
    label.textContent = s >= 4 && s <= 6 ? 'Fixing…' : 'Unslop';

    const score = SCORE_AFTER[Math.max(0, Math.min(3, s - 4))]!;
    const tone = score < 10 ? 'ok' : score < 30 ? 'mid' : 'bad';
    scoreEl.className = `meter__score tone-${tone}`;
    bar.className = `tone-${tone}`;
    bar.style.transform = `scaleX(${Math.max(0.02, score / 100)})`;
    word.textContent = score < 10 ? 'Clean' : score < 30 ? 'Light' : score < 60 ? 'Sloppy' : 'Heavy';
    if (score !== shown) {
      // A new element restarts the number's roll-in animation.
      const num = document.createElement('span');
      num.className = 'meter__num';
      num.textContent = String(score);
      scoreEl.replaceChildren(num);
      shown = score;
    }

    tg.classList.toggle('is-on', s >= 8);
    approve.classList.toggle('is-pressed', s === 9);
    reply.classList.toggle('is-on', s >= LAST);
    const done = s >= LAST;
    replay.classList.toggle('is-on', done);
    replay.tabIndex = done ? 0 : -1;
    replay.setAttribute('aria-hidden', String(!done));
  }

  let timers: number[] = [];
  function play() {
    timers.forEach(clearTimeout);
    if (reduced) { draw(LAST); return; }
    draw(0);
    let t = 600; // let the window land first
    timers = BEATS.map((d, i) => { t += d; return window.setTimeout(() => draw(i + 1), t); });
  }
  replay.addEventListener('click', play);
  void started.then(() => onSeen(root, play, 0.3));
}

/* ── Step cards ───────────────────────────────────────────────────────── */
const CARD_BEATS: Record<string, (card: HTMLElement) => void> = {
  sources(card) {
    $$('.perk__row', card).forEach((row, i) => {
      const go = () => { $('.dot', row)?.classList.add('is-ok'); const s = $('small', row); if (s) s.textContent = 'Updated now'; };
      if (reduced) go(); else window.setTimeout(go, 500 + i * 260);
    });
  },
  queue(card) {
    const go = () => $$('[data-sends]', card).forEach((el) => { el.classList.add('is-sent'); el.textContent = 'Sent'; });
    if (reduced) go(); else window.setTimeout(go, 1300);
  },
};

function cards() {
  for (const card of $$('[data-seen]')) {
    onSeen(card, () => { card.classList.add('is-in'); CARD_BEATS[card.dataset.seen!]?.(card); });
  }
}

/* ── Questions: an accordion where any number of answers can be open ──── */
function questions() {
  for (const btn of $$<HTMLButtonElement>('[data-faq]')) {
    btn.addEventListener('click', () => {
      const item = btn.closest('.faq__item');
      const open = btn.getAttribute('aria-expanded') !== 'true';
      btn.setAttribute('aria-expanded', String(open));
      item?.classList.toggle('is-open', open);
    });
  }
}

topbar();
reveals();
cards();
questions();
// The hero plays in on the next frame, so its start state is painted first; the demo waits for it.
const heroIn = new Promise<void>((done) => requestAnimationFrame(() => { $('[data-hero]')?.classList.add('is-in'); done(); }));
demo(heroIn);
