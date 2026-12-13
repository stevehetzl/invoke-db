import { table_named } from './table-lookup';

describe('table_named (#527)', () => {
    const items = [
        { id: 1, name: 'Job Hunt', type: 'dir' },
        { id: 2, name: 'Job Hunt', type: 'file' },
        { id: 3, name: 'Job  Hunt', type: 'file' },
        { id: 4, name: 'people', type: 'file' }
    ];

    it('finds a table whose name has a space, as the decoded ?table=Job%20Hunt', () => {
        expect(table_named(items, decodeURIComponent('Job%20Hunt'))?.id).toBe(2);
        expect(table_named(items, 'job hunt')?.id).toBe(2);
        expect(table_named(items, '  Job Hunt ')?.id).toBe(2);
    });

    it('tells names apart by the spaces inside them', () => {
        expect(table_named(items, 'Job  Hunt')?.id).toBe(3);
        expect(table_named(items, 'JobHunt')).toBeUndefined();
    });

    it('never answers a folder', () => {
        expect(table_named([items[0]], 'Job Hunt')).toBeUndefined();
    });

    it('finds nothing for an empty or missing name', () => {
        expect(table_named(items, '')).toBeUndefined();
        expect(table_named(items, '   ')).toBeUndefined();
        expect(table_named(items, undefined as any)).toBeUndefined();
        expect(table_named(null, 'people')).toBeUndefined();
    });
});
