import { HttpException, HttpStatus } from '@nestjs/common';
import { FileDirectoryService, with_folder_contents } from './file-directory.service';
import { TABLE_LOCK_REASON } from '@app/core/tracking/tracking.manager';

// Stand-ins below; the real ones pull in TypeORM and ESM-only packages
jest.mock('../account/account.service', () => ({}));
jest.mock('../web-file/web-file-prc-notify.service', () => ({}));

const ACCT = 7;
const MAX_TABLES = 3;

/** An account already holding `tables` saved tables, under a plan allowing MAX_TABLES. */
function setup(tables: number) {
    const saved: any[] = [];
    for (let i = 0; i < tables; i++) {
        saved.push({ id: i + 1, account_id: ACCT, name: `t${i}`, type: 'file', deleted: false });
    }
    const repo = {
        find: jest.fn(async ({ where }) =>
            saved.filter(f => f.account_id === where.account_id && !f.deleted)
        ),
        save: jest.fn(async f => {
            const row = { ...f, id: saved.length + 1 };
            saved.push(row);
            return row;
        })
    };
    const account_service = {
        get: jest.fn(async id => ({ id, email_verified: true }))
    };
    // Mirrors TrackingManager.add_table: saved tables plus this one must fit the limit
    const tracking_manager = {
        check_account_lock: jest.fn(async () => undefined),
        add_table: jest.fn(async () => {
            const count = saved.filter(f => f.type === 'file' && !f.deleted).length;
            if (count + 1 > MAX_TABLES) {
                throw new HttpException('Table limit exceeded', HttpStatus.FORBIDDEN);
            }
            return async () => undefined;
        })
    };
    const web_file_manager = { create_new: jest.fn(async () => undefined) };
    const onboarding_manager = { record_table_created: jest.fn(async () => undefined) };
    const audit_svc = { record: jest.fn(async () => undefined) };
    const live = { tables: jest.fn() };
    const svc = new FileDirectoryService(
        repo as any,
        account_service as any,
        web_file_manager as any,
        tracking_manager as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        onboarding_manager as any,
        audit_svc as any,
        {} as any,
        live as any
    );
    return { svc, saved, tracking_manager, web_file_manager, live };
}

describe('FileDirectoryService.create and the table limit (#237)', () => {
    it('lets an account at its table limit create a folder', async () => {
        const { svc, saved, tracking_manager, web_file_manager } = setup(MAX_TABLES);
        const res = await svc.create(ACCT, { name: 'Archive', type: 'dir' }, true);
        expect(res).toMatchObject({ name: 'Archive', type: 'dir', account_id: ACCT });
        expect(saved).toHaveLength(MAX_TABLES + 1);
        expect(tracking_manager.add_table).not.toHaveBeenCalled();
        expect(web_file_manager.create_new).not.toHaveBeenCalled();
    });

    it('still refuses a table at the limit with 403', async () => {
        const { svc, saved } = setup(MAX_TABLES);
        const err = await svc.create(ACCT, { name: 'One more', type: 'file' }, false).catch(e => e);
        expect(err).toBeInstanceOf(HttpException);
        expect(err.getStatus()).toBe(HttpStatus.FORBIDDEN);
        expect(saved).toHaveLength(MAX_TABLES);
    });

    it('reserves a place for a table under the limit', async () => {
        const { svc, saved, tracking_manager } = setup(MAX_TABLES - 1);
        await svc.create(ACCT, { name: 'Last one', type: 'file' }, false);
        expect(tracking_manager.add_table).toHaveBeenCalledTimes(1);
        expect(saved).toHaveLength(MAX_TABLES);
    });
});

