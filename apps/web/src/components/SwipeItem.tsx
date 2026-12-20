import { useRef, type ReactNode } from 'react';

const THRESHOLD = 96; // px of travel that commits the swipe

/**
 * A list item that can be swiped on touch screens: left runs `onLeft`, right runs `onRight`. Buttons in the row do
 * the same thing, so swiping is a shortcut, never the only way. Vertical scrolling keeps working (touch-action: pan-y).
 */
export function SwipeItem({ className, onLeft, onRight, leftLabel, rightLabel, children }: {
  className?: string; onLeft?: () => void; onRight?: () => void; leftLabel?: string; rightLabel?: string; children: ReactNode;
}) {
  const ref = useRef<HTMLLIElement>(null);
  const start = useRef<{ x: number; y: number; id: number; locked: boolean | null } | null>(null);
  const dx = useRef(0);
  const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  const set = (x: number, animate: boolean) => {
    const el = ref.current;
    if (!el) return;
    el.style.transition = animate && !reduce ? 'transform 180ms ease-out' : 'none';
    el.style.transform = x ? `translateX(${x}px)` : '';
    el.dataset.swipe = x < -24 && onLeft ? 'left' : x > 24 && onRight ? 'right' : '';
  };

  return (
    <li
      ref={ref}
      className={`${className ?? ''} swipe`}
      data-left={leftLabel}
      data-right={rightLabel}
      onPointerDown={(e) => {
        if (e.pointerType !== 'touch') return;
        start.current = { x: e.clientX, y: e.clientY, id: e.pointerId, locked: null };
        dx.current = 0;
      }}
      onPointerMove={(e) => {
        const s = start.current;
        if (!s || e.pointerId !== s.id) return;
        const x = e.clientX - s.x;
        const y = e.clientY - s.y;
        // Decide once whether this is a sideways swipe or a scroll.
        if (s.locked === null && (Math.abs(x) > 10 || Math.abs(y) > 10)) s.locked = Math.abs(x) > Math.abs(y) * 1.5;
        if (!s.locked) return;
        const allowed = (x < 0 && onLeft) || (x > 0 && onRight) ? x : x / 4; // resist the side with no action
        dx.current = allowed;
        set(allowed, false);
      }}
      onPointerUp={() => {
        const s = start.current;
        start.current = null;
        if (!s?.locked) return;
        const x = dx.current;
        if (x <= -THRESHOLD && onLeft) { set(-window.innerWidth, true); window.setTimeout(onLeft, reduce ? 0 : 160); return; }
        if (x >= THRESHOLD && onRight) { set(0, true); onRight(); return; }
        set(0, true);
      }}
      onPointerCancel={() => { start.current = null; set(0, true); }}
    >
      {children}
    </li>
  );
}
