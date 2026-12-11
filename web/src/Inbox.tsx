import { useState } from 'react';
import { Menu, ChevronLeft } from 'lucide-react';
import { api } from './api';
import { useStore } from './store';
import { IconButton, Button, Logo, inputCls } from './ui';
import { SkyMoon } from './SkyMoon';

// `back` (phones only) swaps the drawer button for a back link, for pages that drill into a list.
const Header = ({ title, children, back }: { title: string; children?: React.ReactNode; back?: { href: string; label: string } }) => (
  <header data-drag-window className="flex items-center gap-2 px-3 h-12 border-b border-line flex-none">
    {back && <a href={back.href} aria-label={`Back to ${back.label}`} className="md:hidden press inline-grid place-items-center size-8 -ml-1 rounded-lg text-tide"><ChevronLeft size={20} /></a>}
    <span className={back ? 'hidden md:contents' : 'contents'}><IconButton label="Open sidebar" className="lg:hidden" onClick={() => useStore.setState({ sidebar: true })}><Menu size={17} /></IconButton></span>
    <h1 className="font-bold">{title}</h1>{children}
  </header>
);
export { Header as PageHeader };

export function Login() {
  const [token, setToken] = useState('');
  const [err, setErr] = useState('');
  // Accept the bare token or a whole sign-in link (…/login?token=…), as copied from Settings → Phone.
  const extract = (v: string) => { try { return new URL(v.trim()).searchParams.get('token') ?? v.trim(); } catch { return v.trim(); } };
  const signIn = async (raw: string) => {
    try { await api.post('/api/login', { token: extract(raw) }); location.reload(); } catch { setErr('That token is wrong. Copy the sign-in link from Settings → Phone on a signed-in device, or from ~/.gibbous/login-url on the Mac.'); }
  };
  const paste = async () => { try { const v = await navigator.clipboard.readText(); setToken(v); signIn(v); } catch { setErr('Clipboard access was blocked; paste into the field instead.'); } };
  return (
    <div className="relative h-full grid place-items-center p-6 overflow-hidden">
      <SkyMoon />
      <form onSubmit={e => { e.preventDefault(); signIn(token); }} className="relative w-full max-w-sm space-y-5 animate-rise">
        <div className="flex items-center gap-2.5"><Logo size={22} /><span className="font-label tracking-[0.2em]">gibbous</span></div>
        <div className="space-y-1.5"><h1 className="text-[22px] font-bold tracking-[-.01em]">Sign in</h1><p className="text-sm text-dust">Paste the sign-in link or access token from a device that's already signed in.</p></div>
        <input className={inputCls + ' font-mono h-10'} type="password" value={token} onChange={e => setToken(e.target.value)} placeholder="Sign-in link or token" autoFocus aria-label="Sign-in link or token" />
        {err && <p className="text-sm text-oxide animate-fade">{err}</p>}
        <div className="flex gap-2">
          <Button type="button" size="lg" className="flex-1" onClick={paste}>Paste link</Button>
          <Button tone="primary" size="lg" className="flex-1" disabled={!token}>Sign in</Button>
        </div>
      </form>
    </div>
  );
}
