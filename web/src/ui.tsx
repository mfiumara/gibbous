import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { screenChange } from './screenTransition';
import { Download, X, Check as CheckIcon, Minus } from 'lucide-react';
import { api, type ThreadStatus, type KanbanStatus } from './api';
import { useStore, toastError } from './store';
import { haptic, inIosApp, shareNative } from './iosBridge';
import { desktopDownload, desktopReveal, inDesktopApp } from './desktopBridge';
import { SHEET_QUERY, decide, offset, dismiss } from './sheet';
import { moonPhase, nextFullMoon, eclipseShade, upcomingEclipses, eclipseLabel } from './moon';
import { baseName } from './paths';

// ── routing (hash-based so the PWA works from any path) ────────────────
export type Route =
  | { name: 'home'; projectId?: string; host?: string } | { name: 'thread'; id: string } | { name: 'board'; projectId: string } | { name: 'kanban'; slug?: string }
  | { name: 'todos' } | { name: 'inbox' } | { name: 'sessions'; tool?: string } | { name: 'import' } | { name: 'search'; q: string } | { name: 'settings'; tab: string } | { name: 'rooms'; id?: string } | { name: 'automations' } | { name: 'setup' };

export function parse(h: string): Route {
  const [path, query = ''] = h.replace(/^#/, '').split('?');
  const [, a, b] = path.split('/');
  if (a === 't' && b) return { name: 'thread', id: b };
  if (a === 'board' && b) return { name: 'board', projectId: b };
  if (a === 'kanban') return { name: 'kanban', slug: b || undefined };
  // #/new/chat: a new thread outside any project (projectId '' = no project).
  if (a === 'new') return { name: 'home', projectId: b === 'chat' ? '' : b, host: new URLSearchParams(query).get('host') ?? undefined };
  if (a === 'search') return { name: 'search', q: new URLSearchParams(query).get('q') ?? '' };
  if (a === 'settings') return { name: 'settings', tab: b ?? '' }; // '' = the section list (phones); desktop shows General
  if (a === 'rooms') return { name: 'rooms', id: b };
  if (a === 'sessions') return { name: 'sessions', tool: b || undefined };
  if (a === 'todos' || a === 'inbox' || a === 'automations' || a === 'import' || a === 'setup') return { name: a };
  return { name: 'home' };
}


// Tonight's moonlight as CSS variables, so surfaces are lit like the moon in the background: --ml strength
// (0 = new … 1 = full, dimmed by Earth's shadow) and --blood, how copper-red an eclipse has turned it (0..1).
// Both follow the real eclipse contacts, so the UI warms over the hour before totality and cools after it.
const setMoonlight = () => {
  const { lit } = moonPhase(), { shadow, blood } = eclipseShade(), root = document.documentElement.style;
  root.setProperty('--ml', (lit ** .8 * (1 - shadow * .7)).toFixed(3));
  root.setProperty('--blood', blood.toFixed(3));
};
setMoonlight();
setInterval(setMoonlight, 60_000);

// One route for the whole app, so a change is one screen transition (screenTransition.ts), not one per useRoute().
let route = parse(location.hash), routeHash = location.hash;
const routeSubs = new Set<() => void>();
const syncRoute = () => {
  if (location.hash === routeHash) return;
  const from = route; routeHash = location.hash;
  // Reads the latest hash: a skipped transition may run its update after a newer navigation already committed.
  screenChange(from, parse(routeHash), sync => {
    route = parse(routeHash);
    const notify = () => routeSubs.forEach(f => f());
    sync ? flushSync(notify) : notify();
  });
};
addEventListener('hashchange', syncRoute);
export const routeNow = () => route;
const subRoute = (f: () => void) => { routeSubs.add(f); return () => { routeSubs.delete(f); }; };
export function useRoute() { return useSyncExternalStore(subRoute, routeNow); }
export const go = (path: string) => { location.hash = path; syncRoute(); };

// Unsent text survives reloads, navigation and restarts; an empty draft leaves nothing behind.
export function useDraft(key: string): [string, (v: string | ((t: string) => string)) => void] {
  const k = `gibbous.draft.${key}`;
  const [v, setV] = useState(() => localStorage.getItem(k) ?? '');
  const cur = useRef({ k, v });
  cur.current.k = k;
  useEffect(() => { const n = localStorage.getItem(k) ?? ''; cur.current.v = n; setV(n); }, [k]);
  // Storage is written here, not in a setState updater: after a send navigates away the component is
  // unmounted, React drops queued updaters, and the sent text would linger as a stale draft.
  const set = (x: string | ((t: string) => string)) => {
    const n = typeof x === 'function' ? x(cur.current.v) : x;
    cur.current.v = n;
    n ? localStorage.setItem(cur.current.k, n) : localStorage.removeItem(cur.current.k);
    setV(n);
  };
  return [v, set];
}

// ── preferences: theme + density live on <html> ─────────────────────────
export type Theme = 'night' | 'light' | 'system';
export type Density = 'compact' | 'cozy' | 'roomy';
export function applyPrefs() {
  const theme = (localStorage.getItem('gibbous.theme') as Theme) || 'night';
  const light = theme === 'light' || (theme === 'system' && matchMedia('(prefers-color-scheme: light)').matches);
  document.documentElement.dataset.theme = light ? 'light' : 'night';
  document.documentElement.dataset.density = localStorage.getItem('gibbous.density') || 'cozy';
  document.documentElement.dataset.skymoon = localStorage.getItem('gibbous.skymoon') || 'on';
  dispatchEvent(new Event('gibbous:prefs'));
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', light ? '#f3f4f7' : '#15171c');
}
export function usePref<T extends string>(key: 'theme' | 'density' | 'skymoon', fallback: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => (localStorage.getItem(`gibbous.${key}`) as T) || fallback);
  return [v, (nv: T) => { localStorage.setItem(`gibbous.${key}`, nv); setV(nv); applyPrefs(); }];
}
matchMedia('(prefers-color-scheme: light)').addEventListener('change', applyPrefs);

