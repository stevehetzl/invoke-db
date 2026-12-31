import { HttpException, HttpStatus } from '@nestjs/common';
import { WebFileService } from './web-file.service';
import { TrackingManager } from '@app/core/tracking/tracking.manager';
import { WebFileManager } from '@app/core/web-file/web-file.manager';

jest.mock('@app/logger', () => ({ __esModule: true, default: { error: jest.fn() } }));
jest.mock('../file-directory/file-directory.service', () => ({}));
jest.mock('../account/account.service', () => ({}));

// A locked account deletes nothing, through the app or /api/v1 (#172)
describe('WebFileService deletes on a locked account', () => {
    const locked = { id: 7, locked: true, locked_reason: 'unpaid' };
    const unlocked = { id: 7, locked: false };

    let tracking: TrackingManager;
    let web_file_manager: any;
    let webhook_svc: any;
    let job_manager: any;
    let service: WebFileService;

    beforeEach(() => {
        // The real lock check, with no databases behind it
        tracking = new TrackingManager({} as any, {} as any, {} as any);
        jest.spyOn(tracking, 'update_req_count').mockResolvedValue(undefined);
        jest.spyOn(tracking, 'check_table_lock').mockResolvedValue(undefined);
        jest.spyOn(tracking, 'deleted_rows').mockResolvedValue(undefined);
        web_file_manager = {
            batch_delete: jest.fn(async () => 0),
            existing_row_ids: jest.fn(async () => [])
        };
        webhook_svc = { wants: jest.fn(async () => false), emit: jest.fn(async () => {}) };
        job_manager = { create: jest.fn() };
        service = new WebFileService(
            {} as any,
            {} as any,
            web_file_manager,
            tracking,
            job_manager,
            webhook_svc,
            { rows: jest.fn(async () => {}), columns: jest.fn(async () => {}) } as any,
            { rows_changed: jest.fn(async () => {}) } as any,
            { rows: jest.fn(), columns: jest.fn(), tables: jest.fn() } as any
        );
    });

    async function expect_locked(promise: Promise<unknown>) {
        const err: HttpException = await promise.then(
            () => null,
            e => e
        );
        expect(err).toBeInstanceOf(HttpException);
        expect(err.getStatus()).toBe(HttpStatus.FORBIDDEN);
        expect(err.message).toBe('Account locked: unpaid');
    }

    it('refuses /api/v1/delete with the same error as create and update', async () => {
        await expect_locked(service.external_delete_rows(locked, 1, ['a']));
        const create_err = await service.external_create_rows(locked, 1, [{}], null).catch(e => e);
        const update_err = await service
            .external_update_rows(locked, 1, [{ _id: 'a' }], null)
            .catch(e => e);
        expect(create_err.message).toBe('Account locked: unpaid');
        expect(update_err.message).toBe('Account locked: unpaid');
        expect(tracking.update_req_count).not.toHaveBeenCalled();
        expect(web_file_manager.batch_delete).not.toHaveBeenCalled();
    });

    it("refuses the app's batch delete and deletes nothing", async () => {
        await expect_locked(service.batch_delete(locked, 1, 'data_grid_row', ['a']));
        expect(web_file_manager.batch_delete).not.toHaveBeenCalled();
        expect(tracking.deleted_rows).not.toHaveBeenCalled();
        expect(webhook_svc.emit).not.toHaveBeenCalled();
    });

    it('refuses a CSV upload and queues nothing (#560)', async () => {
        const plan = jest.spyOn(tracking, 'plan');
        await expect_locked(service.check_upload(locked, 10));
        await expect_locked(service.file_upload(locked, { file_id: 1, file_name: 'a.csv' }));
        expect(plan).not.toHaveBeenCalled();
        expect(job_manager.create).not.toHaveBeenCalled();
    });

    it('still deletes for an unlocked account', async () => {
        await service.external_delete_rows(unlocked, 1, ['a']);
        await service.batch_delete(unlocked, 1, 'data_grid_row', ['b']);
        expect(web_file_manager.batch_delete).toHaveBeenCalledTimes(2);
    });
});

