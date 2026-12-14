import { test } from 'node:test';
import assert from 'node:assert/strict';
import { retireStale, type HumanTask } from './humanTasks.ts';
import { parseExtraction } from './todoExtract.ts';
const task = (id: string, extra: Partial<HumanTask> = {}): HumanTask => ({ id, text: `Review synthetic item ${id}`, by: 'auto', at: 1, ...extra });
test('retirement observes thresholds, source, blocker, and time boundaries without mutation', () => {
  const day = 86_400_000, now = 30 * day;
  const items = [task('a', { level: 'minor', missed: 2 }), task('b', { missed: 4 }), task('c', { level: 'blocker', missed: 99 }), task('d', { by: 'agent', missed: 99 }), task('e', { by: 'user', missed: 99 })];
  const result = retireStale(items, now, now);
  assert.deepEqual(result.map(t => t.closedBy), ['stale', 'stale', undefined, undefined, undefined]);
  assert.equal(items[0].doneAt, undefined);
  assert.equal(retireStale([task('x', { level: 'minor' })], now, now - 7 * day)[0].closedBy, 'stale');
  assert.equal(retireStale([task('x')], now, now - 21 * day + 1)[0].doneAt, undefined);
});
test('duplicate re-raise upgrades level and only valid open IDs survive', () => {
  const tasks = [task('a', { level: 'minor' }), task('u', { by: 'user' }), task('d', { doneAt: 2 })];
  const parsed = parseExtraction(JSON.stringify({ add: [{ text: tasks[0].text, level: 'blocker' }], again: ['u', 'a', 'd'], done: [], levels: { u: 'blocker' } }), tasks);
  assert.deepEqual(parsed, { add: [], again: ['a'], done: [], levels: { a: 'blocker' } });
});
