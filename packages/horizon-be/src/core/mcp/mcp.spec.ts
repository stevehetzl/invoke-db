import {
    agent_view_answer,
    APP_KEY_REFUSAL,
    check_arguments,
    check_view_args,
    conversion_refusal,
    handle_body,
    handle_message,
    INSTRUCTIONS,
    JSONRPC_ERRORS,
    listed_tool,
    loss_example,
    lost_in_conversion,
    MAX_COLUMNS_PER_CALL,
    MAX_ROWS_PER_CALL,
    McpContext,
    negotiate_version,
    new_column_docs,
    PROTOCOL_VERSIONS,
    read_only_refusal,
    SCHEMA_TOOLS,
    table_limited_refusal,
    TOOLS,
    tool_result,
    tools_for
} from './mcp';

const tool = (name: string) => TOOLS.find(t => t.name === name)!;

function ctx(
    access: 'read' | 'read_write' | 'app' = 'read_write',
    answer = { value: { ok: true } }
) {
    const calls: { name: string; args: Record<string, unknown> }[] = [];
    const c: McpContext = {
        access,
        run_tool: async (name, args) => {
            calls.push({ name, args });
            return answer;
        }
    };
    return { c, calls };
}

const call = (name: string, args?: unknown, id: number | string = 1) => ({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name, arguments: args }
});

describe('mcp: tools', () => {
    it('a read key sees only the tools that read', () => {
        expect(tools_for('read').map(t => t.name)).toEqual([
            'list_tables',
            'describe_table',
            'query_rows',
            'count_rows',
            'aggregate_rows',
            'list_views',
            'query_view'
        ]);
        expect(tools_for('read_write').map(t => t.name)).toEqual([
            'list_tables',
            'describe_table',
            'query_rows',
            'count_rows',
            'aggregate_rows',
            'list_views',
            'query_view',
            'create_rows',
            'update_rows',
            'delete_rows',
            'create_table',
            'create_folder',
            'add_columns',
            'rename_table',
            'move_table',
            'update_columns',
            'delete_columns',
            'create_app_key'
        ]);
    });

    it('an app key sees the read tools and create_rows (#486)', () => {
        expect(tools_for('app').map(t => t.name)).toEqual([
            'list_tables',
            'describe_table',
            'query_rows',
            'count_rows',
            'aggregate_rows',
            'list_views',
            'query_view',
            'create_rows'
        ]);
        expect(listed_tool(tool('create_rows'))).not.toHaveProperty('app_key');
    });

    it('create_app_key is a schema write tool (#486)', () => {
        expect(tool('create_app_key').write).toBe(true);
        expect(SCHEMA_TOOLS).toContain('create_app_key');
    });

    it('move_table is a schema write tool (#484)', () => {
        const move = tool('move_table');
        expect(move.write).toBe(true);
        expect(SCHEMA_TOOLS).toContain('move_table');
        expect(move.annotations.readOnlyHint).toBe(false);
        expect(move.annotations.destructiveHint).toBe(false);
        expect(INSTRUCTIONS).toMatch(/move_table/);
        expect(table_limited_refusal('key')).toMatch(/move tables/);
        expect(table_limited_refusal('app')).toMatch(/move tables/);
    });

    it('delete_columns is a destructive schema write tool (#461)', () => {
        const del = tool('delete_columns');
        expect(del.write).toBe(true);
        expect(SCHEMA_TOOLS).toContain('delete_columns');
        expect(del.annotations.readOnlyHint).toBe(false);
        expect(del.annotations.destructiveHint).toBe(true);
        expect(INSTRUCTIONS).toMatch(/delete_columns/);
        expect(table_limited_refusal('key')).toMatch(/delete columns/);
        expect(table_limited_refusal('app')).toMatch(/delete columns/);
    });

    it('rename_table and update_columns are schema write tools (#457)', () => {
        for (const name of ['rename_table', 'update_columns']) {
            expect(tool(name).write).toBe(true);
            expect(SCHEMA_TOOLS).toContain(name);
            expect(tool(name).annotations.readOnlyHint).toBe(false);
        }
        expect(tool('rename_table').annotations.destructiveHint).toBe(false);
        // A type change can leave cells empty (with allow_empty)
        expect(tool('update_columns').annotations.destructiveHint).toBe(true);
        expect(INSTRUCTIONS).toMatch(/rename_table/);
        expect(INSTRUCTIONS).toMatch(/update_columns/);
    });

    it('annotations: reads are read-only, delete is destructive', () => {
        expect(tool('query_rows').annotations.readOnlyHint).toBe(true);
        expect(tool('create_rows').annotations.destructiveHint).toBe(false);
        expect(tool('delete_rows').annotations.destructiveHint).toBe(true);
    });
});

