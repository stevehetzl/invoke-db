import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseArgs, readSettings, DEFAULT_BASE } from '../src/args.js';
import { buildRequest, MODEL, READ_TOOLS, WRITE_TOOLS } from '../src/request.js';

const KEY = 'idb_test_key_0123456789';

function build(write = false) {
  return buildRequest({
    base: 'https://api.invokedb.com/',
    invokedbKey: KEY,
    write,
    messages: [{ role: 'user', content: 'How many tickets are open?' }]
  });
}

test('the request has both halves of the MCP connector', () => {
  const req = build();
  assert.deepEqual(req.mcp_servers, [
    {
      type: 'url',
      url: 'https://api.invokedb.com/mcp',
      name: 'invokedb',
      authorization_token: KEY
    }
  ]);
  assert.equal(req.tools?.length, 1);
  const toolset = req.tools?.[0] as { type: string; mcp_server_name: string };
  assert.equal(toolset.type, 'mcp_toolset');
  assert.equal(toolset.mcp_server_name, 'invokedb');
});

test('the beta flags, model and fallback', () => {
  const req = build();
  assert.deepEqual(req.betas, ['mcp-client-2025-11-20', 'server-side-fallback-2026-07-01']);
  assert.equal(req.model, MODEL);
  assert.equal(req.model, 'claude-opus-5-5');
  assert.equal(req.fallbacks, 'default');
  assert.equal(req.stream, undefined);
});

test('the InvokeDB key is only in authorization_token', () => {
  const req = build(true);
  const json = JSON.stringify(req);
  assert.equal(json.split(KEY).length - 1, 1);
  const { mcp_servers, ...rest } = req;
  assert.ok(!JSON.stringify(rest).includes(KEY));
  assert.equal(mcp_servers?.[0].authorization_token, KEY);
});

test('read only by default: only the read tools are turned on', () => {
  const toolset = build().tools?.[0] as {
    default_config: { enabled: boolean };
    configs: Record<string, { enabled: boolean }>;
  };
  assert.deepEqual(toolset.default_config, { enabled: false });
  assert.deepEqual(Object.keys(toolset.configs).sort(), [...READ_TOOLS].sort());
  assert.match(build().system as string, /only read/);
});

test('--write adds the row tools, and nothing else', () => {
  const toolset = build(true).tools?.[0] as { configs: Record<string, { enabled: boolean }> };
  assert.deepEqual(Object.keys(toolset.configs).sort(), [...READ_TOOLS, ...WRITE_TOOLS].sort());
  assert.ok(!('create_table' in toolset.configs));
});

test('parseArgs', () => {
  assert.deepEqual(parseArgs(['How', 'many', 'tickets?']), {
    question: 'How many tickets?',
    interactive: false,
    write: false,
    help: false
  });
  assert.equal(parseArgs(['--write', 'Close it']).write, true);
  assert.equal(parseArgs(['-i']).interactive, true);
  assert.equal(parseArgs(['--help']).help, true);
  assert.throws(() => parseArgs([]), /question/);
  assert.throws(() => parseArgs(['--nope', 'x']), /Unknown option/);
});

test('readSettings', () => {
  assert.throws(() => readSettings({}), /INVOKEDB_API_KEY/);
  assert.deepEqual(readSettings({ INVOKEDB_API_KEY: KEY }), {
    base: DEFAULT_BASE,
    invokedbKey: KEY
  });
  assert.equal(
    readSettings({ INVOKEDB_API_KEY: KEY, INVOKEDB_BASE: 'https://db.example.com/' }).base,
    'https://db.example.com'
  );
  assert.throws(
    () => readSettings({ INVOKEDB_API_KEY: KEY, INVOKEDB_BASE: 'http://127.0.0.1:8001' }),
    /https/
  );
});
