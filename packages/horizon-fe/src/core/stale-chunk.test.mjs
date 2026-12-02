// Unit tests for the stale-chunk reload rules (#372, #478): `npm test` (node:test)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    MAX_RELOADS,
    RELOAD_WINDOW_MS,
    after_reload,
    chunk_of,
    is_chunk_error,
    may_reload,
    parse_state
} from './stale-chunk.js';

const HOME = 'https://invokedb.com/assets/home-Carb3N0Y.js';
const ACCOUNT = 'https://invokedb.com/assets/account-Ab12Cd34.js';
const fetch_error = url =>
    new TypeError(`Failed to fetch dynamically imported module: ${url}`);

/** Stores and reads back the state, as a reload would. */
const reload = (state, chunk, now) =>
    parse_state(JSON.stringify(after_reload(state, chunk, now)));

test('recognises chunk errors from each browser and Vite', () => {
    assert.ok(is_chunk_error(fetch_error(HOME)));
    assert.ok(
        is_chunk_error(
            new TypeError('error loading dynamically imported module')
        )
    );
    assert.ok(
        is_chunk_error(new TypeError('Importing a module script failed.'))
    );
    assert.ok(
        is_chunk_error(new Error('Unable to preload CSS for /assets/a.css'))
    );
    assert.ok(
        !is_chunk_error(new Error('Cannot read properties of undefined'))
    );
    assert.ok(!is_chunk_error(undefined));
});

test('names the chunk from the message, else the fallback', () => {
    assert.equal(chunk_of(fetch_error(HOME), 'x'), HOME);
    assert.equal(
        chunk_of(new Error('Unable to preload CSS for /assets/a-1.css'), 'x'),
        '/assets/a-1.css'
    );
    assert.equal(
        chunk_of(new TypeError('Importing a module script failed.'), '/db'),
        '/db'
    );
    assert.equal(chunk_of(undefined, '/db'), '/db');
});

test('a first failure reloads', () => {
    assert.ok(may_reload(null, HOME, 1000));
});

test('a transient failure that a reload fixes is not reported', () => {
    // The chunk fails, the page reloads, and the chunk fails again straight after (the network
    // still coming back): a second reload, not a report
    const now = 1_000_000;
    const first = reload(null, HOME, now);
    assert.ok(may_reload(first, HOME, now + 2000));
});

test('another chunk failing soon after a reload gets its own reload (#478)', () => {
    // Before #478, any reload blocked every other for RELOAD_WINDOW_MS, so this was reported
    const now = 1_000_000;
    const state = reload(null, ACCOUNT, now);
    assert.ok(may_reload(state, HOME, now + 3000));
});

test('a chunk that still fails after its reloads is not reloaded again', () => {
    let now = 1_000_000;
    let state = null;
    for (let i = 0; i < MAX_RELOADS; i++) {
        assert.ok(may_reload(state, HOME, now), `reload ${i + 1}`);
        state = reload(state, HOME, now);
        now += 3000;
    }
    // Its error goes through (and is reported, once: error-report.js sends each error once)
    assert.ok(!may_reload(state, HOME, now));
    // Other chunks still may
    assert.ok(may_reload(state, ACCOUNT, now));
});

test('reloads more than the window apart start over', () => {
    let now = 1_000_000;
    let state = null;
    for (let i = 0; i < MAX_RELOADS; i++) state = reload(state, HOME, now);
    assert.ok(!may_reload(state, HOME, now + RELOAD_WINDOW_MS - 1));
    now += RELOAD_WINDOW_MS;
    assert.ok(may_reload(state, HOME, now));
    assert.deepEqual(after_reload(state, HOME, now).tries, { [HOME]: 1 });
});

test('a clock gone backwards counts as outside the window', () => {
    let state = null;
    for (let i = 0; i < MAX_RELOADS; i++) state = reload(state, HOME, 5000);
    assert.ok(may_reload(state, HOME, 4000));
});

test('reads the stored value, old or unreadable', () => {
    assert.equal(parse_state(null), null);
    assert.equal(parse_state(''), null);
    assert.equal(parse_state('{not json'), null);
    assert.equal(parse_state('{"at":"x","tries":{}}'), null);
    assert.equal(parse_state('0'), null);
    // Before #478: the time of the last reload
    assert.deepEqual(parse_state('12345'), { at: 12345, tries: {} });
    assert.ok(may_reload(parse_state('12345'), HOME, 12345 + 1000));
});
