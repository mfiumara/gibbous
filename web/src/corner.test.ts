import { test } from 'node:test';
import assert from 'node:assert/strict';
import { migrateCorner } from './corner.ts';
test('v3 preserves choices, v2 adds todos, and new devices default to todos', () => {
  assert.deepEqual(migrateCorner([], ['usage']), []);
  assert.deepEqual(migrateCorner(['rooms', 'bad', 'rooms'], []), ['rooms']);
  assert.deepEqual(migrateCorner(undefined, ['usage', 'kanban']), ['usage', 'kanban', 'todos']);
  assert.deepEqual(migrateCorner(undefined, ['sessions']), ['sessions', 'todos']);
  assert.ok(migrateCorner(undefined, undefined).includes('todos'));
  assert.ok(!migrateCorner(undefined, ['sessions']).includes('kanban'));
});
