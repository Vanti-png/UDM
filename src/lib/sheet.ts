import { useSyncExternalStore } from 'react';

/*
 * Whether the app is, for now, only the panel a shared link opens over the app
 * it was shared from. Android's side decides (`SheetWindow.kt`) and is asked
 * rather than remembered: the answer is needed before the first frame, and it
 * changes with the window, not with anything the page does.
 */

interface Shell {
  sheet(): boolean;
  /** "top,bottom": what the system's bars cover, in CSS pixels. */
  insets(): string;
}

declare global {
  interface Window {
    UdShell?: Shell;
    /** The system Back while the panel is up; set by the panel. */
    udSheetBack?: () => void;
  }
}

const CHANGED = 'ud-shell';

function read(): string {
  const shell = window.UdShell;
  return shell?.sheet() ? shell.insets() : '';
}

function subscribe(listener: () => void): () => void {
  window.addEventListener(CHANGED, listener);
  // A page that was paused when the window changed has missed the event.
  document.addEventListener('visibilitychange', listener);
  return () => {
    window.removeEventListener(CHANGED, listener);
    document.removeEventListener('visibilitychange', listener);
  };
}

/** The panel's insets while the app is a panel, null while it is whole. */
export function useSheet(): { top: number; bottom: number } | null {
  const insets = useSyncExternalStore(subscribe, read);
  if (!insets) return null;
  const [top = 0, bottom = 0] = insets.split(',').map(Number);
  return { top, bottom };
}

/** Lets what is behind the window show: the page paints no ground of its own. */
export function followSheet() {
  const apply = () => document.documentElement.classList.toggle('sheet', read() !== '');
  apply();
  subscribe(apply);
}