describe('with_folder_contents: deleting a folder (#357)', () => {
    const item = (id: number, parent_id: number | null, type = 'file') => ({ id, parent_id, type });
    const live = [
        item(1, null, 'dir'),
        item(2, 1),
        item(3, 1),
        item(4, null),
        item(5, 1, 'dir'),
        item(6, 5)
    ];
    const ids = (items: { id: number }[]) => items.map(i => i.id);

    it('takes what is in a folder, before the folder', () => {
        expect(ids(with_folder_contents([live[0]], live))).toEqual([2, 3, 6, 5, 1]);
    });

    it('leaves a table or an empty folder alone', () => {
        expect(ids(with_folder_contents([live[3]], live))).toEqual([4]);
        expect(ids(with_folder_contents([item(9, null, 'dir')], live))).toEqual([9]);
    });

    it('lists each item once when a table and its folder are both asked for', () => {
        expect(ids(with_folder_contents([live[1], live[0]], live))).toEqual([2, 3, 6, 5, 1]);
    });
});

describe('FileDirectoryService.update_owned and names in use (#366)', () => {
    /** Two tables at the top level, a folder holding a table named "orders", and a folder. */
    function with_items() {
        const items: any[] = [
            { id: 1, account_id: ACCT, name: 'Customers', type: 'file', parent_id: null },
            { id: 2, account_id: ACCT, name: 'Orders', type: 'file', parent_id: null },
            { id: 3, account_id: ACCT, name: 'Archive', type: 'dir', parent_id: null },
            { id: 4, account_id: ACCT, name: 'orders', type: 'file', parent_id: 3 },
            { id: 5, account_id: ACCT, name: 'Old', type: 'file', parent_id: 3, deleted: true }
        ].map(f => ({ deleted: false, ...f }));
        const repo = {
            find: jest.fn(async ({ where }) =>
                items.filter(f => f.account_id === where.account_id && !f.deleted)
            ),
            // A copy, like a query: the row as it was is kept apart from the update
            findOneBy: jest.fn(async ({ id }) => {
                const found = items.find(f => f.id === id);
                return found ? { ...found } : null;
            }),
            update: jest.fn(async (id, changes) => {
                Object.assign(
                    items.find(f => f.id === id),
                    changes
                );
            })
        };
        const audit_svc = { record: jest.fn(async () => undefined) };
        const account_service = { get: jest.fn(async id => ({ id })) };
        const tracking_manager = { check_account_lock: jest.fn(async () => undefined) };
        const live = { tables: jest.fn() };
        const svc = new FileDirectoryService(
            repo as any,
            account_service as any,
            {} as any,
            tracking_manager as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            audit_svc as any,
            {} as any,
            live as any
        );
        return { svc, repo, items, live };
    }

    const refused = async (p: Promise<any>) => {
        const err = await p.catch(e => e);
        expect(err).toBeInstanceOf(HttpException);
        expect(err.message).toBe('Name in use');
    };

    it('refuses renaming onto a name taken in the same folder, in any case', async () => {
        const { svc, repo } = with_items();
        await refused(svc.update_owned(ACCT, 1, { name: 'orders' }));
        expect(repo.update).not.toHaveBeenCalled();
    });

    it('refuses moving into a folder holding the same name', async () => {
        const { svc, repo } = with_items();
        await refused(svc.update_owned(ACCT, 2, { parent_id: 3 }));
        await refused(svc.update_owned(ACCT, 4, { parent_id: null }));
        expect(repo.update).not.toHaveBeenCalled();
    });

    it('lets an item keep its own name, or change its case', async () => {
        const { svc, items } = with_items();
        await svc.update_owned(ACCT, 2, { name: 'Orders' });
        await svc.update_owned(ACCT, 2, { name: 'ORDERS' });
        expect(items[1].name).toBe('ORDERS');
    });

    it("records a rename under the actor it's given (#457), else the account's user", async () => {
        const { svc } = with_items();
        const audit = (svc as any).audit_svc.record as jest.Mock;
        const actor = { type: 'api_key', label: 'Agent (abc123…)', key_id: 5 } as any;
        await svc.update_owned(ACCT, 2, { name: 'Purchases' }, actor);
        expect(audit.mock.calls[0][3]).toEqual({ table_name: 'Purchases', actor });
        await svc.update_owned(ACCT, 2, { name: 'Sales' });
        expect(audit.mock.calls[1][3]).toEqual({ table_name: 'Sales', actor: undefined });
    });

    it('allows a name used by another type or a deleted item, or in another folder', async () => {
        const { svc, items } = with_items();
        await svc.update_owned(ACCT, 1, { name: 'Archive' });
        await svc.update_owned(ACCT, 4, { name: 'Old' });
        await svc.update_owned(ACCT, 1, { name: 'Customers', parent_id: 3 });
        expect(items[0]).toMatchObject({ name: 'Customers', parent_id: 3 });
        expect(items[3].name).toBe('Old');
    });

    it('tells the open apps of a rename or a move (#458), under the actor given', async () => {
        const { svc, live } = with_items();
        const actor = { type: 'app', label: 'Claude (connected app)', grant_id: 2 } as any;
        await svc.update_owned(ACCT, 2, { name: 'Purchases' }, actor);
        expect(live.tables).toHaveBeenLastCalledWith({ id: ACCT }, 'renamed', [2], actor);
        await svc.update_owned(ACCT, 1, { parent_id: 3 });
        expect(live.tables).toHaveBeenLastCalledWith({ id: ACCT }, 'moved', [1], undefined);
        expect(live.tables).toHaveBeenCalledTimes(2);
    });

    it('sends nothing when nothing changed or the change is refused (#458)', async () => {
        const { svc, live } = with_items();
        await svc.update_owned(ACCT, 2, { name: 'Orders' });
        await refused(svc.update_owned(ACCT, 1, { name: 'orders' }));
        expect(live.tables).not.toHaveBeenCalled();
    });
});