// ── brand ───────────────────────────────────────────────────────────────
// The real Moon as it is tonight, as a still frame of the loader sprite. Hover: phase, the next full moon and eclipse.
const day = (d: Date) => d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
export function TonightMoon({ size = 17 }: { size?: number }) {
  const { f, lit, name } = moonPhase();
  const tip = useMemo(() => {
    const full = nextFullMoon(), shade = eclipseShade(), next = upcomingEclipses(1)[0];
    return [shade.kind ? `${eclipseLabel(shade.kind)} now` : `${name}, ${Math.round(lit * 100)}% lit`,
      full && `next full moon ${day(full)}`,
      next && !shade.kind && `${next.kind === 'total' ? 'blood moon' : `${next.kind} eclipse`} ${day(next.peak)}${next.altitude == null ? '' : next.visible ? ' (visible here)' : ' (below your horizon)'}`].filter(Boolean).join(' · ');
  }, [name, lit]);
  return <span className="moon-loader moon-still" data-tip={tip} aria-label={tip} role="img" style={{ '--s': `${size}px`, '--tonight': Math.round(f * 36) % 36 } as React.CSSProperties} />;
}

// Loading: one lunation from the real Moon (36 frames, scripts/icon/loader.py). Reduced motion shows tonight's phase.
export function MoonLoader({ size = 32, label = 'Loading', className = '' }: { size?: number; label?: string; className?: string }) {
  const tonight = Math.round(moonPhase().f * 36) % 36;
  return <span role="status" aria-label={label} className={`moon-loader ${className}`} style={{ '--s': `${size}px`, '--tonight': tonight } as React.CSSProperties} />;
}

// Compaction: the full moon collapses to a point and springs back, the context being squeezed down.
export function MoonImplode({ size = 14, label = 'Compacting context', className = '' }: { size?: number; label?: string; className?: string }) {
  return <span role="status" aria-label={label} className={`moon-implode ${className}`} style={{ '--s': `${size}px` } as React.CSSProperties} />;
}

// Smooth fold/unfold like the subagent card: the grid row animates 0fr → 1fr, the content fades and slides after it.
export function Fold({ open, children, className = '' }: { open: boolean; children: ReactNode; className?: string }) {
  return <div className={`grid transition-[grid-template-rows] duration-300 ease-out ${open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`} inert={!open}>
    <div className={`min-h-0 overflow-hidden transition-[opacity,translate] duration-300 ease-out ${open ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-1'} ${className}`}>{children}</div>
  </div>;
}

export function Logo({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <defs>
        <radialGradient id="lg" cx=".38" cy=".34" r=".72"><stop offset="0" stopColor="var(--color-moon)" /><stop offset="1" stopColor="color-mix(in srgb, var(--color-moon) 55%, var(--color-ash))" /></radialGradient>
        <mask id="lm"><rect width="32" height="32" fill="#fff" /><circle cx="22.5" cy="13.5" r="10.5" fill="#000" /></mask>
      </defs>
      <circle cx="16" cy="16" r="12" fill="var(--color-ridge)" />
      <circle cx="16" cy="16" r="12" fill="url(#lg)" mask="url(#lm)" />
    </svg>
  );
}

// ── moon phase status glyph ─────────────────────────────────────────────
type Phase = 'new' | 'crescent' | 'running' | 'half' | 'full' | 'eclipse';
const threadPhase: Record<ThreadStatus, Phase> = { idle: 'full', running: 'running', needs_input: 'half', error: 'eclipse', archived: 'new' };
// Hermes kanban: waiting = new, queued for a worker = crescent, blocked/review = waiting on someone (half).
const kanbanPhase: Record<KanbanStatus, Phase> = { triage: 'new', todo: 'new', scheduled: 'crescent', ready: 'crescent', running: 'running', blocked: 'half', review: 'half', done: 'full', archived: 'new' };
const phaseLabel: Record<Phase, string> = { new: 'not started', crescent: 'queued', running: 'working', half: 'needs you', full: 'done', eclipse: 'error' };

