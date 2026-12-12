// Unit tests for the phone's drill-down (#510): `npm test` (node:test)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    count_tables,
    find_item,
    level_query,
    list_entries,
    parent_level,
    parse_id,
    phone_location,
    query_is_stale,
    row_actions
} from './drill-down.js';

const TREE = [
    {
        id: 1,
        name: 'Support desk with a very long folder name',
        type: 'dir',
        parent_id: null,
        children: [
            { id: 11, name: 'Tickets', type: 'file', parent_id: 1 },
            { id: 12, name: 'Agents', type: 'file', parent_id: 1 }
        ]
    },
    { id: 2, name: 'Empty', type: 'dir', parent_id: null, children: [] },
    {
        id: 3,
        name: 'Customers',
        type: 'file',
        parent_id: null,
        status: 'PENDING'
    }
];

test('parse_id takes positive whole numbers only', () => {
    assert.equal(parse_id('12'), 12);
    assert.equal(parse_id(12), 12);
    assert.equal(parse_id(['7', '8']), 7);
    for (const bad of [undefined, null, '', '0', '-1', '1.5', 'abc', '1e3']) {
        assert.equal(parse_id(bad), null, String(bad));
    }
});

test('find_item finds items at any depth', () => {
    assert.equal(find_item(TREE, 12)?.name, 'Agents');
    assert.equal(find_item(TREE, 3)?.name, 'Customers');
    assert.equal(find_item(TREE, 99), null);
    assert.equal(find_item(TREE, null), null);
});

test('count_tables counts the tables in a folder', () => {
    assert.equal(count_tables(TREE[0]), 2);
    assert.equal(count_tables(TREE[1]), 0);
    assert.equal(
        count_tables({
            id: 5,
            name: 'Nested',
            type: 'dir',
            children: [TREE[0], { id: 6, name: 'T', type: 'file' }]
        }),
        3
    );
});

test('phone_location reads the levels from the query', () => {
    assert.equal(phone_location(TREE, {}).level, 'top');

    const folder = phone_location(TREE, { folder: '1' });
    assert.equal(folder.level, 'folder');
    assert.equal(folder.folder?.id, 1);

    const nested = phone_location(TREE, { table: '11' });
    assert.equal(nested.level, 'table');
    assert.equal(nested.table?.id, 11);
    assert.equal(nested.folder?.id, 1);

    const top_table = phone_location(TREE, { table: '3' });
    assert.equal(top_table.level, 'table');
    assert.equal(top_table.folder, null);
});

test('phone_location falls back when an id is gone or the wrong kind', () => {
    assert.equal(phone_location(TREE, { table: '99' }).level, 'top');
    assert.equal(phone_location(TREE, { folder: '99' }).level, 'top');
    // A folder's id as a table goes to that folder's list instead
    assert.equal(
        phone_location(TREE, { table: '1', folder: '1' }).level,
        'folder'
    );
    // A table's id as a folder is no folder
    assert.equal(phone_location(TREE, { folder: '3' }).level, 'top');
});

test('list_entries lists a level with each folder’s table count', () => {
    assert.deepEqual(list_entries(TREE, null), [
        {
            id: 1,
            name: 'Support desk with a very long folder name',
            type: 'dir',
            status: null,
            count: 2
        },
        { id: 2, name: 'Empty', type: 'dir', status: null, count: 0 },
        {
            id: 3,
            name: 'Customers',
            type: 'file',
            status: 'PENDING',
            count: null
        }
    ]);
    assert.deepEqual(
        list_entries(TREE, TREE[0]).map(e => e.name),
        ['Tickets', 'Agents']
    );
    assert.deepEqual(list_entries([], null), []);
});

test('level_query sets one level and keeps other keys', () => {
    assert.deepEqual(level_query({ x: 'y', table: '3' }, { folder: 1 }), {
        x: 'y',
        folder: '1'
    });
    assert.deepEqual(level_query({ folder: '1' }, { table: 11 }), {
        table: '11'
    });
    assert.deepEqual(level_query({ folder: '1' }, { folder: null }), {});
});

test('parent_level goes up one level', () => {
    assert.deepEqual(parent_level(phone_location(TREE, { table: '11' })), {
        folder: 1
    });
    assert.deepEqual(parent_level(phone_location(TREE, { table: '3' })), {
        folder: null
    });
    assert.deepEqual(parent_level(phone_location(TREE, { folder: '1' })), {
        folder: null
    });
});

test('row_actions: tables can move, folders can’t', () => {
    const commands = (/** @type {import('./drill-down.js').PhoneEntry} */ e) =>
        row_actions(e).map(a => a.command);
    const top = list_entries(TREE, null);
    const in_folder = list_entries(TREE, TREE[0]);
    const by_id = (/** @type {number} */ id) =>
        /** @type {import('./drill-down.js').PhoneEntry} */ (
            [...top, ...in_folder].find(e => e.id === id)
        );
    assert.deepEqual(commands(by_id(3)), ['rename', 'move', 'delete']);
    assert.deepEqual(commands(by_id(11)), ['rename', 'move', 'delete']);
    assert.deepEqual(commands(by_id(1)), ['rename', 'delete']);
    assert.deepEqual(commands(by_id(2)), ['rename', 'delete']);
});

test('query_is_stale spots URLs the page can’t show as they are', () => {
    const check = (/** @type {Record<string, string>} */ q) =>
        query_is_stale(q, phone_location(TREE, q));
    assert.equal(check({}), false);
    assert.equal(check({ folder: '1' }), false);
    assert.equal(check({ table: '11' }), false);
    assert.equal(check({ table: '99' }), true);
    assert.equal(check({ folder: 'abc' }), true);
    assert.equal(check({ table: '1', folder: '1' }), true);
});
