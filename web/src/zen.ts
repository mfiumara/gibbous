// Zen mode: just the conversation and the composer. The sidebar, thread header and side panel step away (wide windows;
// phones already show one thing at a time). Remembered on this device; ⌘⇧F, the thread's ⋯ menu or ⌘K toggles it, Esc leaves.
import { useSyncExternalStore } from 'react';

const KEY = 'gibbous.zen';
const apply = (on: boolean) => { if (on) document.documentElement.dataset.zen = ''; else delete document.documentElement.dataset.zen; };
apply(localStorage.getItem(KEY) === '1');

export const zenOn = () => 'zen' in document.documentElement.dataset;
export function setZen(on: boolean) {
  if (on === zenOn()) return;
  on ? localStorage.setItem(KEY, '1') : localStorage.removeItem(KEY);
  apply(on); dispatchEvent(new Event('gibbous:zen'));
}
export const toggleZen = () => setZen(!zenOn());
const subscribe = (f: () => void) => { addEventListener('gibbous:zen', f); return () => removeEventListener('gibbous:zen', f); };
export const useZen = () => useSyncExternalStore(subscribe, zenOn);
