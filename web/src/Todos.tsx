import { useState } from 'react';
import { ChevronDown, X } from 'lucide-react';
import { api, type Thread } from './api';
import { useStore, toastError } from './store';
import { activeSpace } from '../../server/spaces';
import type { HumanTask } from '../../server/humanTasks';
import { PageHeader } from './Inbox';
import { Moon, Empty, Fold, ago } from './ui';
import { TaskCheck, TaskText, TaskSource, TaskWeight, splitTask, removeTaskWithUndo } from './HumanTask';
import { RequestCard } from './thread/RequestCard';
import { groupTodos, scopedTodoThreads, sevenDaysAgo, type TodoGroup } from './todoGroups';

function TodoRow({ thread, task, n }: { thread: Thread; task: HumanTask; n: number }) {
  const { tag, body } = splitTask(task.text);
  return <li data-vim-item tabIndex={0} onKeyDown={e => {
    if (e.target !== e.currentTarget || (e.key !== ' ' && e.key !== 'x')) return;
    e.preventDefault(); e.stopPropagation(); e.currentTarget.querySelector<HTMLButtonElement>('[role="checkbox"]')?.click();
  }} className="group flex items-center gap-2 px-3 py-1.5 rounded-lg hover:bg-ridge/30 focus-visible:outline-2 focus-visible:outline-tide">
    <TaskCheck thread={thread} task={task} />
    <span className="w-5 flex-none text-right text-xs text-ash tabular-nums">{n}.</span>
    <span data-tip={task.text} className={`min-w-0 flex-1 truncate text-sm ${task.doneAt != null ? 'text-ash line-through' : 'text-moon/90'}`}>
      {tag && <span className="mr-2 font-mono text-[11px] text-ash">{tag}</span>}<TaskText text={body} />
    </span>
    <TaskWeight task={task} /><TaskSource task={task} />
    <button aria-label={`Remove task: ${task.text}`} data-tip="Remove task" onClick={() => removeTaskWithUndo(thread, task)} className="press grid place-items-center size-7 flex-none rounded-md text-ash hover:text-oxide opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100"><X size={13} /></button>
  </li>;
}
function TodoGroups({ groups }: { groups: TodoGroup[] }) {
  return <>{groups.map(group => <section key={group.project?.id ?? ''} className="space-y-3">
    <h2 className="label flex items-center gap-2"><span className="truncate">{group.project?.name ?? 'No project'}</span><span className="ml-auto tabular-nums text-ash">{group.count}</span></h2>
    {group.threads.map(({ thread, tasks, latest }) => <div key={thread.id} className="rounded-xl border border-line/70 bg-crater/40 overflow-hidden">
      <a href={`#/t/${thread.id}`} className="flex items-center gap-2.5 px-3 py-2.5 hover:bg-ridge/30">
        <Moon thread={thread.status} size={10} /><span className="min-w-0 flex-1 truncate text-sm font-bold">{thread.title}</span><span className="text-xs text-ash" data-tip={new Date(latest).toLocaleString()}>{ago(latest)}</span>
      </a>
      <ol className="pb-1">{tasks.map((task, i) => <TodoRow key={task.id} thread={thread} task={task} n={i + 1} />)}</ol>
    </div>)}
  </section>)}</>;
}
export function TodosView() {
  const threads = useStore(s => s.threads), projects = useStore(s => s.projects), settings = useStore(s => s.settings);
  const storedSpace = useStore(s => s.activeSpace), requests = useStore(s => s.requests);
  const space = activeSpace(storedSpace, settings?.spaces ?? []);
  const scoped = scopedTodoThreads(threads, projects, space), ids = new Set(scoped.map(t => t.id));
  const waiting = requests.filter(r => r.threadId ? ids.has(r.threadId) : !space);
  const errors = scoped.filter(t => t.status === 'error');
  const open = groupTodos(threads, projects, space, undefined, 'important'), maybe = groupTodos(threads, projects, space, undefined, 'maybe'), done = groupTodos(threads, projects, space, sevenDaysAgo());
  const [showMaybe, setShowMaybe] = useState(false), [showDone, setShowDone] = useState(false), [busy, setBusy] = useState(false), [result, setResult] = useState<{ space: string; text: string }>();
  const backfill = async () => {
    setBusy(true); setResult(undefined);
    try { const r = await api.post<{ scanned: number; added: number }>('/api/todos/scan', { ids: scoped.filter(t => !t.host).map(t => t.id) }); setResult({ space, text: `Scanned ${r.scanned} threads · ${r.added} to-dos added` }); }
    catch (e) { toastError(e); } finally { setBusy(false); }
  };
  return <div className="h-full flex flex-col">
    <PageHeader title="To-dos" />
    <div className="flex-1 overflow-y-auto" data-vim-list><div className="mx-auto max-w-2xl p-4 space-y-8">
      {waiting.length > 0 && <section className="space-y-3"><h2 className="label">Waiting for an answer</h2>{waiting.map(r => <RequestCard key={r.id} r={r} showThread />)}</section>}
      {open.length > 0 && <section className="space-y-4"><h2 className="label">Needs you</h2><TodoGroups groups={open} /></section>}
      {maybe.length > 0 && <section><button onClick={() => setShowMaybe(!showMaybe)} aria-expanded={showMaybe} className="label press flex items-center gap-2 py-2"><ChevronDown size={13} className={`transition-transform ${showMaybe ? '' : '-rotate-90'}`} />Maybe <span className="tabular-nums text-ash">{maybe.reduce((n, group) => n + group.count, 0)}</span></button><Fold open={showMaybe}><div className="space-y-6 pt-3"><TodoGroups groups={maybe} /></div></Fold></section>}
      {errors.length > 0 && <section className="space-y-2"><h2 className="label">Threads with errors</h2>{errors.map(t => <a key={t.id} href={`#/t/${t.id}`} className="tile flex items-center gap-3 rounded-xl px-3 py-2.5"><Moon thread={t.status} size={10} /><span className="min-w-0 flex-1"><span className="block truncate text-sm font-bold">{t.title}</span><span className="block truncate text-xs text-oxide">{t.error}</span></span></a>)}</section>}
      {!waiting.length && !open.length && !errors.length && <Empty title="Nothing needs you" />}
      {done.length > 0 && <section><button onClick={() => setShowDone(!showDone)} aria-expanded={showDone} className="label press flex items-center gap-2 py-2"><ChevronDown size={13} className={`transition-transform ${showDone ? '' : '-rotate-90'}`} />Done this week</button><Fold open={showDone}><div className="space-y-6 pt-3"><TodoGroups groups={done} /></div></Fold></section>}
      <div className="text-xs text-ash" aria-live="polite">{busy ? 'Looking through replies…' : (result?.space === space ? result.text : '') || (settings?.autoTodos !== false && scoped.some(t => !t.host && t.lastText) && !scoped.some(t => t.todoScan) && <button className="press hover:text-moon" onClick={backfill}>Scan open threads for to-dos</button>)}</div>
    </div></div>
  </div>;
}