// Live changes (#458): sent after each kind of row and column change, whoever made it, and
// never when the change fails
describe('WebFileService tells the open apps of changes', () => {
    const user = { id: 7, email: 'a@b.c' };
    const by_key = { id: 7, key_scope: { key_id: 2, name: 'Agent', prefix: 'abc123' } };

    function setup() {
        const ok = jest.fn(async () => undefined);
        const tracking = {
            check_account_lock: ok,
            check_table_lock: ok,
            check_not_read_only: ok,
            check_storage: ok,
            update_req_count: ok,
            deleted_rows: ok,
            add_columns: ok,
            create_columns: ok,
            add_rows: jest.fn(async () => async () => undefined),
            plan: jest.fn(async () => ({ caps: { rows_per_write: 100 } }))
        };
        const columns = () => [{ _id: 'c1', field: 'f1', headerName: 'name' }];
        const web_file_manager = {
            resolve_links: ok,
            assert_row_dates: ok,
            get_columns: jest.fn(async () => columns()),
            get_all: jest.fn(async () => ({ data: columns() })),
            batch_create: jest.fn(async (_a, _f, _t, data: any[], inserted: any[]) => {
                data.forEach((d, i) => inserted.push({ _id: `n${i}`, ...d }));
                return data.length;
            }),
            batch_update_row: jest.fn(async (_a, _f, _t, data: any[], updated: any[]) => {
                data.forEach(d => updated.push(d));
                return data.length;
            }),
            batch_update_column: jest.fn(async () => 'done'),
            update: jest.fn(async (_a, _f, _t, data) => data),
            existing_row_ids: jest.fn(async (_a, _f, ids: string[]) => ids),
            batch_delete: jest.fn(async (_a, _f, _t, data: any[]) => data.length),
            clear_all_links: ok
        };
        const live = { rows: jest.fn(), columns: jest.fn(), tables: jest.fn() };
        const service = new WebFileService(
            { get_by_account_id: jest.fn(async () => []) } as any,
            {} as any,
            web_file_manager as any,
            tracking as any,
            {} as any,
            { emit: ok } as any,
            { rows: ok, columns: ok } as any,
            { rows_changed: ok } as any,
            live as any
        );
        return { service, live, web_file_manager };
    }

    it('rows created, updated and deleted from the app', async () => {
        const { service, live } = setup();
        await service.batch_create_internal(user, 3, 'data_grid_row', [{ f1: 'x' }]);
        await service.batch_update_internal(user, 3, 'data_grid_row', [{ _id: 'a', f1: 'y' }]);
        await service.update(user, 3, 'data_grid_row', { _id: 'b', f1: 'z' });
        await service.batch_delete(user, 3, 'data_grid_row', ['a']);
        expect(live.rows.mock.calls).toEqual([
            [user, 3, 'created', ['n0']],
            [user, 3, 'updated', ['a']],
            [user, 3, 'updated', ['b']],
            [user, 3, 'deleted', ['a']]
        ]);
    });

    it('rows created, updated and deleted through /api/v1 and MCP, as the key', async () => {
        const { service, live } = setup();
        await service.external_create_rows(by_key, 3, [{ name: 'x' }], null);
        await service.external_update_rows(by_key, 3, [{ _id: 'a', name: 'y' }], null);
        await service.external_delete_rows(by_key, 3, ['a']);
        expect(live.rows.mock.calls).toEqual([
            [by_key, 3, 'created', ['n0']],
            [by_key, 3, 'updated', ['a']],
            [by_key, 3, 'deleted', ['a']]
        ]);
    });

    it('columns added, changed and deleted', async () => {
        const { service, live } = setup();
        await service.batch_create_internal(user, 3, 'data_grid_column', [{ headerName: 'age' }]);
        await service.batch_update_internal(user, 3, 'data_grid_column', [
            { _id: 'c1', field: 'f1', headerName: 'Name' }
        ]);
        await service.batch_delete(user, 3, 'data_grid_column', ['c1']);
        expect(live.columns.mock.calls).toEqual([
            [user, 3],
            [user, 3],
            [user, 3]
        ]);
        expect(live.rows).not.toHaveBeenCalled();
    });

    it('nothing when the write fails or is refused', async () => {
        const { service, live, web_file_manager } = setup();
        web_file_manager.batch_create.mockRejectedValueOnce(new Error('db down'));
        await expect(
            service.batch_create_internal(user, 3, 'data_grid_row', [{ f1: 'x' }])
        ).rejects.toThrow('db down');
        web_file_manager.batch_update_row.mockRejectedValueOnce(new Error('db down'));
        await expect(
            service.external_update_rows(by_key, 3, [{ _id: 'a', name: 'y' }], null)
        ).rejects.toThrow('db down');
        // Not a column of the table: a 400 before anything is written
        await expect(
            service.external_create_rows(by_key, 3, [{ nope: 'x' }], null)
        ).rejects.toThrow('nope is not a valid column');
        expect(live.rows).not.toHaveBeenCalled();
        expect(live.columns).not.toHaveBeenCalled();
    });
});

