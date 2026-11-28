import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatBlocks, redact, stopProblem, toolCallCount, RESULT_CHARS } from '../src/print.js';
import { answered, refused } from './fixtures.js';

test('prints every MCP tool call with its arguments and a short result, in order', () => {
  const lines = formatBlocks(answered.content);
  assert.deepEqual(lines, [
    "I'll look at the tables first.",
    '',
    '→ list_tables {}',
    '  ← { "tables": [ { "name": "Customers", "rows": 40 }, { "name": "Tickets", "rows": 120 }, { "name": "Comments", "rows": 310 } ] }',
    '→ count_rows {"table":"Tickets","filters":[{"field":"priority","op":"eq","value":"urgent"},{"field":"status","op":"eq","value":"open"}]}',
    '  ← {"count": 3}',
    '→ query_rows {"table":"Tikets"}',
    '  ✗ error: No table named Tikets',
    '',
    'There are **3** urgent open tickets.'
  ]);
  assert.equal(toolCallCount(answered.content), 3);
});

test('a result is flattened to one line and cut short', () => {
  const long = 'x '.repeat(500);
  const lines = formatBlocks([
    { type: 'mcp_tool_result', tool_use_id: 't', is_error: false, content: long }
  ]);
  assert.equal(lines.length, 1);
  assert.ok(lines[0].length <= RESULT_CHARS + 4);
  assert.ok(lines[0].endsWith('…'));
  assert.ok(!lines[0].includes('\n'));
});

test('the MCP tool listing is not printed', () => {
  assert.ok(formatBlocks(answered.content).every(l => !l.includes('mcp_tool_listing')));
});

test('a fallback block says which model answers', () => {
  const lines = formatBlocks([
    {
      type: 'fallback',
      from: { model: 'claude-opus-5-5' },
      to: { model: 'claude-sonnet-5-5' },
      trigger: { type: 'refusal' }
    } as never
  ]);
  assert.deepEqual(lines, ['(claude-opus-5-5 declined; claude-sonnet-5-5 answers from here)']);
});

test('a refusal is reported before the content is read', () => {
  assert.equal(stopProblem(refused), 'Claude declined to answer this question (cyber).');
  assert.equal(stopProblem(answered), null);
  assert.equal(stopProblem({ stop_reason: 'pause_turn', stop_details: null }), null);
  assert.match(stopProblem({ stop_reason: 'max_tokens', stop_details: null }) ?? '', /cut off/);
});

test('redact removes the keys from an error message', () => {
  assert.equal(
    redact('bad token sk-123 for idb_456', ['sk-123', 'idb_456', '']),
    'bad token [redacted] for [redacted]'
  );
});
