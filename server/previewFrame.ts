// Whether a page may be shown inside the Preview pane. Sites that forbid framing (X-Frame-Options, CSP frame-ancestors;
// e.g. a Cloudflare Access login in front of an internal site) just render a blank white iframe, with no error the
// page can see. Checking the headers up front lets the pane say so and offer "Open in browser" instead.

/** Why these response headers forbid showing the page in another site's frame, or null when they allow it. */
export function framingBlock(h: { get(name: string): string | null }): string | null {
  const xfo = h.get('x-frame-options')?.trim().toLowerCase();
  if (xfo === 'deny' || xfo === 'sameorigin') return `X-Frame-Options: ${xfo.toUpperCase()}`;
  for (const policy of (h.get('content-security-policy') ?? '').split(',')) {
    const fa = policy.split(';').map(d => d.trim()).find(d => /^frame-ancestors\b/i.test(d));
    if (!fa) continue;
    const srcs = fa.split(/\s+/).slice(1).map(s => s.toLowerCase());
    // Gibbous' own origin is never on a third-party site's list, so anything short of a wildcard blocks it.
    if (!srcs.some(s => s === '*' || s === 'https:' || s === 'http:')) return `frame-ancestors ${srcs.join(' ') || "'none'"}`;
  }
  return null;
}

/** Follow redirects like the iframe would and report the first page that refuses framing. */
export async function previewFrame(url: string): Promise<{ blocked: false } | { blocked: true; reason: string; host: string }> {
  let u = new URL(url);
  if (!/^https?:$/.test(u.protocol)) return { blocked: false };
  for (let hop = 0; hop < 6; hop++) {
    let r: Response;
    try { r = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(6000), headers: { accept: 'text/html' } }); }
    catch { return { blocked: false }; } // unreachable from here: let the frame try (and show its own error)
    void r.body?.cancel();
    const reason = framingBlock(r.headers);
    if (reason) return { blocked: true, reason, host: u.host };
    const next = r.status >= 300 && r.status < 400 && r.headers.get('location');
    if (!next) return { blocked: false };
    u = new URL(next, u);
  }
  return { blocked: false };
}