describe('mcp: check_arguments', () => {
    it('accepts a table name or id', () => {
        expect(check_arguments(tool('describe_table'), { table: 'people' })).toBeNull();
        expect(check_arguments(tool('describe_table'), { table: 12 })).toBeNull();
        expect(check_arguments(tool('describe_table'), { table: '' })).toMatch(/table/);
        expect(check_arguments(tool('describe_table'), { table: 1.5 })).toMatch(/table/);
        expect(check_arguments(tool('describe_table'), {})).toBe('table is required');
    });

    it('refuses unknown arguments and non-objects', () => {
        expect(check_arguments(tool('list_tables'), undefined)).toBeNull();
        expect(check_arguments(tool('list_tables'), { x: 1 })).toMatch(/unknown argument: x/);
        expect(check_arguments(tool('list_tables'), [])).toMatch(/object/);
        expect(check_arguments(tool('query_rows'), { table: 't', explain: true })).toMatch(
            /unknown argument: explain/
        );
    });

    it('checks rows and ids', () => {
        const create = tool('create_rows');
        expect(check_arguments(create, { table: 't', rows: [{ Name: 'a' }] })).toBeNull();
        expect(check_arguments(create, { table: 't', rows: [] })).toMatch(/non-empty/);
        expect(check_arguments(create, { table: 't', rows: [1] })).toMatch(/object/);
        expect(check_arguments(create, { table: 't', rows: [{ _id: 'x' }] })).toMatch(/_id/);
        const many = Array.from({ length: MAX_ROWS_PER_CALL + 1 }, () => ({ a: 1 }));
        expect(check_arguments(create, { table: 't', rows: many })).toMatch(/at most/);

        const update = tool('update_rows');
        expect(
            check_arguments(update, { table: 't', rows: [{ _id: 'a1', Name: 'b' }] })
        ).toBeNull();
        expect(check_arguments(update, { table: 't', rows: [{ Name: 'b' }] })).toMatch(/_id/);

        const del = tool('delete_rows');
        expect(check_arguments(del, { table: 't', ids: ['a1'] })).toBeNull();
        expect(check_arguments(del, { table: 't', ids: [1] })).toMatch(/string/);
    });

    it("checks create_table's name, folder and columns", () => {
        const create = tool('create_table');
        const cols = [
            { name: 'Name', type: 'string' },
            { name: 'Age', type: 'number' },
            { name: 'Joined', type: 'date' }
        ];
        expect(check_arguments(create, { name: 'people', columns: cols })).toBeNull();
        expect(
            check_arguments(create, { name: 'people', folder: 'crm', columns: cols })
        ).toBeNull();
        expect(check_arguments(create, { name: 'people', folder: 3, columns: cols })).toBeNull();
        expect(check_arguments(create, { columns: cols })).toBe('name is required');
        expect(check_arguments(create, { name: 'people' })).toBe('columns is required');
        // Spaces between words are fine, at the ends they're trimmed (#527)
        expect(check_arguments(create, { name: 'my people', columns: cols })).toBeNull();
        expect(check_arguments(create, { name: ' my people ', columns: cols })).toBeNull();
        expect(check_arguments(create, { name: '   ', columns: cols })).toMatch(
            /letters, digits, spaces, - and _/
        );
        expect(check_arguments(create, { name: 'my.people', columns: cols })).toMatch(/name/);
        expect(check_arguments(create, { name: 'x'.repeat(151), columns: cols })).toMatch(
            /at most 150/
        );
        expect(check_arguments(create, { name: 'p', folder: '', columns: cols })).toMatch(/folder/);
        expect(check_arguments(create, { name: 'p', folder: 1.5, columns: cols })).toMatch(
            /folder/
        );
        expect(check_arguments(create, { name: 'p', columns: cols, table: 't' })).toMatch(
            /unknown argument: table/
        );
    });

    it("checks create_folder's name (#357)", () => {
        const create = tool('create_folder');
        expect(create.write).toBe(true);
        expect(check_arguments(create, { name: 'agent-evals' })).toBeNull();
        expect(check_arguments(create, {})).toBe('name is required');
        expect(check_arguments(create, { name: 'my evals' })).toBeNull();
        expect(check_arguments(create, { name: ' ' })).toMatch(/name/);
        expect(check_arguments(create, { name: 'my/evals' })).toMatch(/name/);
        expect(check_arguments(create, { name: 'x'.repeat(151) })).toMatch(/at most 150/);
        expect(check_arguments(create, { name: 'a', folder: 'b' })).toMatch(
            /unknown argument: folder/
        );
    });

    it('checks the columns of create_table and add_columns', () => {
        for (const t of [tool('create_table'), tool('add_columns')]) {
            const args = (columns: unknown) =>
                t.name === 'create_table' ? { name: 'p', columns } : { table: 'p', columns };
            expect(check_arguments(t, args([{ name: 'A', type: 'string' }]))).toBeNull();
            expect(check_arguments(t, args([]))).toMatch(/non-empty/);
            expect(check_arguments(t, args('A'))).toMatch(/non-empty/);
            expect(check_arguments(t, args(['A']))).toMatch(/object/);
            expect(check_arguments(t, args([{ type: 'string' }]))).toMatch(/name/);
            expect(check_arguments(t, args([{ name: ' ', type: 'string' }]))).toMatch(/name/);
            expect(check_arguments(t, args([{ name: 'A' }]))).toMatch(/type must be one of/);
            // A link column names its table (#457); AI columns aren't made here
            expect(check_arguments(t, args([{ name: 'A', type: 'link' }]))).toMatch(/links_to/);
            expect(
                check_arguments(t, args([{ name: 'A', type: 'link', links_to: 'companies' }]))
            ).toBeNull();
            expect(
                check_arguments(
                    t,
                    args([{ name: 'A', type: 'link', links_to: 4, display_column: 'Name' }])
                )
            ).toBeNull();
            expect(
                check_arguments(
                    t,
                    args([{ name: 'A', type: 'link', links_to: 4, display_column: '' }])
                )
            ).toMatch(/display_column/);
            expect(
                check_arguments(t, args([{ name: 'A', type: 'string', links_to: 'companies' }]))
            ).toMatch(/for type link only/);
            expect(check_arguments(t, args([{ name: 'A', type: 'ai' }]))).toMatch(
                /type must be one of string, number, date, link/
            );
            expect(
                check_arguments(t, args([{ name: 'A', type: 'string', link_table_id: 2 }]))
            ).toMatch(/unknown column key: link_table_id/);
            expect(
                check_arguments(
                    t,
                    args([
                        { name: 'A', type: 'string' },
                        { name: 'A', type: 'number' }
                    ])
                )
            ).toBe('Duplicate column name: A');
            const many = Array.from({ length: MAX_COLUMNS_PER_CALL + 1 }, (_, i) => ({
                name: `c${i}`,
                type: 'string'
            }));
            expect(check_arguments(t, args(many))).toMatch(/at most/);
        }
        expect(check_arguments(tool('add_columns'), { columns: [] })).toBe('table is required');
    });

    it("checks rename_table's table and name (#457)", () => {
        const rename = tool('rename_table');
        expect(check_arguments(rename, { table: 'job_hunt', name: 'Job_hunt' })).toBeNull();
        expect(check_arguments(rename, { table: 7, name: 'applications' })).toBeNull();
        expect(check_arguments(rename, { table: 'job_hunt' })).toBe('name is required');
        expect(check_arguments(rename, { name: 'x' })).toBe('table is required');
        expect(check_arguments(rename, { table: 'Job Hunt', name: 'Job Hunt 2' })).toBeNull();
        expect(check_arguments(rename, { table: 't', name: 'job hunt!' })).toMatch(/name/);
        expect(check_arguments(rename, { table: 't', name: 'x'.repeat(151) })).toMatch(
            /at most 150/
        );
        expect(check_arguments(rename, { table: 't', name: 'a', folder: 'b' })).toMatch(
            /unknown argument: folder/
        );
    });

    it("checks move_table's table and folder (#484)", () => {
        const move = tool('move_table');
        expect(check_arguments(move, { table: 'job_hunt', folder: 'archive' })).toBeNull();
        expect(check_arguments(move, { table: 7, folder: 9 })).toBeNull();
        // null is the top level, but the folder must be given
        expect(check_arguments(move, { table: 7, folder: null })).toBeNull();
        expect(check_arguments(move, { table: 7 })).toMatch(/^folder is required.*null/);
        expect(check_arguments(move, { folder: 'archive' })).toBe('table is required');
        expect(check_arguments(move, { table: 7, folder: '' })).toMatch(/folder/);
        expect(check_arguments(move, { table: 7, folder: 1.5 })).toMatch(/folder/);
        expect(check_arguments(move, { table: 7, folder: null, name: 'x' })).toMatch(
            /unknown argument: name/
        );
        // Other tools' required arguments still can't be null
        expect(check_arguments(tool('rename_table'), { table: 7, name: null })).toBe(
            'name is required'
        );
    });

    it("checks delete_columns' column names (#461)", () => {
        const del = tool('delete_columns');
        const args = (columns: unknown) => ({ table: 'job_hunt', columns });
        expect(check_arguments(del, args(['Notes', 'Old email']))).toBeNull();
        expect(check_arguments(del, { table: 't' })).toBe('columns is required');
        expect(check_arguments(del, args([]))).toMatch(/non-empty/);
        expect(check_arguments(del, args('Notes'))).toMatch(/non-empty array/);
        expect(check_arguments(del, args([{ name: 'Notes', type: 'string' }]))).toMatch(
            /column name/
        );
        expect(check_arguments(del, args([' ']))).toMatch(/column name/);
        expect(check_arguments(del, args(['A', 'A']))).toMatch(/named twice/);
        expect(check_arguments(del, { ...args(['A']), force: true })).toMatch(/unknown argument/);
        // add_columns still takes column objects
        expect(check_arguments(tool('add_columns'), args(['Notes']))).toMatch(/object/);
    });

    it("checks update_columns' changes (#457)", () => {
        const update = tool('update_columns');
        const args = (changes: unknown) => ({ table: 'job_hunt', changes });
        expect(
            check_arguments(
                update,
                args([
                    { column: 'applied_on', name: 'Applied on', type: 'date' },
                    { column: 'salary', type: 'number', allow_empty: true },
                    { column: 'company', type: 'link', links_to: 'companies' },
                    { column: 'notes', name: 'Notes' }
                ])
            )
        ).toBeNull();
        expect(check_arguments(update, { table: 't' })).toBe('changes is required');
        expect(check_arguments(update, args([]))).toMatch(/non-empty/);
        expect(check_arguments(update, args(['a']))).toMatch(/object/);
        expect(check_arguments(update, args([{ name: 'B' }]))).toMatch(/name its column/);
        expect(check_arguments(update, args([{ column: 'a' }]))).toMatch(
            /new name, a new type, or both/
        );
        expect(check_arguments(update, args([{ column: 'a', name: ' ' }]))).toMatch(/name/);
        expect(check_arguments(update, args([{ column: 'a', type: 'boolean' }]))).toMatch(
            /type must be one of/
        );
        expect(check_arguments(update, args([{ column: 'a', type: 'link' }]))).toMatch(/links_to/);
        expect(check_arguments(update, args([{ column: 'a', name: 'b', links_to: 'c' }]))).toMatch(
            /for type link only/
        );
        expect(
            check_arguments(update, args([{ column: 'a', type: 'date', allow_empty: 'yes' }]))
        ).toMatch(/allow_empty/);
        expect(check_arguments(update, args([{ column: 'a', type: 'date', field: 'b' }]))).toMatch(
            /unknown change key: field/
        );
        expect(
            check_arguments(
                update,
                args([
                    { column: 'a', type: 'date' },
                    { column: 'a', name: 'b' }
                ])
            )
        ).toMatch(/changed twice/);
        const many = Array.from({ length: MAX_COLUMNS_PER_CALL + 1 }, (_, i) => ({
            column: `c${i}`,
            name: `d${i}`
        }));
        expect(check_arguments(update, args(many))).toMatch(/at most/);
    });

    it('checks the query keys it relies on', () => {
        const q = tool('query_rows');
        expect(check_arguments(q, { table: 't', limit: 10, cursor: 'c', match: 'any' })).toBeNull();
        expect(check_arguments(q, { table: 't', limit: 0 })).toMatch(/limit/);
        expect(check_arguments(q, { table: 't', cursor: 3 })).toMatch(/cursor/);
        expect(check_arguments(q, { table: 't', match: 'some' })).toMatch(/match/);
    });

    it("checks list_views' and query_view's arguments", () => {
        expect(check_arguments(tool('list_views'), { table: 'people' })).toBeNull();
        expect(check_arguments(tool('list_views'), {})).toBe('table is required');
        const q = tool('query_view');
        const id = 'view_0123456789abcdef01234567';
        expect(check_arguments(q, { view: id })).toBeNull();
        expect(check_arguments(q, { view: id, limit: 5, cursor: 'c' })).toBeNull();
        expect(check_arguments(q, { view: id, from: '2026-12-01', to: '2027-01-01' })).toBeNull();
        expect(check_arguments(q, {})).toBe('view is required');
        expect(check_arguments(q, { view: '' })).toMatch(/view id/);
        expect(check_arguments(q, { view: 3 })).toMatch(/view id/);
        expect(check_arguments(q, { view: id, limit: 0 })).toMatch(/limit/);
        expect(check_arguments(q, { view: id, from: 20261201 })).toMatch(/from/);
        expect(check_arguments(q, { view: id, table: 't' })).toMatch(/unknown argument: table/);
    });

    it('views are read tools, open to read keys', () => {
        for (const name of ['list_views', 'query_view']) {
            expect(tool(name).write).toBe(false);
            expect(tool(name).annotations.readOnlyHint).toBe(true);
        }
    });
});

