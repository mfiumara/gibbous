import test from 'node:test';
import assert from 'node:assert/strict';
import { prLinkStates, clearPrLinkCache } from './prLinks.ts';
import type { PrBadge } from './git.ts';

const badge = (url: string, state: PrBadge['state']): PrBadge => ({ url, state, number: Number(url.split('/').pop()), title: `T${url.split('/').pop()}`, ci: null, additions: 0, deletions: 0 });
const A = 'https://github.com/acme/app/pull/1', B = 'https://github.com/acme/app/pull/2', C = 'https://github.com/acme/app/pull/3';

test('prLinkStates: tracked PRs answer from memory, the rest are fetched once and cached', async () => {
  clearPrLinkCache();
  const asked: string[][] = [];
  const fetch = async (refs: { url: string }[]) => { asked.push(refs.map(r => r.url)); return new Map([[B, badge(B, 'merged')]]); };
  const r = await prLinkStates([A, `${B}#issuecomment-9`, C, 'https://example.com/x'], () => [badge(A, 'draft')], fetch as any, 1000);
  assert.deepEqual(r, { [A]: { state: 'draft', number: 1, title: 'T1' }, [B]: { state: 'merged', number: 2, title: 'T2' }, [C]: null });
  assert.deepEqual(asked, [[B, C]]);
  await prLinkStates([B, C], () => [], fetch as any, 2000);
  assert.equal(asked.length, 1, 'merged and unknown PRs come from the cache');
});

test('prLinkStates: open PRs are re-fetched after a minute; bad input is refused', async () => {
  clearPrLinkCache();
  let n = 0;
  const fetch = async () => { n++; return new Map([[A, badge(A, 'open')]]); };
  await prLinkStates([A], () => [], fetch as any, 0);
  await prLinkStates([A], () => [], fetch as any, 30_000);
  assert.equal(n, 1);
  await prLinkStates([A], () => [], fetch as any, 61_000);
  assert.equal(n, 2);
  await assert.rejects(prLinkStates('nope', () => []));
  await assert.rejects(prLinkStates(Array(51).fill(A), () => []));
});

test('prLinkStates: a failing gh call yields nulls instead of throwing', async () => {
  clearPrLinkCache();
  const r = await prLinkStates([A], () => [], (async () => { throw new Error('gh missing'); }) as any, 0);
  assert.deepEqual(r, { [A]: null });
});
