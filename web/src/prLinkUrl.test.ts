import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prLinkUrl } from './prLinkUrl.ts';

test('prLinkUrl: PR links (with anchors or sub-pages) map to the PR, anything else to undefined', () => {
  assert.equal(prLinkUrl('https://github.com/acme/app/pull/12'), 'https://github.com/acme/app/pull/12');
  assert.equal(prLinkUrl('https://github.com/acme/app/pull/12#issuecomment-3'), 'https://github.com/acme/app/pull/12');
  assert.equal(prLinkUrl('https://github.com/acme/app/pull/12/files'), 'https://github.com/acme/app/pull/12');
  assert.equal(prLinkUrl('https://github.com/acme/app/pull/12x'), undefined);
  assert.equal(prLinkUrl('https://github.com/acme/app/issues/12'), undefined);
  assert.equal(prLinkUrl('https://evil.com/?https://github.com/acme/app/pull/1'), undefined);
  assert.equal(prLinkUrl(undefined), undefined);
});
