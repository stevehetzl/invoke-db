import { WebFileManager } from '@app/core/web-file/web-file.manager';
import { read_only_refusal, table_limited_refusal } from '@app/core/mcp/mcp';
import { McpService, column_update_doc } from './mcp.service';

// Stand-ins below; the real ones pull in TypeORM and ESM-only packages
jest.mock('../file-directory/file-directory.service', () => ({}));
jest.mock('../web-file/web-file.service', () => ({}));
jest.mock('../view/view.service', () => ({}));

// McpService's schema tools for existing tables (#457): rename_table and update_columns, with
// fakes for the services they go through and WebFileManager's real conversion code
// (format_row_value, conversion_losses, validate_column_header) over rows held in memory.

const ACCT = 1;
const ID = 'a'.repeat(24);

const key_scope = (extra: Record<string, unknown> = {}) => ({
    access: 'read_write',
    key_id: 5,
    name: 'Agent',
    prefix: 'abc123',
    table_ids: null,
    ...extra
});

function setup(
    opts: { rows?: Record<string, unknown>[]; row_count?: number; fail_delete?: boolean } = {}
) {
    const files: any[] = [
        { id: 7, name: 'job_hunt', type: 'file', parent_id: null },
        { id: 8, name: 'companies', type: 'file', parent_id: null },
        { id: 9, name: 'archive', type: 'dir', parent_id: null },
        { id: 10, name: 'applications', type: 'file', parent_id: 9 }
    ];
    const columns: Record<number, any[]> = {
        7: [
            { _id: 'c1', field: 'a', headerName: 'company', col_type: 'string', order: 1 },
            {
                _id: 'c2',
                field: 'b',
                headerName: 'applied_on',
                col_type: 'string',
                order: 2,
                indexed: true,
                width: 150
            },
            { _id: 'c3', field: 'c', headerName: 'salary', order: 3 }
        ],
        8: [
            { _id: 'd1', field: 'a', headerName: 'Name', col_type: 'string' },
            { _id: 'd2', field: 'b', headerName: 'City', col_type: 'string' }
        ]
    };
    const rows = opts.rows || [];
    const file_dir_service = {
        get_by_account_id: jest.fn(async () => files),
        update_owned: jest.fn(async (_a, id, data, _actor?) =>
            Object.assign(
                files.find(f => f.id === id),
                data
            )
        )
    };
    const web_file_service = {
        batch_update_internal: jest.fn(async (_acct, _id, _type, _data, use_job) =>
            use_job ? 'queued' : 'done'
        ),
        // Like WebFileManager.batch_delete: answers once the columns are gone (#461)
        batch_delete: jest.fn(async (_acct, id: number, _type, ids: string[]) => {
            if (opts.fail_delete) throw new Error('write failed');
            columns[id] = columns[id].filter(c => !ids.includes(String(c._id)));
            return 'success';
        })
    };
    const real = WebFileManager.prototype;
    const manager: any = {
        _collections: {
            get_dg_row: async () => ({
                find: () => ({
                    async *[Symbol.asyncIterator]() {
                        for (const r of rows) yield r;
                    }
                })
            })
        },
        format_row_value: real.format_row_value,
        retyped_value: real.retyped_value,
        check_timeout_error: () => undefined,
        validate_column_header: real.validate_column_header,
        get_columns: jest.fn(async (_acct, id) => columns[id] || [])
    };
    manager.conversion_losses = real.conversion_losses.bind(manager);
    const tracking_manager = {
        check_account_lock: jest.fn(async () => undefined),
        update_req_count: jest.fn(async () => undefined),
        check_not_read_only: jest.fn(async () => undefined),
        check_table_lock: jest.fn(async () => undefined),
        table_row_counts: jest.fn(async () => [{ file_id: 7, rows: opts.row_count ?? rows.length }])
    };
    const svc = new McpService(
        file_dir_service as any,
        web_file_service as any,
        manager as any,
        tracking_manager as any,
        {} as any
    );
    const run = (name: string, args: Record<string, unknown>, scope = key_scope()) => {
        const account: any = { id: ACCT, key_scope: scope };
        return { account, out: svc.context(account).run_tool(name, args) as Promise<any> };
    };
    return { run, file_dir_service, web_file_service, tracking_manager };
}