export function Moon({ thread, kanban, size = 10 }: { thread?: ThreadStatus; kanban?: KanbanStatus; size?: number }) {
  const phase: Phase = thread ? threadPhase[thread] : kanban ? kanbanPhase[kanban] : 'new';
  const label = kanban ?? phaseLabel[phase];
  const style: Record<Phase, React.CSSProperties> = {
    new: { boxShadow: 'inset 0 0 0 1.25px var(--color-ash)' },
    crescent: { boxShadow: `inset ${-size * 0.32}px 0 0 0 var(--color-dust), inset 0 0 0 1px var(--color-ash)` },
    running: { background: 'var(--color-tide)' },
    half: { background: 'linear-gradient(90deg, var(--color-halo) 50%, color-mix(in srgb, var(--color-halo) 18%, transparent) 50%)' },
    full: { background: 'radial-gradient(circle at 35% 35%, var(--color-moon), color-mix(in srgb, var(--color-moon) 75%, var(--color-ash)))' },
    eclipse: { boxShadow: 'inset 0 0 0 2px var(--color-oxide)', background: 'color-mix(in srgb, var(--color-oxide) 15%, transparent)' },
  };
  return <span role="img" aria-label={label} data-tip={label}
    className={`moon transition-[background,box-shadow] duration-500 ${phase === 'running' ? 'moon-running' : ''} ${phase === 'half' ? 'moon-needs' : ''}`}
    style={{ width: size, height: size, ...style[phase] }} />;
}

// Fills from the left edge to the right; `fraction` 0 = new, .5 = half, 1 = full. (Path is drawn lit-right, then mirrored.)
export function PhaseMoon({ fraction, color, size = 14 }: { fraction: number; color: string; size?: number }) {
  const k = Math.min(1, Math.max(0, fraction)), r = 6, c = 7;
  const rx = r * Math.abs(1 - 2 * k);
  const lit = k <= 0.005 ? '' : k >= 0.995 ? `M${c} ${c - r}A${r} ${r} 0 1 1 ${c} ${c + r}A${r} ${r} 0 1 1 ${c} ${c - r}Z`
    : `M${c} ${c - r}A${r} ${r} 0 0 1 ${c} ${c + r}A${rx} ${r} 0 0 ${k > 0.5 ? 1 : 0} ${c} ${c - r}Z`;
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden className="flex-none">
      <circle cx={c} cy={c} r={r} fill="var(--color-ridge)" stroke="color-mix(in srgb, var(--color-ash) 55%, transparent)" strokeWidth=".75" />
      {lit && <path d={lit} fill={color} transform="matrix(-1 0 0 1 14 0)" />}
    </svg>
  );
}

// ── controls ────────────────────────────────────────────────────────────
type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { tone?: 'primary' | 'ghost' | 'danger' | 'halo'; size?: 'sm' | 'md' | 'lg' };
const tones = {
  primary: 'bg-moon text-basalt shadow-[inset_0_1px_0_rgb(255_255_255/.35),0_1px_2px_rgb(0_0_0/.25)] hover:shadow-[inset_0_1px_0_rgb(255_255_255/.35),0_6px_20px_-6px_color-mix(in_srgb,var(--color-moon)_40%,transparent)]',
  ghost: 'text-moon bg-ridge/70 shadow-[inset_0_1px_0_var(--surface-hi),0_1px_2px_rgb(0_0_0/.18)] hover:bg-ridge',
  danger: 'text-oxide bg-oxide/10 shadow-[inset_0_1px_0_var(--surface-hi)] hover:bg-oxide/16',
  halo: 'bg-halo text-[#1a1408] shadow-[inset_0_1px_0_rgb(255_255_255/.4)] hover:shadow-[inset_0_1px_0_rgb(255_255_255/.4),0_0_0_4px_color-mix(in_srgb,var(--color-halo)_22%,transparent)]',
};
const sizes = { sm: 'h-7 pointer-coarse:h-9 px-2.5 text-[13px] gap-1.5 rounded-md', md: 'h-8.5 pointer-coarse:h-10 px-3.5 text-sm gap-2 rounded-lg', lg: 'h-10 pointer-coarse:h-11 px-4.5 text-[15px] gap-2 rounded-lg' };
export function Button({ tone = 'ghost', size = 'md', className = '', ...p }: BtnProps) {
  return <button {...p} className={`press inline-flex items-center justify-center font-medium select-none whitespace-nowrap disabled:opacity-40 disabled:pointer-events-none ${tones[tone]} ${sizes[size]} ${className}`} />;
}

export function IconButton({ label, kbd, className = '', ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; kbd?: string }) {
  return <button aria-label={label} data-tip={label} data-kbd={kbd} {...p}
    className={`press inline-grid flex-none place-items-center size-8 pointer-coarse:size-10 rounded-lg text-dust hover:text-moon hover:bg-ridge disabled:opacity-40 aria-pressed:text-moon aria-pressed:bg-ridge ${className}`} />;
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="inline-grid pointer-coarse:hidden place-items-center min-w-5 h-5 px-1 rounded border border-line bg-crater font-mono text-[10.5px] text-dust shadow-[inset_0_-1px_0_var(--color-line)]">{children}</kbd>;
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange(v: boolean): void; label: string }) {
  return (
    <button role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)}
      className={`press relative inline-flex h-5 w-9 flex-none items-center rounded-full border pointer-coarse:before:absolute pointer-coarse:before:-inset-x-2 pointer-coarse:before:-inset-y-3 pointer-coarse:before:content-[''] ${checked ? 'bg-tide border-tide' : 'bg-ridge border-line'}`}>
      <span className={`absolute size-3.5 rounded-full bg-basalt shadow transition-transform duration-200 [transition-timing-function:var(--ease-out)] ${checked ? 'translate-x-[18px] bg-white' : 'translate-x-[2px] bg-dust'}`} />
    </button>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: NoInfer<T>; label: ReactNode; disabled?: boolean; tip?: string }[]; onChange(v: NoInfer<T>): void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="well inline-flex max-w-full h-8 pointer-coarse:h-10 rounded-lg p-0.5">
      {options.map(o => (
        <button key={o.value} role="radio" aria-checked={value === o.value} disabled={o.disabled} data-tip={o.tip} onClick={() => onChange(o.value)}
          className={`press min-w-0 px-2.5 rounded-md text-[12.5px] whitespace-nowrap overflow-hidden text-ellipsis disabled:opacity-40 ${value === o.value ? 'bg-ridge text-moon shadow-[inset_0_1px_0_var(--surface-hi)]' : 'text-dust hover:text-moon'}`}>{o.label}</button>
      ))}
    </div>
  );
}