describe('mcp: saved views', () => {
    it("limit and cursor are a grid's, from and to a calendar's", () => {
        expect(check_view_args('grid', { view: 'v', limit: 5, cursor: 'c' })).toBeNull();
        expect(check_view_args('calendar', { view: 'v', from: 'a', to: 'b' })).toBeNull();
        expect(check_view_args('kanban', { view: 'v' })).toBeNull();
        expect(check_view_args('chart', { view: 'v', limit: 5 })).toMatch(/grid views only/);
        expect(check_view_args('calendar', { view: 'v', cursor: 'c' })).toMatch(/grid/);
        expect(check_view_args('grid', { view: 'v', from: '2026-01-01' })).toMatch(
            /calendar views only/
        );
        expect(check_view_args('map', { view: 'v', to: '2026-01-01' })).toMatch(/calendar/);
    });

    const columns = [
        { field: 'a', name: 'Task' },
        { field: 'b', name: 'Status' },
        { field: 'c', name: 'Hours' }
    ];

    it("names a view's columns and keys a board's rows by name", () => {
        const answer = {
            group_field: 'b',
            groups: [
                {
                    value: 'Done',
                    count: 1,
                    rows: [{ _id: 'r1', a: 'Ship', b: 'Done', c: 2, row_index: 4, _ai: {} }]
                }
            ],
            truncated: false,
            columns: [{ field: 'a', name: 'Task', type: 'string' }]
        };
        expect(agent_view_answer(answer, columns, columns.slice(0, 2))).toEqual({
            group_column: 'Status',
            groups: [
                { value: 'Done', count: 1, rows: [{ _id: 'r1', Task: 'Ship', Status: 'Done' }] }
            ],
            truncated: false
        });
    });

    it("names a chart's, calendar's and map's columns (null when unset or gone)", () => {
        expect(
            agent_view_answer(
                {
                    kind: 'pie',
                    group_field: 'b',
                    agg: 'sum',
                    value_field: 'c',
                    points: [{ label: 'Done', value: 2 }],
                    truncated: false
                },
                columns,
                columns
            )
        ).toEqual({
            kind: 'pie',
            group_column: 'Status',
            agg: 'sum',
            value_column: 'Hours',
            points: [{ label: 'Done', value: 2 }],
            truncated: false
        });
        expect(
            agent_view_answer(
                { date_field: 'c', title_field: null, from: '2026-12-01', events: [] },
                columns,
                columns
            )
        ).toEqual({ date_column: 'Hours', title_column: null, from: '2026-12-01', events: [] });
        expect(
            agent_view_answer(
                { lat_field: 'c', lng_field: 'z', label_field: 'a', points: [], missing: 1 },
                columns,
                columns
            )
        ).toEqual({
            lat_column: 'Hours',
            lng_column: null,
            label_column: 'Task',
            points: [],
            missing: 1
        });
    });
});

