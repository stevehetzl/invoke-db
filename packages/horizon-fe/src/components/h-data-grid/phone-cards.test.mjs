// Unit tests for a table's cards on a phone (#512): `npm test` (node:test)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    CARD_VALUE_MAX,
    card_columns,
    card_sort_options,
    card_value,
    cut_text,
    parse_card_sort,
    phone_layout_key,
    read_phone_layout,
    row_card,
    write_phone_layout
} from './phone-cards.js';

const DEFS = [
    { field: 'row_num', headerName: 'Row' },
    { field: 'f1', headerName: 'Name', col_type: 'string' },
    { field: 'f2', headerName: 'Age', col_type: 'number' },
    { field: 'f3', headerName: 'Born', col_type: 'date' },
    { field: 'f4', headerName: 'Team', col_type: 'link', link_table_id: 7 },
    { field: 'f5', headerName: 'Active', col_type: 'boolean' },
    { field: 'f6', headerName: 'Notes' }
];

/** A Storage stand-in */
function memory_storage() {
    /** @type {Map<string, string>} */
    const items = new Map();
    return {
        /** @param {string} k */
        getItem: k => (items.has(k) ? items.get(k) : null),
        /** @param {string} k @param {string} v */
        setItem: (k, v) => void items.set(k, v)
    };
}

test('card_columns leaves out the Row column and the hidden ones', () => {
    assert.deepEqual(
        card_columns(DEFS, new Set(['f2'])).map(d => d.field),
        ['f1', 'f3', 'f4', 'f5', 'f6']
    );
});

test('cut_text cuts long values with an ellipsis and flattens line breaks', () => {
    assert.equal(cut_text('a\nb  c'), 'a b c');
    const long = 'x'.repeat(CARD_VALUE_MAX + 10);
    const cut = cut_text(long);
    assert.equal(cut.length, CARD_VALUE_MAX);
    assert.ok(cut.endsWith('…'));
    assert.equal(cut_text('x'.repeat(CARD_VALUE_MAX)).length, CARD_VALUE_MAX);
});

test('card_value: empty is null; dates, checkboxes and links read as text', () => {
    assert.equal(card_value(DEFS[1], null), null);
    assert.equal(card_value(DEFS[1], ''), null);
    assert.equal(card_value(DEFS[1], '   '), null);
    assert.equal(card_value(DEFS[2], 0), '0');
    assert.equal(
        card_value(DEFS[3], '2020-01-02T15:04:05.000Z'),
        '2020-01-02 03:04:05 PM'
    );
    assert.equal(card_value(DEFS[5], true), 'Yes');
    assert.equal(card_value(DEFS[5], false), 'No');
    assert.equal(card_value(DEFS[4], []), null);
    assert.equal(
        card_value(DEFS[4], ['a', 'b'], { f4: { a: 'Red team' } }),
        'Red team, b'
    );
});

test('row_card: the first column is the title, then up to four lines without the empty ones', () => {
    const row = {
        row_num: 3,
        f1: 'alice',
        f2: 30,
        f3: null,
        f4: ['t1'],
        f5: true,
        f6: 'not shown: fifth after the title'
    };
    const card = row_card(DEFS, row, { link_labels: { f4: { t1: 'Blue' } } });
    assert.equal(card.title, 'alice');
    assert.deepEqual(card.lines, [
        { label: 'Age', value: '30' },
        { label: 'Team', value: 'Blue' },
        { label: 'Active', value: 'Yes' }
    ]);
});

test('row_card follows the view: hidden columns are left out, the next shown one is the title', () => {
    const row = { row_num: 1, f1: 'alice', f2: 30, f6: 'hello' };
    const card = row_card(DEFS, row, { hidden: new Set(['f1']) });
    assert.equal(card.title, '30');
    // Born, Team and Active are empty; Notes is the fourth column after the title
    assert.deepEqual(card.lines, [{ label: 'Notes', value: 'hello' }]);
});

test('row_card: an empty title reads as the row number', () => {
    assert.equal(row_card(DEFS, { row_num: 7, f1: '' }).title, 'Row 7');
    assert.equal(row_card(DEFS, { f1: null }).title, 'Row');
});

test('card_sort_options: each sortable column both ways, links left out', () => {
    const options = card_sort_options(DEFS);
    assert.equal(options[0].value, '');
    const values = options.map(o => o.value);
    assert.ok(values.includes('f1:asc') && values.includes('f1:desc'));
    assert.ok(values.includes('f2:desc'));
    assert.ok(!values.some(v => v.startsWith('f4:')));
    assert.ok(!values.some(v => v.startsWith('row_num:')));
    assert.equal(
        options.find(o => o.value === 'f2:asc').label,
        'Age, low → high'
    );
    assert.equal(options.find(o => o.value === 'f1:desc').label, 'Name, Z → A');
});

test('parse_card_sort', () => {
    assert.deepEqual(parse_card_sort('f2:desc'), { field: 'f2', dir: 'desc' });
    assert.equal(parse_card_sort(''), null);
    assert.equal(parse_card_sort('f2:up'), null);
});

test('the Grid | Cards choice: Cards by default, kept per table', () => {
    const storage = memory_storage();
    assert.equal(read_phone_layout(storage, 5), 'cards');
    write_phone_layout(storage, 5, 'grid');
    assert.equal(read_phone_layout(storage, 5), 'grid');
    assert.equal(read_phone_layout(storage, 6), 'cards');
    assert.equal(storage.getItem(phone_layout_key(5)), 'grid');
    storage.setItem(phone_layout_key(6), 'junk');
    assert.equal(read_phone_layout(storage, 6), 'cards');
});

test('the Grid | Cards choice survives a storage that refuses', () => {
    const broken = {
        getItem: () => {
            throw new Error('denied');
        },
        setItem: () => {
            throw new Error('denied');
        }
    };
    assert.equal(read_phone_layout(broken, 1), 'cards');
    assert.doesNotThrow(() => write_phone_layout(broken, 1, 'grid'));
    assert.equal(read_phone_layout(null, 1), 'cards');
});