// Tri-state tick box (a span: the whole row is the control).
export function Check({ state }: { state: 'all' | 'some' | 'none' | boolean }) {
  const s = state === true ? 'all' : state === false ? 'none' : state;
  return <span aria-hidden className={`grid place-items-center size-4 flex-none rounded-[5px] border transition-colors duration-100 ${s === 'none' ? 'border-ash/70 bg-transparent' : 'border-tide bg-tide text-basalt'}`}>
    {s === 'all' ? <CheckIcon size={11} strokeWidth={3} /> : s === 'some' ? <Minus size={11} strokeWidth={3} /> : null}
  </span>;
}

// One focusable checkbox row: Space toggles, Enter runs the primary action (j/k focus [data-vim-item]s, App.tsx).
export function CheckRow({ checked, onToggle, onEnter, disabled, label, className = '', children }: { checked: 'all' | 'some' | 'none' | boolean; onToggle(): void; onEnter?(): void; disabled?: boolean; label: string; className?: string; children: ReactNode }) {
  return (
    <div role="checkbox" aria-checked={checked === 'some' ? 'mixed' : checked === true || checked === 'all'} aria-disabled={disabled || undefined} aria-label={label} tabIndex={disabled ? -1 : 0} data-vim-item={disabled ? undefined : ''}
      onClick={() => !disabled && onToggle()}
      onKeyDown={e => { if (e.key === ' ') { e.preventDefault(); if (!disabled) onToggle(); } else if (e.key === 'Enter' && onEnter) { e.preventDefault(); e.stopPropagation(); onEnter(); } }}
      className={`flex items-center gap-3 rounded-lg px-2 min-h-10 pointer-coarse:min-h-11 outline-none focus-visible:bg-ridge focus-visible:shadow-[inset_0_0_0_1px_var(--color-tide)] ${disabled ? 'opacity-55' : 'hover:bg-ridge/50'} ${className}`}>
      {children}
    </div>
  );
}

export const inputCls = 'well w-full rounded-lg px-3 py-2 text-sm text-moon placeholder:text-ash transition-[border-color,box-shadow] duration-150 focus:border-tide/60 focus:shadow-[var(--well-shadow),0_0_0_3px_color-mix(in_srgb,var(--color-tide)_16%,transparent)] focus:outline-none';

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return <label className="block space-y-1.5"><span className="label">{label}</span>{children}{hint && <span className="block text-xs text-dust">{hint}</span>}</label>;
}

// Native <dialog> (focus trap, Escape, backdrop) with enter/exit motion; content stays mounted while it closes.
export function Modal({ open, onClose, title, children, wide, bottom }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean; bottom?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    const d = ref.current!;
    if (open) { setMounted(true); if (!d.open) d.showModal(); }
    if (!open && d.open) { d.close(); const t = setTimeout(() => setMounted(false), 220); return () => clearTimeout(t); }
  }, [open]);
  return (
    // Esc is handled here, not left to the dialog's built-in cancel: unhandled (not preventDefault'ed), Gibbous.app's
    // window also takes the key as "leave full screen".
    <dialog ref={ref} onClose={onClose} onCancel={e => e.preventDefault()} onClick={e => { if (e.target === ref.current) onClose(); }}
      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } }}
      className={`sheet surface m-auto w-[calc(100%-24px)] ${wide ? 'max-w-3xl' : 'max-w-lg'} rounded-2xl text-moon p-0 ${bottom ? 'dialog-bottom' : ''}`}>
      {mounted && <div className="p-6 space-y-4">
        <h2 className="text-[17px] font-bold tracking-[-.01em]">{title}</h2>
        {children}
      </div>}
    </dialog>
  );
}

// Density zoom (`zoom` on <html>) makes a fixed element's top/left land at value × zoom on screen in some engines but
// not others, while getBoundingClientRect reports screen pixels. Measure the real ratio once per call instead of guessing.
export function fixedScale() {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;left:0;top:100px;width:0;height:0;visibility:hidden;pointer-events:none';
  document.body.appendChild(probe);
  const k = probe.getBoundingClientRect().top / 100;
  probe.remove();
  return k > 0 ? k : 1;
}

// Anchored popover menu: closes on outside click / Escape.
// Menus render into <body>, anchored to their parent element: a blurred or overflow-hidden ancestor (the thread
// header) would otherwise clip the panel and trap the click-away backdrop inside itself.
// Phones present every Menu as a bottom sheet instead (MenuSheet). Menus with a search box read this to skip
// autofocus there: a focused field pops the keyboard over the sheet.
const sheetMq = typeof window !== 'undefined' ? matchMedia(SHEET_QUERY) : null;
export const useSheet = () => useSyncExternalStore((f: () => void) => { sheetMq?.addEventListener('change', f); return () => sheetMq?.removeEventListener('change', f); }, () => !!sheetMq?.matches);