describe('mcp: new_column_docs', () => {
    const next = (f: string) => String.fromCharCode(f.charCodeAt(0) + 1);
    const cols = [
        { name: 'Name', type: 'string' },
        { name: 'Age', type: 'number' }
    ];

    it('a new table starts at field a', () => {
        expect(new_column_docs(7, cols, null, next)).toEqual([
            {
                file_directory_id: 7,
                col_index: 1,
                field: 'a',
                order: 1,
                headerName: 'Name',
                width: 200,
                col_type: 'string'
            },
            {
                file_directory_id: 7,
                col_index: 2,
                field: 'b',
                order: 2,
                headerName: 'Age',
                width: 200,
                col_type: 'number'
            }
        ]);
    });

    it('a link column carries its table and display field (#457)', () => {
        const [doc] = new_column_docs(
            7,
            [{ name: 'Company', type: 'link', link_table_id: 3, link_display_field: 'b' }],
            null,
            next
        );
        expect(doc).toMatchObject({ col_type: 'link', link_table_id: 3, link_display_field: 'b' });
        const [plain] = new_column_docs(
            7,
            [{ name: 'Company', type: 'link', link_table_id: 3 }],
            null,
            next
        );
        expect(plain).not.toHaveProperty('link_display_field');
        expect(new_column_docs(7, cols, null, next)[0]).not.toHaveProperty('link_table_id');
    });

    it('goes on after the last column, skipping fields in use', () => {
        const docs = new_column_docs(7, cols, { field: 'c', col_index: 3 }, next, new Set(['e']));
        expect(docs.map(d => [d.field, d.col_index, d.order])).toEqual([
            ['d', 4, 4],
            ['f', 5, 5]
        ]);
    });
});

