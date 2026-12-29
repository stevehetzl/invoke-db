// The home page's fetch examples (#551): what each one sends, and that it fits a phone.
// `npm test` (node:test). scripts/api-smoke.mjs runs them against a backend.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as samples from './code-samples.js';

const API = 'https://api.invokedb.com/api/v1';
const ID = '5eb95a3ec49a22205bc36273';
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

// Runs a sample with a stand-in fetch and returns the one request it made
async function sent(code) {
    const calls = [];
    await new AsyncFunction('fetch', code)(async (url, options) => {
        calls.push({ url, ...options, body: JSON.parse(options.body) });
        return { json: async () => ({ data: [], next_cursor: null }) };
    });
    assert.equal(calls.length, 1);
    return calls[0];
}

const EXPECTED = {
    create: [
        'POST',
        'create',
        [{ first_name: 'Malcolm', last_name: 'Reynolds' }]
    ],
    search: [
        'POST',
        'query',
        {
            filters: [{ column: 'first_name', op: 'eq', value: 'River' }],
            limit: 10
        }
    ],
    update: [
        'PUT',
        'update',
        [{ _id: ID, first_name: 'River', last_name: 'Tam' }]
    ],
    remove: ['POST', 'delete', [ID]]
};

for (const [name, [method, action, body]] of Object.entries(EXPECTED)) {
    test(`the ${name} example calls /${action} on the public API`, async () => {
        const call = await sent(samples[name]);
        assert.equal(call.url, `${API}/${action}?table=contacts`);
        assert.equal(call.method, method);
        assert.deepEqual(call.headers, {
            Authorization: 'Bearer your_api_key',
            'Content-Type': 'application/json'
        });
        assert.deepEqual(call.body, body);
    });
}

test('the examples are narrow enough for a phone', () => {
    // 39 characters of 12px monospace fit a 320px screen (.home-page .examples code)
    for (const [name, code] of Object.entries(samples)) {
        for (const line of code.split('\n')) {
            assert.ok(line.length <= 39, `${name}: ${line}`);
        }
    }
});
