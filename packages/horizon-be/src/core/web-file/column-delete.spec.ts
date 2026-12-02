import { ObjectId } from 'mongodb';
import { WebFileManager } from './web-file.manager';

// WebFileManager.batch_delete for columns (#461): every column's update and the $unset of its
// cells are awaited before it answers, and their errors reach the caller.
describe('WebFileManager.batch_delete of columns (#461)', () => {
    const A = new ObjectId();
    const B = new ObjectId();

    function setup(opts: { fail_unset?: boolean } = {}) {
        const columns = new Map<string, Record<string, any>>([
            [String(A), { _id: A, field: 'a', headerName: 'Name' }],
            [String(B), { _id: B, field: 'b', headerName: 'Age', deleted: true }]
        ]);
        const log: string[] = [];
        const col_coll = {
            findOneAndUpdate: jest.fn(async (filter, update) => {
                await new Promise(r => setTimeout(r, 5));
                const col = columns.get(String(filter._id));
                if (!col || col.deleted === true) return null;
                Object.assign(col, update.$set);
                log.push(`deleted ${col.field}`);
                return { ...col };
            })
        };
        const row_coll = {
            updateMany: jest.fn(async (_filter, update) => {
                await new Promise(r => setTimeout(r, 5));
                if (opts.fail_unset) throw new Error('write failed');
                log.push(`unset ${Object.keys(update.$unset).join(',')}`);
                return { modifiedCount: 3 };
            })
        };
        const manager: any = {
            _collections: {
                get_dg_col: jest.fn(async () => col_coll),
                get_dg_row: jest.fn(async () => row_coll)
            }
        };
        const run = (ids: string[]) =>
            WebFileManager.prototype.batch_delete.call(manager, 1, 2, 'data_grid_column', ids);
        return { run, log, columns, col_coll, row_coll };
    }

    it('answers only once the column is marked deleted and its cells are gone', async () => {
        const t = setup();
        await expect(t.run([String(A)])).resolves.toBe('success');
        expect(t.log).toEqual(['deleted a', 'unset a']);
        expect(t.columns.get(String(A)).deleted).toBe(true);
        expect(t.row_coll.updateMany).toHaveBeenCalledWith({}, { $unset: { a: '' } });
    });

    it('skips a column already deleted or missing', async () => {
        const t = setup();
        await t.run([String(B), String(new ObjectId())]);
        expect(t.row_coll.updateMany).not.toHaveBeenCalled();
        expect(t.log).toEqual([]);
    });

    it('passes an error on to the caller', async () => {
        const t = setup({ fail_unset: true });
        await expect(t.run([String(A)])).rejects.toThrow('write failed');
    });

    it('refuses an id that is not an ObjectId before writing anything', async () => {
        const t = setup();
        await expect(t.run(['nope'])).rejects.toThrow();
        expect(t.col_coll.findOneAndUpdate).not.toHaveBeenCalled();
    });
});