describe('mcp: values a type change loses (#457)', () => {
    const ok = (value: unknown, converted: unknown, to: string) =>
        expect(lost_in_conversion(value, converted, to)).toBe(false);
    const lost = (value: unknown, converted: unknown, to: string) =>
        expect(lost_in_conversion(value, converted, to)).toBe(true);
    const id = 'a'.repeat(24);

    it('empty cells are never lost', () => {
        ok(null, null, 'number');
        ok(undefined, null, 'date');
        ok('  ', null, 'number');
        ok([], null, 'string');
    });

    it('numbers: whole numbers convert, text and partial numbers are lost', () => {
        ok('42', 42, 'number');
        ok(' 4.5 ', 4.5, 'number');
        ok(7, 7, 'number');
        lost('n/a', null, 'number');
        lost('12 apples', 12, 'number');
        lost('1,200', 1, 'number');
    });

    it('dates: an invalid date is lost', () => {
        ok('2026-11-03', new Date('2026-11-03T00:00:00Z'), 'date');
        lost('next week', new Date(NaN), 'date');
        lost('TBD', null, 'date');
    });

    it('links: only row ids are kept', () => {
        ok(id, [id], 'link');
        ok(`${id}, ${id.toUpperCase()}`, [id], 'link');
        lost('Acme', null, 'link');
        lost(`${id}, Acme`, [id], 'link');
    });

    it('strings keep everything', () => {
        ok(42, '42', 'string');
        ok([id], id, 'string');
    });

    it('examples are short text, and the refusal names each column', () => {
        expect(loss_example('x'.repeat(100))).toHaveLength(60);
        expect(loss_example(3)).toBe('3');
        expect(loss_example(new Date('2026-01-02T00:00:00Z'))).toBe('2026-01-02T00:00:00.000Z');
        const text = conversion_refusal([
            { column: 'applied_on', type: 'date', loss: { count: 2, examples: ['TBD', 'soon'] } },
            { column: 'salary', type: 'number', loss: { count: 7, examples: ['n/a'] } }
        ]);
        expect(text).toMatch(/^Nothing was changed\./);
        expect(text).toMatch(
            /column "applied_on": 2 values can't be converted to date \("TBD", "soon"\)/
        );
        expect(text).toMatch(
            /column "salary": 7 values can't be converted to number \("n\/a", \.\.\.\)/
        );
        expect(text).toMatch(/allow_empty: true/);
    });
});

