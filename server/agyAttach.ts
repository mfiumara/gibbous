// Attachments for Antigravity threads. The composer uploads each file here first and gets an `@image:/path` or
// `@file:/path` ref back; the message carries those refs on their own lines (the same shape Hermes threads use, so the
// bubble shows thumbnails and chips), and agyPrompt turns them into ACP content blocks: images inline, files as links
// agy reads itself.
import fs from 'node:fs';
import path from 'node:path';

const IMAGE: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };

/** Save one upload (a data: URL) under dir and return the ref line for the message. */
export function saveUpload(dir: string, name: string, dataUrl: string, now = Date.now()) {
  const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(dataUrl);
  if (!m) throw new Error('attachment must be a data: URL');
  const data = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]));
  // Refs end at whitespace, and names come from the browser: keep a plain, safe file name.
  const safe = path.basename(name || 'file').replace(/[^\w.\-]+/g, '_').replace(/^\.+/, '').slice(-120) || 'file';
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${now.toString(36)}-${safe}`);
  fs.writeFileSync(file, data);
  return `${IMAGE[path.extname(file).toLowerCase()] ? '@image' : '@file'}:${file}`;
}

/** A message with attachment ref lines → ACP prompt blocks. */
export function agyPrompt(text: string): any[] {
  const blocks: any[] = [], rest: string[] = [];
  for (const line of text.split('\n')) {
    const ref = /^@(image|file):(\S+)$/.exec(line.trim());
    if (!ref) { rest.push(line); continue; }
    const p = ref[2], mime = IMAGE[path.extname(p).toLowerCase()];
    if (ref[1] === 'image' && mime && fs.existsSync(p)) blocks.push({ type: 'image', mimeType: mime, data: fs.readFileSync(p).toString('base64') });
    else blocks.push({ type: 'resource_link', uri: 'file://' + p, name: path.basename(p) });
  }
  const body = rest.join('\n').trim() || (blocks.some(b => b.type === 'image') ? 'What do you see in this image?' : '');
  return [...(body ? [{ type: 'text', text: body }] : []), ...blocks];
}
