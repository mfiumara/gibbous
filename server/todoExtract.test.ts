import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractionInput, parseExtraction } from './todoExtract.ts';
import { allHumanTasks, humanTasks, addHumanTasks, removeHumanTask, unreadCount, type HumanTask } from './humanTasks.ts';
import type { Thread } from './store.ts';
const task = (id: string, text: string, extra: Partial<HumanTask> = {}): HumanTask => ({ id, text, by: 'auto', at: 1, ...extra });

test('input keeps the reply tail, open IDs and excluded text with restricted completion IDs', () => {
  const input = JSON.parse(extractionInput('a'.repeat(7000) + 'tail', [task('a', 'Approve board'), task('u', 'Check the display', { by: 'user' }), task('d', 'Login', { doneAt: 2 }), task('x', 'Review', { dismissedAt: 2 })]));
  assert.equal(input.reply.length, 6000); assert.ok(input.reply.endsWith('tail'));
  assert.deepEqual(input.open.map((t: { id: string }) => t.id), ['a', 'u']);
  assert.deepEqual(input.completableIds, ['a']); assert.deepEqual(input.excluded, ['Login', 'Review']);
});
test('fenced/prose JSON, normalized and near-prefix duplicates across every task state', () => {
  const tasks = [task('a', 'Approve the production deployment.'), task('b', 'Connect the device to the USB port', { doneAt: 2 }), task('c', 'Review board 17', { dismissedAt: 2 })];
  const raw = 'Here is the result:\n```json\n' + JSON.stringify({ add: ['APPROVE   THE production deployment!', 'Connect the device to the USB port and check it', 'Review board 17.', '1. Log in\nto the staging dashboard.', 'Log in to the staging dashboard!', 'Review board 18'], done: [] }) + '\n```\nAll set.';
  assert.deepEqual(parseExtraction(raw, tasks), { add: [{ text: 'Log in to the staging dashboard.', level: 'normal' }, { text: 'Review board 18', level: 'normal' }], again: ['a'], done: [], levels: {} });
});
test('caps additions and validates text without accepting malformed extraction as success', () => {
  const add = Array.from({ length: 8 }, (_, i) => `- Approve board ${i}`);
  assert.deepEqual(parseExtraction(JSON.stringify({ add, done: [] }), []).add, Array.from({ length: 3 }, (_, i) => ({ text: `Approve board ${i}`, level: 'normal' })));
  for (const raw of ['nonsense', '{}', '{"add": [], "done": false}', 'null', '', ...['', null, 5, 'x'.repeat(201), '***', '1.', '- [ ]'].map(value => JSON.stringify({ add: [value], done: [] }))]) assert.throws(() => parseExtraction(raw, []));
  assert.deepEqual(parseExtraction('prefix {invalid} then {"add":["Review {board}"],"done":[]} suffix', []).add, [{ text: 'Review {board}', level: 'normal' }]);
});
test('done IDs can only target open agent/auto tasks', () => {
  const tasks = [task('a', 'A'), task('b', 'B', { by: 'agent' }), task('u', 'U', { by: 'user' }), task('d', 'D', { doneAt: 2 }), task('x', 'X', { dismissedAt: 2 })];
  assert.deepEqual(parseExtraction(JSON.stringify({ add: [], done: ['a', 'b', 'a', 'u', 'd', 'x', 'missing'] }), tasks).done, ['a', 'b']);
});
test('automatic filing is quiet and deletion retains an invisible dedupe tombstone', () => {
  const t: Thread = { id: 't', title: 'Board', sessionId: 's', cwd: '/synthetic', role: 'chat', status: 'idle', createdAt: 1, updatedAt: 1, seenAt: 1 };
  const [created] = addHumanTasks(t, ['Review board'], 'auto', 5);
  assert.equal(t.updatedAt, 1); assert.equal(unreadCount([t]), 0);
  removeHumanTask(t, created.id);
  assert.deepEqual(humanTasks(t), []); assert.equal(allHumanTasks(t).length, 1); assert.ok(created.dismissedAt);
  assert.deepEqual(parseExtraction('{"add":["Review board!"],"done":[]}', allHumanTasks(t)).add, []);
});
