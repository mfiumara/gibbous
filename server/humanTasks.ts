import type { Thread } from './store.ts';
export type TaskLevel = 'blocker' | 'normal' | 'minor';
export type HumanTask = { id: string; text: string; at: number; by: 'user' | 'agent' | 'auto'; doneAt?: number; dismissedAt?: number; level?: TaskLevel; mentions?: number; missed?: number; closedBy?: 'reply' | 'stale' };

// Return new records; callers decide when to persist and notify subscribers.
export function retireStale(tasks: HumanTask[], now: number, threadUpdatedAt: number): HumanTask[] {
  return tasks.map(task => {
    if (task.by !== 'auto' || task.doneAt != null || task.dismissedAt != null || task.level === 'blocker') return task;
    const minor = task.level === 'minor';
    const missed = (task.missed ?? 0) >= (minor ? 2 : 4);
    const old = now - Math.max(threadUpdatedAt, task.at) >= (minor ? 7 : 21) * 86_400_000;
    return missed || old ? { ...task, doneAt: now, closedBy: 'stale' as const } : task;
  });
}
type Tasks = Pick<Thread, 'humanTask' | 'humanTasks'>;
// Deterministic legacy ids survive reads, reloads and backup migrations.
export function allHumanTasks(t: Tasks): HumanTask[] {
  return t.humanTasks ?? (t.humanTask ? [{ ...t.humanTask, id: `legacy-${t.humanTask.at}` }] : []);
}
export function humanTasks(t: Tasks): HumanTask[] { return allHumanTasks(t).filter(task => task.dismissedAt == null); }
export function openHumanTask(t: Tasks): boolean { return humanTasks(t).some(t => t.doneAt == null); }
// The app badge: threads with activity you haven't looked at yet, on any device (archived and still-running ones don't count).
export function unreadCount(threads: { status: string; updatedAt: number; createdAt: number; seenAt?: number; readOnly?: boolean }[]): number {
  return threads.filter(t => t.status !== 'archived' && t.status !== 'running' && t.updatedAt > (t.seenAt ?? t.createdAt)).length;
}
export function taskText(text: unknown): string {
  if (typeof text !== 'string' || !text.trim() || text.trim().length > 1000) throw new Error('Task text must be 1–1000 characters');
  return text.trim();
}
function writable(t: Thread) { const tasks = allHumanTasks(t); t.humanTasks = tasks; delete t.humanTask; return tasks; }
export function addHumanTasks(t: Thread, texts: unknown, by: HumanTask['by'], at = Date.now()): HumanTask[] {
  if (!Array.isArray(texts) || !texts.length || texts.length > 10) throw new Error('tasks must contain 1–10 items');
  const valid = texts.map(taskText); // Validate the entire batch before mutating.
  const created = valid.map(text => ({ id: crypto.randomUUID(), text, by, at }));
  writable(t).push(...created); if (by !== 'auto') t.updatedAt = at; return created;
}
export function patchHumanTask(t: Thread, id: string, patch: { text?: unknown; done?: unknown }, at = Date.now()) {
  if (!humanTasks(t).some(task => task.id === id)) throw new Error('Task not found');
  const text = patch.text === undefined ? undefined : taskText(patch.text);
  if (patch.done !== undefined && typeof patch.done !== 'boolean') throw new Error('done must be boolean');
  const task = writable(t).find(task => task.id === id)!;
  if (text !== undefined) task.text = text;
  if (patch.done === true) task.doneAt ??= at;
  if (patch.done === false) { delete task.doneAt; delete task.closedBy; task.missed = 0; }
  t.updatedAt = at; return task;
}
const removedTasks = new WeakMap<Thread, Map<string, { task: HumanTask; index: number }>>();
export function removeHumanTask(t: Thread, id: string) {
  if (!humanTasks(t).some(task => task.id === id)) throw new Error('Task not found');
  const tasks = writable(t), task = tasks.find(task => task.id === id)!;
  if (task.by === 'auto') task.dismissedAt = Date.now();
  else {
    const removed = removedTasks.get(t) ?? new Map();
    removedTasks.set(t, removed);
    const index = tasks.indexOf(task);
    const snapshot = { task: { ...task }, index };
    removed.set(id, snapshot);
    tasks.splice(index, 1);
    setTimeout(() => { if (removed.get(id) === snapshot) removed.delete(id); }, 5 * 60 * 1000).unref?.();
  }
  t.updatedAt = Date.now(); return t;
}
export function restoreHumanTask(t: Thread, id: string, autoTodos: boolean) {
  const removed = removedTasks.get(t)?.get(id);
  const task = allHumanTasks(t).find(task => task.id === id) ?? removed?.task;
  if (!task) throw new Error('Task not found');
  if (task.by === 'auto' && !autoTodos) throw new Error('Enable automatic to-dos before restoring this task');
  if (removed && !allHumanTasks(t).some(existing => existing.id === id)) {
    writable(t).splice(removed.index, 0, task);
    removedTasks.get(t)?.delete(id);
  }
  delete task.dismissedAt; t.updatedAt = Date.now(); return task;
}
export function completeHumanTask(t: Thread, selector?: { task_id?: unknown; text?: unknown }) {
  const tasks = humanTasks(t).filter(task => task.doneAt == null);
  let matches = selector?.task_id !== undefined ? tasks.filter(task => task.id === selector.task_id)
    : selector?.text !== undefined ? tasks.filter(task => task.text === selector.text) : tasks;
  if (matches.length !== 1) throw new Error('Identify exactly one open task with task_id or exact text; use gibbous_list_human_tasks first');
  return patchHumanTask(t, matches[0].id, { done: true });
}
// Per-thread trailing debounce combines consecutive tool calls. Completed/removed tasks never notify.
export function taskNotifier(send: (t: Thread, tasks: HumanTask[]) => void, delay = 3000) {
  const pending = new Map<string, { timer: ReturnType<typeof setTimeout>; ids: Set<string> }>();
  return (t: Thread, created: HumanTask[]) => {
    const old = pending.get(t.id); if (old) clearTimeout(old.timer);
    const ids = old?.ids ?? new Set<string>(); created.forEach(task => ids.add(task.id));
    const timer = setTimeout(() => { pending.delete(t.id); const tasks = humanTasks(t).filter(task => ids.has(task.id) && task.doneAt == null); if (tasks.length) send(t, tasks); }, delay);
    timer.unref?.(); pending.set(t.id, { timer, ids });
  };
}
// Follow only recorded ancestry, never guess from cwd/activity (parallel agents share both).
export function threadForSession(threads: Thread[], session: string, parent: (id: string) => string | undefined): Thread | undefined {
  const seen = new Set<string>();
  while (session && !seen.has(session)) {
    seen.add(session);
    const t = threads.find(t => !t.host && t.sessionId === session);
    if (t) return t;
    session = parent(session) ?? '';
  }
}