describe('FileDirectoryService and live changes of tables (#458)', () => {
    it('tells the open apps of a new table or folder, under the actor given', async () => {
        const { svc, live } = setup(0);
        const actor = { type: 'api_key', label: 'Agent (abc123…)', key_id: 5 } as any;
        const res = await svc.create(ACCT, { name: 'Leads', type: 'file' }, false, actor);
        expect(live.tables).toHaveBeenCalledWith(
            { id: ACCT, email_verified: true },
            'created',
            [res.id],
            actor
        );
        await svc.create(ACCT, { name: 'Archive', type: 'dir' }, true);
        expect(live.tables).toHaveBeenCalledTimes(2);
    });

    it('sends nothing when the table is refused', async () => {
        const { svc, live } = setup(MAX_TABLES);
        await svc.create(ACCT, { name: 'One more', type: 'file' }, false).catch(() => null);
        expect(live.tables).not.toHaveBeenCalled();
    });

    it('sends one message for a deleted folder and the tables in it', async () => {
        const items: any[] = [
            { id: 1, account_id: ACCT, name: 'Archive', type: 'dir', parent_id: null },
            { id: 2, account_id: ACCT, name: 'Old', type: 'file', parent_id: 1 }
        ].map(f => ({ deleted: false, ...f }));
        const repo = {
            // The ids asked for, then the account's live items
            findBy: jest.fn(async (where: any) =>
                where.id ? [items[0]] : items.filter(f => !f.deleted)
            ),
            update: jest.fn(async (id, changes) =>
                Object.assign(
                    items.find(f => f.id === id),
                    changes
                )
            )
        };
        const ok = jest.fn(async () => undefined);
        const live = { tables: jest.fn() };
        const svc = new FileDirectoryService(
            repo as any,
            {} as any,
            { delete_dg: ok, clear_all_links: ok } as any,
            { check_account_lock: ok, deleted_table: ok } as any,
            { file_delete_request: jest.fn() } as any,
            { remove: ok } as any,
            { remove_for_table: ok } as any,
            { remove_for_table: ok } as any,
            {} as any,
            { record: ok } as any,
            { remove_table: ok } as any,
            live as any
        );
        const account = { id: ACCT, email: 'a@b.c' };
        await svc.batch_delete(account, { ids: [1] });
        expect(live.tables).toHaveBeenCalledTimes(1);
        expect(live.tables).toHaveBeenCalledWith(account, 'deleted', [2, 1]);
    });

    it("sends nothing when a table in the batch isn't the caller's", async () => {
        const repo = {
            findBy: jest.fn(async () => [{ id: 9, account_id: 99, type: 'file' }])
        };
        const live = { tables: jest.fn() };
        const none = {} as any;
        const svc = new FileDirectoryService(
            repo as any,
            none,
            none,
            { check_account_lock: jest.fn() } as any,
            none,
            none,
            none,
            none,
            none,
            none,
            none,
            live as any
        );
        await expect(svc.batch_delete({ id: ACCT }, { ids: [9] })).rejects.toThrow();
        expect(live.tables).not.toHaveBeenCalled();
    });
});

