import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import type { Thread } from './store.ts';
import { addHumanTasks, allHumanTasks, humanTasks, removeHumanTask, restoreHumanTask } from './humanTasks.ts';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gibbous-todos-'));
process.env.GIBBOUS_HOME = home; process.env.HERMES_HOME = home;
const { state, saveNow, migrate } = await import('./store.ts');
const { Orchestrator } = await import('./orchestrator.ts');
const { HermesClient } = await import('./hermes.ts');
const backend = async () => ({ port: 1, token: 'synthetic' });
const hc = new HermesClient(backend);
const orch = new Orchestrator(hc, backend);
const make = (extra: Partial<Thread> = {}): Thread => {
  const t: Thread = { id: crypto.randomUUID(), title: 'Board', sessionId: 's', cwd: home, role: 'chat', status: 'idle', createdAt: 1, updatedAt: 1, lastText: 'Please approve the board.', ...extra };
  state.threads.push(t); return t;
};
after(() => { orch.stop(); saveNow(); fs.rmSync(home, { recursive: true, force: true }); });

test('completed turns read the full reply from the profile DB continuation', async t => {
  const profile = 'full-reply';
  const dir = path.join(home, 'profiles', profile);
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'state.db'));
  const reply = 'Please approve the board.\n' + 'Details. '.repeat(550);
  try {
    db.exec(`CREATE TABLE sessions (id TEXT, parent_session_id TEXT, model_config TEXT);
      CREATE TABLE messages (id INTEGER, session_id TEXT, role TEXT, content TEXT, tool_calls TEXT, display_kind TEXT);
      INSERT INTO sessions VALUES ('s', NULL, '{}'), ('continued', 's', '{}');
      INSERT INTO messages VALUES (1, 's', 'assistant', 'Old reply', NULL, NULL);`);
    db.prepare('INSERT INTO messages VALUES (2, ?, ?, ?, NULL, NULL)').run('continued', 'assistant', reply);
  } finally { db.close(); }
  const calls = t.mock.method(hc, 'call', async (_method: string, params: Record<string, unknown>) => {
    assert.equal(JSON.parse(String(params.input)).reply, reply);
    return { text: '{"add":[],"done":[]}' };
  });
  for (const eventText of [reply, reply.slice(-4000), '', undefined]) {
    const thread = make({ profile, lastText: reply.slice(-4000) });
    assert.deepEqual(await orch.scanTodos(thread, eventText), { scanned: 1, added: 0 });
    assert.equal(thread.todoScan?.key, createHash('sha256').update(reply).digest('hex'));
  }
  assert.equal(calls.mock.callCount(), 4);
});

test('stale, missing and older databases fall back to event text or lastText', async t => {
  for (const database of ['stale', 'missing', 'older']) {
    const profile = `fallback-${database}`;
    if (database !== 'missing') {
      const dir = path.join(home, 'profiles', profile);
      fs.mkdirSync(dir, { recursive: true });
      const db = new DatabaseSync(path.join(dir, 'state.db'));
      try {
        if (database === 'stale') db.exec(`CREATE TABLE sessions (id TEXT, parent_session_id TEXT, model_config TEXT);
          CREATE TABLE messages (id INTEGER, session_id TEXT, role TEXT, content TEXT, tool_calls TEXT, display_kind TEXT);
          INSERT INTO messages VALUES (1, 's', 'assistant', 'Stale reply', NULL, NULL);`);
      } finally { db.close(); }
    }
    for (const eventText of ['Newest event reply', '', undefined]) {
      const thread = make({ profile, lastText: 'Newest stored text' });
      const calls = t.mock.method(hc, 'call', async (_method: string, params: Record<string, unknown>) => {
        assert.equal(JSON.parse(String(params.input)).reply, eventText || thread.lastText);
        return { text: '{"add":[],"done":[]}' };
      });
      assert.deepEqual(await orch.scanTodos(thread, eventText), { scanned: 1, added: 0 });
      assert.equal(calls.mock.callCount(), 1);
      calls.mock.restore();
    }
  }
});

