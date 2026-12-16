// Antigravity's ACP stdio connection. One process owns one thread and stays alive between turns.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';

export const AGY_MODELS = ['gemini-4-hydrogen-high', 'gemini-4-hydrogen-xhigh', 'gemini-4-hydrogen-medium', 'gemini-4-hydrogen-low'];
/** `agy models` prints "<id>\t<name>" per line (after a "Fetching…" line); the ids are what ACP's session/set_model takes. */
export const parseAgyModels = (out: string) => out.split('\n').map(l => l.split('\t')[0].trim()).filter(id => /^[\w.-]+$/.test(id) && /\t/.test(out));
// Which models agy offers depends on the account's plan (Neon/Carbon need a paid Google AI plan), so ask agy rather than
// hardcode it: refreshed in the background at most every 10 minutes, last good answer kept while agy is unreachable.
let agyModels = { list: AGY_MODELS, at: 0, busy: false };
export function liveAgyModels(): string[] {
  const bin = findAgy();
  if (bin && !agyModels.busy && Date.now() - agyModels.at > 10 * 60_000) {
    agyModels.busy = true;
    let out = '';
    const p = spawn(bin, ['models'], { stdio: ['ignore', 'pipe', 'ignore'] });
    const kill = setTimeout(() => p.kill(), 30_000);
    p.stdout.on('data', d => { out += d; });
    p.on('close', () => { clearTimeout(kill); const list = parseAgyModels(out); agyModels = { list: list.length ? list : agyModels.list, at: Date.now(), busy: false }; });
    p.on('error', () => { clearTimeout(kill); agyModels = { ...agyModels, at: Date.now(), busy: false }; });
  }
  return agyModels.list;
}
/** agy encodes effort in the model id (claude-opus-5-5-medium, gemini-4-neon-xhigh): the effort chip picks that variant. */
export function agyModelForEffort(model: string, effort: string | undefined, available: string[]) {
  const m = /^(.*)-(low|medium|high|xhigh|max)$/.exec(model);
  if (!m || !effort) return model;
  const want = `${m[1]}-${effort}`;
  return available.includes(want) ? want : model;
}
export function findAgy() {
  for (const dir of [...(process.env.PATH ?? '').split(path.delimiter), path.join(homedir(), '.local/bin')]) {
    const f = path.join(dir, process.platform === 'win32' ? 'agy.exe' : 'agy');
    try { fs.accessSync(f, fs.constants.X_OK); return f; } catch { /* try next */ }
  }
}
export type TimelineEvent = { type: string; payload: any };
export function mapUpdate(u: any): TimelineEvent[] {
  if (u.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') return [{ type: 'message.delta', payload: { text: u.content.text } }];
  if (u.sessionUpdate === 'agent_thought_chunk' && u.content?.type === 'text') return [{ type: 'reasoning.delta', payload: { text: u.content.text } }];
  if (u.sessionUpdate === 'tool_call') return [{ type: 'tool.start', payload: { tool_id: u.toolCallId, name: u.title ?? u.kind ?? 'tool', args: u.rawInput ?? {} } }];
  if (u.sessionUpdate === 'tool_call_update' && ['completed', 'failed'].includes(u.status)) return [{ type: 'tool.complete', payload: { tool_id: u.toolCallId, result: u.status === 'failed' ? { error: u.rawOutput ?? u.content ?? 'Failed' } : u.rawOutput ?? u.content } }];
  return [];
}
export function mapPermission(p: any) {
  const options = Array.isArray(p.options) ? p.options : [];
  return { tool_name: p.toolCall?.title ?? p.toolCall?.kind, command: p.toolCall?.rawInput?.command ?? p.toolCall?.rawInput?.CommandLine, description: p.toolCall?.title, choices: options.map((o: any) => o.optionId), optionLabels: Object.fromEntries(options.map((o: any) => [o.optionId, o.name])), optionKinds: Object.fromEntries(options.map((o: any) => [o.optionId, o.kind])) };
}
export class AgyRuntime {
  private child: ChildProcessWithoutNullStreams;
  private next = 0;
  private pending = new Map<number, { resolve(v: any): void; reject(e: Error): void }>();
  sessionId = '';
  private loading = false;
  private onUpdate: (event: TimelineEvent) => void;
  private onPermission: (id: string | number, params: any) => void;
  private onExit: (error: Error) => void;
  constructor(cwd: string, onUpdate: (event: TimelineEvent) => void, onPermission: (id: string | number, params: any) => void, onExit: (error: Error) => void) {
    this.onUpdate = onUpdate; this.onPermission = onPermission; this.onExit = onExit;
    const bin = findAgy(); if (!bin) throw new Error('Antigravity CLI is not installed');
    this.child = spawn(bin, ['acp'], { cwd, stdio: 'pipe' });
    createInterface({ input: this.child.stdout }).on('line', line => {
      let m: any; try { m = JSON.parse(line); } catch { return; }
      if (m.method === 'session/update') { if (!this.loading) for (const e of mapUpdate(m.params?.update)) this.onUpdate(e); return; }
      if (m.method === 'session/request_permission') { this.onPermission(m.id, m.params); return; }
      if (m.method && m.id != null) { this.write({ id: m.id, error: { code: -32601, message: 'Not supported' } }); return; }
      const p = this.pending.get(m.id); if (!p) return; this.pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result);
    });
    this.child.stderr.on('data', () => {});
    this.child.on('error', e => this.failed(e));
    this.child.on('exit', (code, signal) => this.failed(new Error(`Antigravity exited (${signal ?? code})`)));
  }
  private failed(e: Error) { for (const p of this.pending.values()) p.reject(e); this.pending.clear(); this.onExit(e); }
  private write(o: object) { this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n'); }
  call(method: string, params: any): Promise<any> { const id = ++this.next; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.write({ id, method, params }); }); }
  notify(method: string, params: any) { this.write({ method, params }); }
  setMode(mode: string) { return this.call('session/set_mode', { sessionId: this.sessionId, modeId: mode }); }
  async open(cwd: string, sessionId?: string, model?: string, mode?: string) {
    await this.call('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'Gibbous', version: '1' } });
    this.loading = true;
    try {
      const r = await this.call(sessionId ? 'session/load' : 'session/new', { cwd, mcpServers: [], ...(sessionId ? { sessionId } : {}) });
      this.sessionId = r.sessionId ?? sessionId;
      if (model && model !== r.models?.currentModelId) await this.call('session/set_model', { sessionId: this.sessionId, modelId: model });
      if (mode && mode !== r.modes?.currentModeId) await this.setMode(mode);
      return this.sessionId;
    } finally { this.loading = false; }
  }
  prompt(content: string | any[]) { return this.call('session/prompt', { sessionId: this.sessionId, prompt: typeof content === 'string' ? [{ type: 'text', text: content }] : content }); }
  cancel() { this.notify('session/cancel', { sessionId: this.sessionId }); }
  answer(id: string | number, optionId: string) { this.write({ id, result: { outcome: { outcome: 'selected', optionId } } }); }
  close() { this.child.kill(); }
}
