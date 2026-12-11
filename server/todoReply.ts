import type { DatabaseSync } from 'node:sqlite';

// Follow compaction continuations only; tool-call assistant rows are not finished replies.
export function latestTodoReply(db: DatabaseSync, sessionId: string): string | undefined {
  const row = db.prepare(`WITH RECURSIVE chain(id) AS (
    SELECT ? UNION SELECT s.id FROM sessions s JOIN chain c ON s.parent_session_id = c.id
    WHERE json_extract(s.model_config, '$._delegate_from') IS NULL
      AND json_extract(s.model_config, '$._branched_from') IS NULL
  ) SELECT content FROM messages WHERE session_id IN (SELECT id FROM chain)
    AND role = 'assistant' AND COALESCE(content, '') != ''
    AND COALESCE(tool_calls, '') IN ('', '[]', 'null')
    AND COALESCE(display_kind, '') NOT IN ('hidden', 'internal_notification')
    ORDER BY id DESC LIMIT 1`).get(sessionId);
  return typeof row?.content === 'string' ? row.content : undefined;
}
