import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { latestTodoReply } from './todoReply.ts';

test('latest completed reply follows continuations, excluding branches, delegates and tool-call rows', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE sessions (id TEXT, parent_session_id TEXT, model_config TEXT);
      CREATE TABLE messages (id INTEGER, session_id TEXT, role TEXT, content TEXT, tool_calls TEXT, display_kind TEXT);
      INSERT INTO sessions VALUES ('root', NULL, '{}'), ('next', 'root', '{}'), ('branch', 'root', '{"_branched_from":"root"}'), ('delegate', 'next', '{"_delegate_from":"next"}');
      INSERT INTO messages VALUES (1, 'root', 'assistant', 'Old reply', NULL, NULL),
        (2, 'next', 'assistant', 'Approve the new board.', '[]', NULL),
        (3, 'branch', 'assistant', 'Branch reply', NULL, NULL),
        (4, 'delegate', 'assistant', 'Delegate reply', NULL, NULL),
        (5, 'next', 'assistant', 'Working on it', '[{"name":"tool"}]', NULL),
        (6, 'next', 'assistant', 'Internal', NULL, 'hidden');`);
    assert.equal(latestTodoReply(db, 'root'), 'Approve the new board.');
    assert.equal(latestTodoReply(db, 'missing'), undefined);
  } finally { db.close(); }
});