describe('McpService.rename_table (#457)', () => {
    it("renames through the app's rename, with the key as the History actor", async () => {
        const t = setup();
        const { out } = t.run('rename_table', { table: 'job_hunt', name: 'Job_hunt_2026' });
        expect(await out).toEqual({
            value: { id: 7, name: 'Job_hunt_2026', previous_name: 'job_hunt' }
        });
        expect(t.file_dir_service.update_owned).toHaveBeenCalledWith(
            ACCT,
            7,
            { name: 'Job_hunt_2026' },
            { type: 'api_key', label: 'Agent (abc123…)', key_id: 5, key_prefix: 'abc123' }
        );
        expect(t.tracking_manager.update_req_count).toHaveBeenCalledTimes(1);
    });

    it('a connected app is the actor for its own renames', async () => {
        const t = setup();
        const scope = key_scope({ key_id: 0, grant_id: 3, name: 'Claude' });
        await t.run('rename_table', { table: 7, name: 'jobs' }, scope).out;
        expect(t.file_dir_service.update_owned.mock.calls[0][3]).toMatchObject({
            type: 'app',
            grant_id: 3
        });
    });

    it('refuses a name another table has, in any folder or case', async () => {
        const t = setup();
        for (const name of ['companies', 'Applications']) {
            const res = await t.run('rename_table', { table: 'job_hunt', name }).out;
            expect(res.error).toMatch(/already in use/);
        }
        expect(t.file_dir_service.update_owned).not.toHaveBeenCalled();
    });

    it('keeping the same name changes nothing', async () => {
        const t = setup();
        const res = await t.run('rename_table', { table: 'job_hunt', name: 'job_hunt' }).out;
        expect(res.value).toEqual({ id: 7, name: 'job_hunt', previous_name: 'job_hunt' });
        expect(t.file_dir_service.update_owned).not.toHaveBeenCalled();
    });

    it('refuses read-only and table-limited keys and apps', async () => {
        const t = setup();
        const cases: [Record<string, unknown>, string][] = [
            [key_scope({ access: 'read' }), read_only_refusal('key')],
            [key_scope({ table_ids: [7] }), table_limited_refusal('key')],
            [key_scope({ key_id: 0, grant_id: 3, table_ids: [7] }), table_limited_refusal('app')]
        ];
        for (const [scope, text] of cases) {
            const res = await t.run('rename_table', { table: 7, name: 'jobs' }, scope as any).out;
            expect(res).toEqual({ error: text });
        }
        expect(t.file_dir_service.update_owned).not.toHaveBeenCalled();
    });
});

describe('McpService.move_table (#484)', () => {
    it("moves a table into a folder through the app's move, by folder name or id", async () => {
        const t = setup();
        const res = await t.run('move_table', { table: 'job_hunt', folder: 'Archive' }).out;
        expect(res).toEqual({
            value: { id: 7, name: 'job_hunt', folder: 'archive', previous_folder: null }
        });
        expect(t.file_dir_service.update_owned).toHaveBeenCalledWith(
            ACCT,
            7,
            { parent_id: 9 },
            { type: 'api_key', label: 'Agent (abc123…)', key_id: 5, key_prefix: 'abc123' }
        );
        expect(t.tracking_manager.update_req_count).toHaveBeenCalledTimes(1);

        const by_id = await t.run('move_table', { table: 8, folder: 9 }).out;
        expect(by_id.value).toMatchObject({ id: 8, folder: 'archive', previous_folder: null });
        expect(t.file_dir_service.update_owned).toHaveBeenLastCalledWith(
            ACCT,
            8,
            { parent_id: 9 },
            expect.anything()
        );
    });

    it('moves a table back to the top level with folder: null', async () => {
        const t = setup();
        const res = await t.run('move_table', { table: 'applications', folder: null }).out;
        expect(res).toEqual({
            value: { id: 10, name: 'applications', folder: null, previous_folder: 'archive' }
        });
        expect(t.file_dir_service.update_owned.mock.calls[0][2]).toEqual({ parent_id: null });
    });

    it('a table already in the folder changes nothing', async () => {
        const t = setup();
        const res = await t.run('move_table', { table: 'applications', folder: 'archive' }).out;
        expect(res.value).toMatchObject({ folder: 'archive', previous_folder: 'archive' });
        expect(t.file_dir_service.update_owned).not.toHaveBeenCalled();
    });

    it('refuses an unknown folder or table', async () => {
        const t = setup();
        const no_folder = await t.run('move_table', { table: 'job_hunt', folder: 'nope' }).out;
        expect(no_folder).toEqual({ error: 'No folder "nope"' });
        // A table is not a folder
        const not_dir = await t.run('move_table', { table: 'job_hunt', folder: 8 }).out;
        expect(not_dir).toEqual({ error: 'No folder 8' });
        const no_table = await t.run('move_table', { table: 'nope', folder: 'archive' }).out;
        expect(no_table.error).toMatch(/^No table "nope"/);
        expect(t.file_dir_service.update_owned).not.toHaveBeenCalled();
    });

    it('refuses a move onto a name in use in the folder', async () => {
        const t = setup();
        // The app allows the same name in different folders
        const files = await t.file_dir_service.get_by_account_id();
        files.push({ id: 11, name: 'Applications', type: 'file', parent_id: null });
        const res = await t.run('move_table', { table: 10, folder: null }).out;
        expect(res.error).toMatch(/"applications" is already at the top level/);
        expect(t.file_dir_service.update_owned).not.toHaveBeenCalled();
    });

    it('refuses read-only and table-limited keys and apps', async () => {
        const t = setup();
        const cases: [Record<string, unknown>, string][] = [
            [key_scope({ access: 'read' }), read_only_refusal('key')],
            [key_scope({ key_id: 0, grant_id: 3, access: 'read' }), read_only_refusal('app')],
            [key_scope({ table_ids: [7] }), table_limited_refusal('key')],
            [key_scope({ key_id: 0, grant_id: 3, table_ids: [7] }), table_limited_refusal('app')]
        ];
        for (const [scope, text] of cases) {
            const args = { table: 7, folder: 'archive' };
            const res = await t.run('move_table', args, scope as any).out;
            expect(res).toEqual({ error: text });
        }
        expect(t.file_dir_service.update_owned).not.toHaveBeenCalled();
    });
});

