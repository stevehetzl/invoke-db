import { HttpException } from '@nestjs/common';
import {
    AGGREGATE_TIME_LIMIT_MS,
    DEFAULT_GROUP_LIMIT,
    MAX_AGGREGATES,
    aggregate_error,
    aggregate_pipeline,
    aggregate_result,
    parse_aggregate_query
} from './row-aggregate';
import { QueryColumn } from './row-query';

const columns: QueryColumn[] = [
    { name: 'region', header_name: 'Region', field: 'a', type: 'string' },
    { name: 'amount', field: 'b', type: 'number' },
    { name: 'sold', field: 'c', type: 'date' },
    { name: 'customer', field: 'd', type: 'string', link: true }
];

const count = [{ op: 'count' }];
const parse = (body: unknown, max = 1000) => parse_aggregate_query(body, columns, max);
const number_value = {
    $cond: [
        { $and: [{ $isNumber: '$b' }, { $gt: ['$b', -Infinity] }, { $lt: ['$b', Infinity] }] },
        '$b',
        null
    ]
};

describe('parse_aggregate_query', () => {
    it('takes filters like /query, group columns and aggregates', () => {
        const q = parse({
            filters: [{ column: 'amount', op: 'gt', value: 5 }],
            group_by: ['Region', { column: 'sold', by: 'month' }],
            aggregates: [{ op: 'count' }, { op: 'sum', column: 'amount' }]
        });
        expect(q.filter).toEqual({ $and: [{ b: { $gt: 5 } }] });
        expect(q.group.map(g => [g.column.field, g.by])).toEqual([
            ['a', undefined],
            ['c', 'month']
        ]);
        expect(q.aggregates.map(a => a.key)).toEqual(['count', 'sum_amount']);
        expect(q.order).toBe('value');
        expect(q.limit).toBe(DEFAULT_GROUP_LIMIT);
    });

    it('groups a date column by day by default', () => {
        expect(parse({ group_by: ['sold'], aggregates: count }).group[0].by).toBe('day');
    });

    it('caps the groups at the most the plan allows', () => {
        expect(parse({ aggregates: count }, 50).limit).toBe(50);
        expect(parse({ aggregates: count, limit: 50 }, 50).limit).toBe(50);
        expect(() => parse({ aggregates: count, limit: 51 }, 50)).toThrow(/1 to 50/);
        expect(() => parse({ aggregates: count, limit: 0 })).toThrow(/limit/);
        expect(() => parse({ aggregates: count, limit: 1.5 })).toThrow(/limit/);
    });

    it('takes min and max of number, date and text columns, and count of any', () => {
        const q = parse({
            aggregates: [
                { op: 'min', column: 'sold' },
                { op: 'max', column: 'region' },
                { op: 'count', column: 'customer' },
                { op: 'avg', column: 'amount' }
            ]
        });
        expect(q.aggregates.map(a => a.key)).toEqual([
            'min_sold',
            'max_region',
            'count_customer',
            'avg_amount'
        ]);
    });

    it('refuses a sum or average of a column that is not a number', () => {
        for (const op of ['sum', 'avg']) {
            expect(() => parse({ aggregates: [{ op, column: 'region' }] })).toThrow(
                `${op} only works on number columns; region is a text column`
            );
            expect(() => parse({ aggregates: [{ op, column: 'sold' }] })).toThrow(/a date column/);
            expect(() => parse({ aggregates: [{ op, column: 'customer' }] })).toThrow(
                /a link column/
            );
        }
        expect(() => parse({ aggregates: [{ op: 'max', column: 'customer' }] })).toThrow(/link/);
    });

    it('refuses anything outside the fixed options with a 400', () => {
        const bad: [unknown, RegExp][] = [
            [{}, /aggregates must be/],
            [{ aggregates: [] }, /aggregates must be/],
            [{ aggregates: ['count'] }, /must be \{ op, column \}/],
            [{ aggregates: [{ op: '$push', column: 'amount' }] }, /unknown op/],
            [{ aggregates: [{ op: 'sum' }] }, /needs a column/],
            [{ aggregates: [{ op: 'sum', column: '$amount' }] }, /unknown column/],
            [{ aggregates: [{ op: 'count', column: '_id' }] }, /_id/],
            [{ aggregates: [{ op: 'count', expr: 1 }] }, /Unknown aggregates\[0\] key/],
            [{ aggregates: [...count, ...count] }, /twice/],
            [{ aggregates: Array(MAX_AGGREGATES + 1).fill({ op: 'count' }) }, /At most/],
            [{ aggregates: count, group_by: 'region' }, /group_by must be an array/],
            [{ aggregates: count, group_by: ['nope'] }, /unknown column/],
            [{ aggregates: count, group_by: ['_id'] }, /_id/],
            [{ aggregates: count, group_by: [1] }, /column name/],
            [{ aggregates: count, group_by: ['region', 'Region'] }, /grouped twice/],
            [{ aggregates: count, group_by: ['region', 'amount', 'sold', 'customer'] }, /At most/],
            [{ aggregates: count, group_by: [{ column: 'region', by: 'day' }] }, /date columns/],
            [{ aggregates: count, group_by: [{ column: 'sold', by: 'year' }] }, /day or month/],
            [{ aggregates: count, order: { $natural: 1 } }, /order must be/],
            [{ aggregates: count, pipeline: [] }, /Unknown body key/],
            [{ aggregates: count, filters: [{ column: 'nope', op: 'eq', value: 1 }] }, /unknown/],
            [[1], /JSON object/]
        ];
        bad.forEach(([body, message]) => {
            expect(() => parse(body)).toThrow(message);
            try {
                parse(body);
            } catch (ex) {
                expect((ex as HttpException).getStatus()).toBe(400);
            }
        });
    });
});

