// App state: a mirror of the server's Gibbous state, kept fresh by gibbous.event frames.
import { create } from 'zustand';
import { api, ApiError, type PrBadge, type Project, type Thread, type Settings, type OpenRequest, type Host } from './api';
import { rpc } from './rpc';
import type { LinearIssue } from '../../server/linear';
import { showsTarget } from './notify';
import { inIosApp, iosNotify, iosNativeBanners } from './iosBridge';
import type { Service } from './paths';
import { appendLog, type HermesSetup } from './onboarding';
import { desktopNotify, inDesktopApp } from './desktopBridge';
import { desktopNotification } from './desktopshell';

interface Toast { id: number; title: string; body?: string; url?: string; tone?: 'error' | 'info'; action?: { label: string; run(): void } }

interface S {
  loaded: boolean; authed: boolean | null;
  connected: boolean;   // Hermes' gateway answered on /ws (RPC usable)
  serverUp: boolean;    // the socket to the Gibbous server is open, Hermes or not (first-run setup has no Hermes yet)
  projects: Project[]; threads: Thread[]; requests: OpenRequest[];
  settings?: Settings; hermesReady: boolean; hermes?: HermesSetup; gatewayReplies?: boolean; agy?: { installed: boolean; models: string[] };
  setupLog: string[]; setupResult?: { ok: boolean; error?: string; at: number }; // the Hermes installer's live output (Setup.tsx)
  hosts: (Host & { connected: boolean; error?: { message: string; link?: string } })[]; tailnetUrl: string | null; tailnetLogin: string | null; vapidPublicKey: string;
  build?: string | null; // web build the server serves now (see LOADED_BUILD)
  prs: Record<string, PrBadge>; // compatibility: most relevant PR
  threadPrs: Record<string, PrBadge[]>;
  threadLinear: Record<string, LinearIssue[]>;
  busyThreads: string[];   // idle threads whose subagents are still working
  platform?: string; service?: Service; // the server's OS: per-OS copy ("this PC") and its restart command
  toasts: Toast[];
  seen: Record<string, number>;   // thread id → when you last looked (per device)
  markSeen(id: string): void;
  sidebar: boolean; // mobile drawer
  palette: boolean | 'projects'; // 'projects' opens it straight in the project filter
  activeSpace: string;
  setActiveSpace(id: string): void;
  hiddenProjects: string[];       // projects hidden from the sidebar, per device
  setHiddenProjects(ids: string[]): void;
  welcomeDone: boolean;           // the first-run import picker was used or skipped (per device)
  setWelcomeDone(): void;
  load(): Promise<void>;
  toast(t: Omit<Toast, 'id'>): void;
  dismiss(id: number): void;
}

const upsert = <T extends { id: string }>(list: T[], item: T, front = false) => {
  const i = list.findIndex(x => x.id === item.id);
  if (i < 0) return front ? [item, ...list] : [...list, item];
  const next = list.slice(); next[i] = item; return next;
};

