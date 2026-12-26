import { useSyncExternalStore } from 'react';

/**
 * Keeps the installed app current. A phone resumes the app instead of loading it, so without this it can run an old
 * version for days after a deploy. The new version is looked for on open and on return to the app; when it takes over,
 * an untouched screen reloads by itself and one someone has typed or tapped in shows a button instead, so no text is lost.
 */
const CHECK_EVERY = 5 * 60_000;
let ready = false;
let touched = false;
const listeners = new Set<() => void>();

/** Reloads at most once per 10 seconds, so a broken deploy can't loop. False when it just did. */
function reloadOnce(): boolean {
  try {
    if (Date.now() - Number(sessionStorage.getItem('app-reload') ?? 0) < 10_000) return false;
    sessionStorage.setItem('app-reload', String(Date.now()));
  } catch {
    return false; // no storage: leave it to the button
  }
  location.reload();
  return true;
}

function onNewVersion() {
  if (!touched && reloadOnce()) return;
  ready = true;
  listeners.forEach((l) => l());
}

export function watchForUpdates() {
  for (const e of ['input', 'pointerdown', 'keydown']) window.addEventListener(e, () => { touched = true; }, { capture: true, passive: true });

  // A deploy removes the old version's files: a screen not opened yet then can't load. The new version has it.
  // The person is leaving their screen for it, so this reloads even after a tap.
  window.addEventListener('vite:preloadError', (e) => { if (reloadOnce()) e.preventDefault(); });

  if (!('serviceWorker' in navigator)) return;
  let controlled = !!navigator.serviceWorker.controller; // the first install takes over too, and isn't an update
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (controlled) onNewVersion();
    controlled = true;
  });
  let last = Date.now(); // opening the app checks by itself
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || Date.now() - last < CHECK_EVERY) return;
    last = Date.now();
    void navigator.serviceWorker.getRegistration().then((r) => r?.update()).catch(() => undefined); // offline: next time
  });
}

export const useUpdateReady = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => ready);
