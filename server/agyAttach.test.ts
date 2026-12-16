import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { saveUpload, agyPrompt } from './agyAttach.ts';

test('uploads become refs, and refs become ACP image and file blocks', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agyat-'));
  const img = saveUpload(dir, 'my shot.png', 'data:image/png;base64,' + Buffer.from('PNG').toString('base64'), 1);
  const doc = saveUpload(dir, '../../etc/notes.txt', 'data:text/plain;base64,' + Buffer.from('hi').toString('base64'), 2);
  assert.equal(img, `@image:${dir}/1-my_shot.png`);
  assert.equal(doc, `@file:${dir}/2-notes.txt`);
  assert.equal(fs.readFileSync(`${dir}/2-notes.txt`, 'utf8'), 'hi');
  assert.deepEqual(agyPrompt(`${doc}\n\nlook at these\n${img}`), [
    { type: 'text', text: 'look at these' },
    { type: 'resource_link', uri: `file://${dir}/2-notes.txt`, name: '2-notes.txt' },
    { type: 'image', mimeType: 'image/png', data: Buffer.from('PNG').toString('base64') },
  ]);
  assert.equal(agyPrompt(img)[0].text, 'What do you see in this image?');
  assert.deepEqual(agyPrompt('plain'), [{ type: 'text', text: 'plain' }]);
  fs.rmSync(dir, { recursive: true });
});