test('scan files quietly with profile, dedupes the reply and completes only permitted tasks', async t => {
  const thread = make({ profile: 'synthetic' });
  const [manual] = addHumanTasks(thread, ['User task'], 'user', 1);
  const [agent] = addHumanTasks(thread, ['Agent task'], 'agent', 1);
  const calls = t.mock.method(hc, 'call', async (method: string, params: Record<string, unknown>, timeout: number) => {
    assert.equal(method, 'llm.oneshot'); assert.equal(params.task, 'title_generation'); assert.equal(params.profile, 'synthetic'); assert.equal(params.max_tokens, 600); assert.equal(params.temperature, 0); assert.equal(timeout, 20_000);
    return { text: JSON.stringify({ add: ['Approve the board.'], done: [manual.id, agent.id] }) };
  });
  assert.deepEqual(await orch.scanTodos(thread), { scanned: 1, added: 1 });
  assert.ok(thread.todoScan); assert.equal(thread.updatedAt, 1); assert.equal(manual.doneAt, undefined); assert.ok(agent.doneAt);
  assert.equal(humanTasks(thread).at(-1)?.by, 'auto');
  assert.deepEqual(await orch.scanTodos(thread), { scanned: 0, added: 0 }); assert.equal(calls.mock.callCount(), 1);
});
test('failed extraction is retryable; remote, archived, empty and disabled threads never call the model', async t => {
  const thread = make();
  const calls = t.mock.method(hc, 'call', async () => ({ text: 'not json' }));
  await assert.rejects(orch.scanTodos(thread)); assert.equal(thread.todoScan, undefined);
  await assert.rejects(orch.scanTodos(thread)); assert.equal(calls.mock.callCount(), 2);
  for (const extra of [{ host: 'remote' }, { status: 'archived' as const }, { lastText: '' }]) assert.deepEqual(await orch.scanTodos(make(extra)), { scanned: 0, added: 0 });
  orch.setAutoTodos(false); assert.deepEqual(await orch.scanTodos(make()), { scanned: 0, added: 0 });
  orch.setAutoTodos(true); assert.equal(calls.mock.callCount(), 2);
});
test('one scan per thread and disabling then reenabling discards in-flight results', async t => {
  const thread = make();
  const [auto] = addHumanTasks(thread, ['Existing auto'], 'auto');
  const [agent] = addHumanTasks(thread, ['Existing agent'], 'agent');
  const [done] = addHumanTasks(thread, ['Completed auto'], 'auto'); done.doneAt = 2;
  let finish!: (value: { text: string }) => void;
  const calls = t.mock.method(hc, 'call', () => new Promise(resolve => { finish = resolve; }));
  const pending = orch.scanTodos(thread);
  assert.deepEqual(await orch.scanTodos(thread), { scanned: 0, added: 0 }); assert.equal(calls.mock.callCount(), 1);
  orch.setAutoTodos(false);
  assert.ok(auto.dismissedAt); assert.equal(agent.dismissedAt, undefined); assert.equal(done.dismissedAt, undefined);
  assert.throws(() => restoreHumanTask(thread, auto.id, false));
  orch.setAutoTodos(true);
  finish({ text: '{"add":["Late task"],"done":[]}' });
  assert.deepEqual(await pending, { scanned: 0, added: 0 }); assert.equal(thread.todoScan, undefined);
  assert.ok(!humanTasks(thread).some(task => task.text === 'Late task'));
});
test('deletion during a scan wins; undo restores the same identity and source', async t => {
  const thread = make(); const [auto] = addHumanTasks(thread, ['Approve the board.'], 'auto');
  let finish!: (value: { text: string }) => void;
  t.mock.method(hc, 'call', () => new Promise(resolve => { finish = resolve; }));
  const pending = orch.scanTodos(thread); removeHumanTask(thread, auto.id);
  finish({ text: JSON.stringify({ add: ['Approve the board!'], done: [auto.id] }) });
  assert.deepEqual(await pending, { scanned: 1, added: 0 }); assert.equal(auto.doneAt, undefined); assert.equal(humanTasks(thread).length, 0);
  restoreHumanTask(thread, auto.id, true); assert.equal(humanTasks(thread)[0], auto); assert.equal(auto.by, 'auto');
  assert.equal(allHumanTasks(thread).length, 1);
});
test('new replies increment mentions and missed counts, retiring only eligible auto tasks', async t => {
  const now = Date.now(), thread = make({ updatedAt: now });
  const [raised, forgotten] = addHumanTasks(thread, ['Review synthetic request', 'Other synthetic request'], 'auto', now);
  raised.level = 'minor'; forgotten.level = 'minor'; forgotten.missed = 1;
  const [agent] = addHumanTasks(thread, ['Synthetic agent request'], 'agent', now); agent.missed = 8;
  t.mock.method(hc, 'call', async () => ({ text: JSON.stringify({ add: [{ text: raised.text, level: 'blocker' }], again: [], done: [] }) }));
  await orch.scanTodos(thread);
  const current = allHumanTasks(thread);
  assert.equal(current.find(x => x.id === raised.id)?.mentions, 2);
  assert.equal(current.find(x => x.id === raised.id)?.level, 'blocker');
  assert.equal(current.find(x => x.id === forgotten.id)?.closedBy, 'stale');
  assert.equal(current.find(x => x.id === agent.id)?.doneAt, undefined);
});
test('rescore bypasses scan key and classifies existing tasks without inventing mentions', async t => {
  const now = Date.now();
  const thread = make({ updatedAt: now });
  const [keep, obsolete, omitted] = addHumanTasks(thread, ['Review synthetic item', 'Old synthetic request', 'Other synthetic request'], 'auto', now);
  thread.todoScan = { key: createHash('sha256').update(thread.lastText!).digest('hex'), at: now };
  t.mock.method(hc, 'call', async () => ({ text: JSON.stringify({ add: [], again: [keep.id], done: [obsolete.id], levels: { [keep.id]: 'blocker' } }) }));
  assert.deepEqual(await orch.scanTodos(thread, undefined, true), { scanned: 1, added: 0 });
  assert.equal(keep.level, 'blocker'); assert.equal(keep.mentions, undefined);
  assert.equal(obsolete.closedBy, 'reply'); assert.ok(obsolete.doneAt);
  assert.equal(omitted.level, 'minor'); assert.equal(omitted.missed, 1);
});

