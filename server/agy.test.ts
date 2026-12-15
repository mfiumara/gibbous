import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapUpdate, mapPermission, parseAgyModels, agyModelForEffort } from './agy.ts';

test('ACP updates map to timeline events', () => {
  assert.deepEqual(mapUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello' } }), [{ type: 'message.delta', payload: { text: 'Hello' } }]);
  assert.deepEqual(mapUpdate({ sessionUpdate: 'tool_call', toolCallId: '1', title: 'Run', rawInput: { command: 'pwd' } }), [{ type: 'tool.start', payload: { tool_id: '1', name: 'Run', args: { command: 'pwd' } } }]);
  assert.deepEqual(mapUpdate({ sessionUpdate: 'tool_call_update', toolCallId: '1', status: 'completed', rawOutput: 'ok' }), [{ type: 'tool.complete', payload: { tool_id: '1', result: 'ok' } }]);
});
test('permission choices keep exact ACP option ids and labels', () => {
  assert.deepEqual(mapPermission({ toolCall: { title: 'Run', rawInput: { command: 'pwd' } }, options: [{ optionId: 'yes', name: 'Allow once', kind: 'allow_once' }, { optionId: 'no', name: 'Deny', kind: 'reject_once' }] }), { tool_name: 'Run', command: 'pwd', description: 'Run', choices: ['yes', 'no'], optionLabels: { yes: 'Allow once', no: 'Deny' }, optionKinds: { yes: 'allow_once', no: 'reject_once' } });
});

test('agy models output parses to model ids', () => {
  assert.deepEqual(parseAgyModels('Fetching available models...\ngemini-4-neon-medium\tGemini 4 Neon (Medium)\ngemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)\n'), ['gemini-4-neon-medium', 'gemini-4-hydrogen-low']);
  assert.deepEqual(parseAgyModels('You are not logged into Antigravity.'), []);
});

test('the effort chip picks the matching agy model variant', () => {
  const all = ['claude-opus-5-5-low', 'claude-opus-5-5-medium', 'claude-opus-5-5-high', 'gemini-4-neon-xhigh'];
  assert.equal(agyModelForEffort('claude-opus-5-5-medium', 'high', all), 'claude-opus-5-5-high');
  assert.equal(agyModelForEffort('claude-opus-5-5-medium', 'xhigh', all), 'claude-opus-5-5-medium'); // no such variant
  assert.equal(agyModelForEffort('claude-opus-5-5-medium', undefined, all), 'claude-opus-5-5-medium');
});
