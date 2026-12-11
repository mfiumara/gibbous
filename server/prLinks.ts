// State of any PR linked in a reply (the little merged/open/draft/closed glyph before the link). PRs the poller
// already tracks (prs.ts) answer from memory; the rest go to GitHub in one batched `gh api graphql`, cached briefly.
import os from 'node:os';
import { prUrls } from './prHistory.ts';
import { fetchPrs } from './prFetch.ts';
import type { PrBadge } from './git.ts';

export type PrLinkState = Pick<PrBadge, 'state' | 'number' | 'title'>;
export const MAX_LINKS = 50;
const TTL = 60_000, MISS_TTL = 10 * 60_000;   // finished PRs barely change; unknown/private ones aren't worth re-asking soon
const cache = new Map<string, { at: number; v: PrLinkState | null }>();

export async function prLinkStates(urls: unknown, known: () => Iterable<PrBadge>, fetch = fetchPrs, now = Date.now()): Promise<Record<string, PrLinkState | null>> {
  if (!Array.isArray(urls) || urls.length > MAX_LINKS) throw new Error(`urls must be an array of at most ${MAX_LINKS} PR links`);
  const refs = prUrls(urls.filter(u => typeof u === 'string').join('\n'));
  const out: Record<string, PrLinkState | null> = {};
  const tracked = new Map<string, PrBadge>();
  for (const b of known()) tracked.set(b.url, b);
  const missing = [];
  for (const r of refs) {
    const b = tracked.get(r.url), c = cache.get(r.url);
    if (b) out[r.url] = pick(b);
    else if (c && now - c.at < (c.v && (c.v.state === 'open' || c.v.state === 'draft') ? TTL : c.v ? MISS_TTL * 6 : MISS_TTL)) out[r.url] = c.v;
    else missing.push(r);
  }
  if (missing.length) {
    const got = await fetch(missing.map(r => ({ ...r, created: false })), os.homedir()).catch(() => new Map<string, PrBadge>());
    for (const r of missing) { const v = got.get(r.url); out[r.url] = v ? pick(v) : null; cache.set(r.url, { at: now, v: out[r.url] }); }
  }
  return out;
}
const pick = (b: PrBadge): PrLinkState => ({ state: b.state, number: b.number, title: b.title });
export const clearPrLinkCache = () => cache.clear();
