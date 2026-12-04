import test from 'node:test';
import assert from 'node:assert/strict';
import { usableModelProviders, newThreadModel, assertModelProvider, assertPromptRoute, assertTypedSlashCommand, NOUS_ROUTE_ERROR, TYPED_MODEL_ERROR } from './providerPolicy.ts';

test('pending native selection overrides old live Nous without querying the catalog', async () => {
  let queries = 0;
  await assertPromptRoute('openai-codex', async () => { queries++; return { provider: 'nous' }; });
  assert.equal(queries, 0);
  await assert.rejects(assertPromptRoute('nous', async () => { queries++; return { provider: 'openai-codex' }; }), { message: NOUS_ROUTE_ERROR });
  assert.equal(queries, 0);
});

test('absent session provider queries the catalog and blocks a legacy Nous prompt route', async () => {
  let queries = 0;
  await assert.rejects(assertPromptRoute(undefined, async () => { queries++; return { provider: 'nous' }; }), { message: NOUS_ROUTE_ERROR });
  assert.equal(queries, 1);
  await assertPromptRoute(undefined, async () => ({ provider: 'anthropic' }));
});

test('typed model changes require the picker while help and reload remain available for recovery', () => {
  for (const command of ['/model', '/model nous:model', '/model openai/gpt-example', '/model --provider nous', '/MODEL\tnous', ' /model\nanything ']) {
    assert.throws(() => assertTypedSlashCommand(command), { message: TYPED_MODEL_ERROR });
  }
  // Non-prompt commands do not depend on a provider; Composer checks the route only if slash.exec returns a send.
  for (const command of ['/help', '/reload-mcp', '/reload-mcp --confirm']) {
    assert.doesNotThrow(() => assertTypedSlashCommand(command));
  }
});

test('blocks legacy and default Nous routes without fallback or vendor-based remapping', () => {
  const nous = { provider: 'nous', model: 'openai/gpt-example' };
  const native = { provider: 'openai-codex', model: 'gpt-example' };
  assert.throws(() => assertModelProvider('nous'), { message: NOUS_ROUTE_ERROR });
  assert.throws(() => newThreadModel({}, {}, nous), { message: NOUS_ROUTE_ERROR });
  assert.throws(() => newThreadModel({}, nous, native), { message: NOUS_ROUTE_ERROR });
  assert.throws(() => newThreadModel({}, { provider: 'nous' }, native), { message: NOUS_ROUTE_ERROR });
  assert.throws(() => newThreadModel(nous, native, native), { message: NOUS_ROUTE_ERROR });
  assert.throws(() => newThreadModel({ model: 'gpt-example' }, {}, native), /Choose a model and provider/);
  for (const route of [native, { provider: 'anthropic', model: 'claude-example' }, { provider: 'openrouter', model: 'openai/gpt-example' }, { provider: 'copilot', model: 'gpt-example' }, { provider: 'custom', model: 'my/exact-model' }]) {
    assert.deepEqual(newThreadModel(route, nous, nous), route);
    assert.deepEqual(newThreadModel({}, route, nous), route);
    assert.deepEqual(newThreadModel({}, {}, route), route);
  }
});

test('Nous-first duplicate catalog offers exact native routes and preserves explicit alternatives', () => {
  const providers = [
    { slug: 'nous', name: 'Nous Portal', authenticated: true, models: ['openai/gpt-example', 'anthropic/claude-example'] },
    { slug: 'openai-codex', name: 'ChatGPT', models: ['gpt-example'] },
    { slug: 'anthropic', name: 'Claude', models: ['claude-example'] },
    { slug: 'openrouter', name: 'OpenRouter', models: ['openai/gpt-example'] },
    { slug: 'copilot', name: 'Copilot', models: ['gpt-example'] },
    { slug: 'custom', name: 'Custom', models: ['my/exact-model'] },
    { slug: 'offline', name: 'Offline', authenticated: false, models: ['x'] },
    { slug: 'empty', name: 'Empty', models: [] },
  ];
  assert.deepEqual(usableModelProviders(providers), providers.slice(1, 6));
  assert.equal(usableModelProviders(providers)[0], providers[1]);
});