let toastId = 0;
export const useStore = create<S>((set, get) => ({
  loaded: false, authed: null, connected: false, serverUp: false, setupLog: [],
  projects: [], threads: [], requests: [], hosts: [], hermesReady: false, tailnetUrl: null, tailnetLogin: null, vapidPublicKey: '', prs: {}, threadPrs: {}, threadLinear: {}, busyThreads: [],
  toasts: [], sidebar: false, palette: false,
  activeSpace: localStorage.getItem('gibbous.activeSpace') ?? '',
  setActiveSpace(id) { localStorage.setItem('gibbous.activeSpace', id); set({ activeSpace: id }); },
  hiddenProjects: JSON.parse(localStorage.getItem('gibbous.hiddenProjects') ?? '[]'),
  setHiddenProjects(ids) { localStorage.setItem('gibbous.hiddenProjects', JSON.stringify(ids)); set({ hiddenProjects: ids }); },
  welcomeDone: localStorage.getItem('gibbous.welcomeDone') === '1',
  setWelcomeDone() { localStorage.setItem('gibbous.welcomeDone', '1'); set({ welcomeDone: true }); },
  // First run: everything counts as seen, so the sidebar doesn't light up all at once.
  seen: JSON.parse(localStorage.getItem('gibbous.seen') ?? 'null') ?? { '*': Date.now() },
  markSeen(id) {
    const seen = { ...get().seen, [id]: Date.now() };
    localStorage.setItem('gibbous.seen', JSON.stringify(seen));
    set({ seen });
    // Read state is shared: tell the server so the phone, the Mac app and the icon badge agree. A busy thread updates
    // often while you watch it, so at most one call per thread per few seconds.
    const t = get().threads.find(x => x.id === id);
    if (t && t.updatedAt > (t.seenAt ?? 0) && !seenPosts.has(id)) {
      seenPosts.add(id);
      setTimeout(() => { seenPosts.delete(id); api.post(`/api/threads/${id}/seen`).catch(() => {}); }, 1500);
    }
  },
  async load() {
    try {
      const s = await api.get<any>('/api/state');
      set({ ...s, hermesReady: s.hermes.ready, loaded: true, authed: true });
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) set({ authed: false, loaded: true });
      else throw e;
    }
  },
  toast(t) {
    const id = ++toastId;
    set({ toasts: [...get().toasts, { ...t, id }].slice(-4) });
    setTimeout(() => get().dismiss(id), t.tone === 'error' ? 9000 : t.action ? 6500 : 5000);
  },
  dismiss(id) { set({ toasts: get().toasts.filter(t => t.id !== id) }); },
}));

// The hashed entry script this tab is running; null under the vite dev server, which hot-reloads on its own.
export const LOADED_BUILD = document.querySelector<HTMLScriptElement>('script[type=module][src*="/assets/"]')?.getAttribute('src') ?? null;
export const useStaleBuild = () => useStore(s => !!LOADED_BUILD && !!s.build && s.build !== LOADED_BUILD);

export const toastError = (e: unknown) => useStore.getState().toast({ title: (e as Error)?.message ?? String(e), tone: 'error' });

// Reversible actions get an Undo toast instead of a confirm dialog. One toast per action, however many threads.
const named = (ts: Thread[]) => ts.length === 1 ? `“${ts[0].title.slice(0, 60)}”` : `${ts.length} threads`;
export function archiveWithUndo(t: Thread | Thread[]) {
  const ts = Array.isArray(t) ? t : [t];
  // Archiving the thread you're in closes it; Undo takes you back.
  const open = ts.find(x => location.hash === `#/t/${x.id}`);
  if (open) location.hash = '/';
  Promise.all(ts.map(x => api.post(`/api/threads/${x.id}/archive`, { removeWorktree: false }))).then(() => useStore.getState().toast({
    title: `Archived ${named(ts)}`, action: { label: 'Undo', run: () => {
      for (const x of ts) api.patch(`/api/threads/${x.id}`, { status: 'idle' }).catch(toastError);
      if (open) location.hash = `/t/${open.id}`;
    } },
  }), e => { toastError(e); if (open) location.hash = `/t/${open.id}`; });
}
// Deleting waits out the Undo window before it reaches the server; until then the threads are only hidden here.
export function deleteWithUndo(t: Thread | Thread[], removeWorktree = false) {
  const ts = Array.isArray(t) ? t : [t], ids = new Set(ts.map(x => x.id));
  const s = useStore.getState();
  useStore.setState({ threads: s.threads.filter(x => !ids.has(x.id)) });
  if (ts.some(x => location.hash === `#/t/${x.id}`)) location.hash = '/';
  let undone = false;
  const timer = setTimeout(() => {
    if (undone) return;
    for (const x of ts) api.del(`/api/threads/${x.id}${removeWorktree ? '?removeWorktree=1' : ''}`).catch(e => { toastError(e); useStore.getState().load(); });
  }, 6500);
  s.toast({ title: `Deleted ${named(ts)}`, body: removeWorktree ? 'Its worktree goes too.' : 'Its sessions stay under Sessions.', action: { label: 'Undo', run: () => {
    undone = true; clearTimeout(timer);
    useStore.setState({ threads: [...ts, ...useStore.getState().threads.filter(x => !ids.has(x.id))] });
  } } });
}