describe('McpService.update_columns (#457)', () => {
    const rows = [
        { _id: 'r1', a: 'Acme', b: '2026-11-03', c: '42' },
        { _id: 'r2', a: 'Initech', b: '', c: '61000' },
        { _id: 'r3', a: ID, b: '2026-11-20', c: null }
    ];

    it('renames and retypes through the column update the app uses', async () => {
        const t = setup({ rows });
        const res = await t.run('update_columns', {
            table: 'job_hunt',
            changes: [
                { column: 'applied_on', name: 'Applied on', type: 'date' },
                { column: 'salary', name: 'Salary', type: 'number' }
            ]
        }).out;
        expect(res.value).toEqual({
            table: 'job_hunt',
            status: 'done',
            columns: [
                { column: 'applied_on', name: 'Applied on', type: 'date', previous_type: 'string' },
                { column: 'salary', name: 'Salary', type: 'number', previous_type: 'string' }
            ]
        });
        const [account, file_id, type, docs, use_job] =
            t.web_file_service.batch_update_internal.mock.calls[0];
        // The caller's account (key_scope and all), so the History names the key
        expect(account.key_scope.key_id).toBe(5);
        expect([file_id, type, use_job]).toEqual([7, 'data_grid_column', false]);
        expect(docs).toEqual([
            {
                _id: 'c2',
                field: 'b',
                order: 2,
                indexed: true,
                width: 150,
                headerName: 'Applied on',
                col_type: 'date',
                deleted: false
            },
            {
                _id: 'c3',
                field: 'c',
                order: 3,
                headerName: 'Salary',
                col_type: 'number',
                deleted: false
            }
        ]);
    });

    it("changes nothing when values can't convert, and says which", async () => {
        const t = setup({
            rows: [...rows, { _id: 'r4', a: 'Hooli', b: 'next week', c: 'n/a' }]
        });
        const res = await t.run('update_columns', {
            table: 'job_hunt',
            changes: [
                { column: 'applied_on', type: 'date' },
                { column: 'salary', type: 'number' }
            ]
        }).out;
        expect(res.error).toMatch(/^Nothing was changed\./);
        expect(res.error).toMatch(
            /"applied_on": 1 value can't be converted to date \("next week"\)/
        );
        expect(res.error).toMatch(/"salary": 1 value can't be converted to number \("n\/a"\)/);
        expect(t.web_file_service.batch_update_internal).not.toHaveBeenCalled();
    });

    it('with allow_empty, changes the type and reports the emptied cells', async () => {
        const t = setup({ rows: [...rows, { _id: 'r4', a: 'Hooli', b: 'x', c: '12 apples' }] });
        const res = await t.run('update_columns', {
            table: 'job_hunt',
            changes: [{ column: 'salary', type: 'number', allow_empty: true }]
        }).out;
        expect(res.value.columns).toEqual([
            {
                column: 'salary',
                name: 'salary',
                type: 'number',
                previous_type: 'string',
                emptied: 1,
                emptied_examples: ['12 apples']
            }
        ]);
        expect(t.web_file_service.batch_update_internal).toHaveBeenCalledTimes(1);
    });

    it('turns a column into a link column to another table', async () => {
        const t = setup({ rows });
        const res = await t.run('update_columns', {
            table: 'job_hunt',
            changes: [
                {
                    column: 'company',
                    type: 'link',
                    links_to: 'companies',
                    display_column: 'City',
                    allow_empty: true
                }
            ]
        }).out;
        // Acme and Initech aren't row ids
        expect(res.value.columns[0]).toMatchObject({ type: 'link', emptied: 2 });
        const docs = t.web_file_service.batch_update_internal.mock.calls[0][3];
        expect(docs[0]).toMatchObject({
            col_type: 'link',
            link_table_id: 8,
            link_display_field: 'b'
        });

        const missing = await t.run('update_columns', {
            table: 'job_hunt',
            changes: [
                { column: 'company', type: 'link', links_to: 'companies', display_column: 'X' }
            ]
        }).out;
        expect(missing.error).toMatch(/No column "X" in table "companies"/);
    });

    it('converts large tables in the job processor, like the app', async () => {
        const t = setup({ rows, row_count: 50000 });
        const res = await t.run('update_columns', {
            table: 'job_hunt',
            changes: [{ column: 'applied_on', type: 'date' }]
        }).out;
        expect(res.value.status).toBe('queued');
        expect(res.value.note).toMatch(/background/);
        expect(t.web_file_service.batch_update_internal.mock.calls[0][4]).toBe(true);

        // A rename alone never needs the job
        await t.run('update_columns', {
            table: 'job_hunt',
            changes: [{ column: 'company', name: 'Company' }]
        }).out;
        expect(t.web_file_service.batch_update_internal.mock.calls[1][4]).toBe(false);
    });

    it("refuses unknown columns and the grid's name rules, before writing", async () => {
        const t = setup({ rows });
        const unknown = await t.run('update_columns', {
            table: 'job_hunt',
            changes: [{ column: 'Applied', type: 'date' }]
        }).out;
        expect(unknown.error).toMatch(/No column "Applied" in table "job_hunt"/);
        expect(unknown.error).toMatch(/"applied_on"/);

        const taken = await t.run('update_columns', {
            table: 'job_hunt',
            changes: [{ column: 'salary', name: 'company' }]
        }).out;
        expect(taken.error).toMatch(/Duplicate column name: company/);

        const reserved = await t.run('update_columns', {
            table: 'job_hunt',
            changes: [{ column: 'salary', name: 'row_num' }]
        }).out;
        expect(reserved.error).toMatch(/reserved/);

        // Freeing a name and taking it in the same call works in order
        const swap = await t.run('update_columns', {
            table: 'job_hunt',
            changes: [
                { column: 'company', name: 'Employer' },
                { column: 'salary', name: 'company' }
            ]
        }).out;
        expect(swap.value.status).toBe('done');
        expect(t.web_file_service.batch_update_internal).toHaveBeenCalledTimes(1);
    });

    it('a change to what the column already is writes nothing', async () => {
        const t = setup({ rows });
        const res = await t.run('update_columns', {
            table: 'job_hunt',
            changes: [{ column: 'salary', name: 'salary', type: 'string' }]
        }).out;
        expect(res.value).toEqual({ table: 'job_hunt', status: 'unchanged', columns: [] });
        expect(t.web_file_service.batch_update_internal).not.toHaveBeenCalled();
    });

    it('refuses table-limited keys and read-only apps', async () => {
        const t = setup({ rows });
        const args = { table: 'job_hunt', changes: [{ column: 'salary', type: 'number' }] };
        expect(
            await t.run('update_columns', args, key_scope({ table_ids: [7] }) as any).out
        ).toEqual({ error: table_limited_refusal('key') });
        expect(
            await t.run('update_columns', args, key_scope({ access: 'read', grant_id: 2 }) as any)
                .out
        ).toEqual({ error: read_only_refusal('app') });
        expect(t.web_file_service.batch_update_internal).not.toHaveBeenCalled();
    });
});

describe('McpService.delete_columns (#461)', () => {
    it("deletes through the app's column delete, with the key as the History actor", async () => {
        const t = setup();
        const res = await t.run('delete_columns', {
            table: 'job_hunt',
            columns: ['applied_on', 'salary']
        }).out;
        expect(res.value).toEqual({
            table: 'job_hunt',
            deleted: ['applied_on', 'salary'],
            columns: [{ name: 'company', type: 'string' }]
        });
        const [account, file_id, type, ids] = t.web_file_service.batch_delete.mock.calls[0];
        // The caller's account (key_scope and all), so the History names the key
        expect(account.key_scope.key_id).toBe(5);
        expect([file_id, type, ids]).toEqual([7, 'data_grid_column', ['c2', 'c3']]);
        expect(t.tracking_manager.update_req_count).toHaveBeenCalledTimes(1);
        expect(t.tracking_manager.check_table_lock).toHaveBeenCalledWith(7);
    });

    it('a connected app is the caller of its own deletes', async () => {
        const t = setup();
        const scope = key_scope({ key_id: 0, grant_id: 3, name: 'Claude' });
        await t.run('delete_columns', { table: 7, columns: ['salary'] }, scope).out;
        expect(t.web_file_service.batch_delete.mock.calls[0][0].key_scope).toMatchObject({
            grant_id: 3
        });
    });

    it('an unknown column deletes nothing', async () => {
        const t = setup();
        const res = await t.run('delete_columns', {
            table: 'job_hunt',
            columns: ['salary', 'Salary']
        }).out;
        expect(res.error).toMatch(/No column "Salary" in table "job_hunt"\. Nothing was deleted/);
        expect(res.error).toMatch(/"salary"/);
        expect(t.web_file_service.batch_delete).not.toHaveBeenCalled();
    });

    it("a failed delete reaches the caller, not an answer that it's done", async () => {
        const t = setup({ fail_delete: true });
        await expect(
            t.run('delete_columns', { table: 'job_hunt', columns: ['salary'] }).out
        ).rejects.toThrow('write failed');
    });

    it('refuses read-only and table-limited keys and apps', async () => {
        const t = setup();
        const args = { table: 'job_hunt', columns: ['salary'] };
        const cases: [Record<string, unknown>, string][] = [
            [key_scope({ access: 'read' }), read_only_refusal('key')],
            [key_scope({ access: 'read', key_id: 0, grant_id: 2 }), read_only_refusal('app')],
            [key_scope({ table_ids: [7] }), table_limited_refusal('key')],
            [key_scope({ key_id: 0, grant_id: 3, table_ids: [7] }), table_limited_refusal('app')]
        ];
        for (const [scope, text] of cases) {
            expect(await t.run('delete_columns', args, scope as any).out).toEqual({ error: text });
        }
        expect(t.web_file_service.batch_delete).not.toHaveBeenCalled();
    });
});

describe('WebFileManager.retyped_value (#457)', () => {
    const m: any = {
        format_row_value: WebFileManager.prototype.format_row_value,
        retyped_value: WebFileManager.prototype.retyped_value
    };
    it('converts like format_row_value, but a value that is no date becomes empty', () => {
        expect(m.retyped_value('2026-11-03', 'date')).toEqual(new Date('2026-11-03T00:00:00Z'));
        expect(m.retyped_value('42', 'number')).toBe(42);
        // Mongo would store an Invalid Date as 1970-01-01
        expect(m.retyped_value('next week', 'date')).toBeNull();
        expect(m.retyped_value('', 'date')).toBeNull();
    });
});

describe('column_update_doc', () => {
    const col = {
        _id: 'c1',
        field: 'a',
        headerName: 'company',
        col_type: 'link',
        link_table_id: 8,
        link_display_field: 'b',
        width: 120
    };

    it('keeps a link column display field for the same table, drops it for another', () => {
        expect(column_update_doc(col, 'Company', 'link', { link_table_id: 8 })).toMatchObject({
            link_table_id: 8,
            link_display_field: 'b'
        });
        expect(column_update_doc(col, 'Company', 'link', { link_table_id: 9 })).toMatchObject({
            link_table_id: 9,
            link_display_field: null
        });
    });

    it('sends back the settings the grid sends, with the new name and type', () => {
        expect(column_update_doc(col, 'Company', 'string', null)).toEqual({
            _id: 'c1',
            field: 'a',
            width: 120,
            link_table_id: 8,
            link_display_field: 'b',
            headerName: 'Company',
            col_type: 'string',
            deleted: false
        });
    });
});