export function Menu(p: { open: boolean; onClose(): void; children: ReactNode; align?: 'left' | 'right'; side?: 'top' | 'bottom'; className?: string }) {
  const sheet = useSheet();
  useEffect(() => {
    if (!p.open) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); p.onClose(); } };
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, [p.open, p.onClose]);
  return sheet ? <MenuSheet {...p} /> : <MenuPopover {...p} />;
}

// iOS-style action sheet: dimmed scrim, rises from the bottom, follows the finger down (sheet.ts decides).
// It stays mounted for its exit slide after `open` turns false, so picking an item slides it away too.
function MenuSheet({ open, onClose, children, className = '' }: { open: boolean; onClose(): void; children: ReactNode; className?: string }) {
  const [shown, setShown] = useState(open);
  const sheet = useRef<HTMLDivElement>(null), scrim = useRef<HTMLDivElement>(null);
  const close = useRef(onClose); close.current = onClose;
  const pressed = useRef(false);
  useEffect(() => {
    if (open) { setShown(true); pressed.current = false; haptic('menu'); return; }
    const t = setTimeout(() => setShown(false), 240);
    return () => clearTimeout(t);
  }, [open]);
  // Slide out from wherever it is, then tell the owner (scrim tap, drag past the threshold).
  const leave = () => {
    const s = sheet.current, b = scrim.current;
    if (s && b) { s.style.transition = b.style.transition = ''; s.style.translate = '0 100%'; b.style.opacity = '0'; }
    setTimeout(() => close.current(), 200);
  };
  useEffect(() => {
    const s = sheet.current;
    if (!open || !s) return;
    // Reopened mid-exit: drop the exit slide's inline position so the CSS brings it back up.
    s.style.transition = s.style.translate = ''; if (scrim.current) scrim.current.style.transition = scrim.current.style.opacity = '';
    let g: { x0: number; y0: number; t: number; y: number; vy: number; mode: 'drag' | 'scroll' | null; atTop: boolean } | null = null;
    const start = (e: TouchEvent) => {
      // Not the sidebar drawer's gesture (it listens on window) — this touch belongs to the sheet.
      e.stopPropagation();
      const t = e.touches[0];
      let atTop = true;
      for (let el = e.target as HTMLElement | null; el && el !== s; el = el.parentElement) if (el.scrollTop > 0) atTop = false;
      g = { x0: t.clientX, y0: t.clientY, t: e.timeStamp, y: t.clientY, vy: 0, mode: null, atTop };
    };
    const move = (e: TouchEvent) => {
      if (!g) return;
      const t = e.touches[0], dy = t.clientY - g.y0;
      g.mode ??= decide(t.clientX - g.x0, dy, g.atTop);
      if (g.mode !== 'drag') return;
      e.preventDefault();
      const dt = e.timeStamp - g.t;
      if (dt > 0) g.vy = (t.clientY - g.y) / dt;
      g.y = t.clientY; g.t = e.timeStamp;
      s.style.transition = 'none'; s.style.translate = `0 ${offset(dy)}px`;
      if (scrim.current) { scrim.current.style.transition = 'none'; scrim.current.style.opacity = String(1 - Math.max(0, dy) / s.offsetHeight); }
    };
    const end = (e: TouchEvent) => {
      const was = g; g = null;
      if (was?.mode !== 'drag') return;
      const dy = (e.changedTouches[0]?.clientY ?? was.y) - was.y0;
      // A finger that stopped before lifting isn't a flick.
      if (dismiss(dy, e.timeStamp - was.t > 80 ? 0 : was.vy, s.offsetHeight)) return leave();
      s.style.transition = scrim.current!.style.transition = ''; s.style.translate = ''; scrim.current!.style.opacity = '';
    };
    s.addEventListener('touchstart', start, { passive: true });
    s.addEventListener('touchmove', move, { passive: false });
    s.addEventListener('touchend', end); s.addEventListener('touchcancel', end);
    return () => { s.removeEventListener('touchstart', start); s.removeEventListener('touchmove', move); s.removeEventListener('touchend', end); s.removeEventListener('touchcancel', end); };
  }, [open, shown]);
  if (!open && !shown) return null;
  // Only a press that began inside the sheet layer may click in it: lifting the finger of the long-press that
  // opened it (sidebar rows) also clicks whatever is under that finger now — the scrim, or worse, an item. (Keyboard and scripted clicks have detail 0 and pass.)
  return createPortal(<div className="menu-sheet-layer" data-leaving={open ? undefined : ''}
    onPointerDownCapture={() => { pressed.current = true; }} onClickCapture={e => { if (!pressed.current && e.detail > 0) { e.preventDefault(); e.stopPropagation(); } }}>
    <div ref={scrim} className="menu-sheet-scrim" onClick={leave} />
    <div ref={sheet} className="menu-sheet">
      <div className="menu-sheet-grab" aria-hidden />
      {/* The owner's sizing classes (w-80, max-h-80) are for the popover; the sheet is full width and scrolls as a whole. */}
      <div role="menu" className={`p-1.5 text-[15px] ${className} menu-sheet-body`}>{children}</div>
    </div>
  </div>, document.body);
}

