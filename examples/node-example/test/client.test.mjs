// The built client against a stubbed fetch, so no backend is needed: `npm test` (or
// `npm run build`, which runs these after compiling).
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { InvokeDBClient, InvokeDBError } from '../dist/es/index.js';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

// Answers every request with one (status, body) and records what was sent
function stubFetch(status, body) {
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url: new URL(url), ...init });
    return new Response(JSON.stringify(body), { status });
  };
  return requests;
}

const table = () =>
  new InvokeDBClient({
    apiKey: 'key123',
    baseUrl: 'http://stub.invalid/api/v1/'
  }).table('wine reviews');

test('aggregate() posts the query to /aggregate', async () => {
  const answer = {
    data: [{ group: { country: 'France' }, values: { count: 2 } }],
    truncated: false
  };
  const requests = stubFetch(200, answer);
  const query = {
    filters: [{ column: 'points', op: 'gte', value: 90 }],
    group_by: ['country', { column: 'tasted', by: 'month' }],
    aggregates: [{ op: 'count' }, { op: 'avg', column: 'price' }],
    order: 'group',
    limit: 5
  };

  assert.deepEqual(await table().aggregate(query), answer);
  assert.equal(requests.length, 1);
  const [sent] = requests;
  assert.equal(sent.method, 'POST');
  assert.equal(sent.url.pathname, '/api/v1/aggregate');
  assert.equal(sent.url.searchParams.get('table'), 'wine reviews');
  assert.equal(sent.headers.Authorization, 'Bearer key123');
  assert.equal(sent.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(sent.body), query);
});

test('aggregate() throws an InvokeDBError when refused', async () => {
  const body = { statusCode: 400, message: 'sum only works on number columns' };
  stubFetch(400, body);

  await assert.rejects(
    table().aggregate({ aggregates: [{ op: 'sum', column: 'title' }] }),
    err => {
      assert.ok(err instanceof InvokeDBError);
      assert.equal(err.message, body.message);
      assert.equal(err.status, 400);
      assert.deepEqual(err.body, body);
      return true;
    }
  );
});
