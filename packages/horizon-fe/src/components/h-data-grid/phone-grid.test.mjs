// Unit tests for the grid on a phone (#511): `npm test` (node:test)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    PHONE_MIN_COL_WIDTH,
    date_input_value,
    from_input,
    phone_col_defs,
    search_filter,
    sheet_changes,
    sheet_draft,
    sheet_fields,
    to_input
} from './phone-grid.js';

const DEFS = [
    { field: 'row_num', headerName: 'Row', width: 70 },
    { field: 'f1', headerName: 'Name', col_type: 'string', width: 80 },
    { field: 'f2', headerName: 'Age', col_type: 'number' },
    { field: 'f3', headerName: 'Born', col_type: 'date' },
    {
        field: 'f4',
        headerName: 'Team',
        col_type: 'link',
        link_table_id: 7,
        link_display_field: 'f1'
    },
    { field: 'f5', headerName: 'Notes' }
];

test('phone: the Row column is hidden and the first column pinned', () => {
    const defs = phone_col_defs(DEFS, { phone: true });
    assert.equal(defs[0].hide, true);
    assert.equal(defs[1].pinned, 'left');
    assert.ok(defs.slice(2).every(d => d.pinned === null));
    assert.ok(defs.slice(1).every(d => d.minWidth === PHONE_MIN_COL_WIDTH));
    assert.equal(defs[0].minWidth, undefined);
    assert.ok(defs.every(d => d.floatingFilter === false));
    // The saved width stays; minWidth is what widens it
    assert.equal(defs[1].width, 80);
    // The input isn't changed
    assert.equal(DEFS[1].pinned, undefined);
});

test('phone: a column a view hides is never the pinned one', () => {
    const defs = phone_col_defs(DEFS, { phone: true, hidden: new Set(['f1']) });
    assert.equal(defs[1].pinned, null);
    assert.equal(defs[2].pinned, 'left');
});

test('desktop undoes the phone layout', () => {
    const phone = phone_col_defs(DEFS, { phone: true });
    const desk = phone_col_defs(phone, { phone: false });
    assert.equal(desk[0].hide, false);
    desk.slice(1).forEach(d => {
        assert.ok(!d.pinned);
        assert.equal(d.minWidth, undefined);
        assert.equal(d.lockPinned, undefined);
    });
    desk.forEach(d => assert.equal(d.floatingFilter, undefined));
});

test('sheet fields: every column but Row, with its input type', () => {
    const fields = sheet_fields(DEFS);
    assert.deepEqual(
        fields.map(f => [f.field, f.label, f.type]),
        [
            ['f1', 'Name', 'string'],
            ['f2', 'Age', 'number'],
            ['f3', 'Born', 'date'],
            ['f4', 'Team', 'link'],
            ['f5', 'Notes', 'string']
        ]
    );
    assert.equal(fields[3].link_table_id, 7);
    assert.equal(
        sheet_fields([
            { field: 'b', headerName: 'Done', col_type: 'boolean' }
        ])[0].type,
        'boolean'
    );
});

test('inputs: to and from', () => {
    const [name, age, born, team] = sheet_fields(DEFS);
    assert.equal(to_input(name, null), '');
    assert.equal(to_input(age, 42), '42');
    assert.equal(to_input(team, null).length, 0);
    assert.equal(from_input(name, '  '), null);
    assert.equal(from_input(name, 'Ann'), 'Ann');
    assert.equal(from_input(age, '4.5'), 4.5);
    assert.equal(from_input(age, 'abc'), 'abc');
    assert.equal(from_input(age, ''), null);
    assert.equal(from_input(team, []), null);
    assert.deepEqual(from_input(team, ['a']), ['a']);
    assert.equal(
        to_input(born, '2020-01-02T03:04:05.678Z'),
        '2020-01-02T03:04:05'
    );
    assert.equal(
        from_input(born, '2020-01-02T03:04:05'),
        '2020-01-02T03:04:05.000Z'
    );
    // Without seconds (Safari)
    assert.equal(
        from_input(born, '2020-01-02T03:04'),
        '2020-01-02T03:04:00.000Z'
    );
    assert.equal(date_input_value('not a date'), '');
    const done = { field: 'b', label: 'Done', type: 'boolean' };
    assert.equal(to_input(done, true), true);
    assert.equal(to_input(done, null), false);
    assert.equal(from_input(done, true), true);
});

test('changes: only what was changed, dates keep their milliseconds', () => {
    const fields = sheet_fields(DEFS);
    const row = {
        _id: 'x',
        f1: 'Ann',
        f2: 3,
        f3: '2020-01-02T03:04:05.678Z',
        f4: ['a'],
        f5: null
    };
    const draft = sheet_draft(fields, row);
    assert.deepEqual(sheet_changes(fields, row, draft), {});
    draft.f1 = 'Bea';
    draft.f2 = '';
    draft.f4 = ['a', 'b'];
    assert.deepEqual(sheet_changes(fields, row, draft), {
        f1: 'Bea',
        f2: null,
        f4: ['a', 'b']
    });
});

test('a new row: only the filled fields', () => {
    const fields = sheet_fields(DEFS);
    const draft = sheet_draft(fields, null);
    draft.f1 = 'New';
    draft.f2 = '7';
    assert.deepEqual(sheet_changes(fields, null, draft), { f1: 'New', f2: 7 });
});

test('search: any text column contains the words, ignoring case', () => {
    assert.equal(search_filter(DEFS, '  '), null);
    assert.deepEqual(search_filter(DEFS, ' ann '), {
        f1: {
            value: 'ann',
            type: 'contains',
            col_type: 'string',
            case: 'insensitive'
        },
        f5: {
            value: 'ann',
            type: 'contains',
            col_type: 'string',
            case: 'insensitive'
        }
    });
    assert.equal(search_filter([DEFS[0], DEFS[2]], 'x'), null);
});