function MenuPopover({ open, onClose, children, align = 'right', side = 'bottom', className = '' }: { open: boolean; onClose(): void; children: ReactNode; align?: 'left' | 'right'; side?: 'top' | 'bottom'; className?: string }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ style: CSSProperties; origin: string } | null>(null);
  useLayoutEffect(() => {
    if (!open) { setPos(null); return; }
    const place = () => {
      const box = anchor.current?.parentElement?.getBoundingClientRect();
      if (!box) return;
      // Work in the fixed layer's own CSS pixels (see fixedScale).
      const z = fixedScale(), vw = innerWidth / z, vh = innerHeight / z;
      const r = { top: box.top / z, bottom: box.bottom / z, left: box.left / z, right: box.right / z };
      const gap = 6, below = vh - r.bottom - gap - 8, above = r.top - gap - 8;
      const up = side === 'top' ? above > 160 || above > below : below < 200 && above > below;
      const style: CSSProperties = { maxHeight: Math.max(120, up ? above : below) };
      if (up) style.bottom = vh - r.top + gap; else style.top = r.bottom + gap;
      // Keep the whole panel on screen (phones): shift it in from the edge it would overflow.
      const w = panel.current?.offsetWidth ?? 0;
      if (align === 'right') style.right = Math.max(8, Math.min(vw - r.right, vw - 8 - w));
      else style.left = Math.max(8, Math.min(r.left, vw - 8 - w));
      setPos({ style, origin: `${up ? 'bottom' : 'top'}_${align}` });
    };
    // Second pass once the panel exists, so its real width is known.
    const raf = requestAnimationFrame(place);
    place();
    addEventListener('resize', place);
    return () => { cancelAnimationFrame(raf); removeEventListener('resize', place); };
  }, [open, align, side]);
  return <>
    <span ref={anchor} hidden />
    {open && pos && createPortal(<>
      <div className="fixed inset-0 z-50" onClick={onClose} />
      <div ref={panel} role="menu" style={{ ...pos.style, ['--origin' as string]: pos.origin.replace('_', ' ') }}
        className={`pop fixed z-50 min-w-52 max-w-[calc(100vw-16px)] overflow-y-auto rounded-xl p-1 text-[13px] ${className}`}>{children}</div>
    </>, document.body)}
  </>;
}
export function MenuItem({ icon, children, onClick, tone, kbd }: { icon?: ReactNode; children: ReactNode; onClick(): void; tone?: 'danger'; kbd?: string }) {
  return <button role="menuitem" onClick={onClick} className={`press w-full flex items-center gap-2.5 px-2.5 py-1.5 pointer-coarse:py-2.5 rounded-lg text-left hover:bg-ridge ${tone === 'danger' ? 'text-oxide' : ''}`}>
    <span className="text-dust [&>svg]:size-[15px]">{icon}</span><span className="flex-1">{children}</span>{kbd && <span className="font-mono text-[10.5px] text-ash">{kbd}</span>}
  </button>;
}

export function Skeleton({ className = '' }: { className?: string }) { return <div className={`skeleton ${className}`} />; }

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="h-full grid place-items-center p-8 text-center animate-rise">
      <div className="max-w-sm space-y-4">
        {<div className="flex justify-center gap-2.5 opacity-80" aria-hidden>{(['new', 'crescent', 'half', 'full'] as const).map((p, i) => <span key={p} className="moon" style={{ width: 9, height: 9, opacity: .35 + i * .2, ...({ new: { boxShadow: 'inset 0 0 0 1.25px var(--color-ash)' }, crescent: { boxShadow: 'inset -3px 0 0 0 var(--color-dust), inset 0 0 0 1px var(--color-ash)' }, half: { background: 'linear-gradient(90deg, var(--color-dust) 50%, transparent 50%)', boxShadow: 'inset 0 0 0 1px var(--color-ash)' }, full: { background: 'var(--color-moon)' } } as const)[p] }} />)}</div>}
        <p className="text-moon font-bold text-[15px]">{title}</p>
        <div className="text-dust text-sm space-y-3">{children}</div>
      </div>
    </div>
  );
}