rpc.onGibbous = (kind, data) => {
  const s = useStore.getState();
  switch (kind) {
    case 'thread': useStore.setState({ threads: upsert(s.threads, data, true) }); break;
    case 'thread-deleted': useStore.setState({ threads: s.threads.filter(t => t.id !== data.id) }); break;
    case 'project': useStore.setState({ projects: upsert(s.projects, data) }); break;
    case 'requests': useStore.setState({ requests: data }); break;
    case 'hosts': useStore.setState({ hosts: data }); break;
    case 'prs': useStore.setState({ prs: data }); break;
    case 'threadPrs': useStore.setState({ threadPrs: data }); break;
    case 'threadLinear': useStore.setState({ threadLinear: data }); break;
    case 'busyThreads': useStore.setState({ busyThreads: data }); break;
    case 'settings': useStore.setState({ settings: data }); break;
    case 'hermes': useStore.setState({ hermesReady: data.ready }); break;
    case 'health': useStore.setState({ hermes: { ...s.hermes, ready: s.hermesReady, ...data } }); break;
    case 'setup': useStore.setState({ hermes: { ...s.hermes, ready: s.hermesReady, ...data } }); break;
    case 'setupLog': useStore.setState({ setupLog: appendLog(s.setupLog, String(data.line), !!data.replace) }); break;
    case 'setupDone': useStore.setState({ setupResult: data }); break;
    case 'notify': {
      // Inside the apps every notification is a native banner, foreground too, except for the thread you're looking at
      // (the test always shows). Plain browsers keep the in-app toast.
      const here = !document.hidden && document.hasFocus() && showsTarget(data.url, location.hash) && !data.test;
      if (inIosApp() && iosNativeBanners()) { if (!here) iosNotify({ title: data.title, body: data.body, url: data.url, tag: data.tag }); break; }
      if (inIosApp()) { // builds before 2 only show banners in the background
        if (document.hidden) iosNotify({ title: data.title, body: data.body, url: data.url, tag: data.tag });
        else if (!here) s.toast({ title: data.title, body: data.body, url: data.url });
        break;
      }
      if (inDesktopApp()) { const n = desktopNotification(data, here); if (n) desktopNotify(n); break; } // Windows/Linux app: same rule
      const bridge = (window as any).webkit?.messageHandlers?.gibbousNotify; // macOS app: banners show while focused too
      if (bridge) { if (!here) bridge.postMessage(data); break; }
      if (document.visibilityState === 'visible' && !here) s.toast({ title: data.title, body: data.body, url: data.url });
      break;
    }
    // The server sent a queued prompt to Hermes: the open thread shows it as sent (ThreadView listens).
    case 'queueSent': dispatchEvent(new CustomEvent('gibbous:queueSent', { detail: data })); break;
    case 'reload': s.load(); break;
    case 'build': useStore.setState({ build: data }); break;
  }
};
rpc.onSocket = open => {
  useStore.setState({ serverUp: open });
  if (open && !rpc.ready && useStore.getState().authed) useStore.getState().load(); // no Hermes yet: still resync Gibbous' own state
};
rpc.onStatus = connected => {
  useStore.setState({ connected });
  if (connected) useStore.getState().load(); // resync anything missed while offline
};

// A thread changed (finished, replied, asked) since you last looked at it.
// Read on any device (server `seenAt`) or just now on this one (local, until the server catches up).
export const isUnread = (t: Thread, seen: Record<string, number>) =>
  t.status !== 'archived' && t.status !== 'running' && t.updatedAt > Math.max(t.seenAt ?? t.createdAt, seen[t.id] ?? 0);
const seenPosts = new Set<string>();

// Stable empty list for selectors: `?? []` inside a selector is a new array every render (React #185 in zustand v5).
export const NONE: never[] = [];
