// Unit tests for the New key form's body (#489): `npm test` (node:test)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    app_permissions,
    form_ready,
    key_body,
    site_lines
} from './key-body.js';

const form = over => ({
    name: 'Guestbook',
    access: 'read',
    all_tables: true,
    table_ids: [],
    perms: {},
    sites: '',
    limited: false,
    per_second: 5,
    burst: undefined,
    ...over
});

test('site_lines drops blanks and gives null for none', () => {
    assert.equal(site_lines(''), null);
    assert.equal(site_lines('  \n \n'), null);
    assert.deepEqual(
        site_lines(' https://a.com \n\nb.com, http://localhost:5173 '),
        ['https://a.com', 'b.com', 'http://localhost:5173']
    );
});

test('app_permissions follows the picked tables', () => {
    assert.deepEqual(
        app_permissions([3, 1], {
            1: { read: true, add: true },
            3: { add: true }
        }),
        [
            { table_id: 3, read: false, add: true },
            { table_id: 1, read: true, add: true }
        ]
    );
});

test('a read key: table ids or all, no permissions', () => {
    assert.deepEqual(key_body(form({ name: ' Site ' })), {
        name: 'Site',
        access: 'read',
        table_ids: null,
        permissions: null,
        allowed_origins: null,
        rate_limit_per_second: null,
        rate_limit_burst: null
    });
    const some = key_body(
        form({ all_tables: false, table_ids: [2], sites: 'x.com' })
    );
    assert.deepEqual(some.table_ids, [2]);
    assert.deepEqual(some.allowed_origins, ['x.com']);
});

test('an app key sends permissions, not table ids', () => {
    const body = key_body(
        form({
            access: 'app',
            all_tables: true,
            table_ids: [4],
            perms: { 4: { read: true, add: true } },
            sites: 'https://guestbook.example.com',
            limited: true,
            per_second: 2
        })
    );
    assert.equal(body.table_ids, null);
    assert.deepEqual(body.permissions, [
        { table_id: 4, read: true, add: true }
    ]);
    assert.deepEqual(body.allowed_origins, ['https://guestbook.example.com']);
    assert.equal(body.rate_limit_per_second, 2);
    assert.equal(body.rate_limit_burst, null);
});

test('form_ready', () => {
    assert.equal(form_ready(form()), true);
    assert.equal(form_ready(form({ name: ' ' })), false);
    assert.equal(form_ready(form({ all_tables: false })), false);
    assert.equal(form_ready(form({ access: 'app' })), false);
    assert.equal(
        form_ready(
            form({
                access: 'app',
                table_ids: [1],
                perms: { 1: { read: false, add: false } }
            })
        ),
        false
    );
    assert.equal(
        form_ready(
            form({
                access: 'app',
                table_ids: [1],
                perms: { 1: { read: false, add: true } }
            })
        ),
        true
    );
});