// ── tooltips: one floating bubble for every [data-tip] element ──────────
// Rich tips: an element with data-tip-rich="<key>" shows richTips.get(key)() instead of its plain data-tip text
// (which stays as the accessible label). The owner keeps its entry current with useRichTip.
export const richTips = new Map<string, () => ReactNode>();
export function useRichTip(render: () => ReactNode) {
  const key = useId();
  richTips.set(key, render); // latest render wins: the tip always shows current data
  useEffect(() => () => { richTips.delete(key); }, [key]);
  return key;
}
export function TooltipHost() {
  const [tip, setTip] = useState<{ text: string; rich?: string; kbd?: string; x: number; y: number; below: boolean; vw: number } | null>(null);
  useEffect(() => {
    let timer: number | undefined, current: Element | null = null;
    const hide = () => { clearTimeout(timer); current = null; setTip(null); };
    const over = (e: PointerEvent) => {
      if (e.pointerType === 'touch' || !matchMedia('(hover: hover)').matches) return;
      const el = (e.target as Element).closest?.('[data-tip]');
      if (el === current) return;
      hide();
      if (!el || !el.getAttribute('data-tip')) return;
      current = el;
      timer = window.setTimeout(() => {
        const z = fixedScale(), b = el.getBoundingClientRect();
        const r = { top: b.top / z, bottom: b.bottom / z, left: b.left / z, width: b.width / z };
        const below = r.top < 44;
        setTip({ text: el.getAttribute('data-tip')!, rich: el.getAttribute('data-tip-rich') ?? undefined, kbd: el.getAttribute('data-kbd') ?? undefined, x: r.left + r.width / 2, y: below ? r.bottom + 7 : r.top - 7, below, vw: innerWidth / z });
      }, 380);
    };
    addEventListener('pointerover', over);
    addEventListener('pointerdown', hide, true);
    addEventListener('scroll', hide, true);
    return () => { removeEventListener('pointerover', over); removeEventListener('pointerdown', hide, true); removeEventListener('scroll', hide, true); };
  }, []);
  const el = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(120);
  useLayoutEffect(() => { if (el.current) setW(el.current.offsetWidth); }, [tip]);
  if (!tip) return null;
  // Keep the whole bubble on screen, however wide the text makes it.
  const x = Math.min(Math.max(tip.x, w / 2 + 8), tip.vw - w / 2 - 8);
  const rich = tip.rich ? richTips.get(tip.rich) : undefined;
  return <div ref={el} className={`tip ${rich ? 'tip-rich' : ''}`} style={{ left: x, top: tip.y, transform: `translate(-50%, ${tip.below ? '0' : '-100%'})` }}>{rich ? rich() : <>{tip.text}{tip.kbd && <kbd>{tip.kbd}</kbd>}</>}</div>;
}

// ── in-app viewer for images, videos and PDFs ──────────────────────────
// Media links must never leave the app: in Gibbous.app a new window opens in the default browser, which has no
// Gibbous session, so /api/media answered "login required". viewMedia() shows it right here instead.
export const viewMedia = (src: string, name = '') => dispatchEvent(new CustomEvent('gibbous:view', { detail: { src, name } }));
const mediaFile = (src: string) => { try { return new URL(src, location.origin).searchParams.get('path') ?? undefined; } catch { return undefined; } };
const inMacApp = () => !inIosApp() && !inDesktopApp() && !!(window as any).webkit?.messageHandlers?.gibbousNotify;

// Save a file the agent made. A plain <a download> navigated Gibbous.app (and an iPhone home-screen app) to the file
// itself, with no way back. The Mac app asks this Mac's server to copy it into ~/Downloads; phones get the share
// sheet (Save to Files / Photos); browsers download normally.
export async function saveMedia(filePath: string) {
  const name = baseName(filePath) || 'file', url = `/api/media?path=${encodeURIComponent(filePath)}`;
  const toast = useStore.getState().toast;
  try {
    // The iPhone app downloads it with the session's cookies and shows the share sheet (Save to Files / Photos).
    if (inIosApp() && shareNative({ url, filename: name, title: name })) return;
    // The Windows/Linux app downloads it with the page's cookies into the user's Downloads (works for a remote server too).
    if (inDesktopApp()) {
      const saved = await desktopDownload(url, name);
      if (saved) { toast({ title: 'Saved to Downloads', body: saved.split(/[\\/]/).pop(), action: { label: 'Show', run: () => { desktopReveal(saved)?.catch(toastError); } } }); return; }
    }
    if (inMacApp()) {
      const r = await api.post<{ saved: string }>('/api/media/save', { path: filePath });
      toast({ title: 'Saved to Downloads', body: baseName(r.saved), action: { label: 'Show', run: () => { api.post('/api/media/reveal', { path: r.saved }).catch(toastError); } } });
      return;
    }
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare) {
      const blob = await fetch(url).then(r => { if (!r.ok) throw new Error(`couldn't load ${name}`); return r.blob(); });
      const file = new File([blob], name, { type: blob.type });
      if (navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: name }).catch(() => {}); return; }
    }
    const a = document.createElement('a'); a.href = `${url}&download=1`; a.download = name; a.click();
  } catch (e) { toastError(e); }
}