describe('FileDirectoryService on a locked or read-only account (#560)', () => {
    const locked = new HttpException('Account locked: unpaid', HttpStatus.FORBIDDEN);

    /** A table and a folder, with stand-ins for all a delete touches. */
    function with_table() {
        const items: any[] = [
            { id: 1, account_id: ACCT, name: 'Customers', type: 'file', deleted: false },
            { id: 2, account_id: ACCT, name: 'Archive', type: 'dir', deleted: false }
        ];
        const repo = {
            find: jest.fn(async () => items.filter(f => !f.deleted)),
            findBy: jest.fn(async () => [items[0]]),
            findOneBy: jest.fn(async ({ id }) => {
                const found = items.find(f => f.id === id);
                return found ? { ...found } : null;
            }),
            save: jest.fn(),
            update: jest.fn(async (id, changes) => {
                Object.assign(
                    items.find(f => f.id === id),
                    changes
                );
            })
        };
        const ok = jest.fn(async () => undefined);
        // Read-only: nothing here may ask, except to add a table
        const tracking_manager = {
            check_account_lock: jest.fn(async () => undefined),
            check_not_read_only: jest.fn(async () => {
                throw new HttpException('read only', HttpStatus.FORBIDDEN);
            }),
            add_table: jest.fn(),
            deleted_table: jest.fn(async () => undefined)
        };
        const svc = new FileDirectoryService(
            repo as any,
            { get: jest.fn(async id => ({ id, email_verified: true })) } as any,
            { delete_dg: ok } as any,
            tracking_manager as any,
            { file_delete_request: jest.fn() } as any,
            { remove: ok } as any,
            { remove_for_table: ok } as any,
            { remove_for_table: ok } as any,
            {} as any,
            { record: ok } as any,
            { remove_table: ok } as any,
            { tables: jest.fn() } as any
        );
        jest.spyOn(svc, 'clear_links_to_table').mockResolvedValue(undefined);
        return { svc, repo, items, tracking_manager };
    }

    it('refuses creating, renaming, moving and deleting on a locked account', async () => {
        const { svc, repo, tracking_manager } = with_table();
        tracking_manager.check_account_lock.mockRejectedValue(locked);
        for (const type of ['file', 'dir']) {
            await expect(svc.create(ACCT, { name: 'New', type }, true)).rejects.toBe(locked);
        }
        await expect(svc.update_owned(ACCT, 1, { name: 'Renamed' })).rejects.toBe(locked);
        await expect(svc.update_owned(ACCT, 1, { parent_id: 2 })).rejects.toBe(locked);
        await expect(svc.batch_delete({ id: ACCT }, { ids: [1] })).rejects.toBe(locked);
        expect(tracking_manager.add_table).not.toHaveBeenCalled();
        expect(repo.save).not.toHaveBeenCalled();
        expect(repo.update).not.toHaveBeenCalled();
    });

    it('lets the table-limit lock delete tables, which is how it lifts, and no more', async () => {
        const { svc, items, tracking_manager } = with_table();
        tracking_manager.check_account_lock.mockRejectedValue(locked);
        await expect(svc.update_owned(ACCT, 1, { name: 'Renamed' })).rejects.toBe(locked);
        await svc.batch_delete(
            { id: ACCT, locked: true, locked_reason: TABLE_LOCK_REASON },
            { ids: [1] }
        );
        expect(items[0].deleted).toBe(true);
        expect(tracking_manager.deleted_table).toHaveBeenCalled();
    });

    it('still renames and deletes on a read-only account', async () => {
        const { svc, items } = with_table();
        await svc.update_owned(ACCT, 1, { name: 'Renamed' });
        await svc.batch_delete({ id: ACCT }, { ids: [1] });
        expect(items[0]).toMatchObject({ name: 'Renamed', deleted: true });
    });
});