describe('mcp: protocol', () => {
    it('negotiates the version', () => {
        expect(negotiate_version('2025-03-26')).toBe('2025-03-26');
        expect(negotiate_version('1999-01-01')).toBe(PROTOCOL_VERSIONS[0]);
        expect(negotiate_version(undefined)).toBe(PROTOCOL_VERSIONS[0]);
    });

    it('initialize answers the version, tools capability and server info', async () => {
        const { c } = ctx();
        const res: any = await handle_message(
            {
                jsonrpc: '2.0',
                id: 1,
                method: 'initialize',
                params: { protocolVersion: '2025-06-18' }
            },
            c
        );
        expect(res.result.protocolVersion).toBe('2025-06-18');
        expect(res.result.capabilities).toEqual({ tools: { listChanged: false } });
        expect(res.result.serverInfo.name).toBe('invokedb');
    });

    it('notifications and client responses get no answer', async () => {
        const { c } = ctx();
        expect(
            await handle_message({ jsonrpc: '2.0', method: 'notifications/initialized' }, c)
        ).toBeNull();
        expect(await handle_message({ jsonrpc: '2.0', id: 5, result: {} }, c)).toBeNull();
    });

    it('ping, unknown methods and bad messages', async () => {
        const { c } = ctx();
        expect(await handle_message({ jsonrpc: '2.0', id: 'p', method: 'ping' }, c)).toEqual({
            jsonrpc: '2.0',
            id: 'p',
            result: {}
        });
        const unknown: any = await handle_message(
            { jsonrpc: '2.0', id: 2, method: 'resources/list' },
            c
        );
        expect(unknown.error.code).toBe(JSONRPC_ERRORS.method_not_found);
        const bad: any = await handle_message({ id: 3, method: 'ping' }, c);
        expect(bad.error.code).toBe(JSONRPC_ERRORS.invalid_request);
        const bad_id: any = await handle_message({ jsonrpc: '2.0', id: {}, method: 'ping' }, c);
        expect(bad_id.error.code).toBe(JSONRPC_ERRORS.invalid_request);
    });

    it('tools/list depends on the key', async () => {
        const read: any = await handle_message(
            { jsonrpc: '2.0', id: 1, method: 'tools/list' },
            ctx('read').c
        );
        expect(read.result.tools.map(t => t.name)).not.toContain('create_rows');
        expect(read.result.tools[0]).not.toHaveProperty('write');
        expect(read.result.tools[0].inputSchema.type).toBe('object');
    });

    it('tools/call runs the tool with its checked arguments', async () => {
        const { c, calls } = ctx();
        const res: any = await handle_message(call('query_rows', { table: 'people', limit: 5 }), c);
        expect(calls).toEqual([{ name: 'query_rows', args: { table: 'people', limit: 5 } }]);
        expect(res.result.isError).toBe(false);
        expect(res.result.structuredContent).toEqual({ ok: true });
        expect(JSON.parse(res.result.content[0].text)).toEqual({ ok: true });
    });

    it('a read key calling a write tool, or bad arguments, is a tool error, not run', async () => {
        const { c, calls } = ctx('read');
        const res: any = await handle_message(call('delete_rows', { table: 't', ids: ['a'] }), c);
        expect(res.result).toEqual({
            content: [{ type: 'text', text: 'This API key is read-only' }],
            isError: true
        });
        const bad: any = await handle_message(call('describe_table', {}), c);
        expect(bad.result.isError).toBe(true);
        expect(calls).toEqual([]);
    });

    it('an app key runs create_rows but never updates, deletes or changes tables (#486)', async () => {
        const { c, calls } = ctx('app');
        c.table_limited = true;
        const add: any = await handle_message(call('create_rows', { table: 't', rows: [{}] }), c);
        expect(add.result.isError).toBe(false);
        for (const msg of [
            call('update_rows', { table: 't', rows: [{ _id: 'a' }] }),
            call('delete_rows', { table: 't', ids: ['a'] }),
            call('create_folder', { name: 'f' }),
            call('create_app_key', { app_name: 'x', tables: [{ table: 't', read: true }] })
        ]) {
            const res: any = await handle_message(msg, c);
            expect(res.result.content[0].text).toBe(APP_KEY_REFUSAL);
        }
        expect(calls.map(x => x.name)).toEqual(['create_rows']);
    });

    it('create_app_key checks its arguments (#486)', () => {
        const t = tool('create_app_key');
        const ok = {
            app_name: 'Guestbook',
            tables: [{ table: 'messages', read: true, add: true }]
        };
        expect(check_arguments(t, ok)).toBeNull();
        expect(
            check_arguments(t, { ...ok, websites: ['https://a.example'], requests_per_second: 1 })
        ).toBeNull();
        expect(check_arguments(t, { tables: ok.tables })).toBe('app_name is required');
        expect(check_arguments(t, { app_name: 'x', tables: [] })).toMatch(/tables/);
        expect(check_arguments(t, { app_name: 'x', tables: [{ table: 'm' }] })).toMatch(
            /read, add or both/
        );
        expect(
            check_arguments(t, { app_name: 'x', tables: [{ table: 'm', read: 'yes' }] })
        ).toMatch(/true or false/);
        expect(
            check_arguments(t, {
                app_name: 'x',
                tables: [{ table: 'm', read: true, update: true }]
            })
        ).toMatch(/unknown key/);
        expect(check_arguments(t, { ...ok, websites: 'https://a.example' })).toMatch(/websites/);
        expect(check_arguments(t, { ...ok, requests_per_second: 0 })).toMatch(
            /requests_per_second/
        );
    });

    it('a key limited to some tables gets a tool error for create_table and add_columns', async () => {
        const { c, calls } = ctx();
        c.table_limited = true;
        const cols = [{ name: 'A', type: 'string' }];
        for (const msg of [
            call('create_table', { name: 'p', columns: cols }),
            call('create_folder', { name: 'f' }),
            call('add_columns', { table: 'p', columns: cols }),
            call('rename_table', { table: 'p', name: 'q' }),
            call('move_table', { table: 'p', folder: 'f' }),
            call('update_columns', { table: 'p', changes: [{ column: 'A', type: 'date' }] }),
            call('delete_columns', { table: 'p', columns: ['A'] })
        ]) {
            const res: any = await handle_message(msg, c);
            expect(res.result).toEqual({
                content: [{ type: 'text', text: table_limited_refusal('key') }],
                isError: true
            });
        }
        // Its rows tools still run
        await handle_message(call('create_rows', { table: 'p', rows: [{ A: 'x' }] }), c);
        expect(calls.map(x => x.name)).toEqual(['create_rows']);

        const read: any = await handle_message(
            call('create_table', { name: 'p', columns: cols }),
            ctx('read').c
        );
        expect(read.result.content[0].text).toBe('This API key is read-only');
        const read_folder: any = await handle_message(
            call('create_folder', { name: 'f' }),
            ctx('read').c
        );
        expect(read_folder.result.content[0].text).toBe('This API key is read-only');

        // A read key doesn't see the new schema tools, and calling them is refused (#457)
        const read_tools = tools_for('read').map(t => t.name);
        expect(read_tools).not.toContain('rename_table');
        expect(read_tools).not.toContain('move_table');
        expect(read_tools).not.toContain('update_columns');
        expect(read_tools).not.toContain('delete_columns');
        for (const msg of [
            call('rename_table', { table: 'p', name: 'q' }),
            call('move_table', { table: 'p', folder: 'f' }),
            call('update_columns', { table: 'p', changes: [{ column: 'A', name: 'B' }] }),
            call('delete_columns', { table: 'p', columns: ['A'] })
        ]) {
            const r = ctx('read');
            const res: any = await handle_message(msg, r.c);
            expect(res.result.content[0].text).toBe('This API key is read-only');
            expect(r.calls).toEqual([]);
        }
    });

    it('a limited connected app is refused the new schema tools in its own words (#457)', async () => {
        const { c, calls } = ctx();
        c.caller = 'app';
        c.table_limited = true;
        for (const msg of [
            call('rename_table', { table: 'p', name: 'q' }),
            call('move_table', { table: 'p', folder: null }),
            call('update_columns', { table: 'p', changes: [{ column: 'A', type: 'number' }] }),
            call('delete_columns', { table: 'p', columns: ['A'] })
        ]) {
            const res: any = await handle_message(msg, c);
            expect(res.result.isError).toBe(true);
            expect(res.result.content[0].text).toBe(table_limited_refusal('app'));
        }
        expect(table_limited_refusal('app')).toMatch(/rename or move tables/);
        expect(table_limited_refusal('key')).toMatch(/change or delete columns/);
        expect(calls).toEqual([]);
    });

    it('API key refusals name the key', () => {
        expect(read_only_refusal()).toBe('This API key is read-only');
        expect(read_only_refusal('key')).toBe('This API key is read-only');
        expect(table_limited_refusal('key')).toMatch(/^This API key is limited to some tables/);
        expect(table_limited_refusal('key')).toMatch(/read-write key for all tables/);
    });

    it("a connected app's refusals don't mention an API key (#443)", async () => {
        const read = ctx('read');
        read.c.caller = 'app';
        const ro: any = await handle_message(
            call('delete_rows', { table: 't', ids: ['a'] }),
            read.c
        );
        expect(ro.result.isError).toBe(true);
        expect(ro.result.content[0].text).toBe(read_only_refusal('app'));
        expect(ro.result.content[0].text).toMatch(/read-only/);

        const limited = ctx();
        limited.c.caller = 'app';
        limited.c.table_limited = true;
        const lim: any = await handle_message(call('create_folder', { name: 'f' }), limited.c);
        expect(lim.result.isError).toBe(true);
        expect(lim.result.content[0].text).toBe(table_limited_refusal('app'));
        expect(lim.result.content[0].text).toMatch(/limited to some tables/);

        for (const text of [read_only_refusal('app'), table_limited_refusal('app')]) {
            expect(text).not.toMatch(/key/i);
            expect(text).toMatch(/connected app/);
        }
        expect(read.calls).toEqual([]);
        expect(limited.calls).toEqual([]);
    });

    it('the instructions and tool descriptions name no API key', () => {
        expect(INSTRUCTIONS).not.toMatch(/key can use|read-write key/);
        for (const t of TOOLS) expect(t.description).not.toMatch(/API key|read-write key/);
    });

    it('an unknown tool is a JSON-RPC error', async () => {
        const res: any = await handle_message(call('drop_database', {}), ctx().c);
        expect(res.error.code).toBe(JSONRPC_ERRORS.invalid_params);
    });

    it("a tool's refusal reaches the agent as an error result", () => {
        expect(tool_result({ error: 'No table "x"' })).toEqual({
            content: [{ type: 'text', text: 'No table "x"' }],
            isError: true
        });
        expect(tool_result({ value: [1, 2] })).not.toHaveProperty('structuredContent');
    });
});

describe('mcp: handle_body', () => {
    it('one message, a notification, a batch', async () => {
        const { c } = ctx();
        expect(await handle_body({ jsonrpc: '2.0', id: 1, method: 'ping' }, c)).toEqual({
            status: 200,
            body: { jsonrpc: '2.0', id: 1, result: {} }
        });
        expect(
            await handle_body({ jsonrpc: '2.0', method: 'notifications/initialized' }, c)
        ).toEqual({
            status: 202
        });
        const batch = await handle_body(
            [
                { jsonrpc: '2.0', method: 'notifications/initialized' },
                { jsonrpc: '2.0', id: 2, method: 'ping' }
            ],
            c
        );
        expect(batch).toEqual({ status: 200, body: [{ jsonrpc: '2.0', id: 2, result: {} }] });
        expect((await handle_body([], c)).status).toBe(400);
    });
});
