import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupTodos, sevenDaysAgo } from './todoGroups.ts';
import type { Thread, Project } from '../../server/store.ts';
import type { HumanTask } from '../../server/humanTasks.ts';
const task = (id: string, at: number, extra: Partial<HumanTask> = {}): HumanTask => ({ id, text: id, at, by: 'auto', ...extra });
const thread = (id: string, humanTasks: HumanTask[], extra: Partial<Thread> = {}): Thread => ({ id, title: id, sessionId: id, cwd: '/synthetic', role: 'chat', status: 'idle', createdAt: 0, updatedAt: 0, humanTasks, ...extra });
const projects: Project[] = [{ id: 'p1', name: 'Board 2', path: '/synthetic', createdAt: 0, space: 's1' }, { id: 'p2', name: 'Board 10', path: '/synthetic', createdAt: 0, space: 's2' }];
test('groups by newest open task, no project last, preserving filing order and hiding tombstones', () => {
  const threads = [thread('older', [task('a', 1)], { projectId: 'p1' }), thread('newer', [task('b', 5), task('c', 4), task('hidden', 100, { dismissedAt: 101 })], { projectId: 'p1' }), thread('other', [task('d', 9)], { projectId: 'p2' }), thread('free', [task('e', 20)]), thread('archive', [task('f', 30)], { status: 'archived' })];
  const groups = groupTodos(threads, projects, '');
  assert.deepEqual(groups.map(g => g.project?.id), ['p2', 'p1', undefined]);
  assert.equal(groups[1].count, 3); assert.deepEqual(groups[1].threads.map(t => t.thread.id), ['newer', 'older']);
  assert.deepEqual(groups[1].threads[0].tasks.map(t => t.id), ['b', 'c']);
  assert.deepEqual(groupTodos(threads, projects, 's1').map(g => g.project?.id), ['p1']);
  assert.equal(groupTodos([thread('free', [task('e', 1)], { space: 's1' })], projects, 's1').length, 1);
});
test('numeric name ties and completed in the past seven days', () => {
  const threads = [thread('Thread 10', [task('a', 5)], { projectId: 'p1' }), thread('Thread 2', [task('b', 5)], { projectId: 'p1' }), thread('other', [task('c', 5)], { projectId: 'p2' })];
  const groups = groupTodos(threads, projects, '');
  assert.deepEqual(groups.map(g => g.project?.name), ['Board 2', 'Board 10']);
  assert.deepEqual(groups[0].threads.map(t => t.thread.id), ['Thread 2', 'Thread 10']);
  const now = new Date('2026-12-13T23:15:00Z');
  const monday = now.getTime() - 7 * 24 * 60 * 60 * 1000;
  assert.equal(sevenDaysAgo(now), monday);
  const done = groupTodos([thread('t', [task('old', 1, { doneAt: monday - 1 }), task('recent', 2, { doneAt: monday }), task('open', 3), task('hidden', 4, { doneAt: monday, dismissedAt: monday })])], [], '', monday);
  assert.deepEqual(done[0].threads[0].tasks.map(t => t.id), ['recent']);
});

test('name ties ignore case and accents and compare numbers naturally', () => {
  const ps = projects.map((p, i) => ({ ...p, name: i ? 'Alpha 10' : 'álpha 2' }));
  const ts = [thread('Alpha 10', [task('a', 5)], { projectId: 'p1' }), thread('álpha 2', [task('b', 5)], { projectId: 'p1' }), thread('other', [task('c', 5)], { projectId: 'p2' })];
  const groups = groupTodos(ts, ps, '');
  assert.deepEqual(groups.map(g => g.project?.name), ['álpha 2', 'Alpha 10']);
  assert.deepEqual(groups[0].threads.map(t => t.thread.id), ['álpha 2', 'Alpha 10']);
});
test('important tasks are separated and blockers lead within a thread', () => {
  const t = thread('synthetic', [task('maybe', 1), task('manual', 2, { by: 'user' }), task('repeat', 3, { mentions: 2 }), task('blocked', 4, { level: 'blocker' })]);
  const important = groupTodos([t], [], '', undefined, 'important');
  assert.deepEqual(important[0].threads[0].tasks.map(t => t.id), ['blocked', 'manual', 'repeat']);
  assert.deepEqual(groupTodos([t], [], '', undefined, 'maybe')[0].threads[0].tasks.map(t => t.id), ['maybe']);
});
test('seven days is exactly 168 hours across daylight saving changes', () => {
  for (const date of ['2026-03-30T12:34:56+02:00', '2026-10-26T12:34:56+01:00']) {
    const now = new Date(date);
    assert.equal(now.getTime() - sevenDaysAgo(now), 604800000);
  }
});
