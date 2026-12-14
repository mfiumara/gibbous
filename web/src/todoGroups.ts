import type { Thread, Project } from '../../server/store.ts';
import { humanTasks, type HumanTask } from '../../server/humanTasks.ts';
import { threadInSpace } from '../../server/spaces.ts';

export type TodoThread = { thread: Thread; tasks: HumanTask[]; latest: number };
export type TodoGroup = { project?: Project; threads: TodoThread[]; count: number; latest: number };
export function scopedTodoThreads(threads: Thread[], projects: Project[], space: string): Thread[] {
  return threads.filter(t => t.status !== 'archived' && threadInSpace(t, projects, space));
}
export const importantTodo = (task: HumanTask) => task.by !== 'auto' || task.level === 'blocker' || (task.mentions ?? 1) >= 2;
export const orderTodos = (tasks: HumanTask[]) => [...tasks].sort((a, b) => Number(b.level === 'blocker') - Number(a.level === 'blocker'));
export function groupTodos(threads: Thread[], projects: Project[], space: string, doneSince?: number, importance?: 'important' | 'maybe'): TodoGroup[] {
  const groups = new Map<string, TodoGroup>();
  for (const thread of scopedTodoThreads(threads, projects, space)) {
    const tasks = orderTodos(humanTasks(thread).filter(t => (doneSince === undefined ? t.doneAt == null : t.doneAt != null && t.doneAt >= doneSince) && (!importance || importantTodo(t) === (importance === 'important'))));
    if (!tasks.length) continue;
    const project = projects.find(p => p.id === thread.projectId), key = project?.id ?? '';
    const group = groups.get(key) ?? { project, threads: [], count: 0, latest: 0 };
    const latest = Math.max(...tasks.map(t => t.at));
    group.threads.push({ thread, tasks, latest }); group.count += tasks.length; group.latest = Math.max(group.latest, latest); groups.set(key, group);
  }
  for (const group of groups.values()) group.threads.sort((a, b) => b.latest - a.latest || a.thread.title.localeCompare(b.thread.title, undefined, { sensitivity: 'base', numeric: true }));
  return [...groups.values()].sort((a, b) => Number(!a.project) - Number(!b.project) || b.latest - a.latest || (a.project?.name ?? '').localeCompare(b.project?.name ?? '', undefined, { sensitivity: 'base', numeric: true }));
}
export function sevenDaysAgo(now = new Date()): number {
  return now.getTime() - 7 * 24 * 60 * 60 * 1000;
}
