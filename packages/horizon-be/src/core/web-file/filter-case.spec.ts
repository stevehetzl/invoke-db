import { default_filter_case } from './filter-case';

describe('default_filter_case', () => {
    it('sets case on column filters, keeping one given', () => {
        const filters: any = {
            a: { value: 'x', type: 'contains' },
            b: { value: 'y', type: 'equals', case: 'sensitive' }
        };
        default_filter_case(filters);
        expect(filters.a.case).toBe('insensitive');
        expect(filters.b.case).toBe('sensitive');
    });

    it("sets case inside $or, never on $or itself (the phone's search)", () => {
        const filters: any = {
            $or: {
                a: { value: 'o', type: 'contains', col_type: 'string' },
                b: { value: 'o', type: 'contains', col_type: 'string' }
            }
        };
        default_filter_case(filters);
        expect(Object.keys(filters.$or)).toEqual(['a', 'b']);
        expect(filters.$or.a.case).toBe('insensitive');
        expect(filters.$or.b.case).toBe('insensitive');
    });

    it('leaves $group, lists and missing filters alone', () => {
        const filters: any = { $group: 'a', b: [{ value: 1, type: 'equals' }] };
        default_filter_case(filters);
        expect(filters.$group).toBe('a');
        expect(filters.b).toEqual([{ value: 1, type: 'equals' }]);
        expect(() => default_filter_case(undefined)).not.toThrow();
    });
});