describe('aggregate_pipeline', () => {
    it('gives one row of totals without group columns', () => {
        const q = parse({ aggregates: [{ op: 'count' }, { op: 'sum', column: 'amount' }] });
        expect(aggregate_pipeline(q)).toEqual([
            { $match: {} },
            { $group: { _id: null, v0: { $sum: 1 }, v1: { $sum: number_value } } },
            { $sort: { v0: -1, _id: 1 } },
            { $limit: DEFAULT_GROUP_LIMIT + 1 }
        ]);
    });

    it('groups by columns, empty and wrong-type values as null', () => {
        const q = parse({
            group_by: ['region', { column: 'sold', by: 'month' }, 'amount'],
            aggregates: [{ op: 'avg', column: 'amount' }],
            order: 'group',
            limit: 5
        });
        const [, group, sort, limit] = aggregate_pipeline(q) as any[];
        expect(group.$group._id).toEqual({
            g0: { $cond: [{ $eq: [{ $ifNull: ['$a', ''] }, ''] }, null, '$a'] },
            g1: {
                $cond: [
                    { $eq: [{ $type: '$c' }, 'date'] },
                    { $dateToString: { format: '%Y-%m', date: '$c' } },
                    null
                ]
            },
            g2: number_value
        });
        expect(group.$group.v0).toEqual({ $avg: number_value });
        expect(sort).toEqual({ $sort: { '_id.g0': 1, '_id.g1': 1, '_id.g2': 1 } });
        expect(limit).toEqual({ $limit: 6 });
    });

    it('counts non-empty cells, groups links and takes min of dates and text', () => {
        const q = parse({
            group_by: ['customer'],
            aggregates: [
                { op: 'count', column: 'amount' },
                { op: 'min', column: 'sold' },
                { op: 'min', column: 'region' }
            ]
        });
        const group = (aggregate_pipeline(q)[1] as any).$group;
        expect(group._id.g0).toEqual({
            $cond: [
                { $isArray: '$d' },
                { $cond: [{ $eq: [{ $size: '$d' }, 0] }, null, '$d'] },
                null
            ]
        });
        expect(group.v0).toEqual({ $sum: { $cond: [{ $eq: [number_value, null] }, 0, 1] } });
        expect(group.v1).toEqual({
            $min: { $cond: [{ $eq: [{ $type: '$c' }, 'date'] }, '$c', null] }
        });
        expect(group.v2).toEqual({
            $min: {
                $cond: [
                    { $and: [{ $eq: [{ $type: '$a' }, 'string'] }, { $ne: ['$a', ''] }] },
                    '$a',
                    null
                ]
            }
        });
    });
});

describe('aggregate_result', () => {
    it('keys groups and values by column name', () => {
        const q = parse({
            group_by: ['region'],
            aggregates: [
                { op: 'sum', column: 'amount' },
                { op: 'max', column: 'sold' }
            ],
            limit: 2
        });
        const docs = [
            { _id: { g0: 'North' }, v0: 120, v1: new Date('2026-03-04T00:00:00Z') },
            { _id: { g0: null }, v0: 0, v1: null },
            { _id: { g0: 'South' }, v0: 1, v1: null }
        ];
        expect(aggregate_result(docs, q)).toEqual({
            data: [
                {
                    group: { region: 'North' },
                    values: { sum_amount: 120, max_sold: '2026-03-04T00:00:00.000Z' }
                },
                { group: { region: null }, values: { sum_amount: 0, max_sold: null } }
            ],
            truncated: true
        });
        expect(aggregate_result(docs.slice(0, 2), q).truncated).toBe(false);
        expect(aggregate_result([], q)).toEqual({ data: [], truncated: false });
    });

    it('answers one row of totals even when no row matched', () => {
        const q = parse({
            aggregates: [
                { op: 'count' },
                { op: 'sum', column: 'amount' },
                { op: 'avg', column: 'amount' },
                { op: 'min', column: 'sold' }
            ]
        });
        expect(aggregate_result([], q)).toEqual({
            data: [
                {
                    group: {},
                    values: { count: 0, sum_amount: 0, avg_amount: null, min_sold: null }
                }
            ],
            truncated: false
        });
    });
});

describe('aggregate_error', () => {
    it('makes a stopped aggregation a 400 that says to narrow the filters', () => {
        const error = aggregate_error({ code: 50, codeName: 'MaxTimeMSExpired' });
        expect(error).toBeInstanceOf(HttpException);
        expect(error.getStatus()).toBe(400);
        expect(error.message).toContain(`${AGGREGATE_TIME_LIMIT_MS / 1000} seconds`);
        expect(error.message).toContain('Narrow the filters');
    });

    it('leaves other errors alone', () => {
        const other = new Error('boom');
        expect(aggregate_error(other)).toBe(other);
    });
});