// Text that isn't a date, written to a date column (#460): refused with a 400 naming the
// column and the value, from the app, /api/v1 and MCP (which goes through the external_*
// paths), before any row is written; never stored as 1970-01-01
describe('WebFileService refuses non-dates in a date column', () => {
    const user = { id: 7, email: 'a@b.c' };
    const by_key = { id: 7, key_scope: { key_id: 2, name: 'Agent', prefix: 'abc123' } };

    function setup() {
        const ok = jest.fn(async () => undefined);
        const tracking = {
            check_account_lock: ok,
            check_table_lock: ok,
            check_not_read_only: ok,
            check_storage: ok,
            update_req_count: ok,
            add_rows: jest.fn(async () => async () => undefined),
            plan: jest.fn(async () => ({ caps: { rows_per_write: 100 } }))
        };
        const columns = () => [
            { _id: 'c1', field: 'f1', headerName: 'name', col_type: 'string' },
            { _id: 'c2', field: 'f2', headerName: 'due', col_type: 'date' }
        ];
        const web_file_manager: any = {
            // For the real check, over the columns above
            _collections: {
                get_dg_col: async () => ({
                    find: (query: any) => ({
                        toArray: async () =>
                            columns().filter(c => !query.col_type || c.col_type === query.col_type)
                    })
                })
            },
            resolve_links: ok,
            get_columns: jest.fn(async () => columns()),
            get_all: jest.fn(async () => ({ data: columns() })),
            batch_create: jest.fn(async () => 1),
            batch_update_row: jest.fn(async () => 1),
            update: jest.fn(async (_a, _f, _t, data) => data)
        };
        web_file_manager.assert_row_dates =
            WebFileManager.prototype.assert_row_dates.bind(web_file_manager);
        const service = new WebFileService(
            { get_by_account_id: jest.fn(async () => []) } as any,
            {} as any,
            web_file_manager as any,
            tracking as any,
            {} as any,
            { emit: ok } as any,
            { rows: ok, columns: ok } as any,
            { rows_changed: ok } as any,
            { rows: jest.fn(), columns: jest.fn(), tables: jest.fn() } as any
        );
        return { service, web_file_manager, tracking };
    }

    async function expect_refused(p: Promise<unknown>) {
        const err = await p.then(
            () => null,
            e => e
        );
        expect(err).toBeInstanceOf(HttpException);
        expect(err.getStatus()).toBe(HttpStatus.BAD_REQUEST);
        expect(err.message).toMatch(/"next week" isn't a date \(column "due"\)/);
    }

    it('from the app: create, update and batch update', async () => {
        const { service, web_file_manager, tracking } = setup();
        await expect_refused(
            service.batch_create_internal(user, 3, 'data_grid_row', [{ f2: 'next week' }])
        );
        await expect_refused(
            service.update(user, 3, 'data_grid_row', { _id: 'a', f2: 'next week' })
        );
        await expect_refused(
            service.batch_update_internal(user, 3, 'data_grid_row', [
                { _id: 'a', f2: '2026-11-03' },
                { _id: 'b', f2: 'next week' }
            ])
        );
        expect(web_file_manager.batch_create).not.toHaveBeenCalled();
        expect(web_file_manager.update).not.toHaveBeenCalled();
        // Not even the first, good row
        expect(web_file_manager.batch_update_row).not.toHaveBeenCalled();
        // Refused before the row count goes up
        expect(tracking.add_rows).not.toHaveBeenCalled();
    });

    it('through /api/v1 and MCP, by column name', async () => {
        const { service, web_file_manager } = setup();
        await expect_refused(
            service.external_create_rows(by_key, 3, [{ name: 'x', due: 'next week' }], null)
        );
        await expect_refused(
            service.external_update_rows(by_key, 3, [{ _id: 'a', due: 'next week' }], null)
        );
        expect(web_file_manager.batch_create).not.toHaveBeenCalled();
        expect(web_file_manager.batch_update_row).not.toHaveBeenCalled();
    });

    it('lets dates and empty cells through', async () => {
        const { service, web_file_manager } = setup();
        await service.external_create_rows(
            by_key,
            3,
            [{ name: 'x', due: '2026-11-03' }, { due: null }, { due: '' }, { name: 'TBD' }],
            null
        );
        await service.update(user, 3, 'data_grid_row', { _id: 'a', f2: '2026-11-03 02:30:00 PM' });
        expect(web_file_manager.batch_create).toHaveBeenCalledTimes(1);
        expect(web_file_manager.update).toHaveBeenCalledTimes(1);
    });
});