export function MediaViewer() {
  const [v, setV] = useState<{ src: string; name: string } | null>(null);
  useEffect(() => {
    const on = (e: Event) => setV((e as CustomEvent).detail);
    addEventListener('gibbous:view', on);
    return () => removeEventListener('gibbous:view', on);
  }, []);
  useEffect(() => {
    if (!v) return;
    // Capture phase, so Esc closes the viewer first instead of also backing out of the thread.
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setV(null); } };
    addEventListener('keydown', k, true);
    return () => removeEventListener('keydown', k, true);
  }, [v]);
  if (!v) return null;
  const file = mediaFile(v.src), ext = (v.name || file || '').split('.').pop()?.toLowerCase() ?? '';
  const stop = (e: React.MouseEvent) => e.stopPropagation();
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={v.name || 'Media'} onClick={() => setV(null)}
      className="fixed inset-0 z-[80] flex flex-col bg-black/90 animate-fade pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      <div className="flex items-center gap-1 h-12 px-3 flex-none text-[13px] text-moon/90" onClick={stop}>
        <span className="flex-1 min-w-0 truncate font-mono text-[12px]">{v.name}</span>
        {file && <button onClick={() => saveMedia(file)} aria-label="Download" data-tip="Download" className="press size-9 flex-none grid place-items-center rounded-lg hover:bg-white/10"><Download size={16} /></button>}
        <button onClick={() => setV(null)} aria-label="Close" data-tip="Close" data-kbd="esc" className="press size-9 flex-none grid place-items-center rounded-lg hover:bg-white/10"><X size={18} /></button>
      </div>
      {/* Media sits absolutely in a box of known size: in a grid/flex cell, max-h-full has no definite height to
          resolve against, so large images showed at full resolution instead of fitting the screen. */}
      <div className="flex-1 min-h-0 relative mx-3 mb-3">
        {ext === 'pdf' ? <iframe src={v.src} title={v.name} onClick={stop} className="absolute inset-0 m-auto w-full h-full max-w-5xl rounded-lg bg-white" />
          : /^(mp4|mov|m4v|webm)$/.test(ext) ? <video src={v.src} controls autoPlay playsInline onClick={stop} className="absolute inset-0 m-auto max-w-full max-h-full rounded-lg bg-black" />
          : <img src={v.src} alt={v.name} onClick={stop} className="absolute inset-0 m-auto max-w-full max-h-full object-contain rounded-lg animate-pop" />}
      </div>
    </div>, document.body);
}

// Prompt boxes: no grey inline word predictions (macOS/WebKit "inline predictive text"), autocorrect or browser
// autofill. They guessed at prompts and Tab/→ accepted the guess. Gibbous's own /, @ and ; popups are unaffected.
export const NO_PREDICT = { autoComplete: 'off', autoCorrect: 'off', writingsuggestions: 'false' } as Record<string, string>;

// Polled data: keep the old reference when nothing changed, so a poll doesn't re-render (and re-parse) everything.
export const sameJson = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

// ── formatting ──────────────────────────────────────────────────────────
const SOURCES: Record<string, string> = {
  discord: 'Discord', telegram: 'Telegram', slack: 'Slack', whatsapp: 'WhatsApp', signal: 'Signal', matrix: 'Matrix',
  mattermost: 'Mattermost', email: 'Email', sms: 'SMS', cron: 'Scheduled', acp: 'Paseo & editors', cli: 'Agent CLI', tui: 'Agent CLI',
  desktop: 'Desktop app', api_server: 'API', webhook: 'Webhook', claude_code: 'Claude Code', codex: 'Codex',
};
export const sourceLabel = (s?: string) => (s && SOURCES[s]) || (s ? s[0].toUpperCase() + s.slice(1) : 'Agent');

export const ago = (ms: number) => {
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
};
// A live "1:23" since a moment; re-renders itself once a second, nothing else does.
export function Elapsed({ since, className = '' }: { since: number; className?: string }) {
  const [, tick] = useState(0);
  useEffect(() => { const h = setInterval(() => tick(x => x + 1), 1000); return () => clearInterval(h); }, []);
  const s = Math.max(0, Math.floor((Date.now() - since) / 1000));
  return <span className={`tabular-nums ${className}`}>{s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}` : Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}</span>;
}
export const fmtTokens = (n?: number | null) => n == null ? '—' : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n);
export const fmtUsd = (n?: number | null) => n == null ? '—' : n === 0 ? '$0' : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
export const fmtDuration = (ms?: number) => {
  if (ms == null || ms < 0) return '—';
  const s = Math.round(ms / 1000), m = Math.floor(s / 60);
  return s < 60 ? `${s}s` : m < 10 ? `${m}m ${s % 60}s` : m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
};

// A real moon (the sky's albedo photo) lit from the left edge by `fraction`, like PhaseMoon but large: the unlit side
// keeps a faint earthshine instead of going black, and the terminator is softened.
export function MoonDisc({ fraction, size = 96 }: { fraction: number; size?: number }) {
  const k = Math.min(1, Math.max(0, fraction)), r = 6, c = 7, s = 1 - k; // shadow = the right-lit shape of 1 - k
  const rx = r * Math.abs(1 - 2 * s);
  const shadow = s <= 0.005 ? '' : s >= 0.995 ? `M${c} ${c - r}A${r} ${r} 0 1 1 ${c} ${c + r}A${r} ${r} 0 1 1 ${c} ${c - r}Z`
    : `M${c} ${c - r}A${r} ${r} 0 0 1 ${c} ${c + r}A${rx} ${r} 0 0 ${s > 0.5 ? 1 : 0} ${c} ${c - r}Z`;
  const id = useId();
  return (
    <div className="relative flex-none rounded-full" style={{ width: size, height: size, boxShadow: `0 0 ${size / 3}px -${size / 12}px color-mix(in srgb, var(--color-moon) ${Math.round(10 + 22 * k)}%, transparent)` }}>
      <div className="absolute inset-0 rounded-full moon-still" style={{ background: 'url(/moon/albedo.webp) center / 102% no-repeat' }} />
      <svg viewBox="1 1 12 12" width={size} height={size} className="absolute inset-0" aria-hidden>
        <defs><filter id={id} x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation=".16" /></filter></defs>
        {shadow && <path d={shadow} fill="rgb(9 10 13 / .9)" filter={`url(#${id})`} />}
      </svg>
    </div>
  );
}
