import { test } from 'node:test';
import assert from 'node:assert/strict';
import { framingBlock } from './previewFrame.ts';

const h = (o: Record<string, string>) => new Headers(o);

test('framingBlock: X-Frame-Options and CSP frame-ancestors block, wildcards and no headers allow', () => {
  assert.equal(framingBlock(h({ 'x-frame-options': 'DENY' })), 'X-Frame-Options: DENY');
  assert.equal(framingBlock(h({ 'x-frame-options': 'sameorigin' })), 'X-Frame-Options: SAMEORIGIN');
  assert.equal(framingBlock(h({ 'content-security-policy': "frame-ancestors 'none'; connect-src 'self'" })), "frame-ancestors 'none'");
  assert.equal(framingBlock(h({ 'content-security-policy': "default-src https:; frame-ancestors 'self' https://a.com" })), "frame-ancestors 'self' https://a.com");
  assert.equal(framingBlock(h({ 'content-security-policy': 'frame-ancestors *' })), null);
  assert.equal(framingBlock(h({ 'content-security-policy': "default-src 'self'" })), null);
  assert.equal(framingBlock(h({})), null);
});