test('settings migration defaults on and preserves an explicit opt-out', () => {
  assert.equal(migrate({}).settings.autoTodos, true);
  assert.equal(migrate({ settings: { autoTodos: false } }).settings.autoTodos, false);
});

test('only successful message.complete triggers automatic scanning', async t => {
  const thread = make({ sessionId: 'event-session' });
  t.mock.method(hc, 'call', async (method: string) => method === 'session.resume' ? { session_id: 'event-live', running: false } : {});
  await orch.attach(thread);
  const scans = t.mock.method(orch, 'scanTodos', async () => ({ scanned: 0, added: 0 }));
  for (const status of ['interrupted', 'error']) hc.emit('event', { type: 'message.complete', session_id: 'event-live', payload: { text: 'Not completed', status } });
  assert.equal(scans.mock.callCount(), 0);
  hc.emit('event', { type: 'message.complete', session_id: 'event-live', payload: { text: 'Please approve the board.', status: 'complete' } });
  assert.equal(scans.mock.callCount(), 1); assert.equal(scans.mock.calls[0].arguments[0], thread);
});

test('empty and invalid responses never mark a thread scanned', async t => {
  const thread = make();
  for (const text of ['', '   ', '{}', '{"add":[null],"done":[]}', '{"add":[""],"done":[]}']) {
    const mock = t.mock.method(hc, 'call', async () => ({ text }));
    await assert.rejects(orch.scanTodos(thread));
    assert.equal(thread.todoScan, undefined);
    assert.deepEqual(allHumanTasks(thread), []);
    mock.mock.restore();
  }
  t.mock.method(hc, 'call', async () => ({ text: '{"add":[],"done":[]}' }));
  assert.deepEqual(await orch.scanTodos(thread), { scanned: 1, added: 0 });
});

test('a completed turn during extraction discards the old result and scans the newest reply', async t => {
  const thread = make();
  let finish!: (value: { text: string }) => void;
  const calls = t.mock.method(hc, 'call', async (_method: string, params: Record<string, unknown>) => {
    const input = JSON.parse(String(params.input));
    if (input.reply === 'Old reply') return await new Promise<{ text: string }>(resolve => { finish = resolve; });
    assert.equal(input.reply, 'Newest reply');
    return { text: '{"add":["Review newest board"],"done":[]}' };
  });
  const pending = orch.scanTodos(thread, 'Old reply');
  thread.lastText = 'Intermediate reply';
  await orch.scanTodos(thread, 'Intermediate reply');
  thread.lastText = 'Newest reply';
  await orch.scanTodos(thread, 'Newest reply');
  finish({ text: '{"add":["Stale task"],"done":[]}' });
  await pending;
  assert.equal(calls.mock.callCount(), 2);
  assert.deepEqual(humanTasks(thread).map(task => task.text), ['Review newest board']);
  assert.ok(thread.todoScan);
  assert.deepEqual(await orch.scanTodos(thread, 'Newest reply'), { scanned: 0, added: 0 });
});

test('user and agent deletion removes persisted records and Undo restores exact fields and position', () => {
  for (const by of ['user', 'agent'] as const) {
    const thread = make();
    const tasks = addHumanTasks(thread, ['First', 'Remove me', 'Last'], by, 123);
    tasks[1].doneAt = 456;
    const before = structuredClone(allHumanTasks(thread));
    removeHumanTask(thread, tasks[1].id);
    assert.deepEqual(allHumanTasks(thread).map(task => task.text), ['First', 'Last']);
    assert.ok(!JSON.stringify(thread).includes(tasks[1].id));
    assert.throws(() => restoreHumanTask(make(), tasks[1].id, true), /Task not found/);
    restoreHumanTask(thread, tasks[1].id, false);
    assert.deepEqual(allHumanTasks(thread), before);
    restoreHumanTask(thread, tasks[1].id, false);
    assert.deepEqual(allHumanTasks(thread), before);
  }
});
