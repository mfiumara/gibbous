// PR links in replies get GitHub's state glyph (open/draft/merged/closed). Links seen within a short window go to the
// server in one request; answers are kept per tab and re-asked only for PRs that can still change.
import { useEffect, useSyncExternalStore } from 'react';
import { api } from './api';
import { useStore } from './store';
export { prLinkUrl } from './prLinkUrl';

export type PrLinkState = { state: 'open' | 'draft' | 'merged' | 'closed'; number: number; title?: string };

const OPEN_TTL = 2 * 60_000;
const cache = new Map<string, { at: number; v: PrLinkState | null }>();
const subs = new Set<() => void>();
let queue = new Set<string>(), timer: ReturnType<typeof setTimeout> | undefined;
const inflight = new Set<string>();

function flush() {
  timer = undefined;
  const urls = [...queue].slice(0, 50); urls.forEach(u => queue.delete(u));
  if (queue.size) timer = setTimeout(flush, 0);
  urls.forEach(u => inflight.add(u));
  api.post<Record<string, PrLinkState | null>>('/api/prs/links', { urls }).then(r => {
    const at = Date.now();
    for (const u of urls) cache.set(u, { at, v: r[u] ?? null });
  }, () => { /* old server (404) or offline: just no glyph */ }).finally(() => { urls.forEach(u => inflight.delete(u)); subs.forEach(f => f()); });
}
function want(url: string) {
  const c = cache.get(url);
  const fresh = c && (!c.v || c.v.state === 'merged' || c.v.state === 'closed' || Date.now() - c.at < OPEN_TTL);
  if (fresh || inflight.has(url) || queue.has(url)) return;
  queue.add(url); timer ??= setTimeout(flush, 80);
}

export function usePrLink(url: string): PrLinkState | null | undefined {
  // PRs this thread's poller already tracks are known (and live) without asking.
  const tracked = useStore(s => { for (const l of Object.values(s.threadPrs)) for (const b of l) if (b.url === url) return b.state; return undefined; });
  const v = useSyncExternalStore(f => { subs.add(f); return () => { subs.delete(f); }; }, () => cache.get(url)?.v);
  useEffect(() => { if (!tracked) want(url); }, [url, tracked]);
  return tracked ? { ...(v ?? { number: Number(url.split('/').pop()) }), state: tracked } : v;
}
