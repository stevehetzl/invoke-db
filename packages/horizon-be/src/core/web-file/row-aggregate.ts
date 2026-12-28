// Totals and groups over a table's rows (#541): POST /api/v1/aggregate and the MCP tool
// aggregate_rows. Turns a JSON body (filters, group_by, aggregates, order, limit) into a MongoDB
// aggregation, after checking it against the table's columns like /api/v1/query's body
// (row-query.ts). Pure functions, unit-tested in row-aggregate.spec.ts; the manager runs the
// result (WebFileManager.aggregate_rows).
//
// Nothing from the body reaches Mongo as a key or an operator: field names come from the table's
// column definitions, and the group keys and aggregates from the fixed lists below.
//
// Empty cells and values of the wrong type: a group column's empty values (null, missing, '' or
// a link cell with no links) make one group, null; so does a value that isn't a number in a
// number column, or isn't a date in a date column. sum, avg, min and max skip them, and
// count of a column counts only the others.
import { HttpException, HttpStatus } from '@nestjs/common';
import {
    DEFAULT_QUERY_LIMIT,
    MAX_QUERY_LIMIT,
    QueryColumn,
    bad_request,
    check_body,
    check_keys,
    column_lookup,
    is_plain_object,
    parse_filters,
    show
} from './row-query';

export const AGGREGATE_OPS = ['count', 'sum', 'avg', 'min', 'max'] as const;
export const DATE_GROUPS = ['day', 'month'] as const;
export const AGGREGATE_ORDERS = ['value', 'group'] as const;
export const MAX_GROUP_COLUMNS = 3;
export const MAX_AGGREGATES = 10;
// Groups returned when the body has no limit; the most is the plan's query page
export const DEFAULT_GROUP_LIMIT = DEFAULT_QUERY_LIMIT;
// The database stops an aggregation that runs longer (maxTimeMS)
export const AGGREGATE_TIME_LIMIT_MS = 10000;

const AGGREGATE_KEYS = ['filters', 'match', 'group_by', 'aggregates', 'order', 'limit'];
// Mongo's MaxTimeMSExpired
const MAX_TIME_EXPIRED = 50;

export type AggregateOp = (typeof AGGREGATE_OPS)[number];
export type DateGroup = (typeof DATE_GROUPS)[number];
export type AggregateOrder = (typeof AGGREGATE_ORDERS)[number];

export interface GroupKey {
    column: QueryColumn;
    // Date columns only
    by?: DateGroup;
}

export interface Aggregate {
    op: AggregateOp;
    // None: count of rows
    column?: QueryColumn;
    // Its name in the answer: count, sum_<column>...
    key: string;
}

export interface AggregateQuery {
    filter: Record<string, any>;
    group: GroupKey[];
    aggregates: Aggregate[];
    order: AggregateOrder;
    limit: number;
}

export interface AggregateResult {
    data: { group: Record<string, unknown>; values: Record<string, unknown> }[];
    truncated: boolean;
}

function kind_of(column: QueryColumn) {
    if (column.link) return 'link';
    return column.type === 'string' ? 'text' : column.type;
}

function table_column(find: ReturnType<typeof column_lookup>, name: unknown, where: string) {
    const col = find(name, where);
    if (col === 'id') bad_request(`${where}: _id can't be grouped or aggregated`);
    return col;
}

function parse_group_by(group_by: unknown, columns: QueryColumn[]): GroupKey[] {
    if (group_by === undefined) return [];
    if (!Array.isArray(group_by)) {
        bad_request('group_by must be an array of column names or { column, by }');
    }
    if (group_by.length > MAX_GROUP_COLUMNS) {
        bad_request(`At most ${MAX_GROUP_COLUMNS} group_by columns`);
    }
    const find = column_lookup(columns);
    const out: GroupKey[] = [];
    group_by.forEach((item, i) => {
        const where = `group_by[${i}]`;
        let name: unknown = item;
        let by: unknown;
        if (is_plain_object(item)) {
            check_keys(item, ['column', 'by'], where);
            name = item.column;
            by = item.by;
        } else if (typeof item !== 'string') {
            bad_request(`${where} must be a column name or { column, by }`);
        }
        const column = table_column(find, name, where);
        if (out.some(g => g.column.field === column.field)) {
            bad_request(`${where}: ${show(name)} is grouped twice`);
        }
        if (column.type !== 'date') {
            if (by !== undefined) bad_request(`${where}: by only applies to date columns`);
            out.push({ column });
            return;
        }
        if (by !== undefined && !DATE_GROUPS.includes(by as DateGroup)) {
            bad_request(`${where}: by must be ${DATE_GROUPS.join(' or ')}`);
        }
        out.push({ column, by: (by as DateGroup) ?? 'day' });
    });
    return out;
}

function parse_aggregates(aggregates: unknown, columns: QueryColumn[]): Aggregate[] {
    if (!Array.isArray(aggregates) || aggregates.length === 0) {
        bad_request('aggregates must be a non-empty array of { op, column }');
    }
    if (aggregates.length > MAX_AGGREGATES) bad_request(`At most ${MAX_AGGREGATES} aggregates`);
    const find = column_lookup(columns);
    const out: Aggregate[] = [];
    aggregates.forEach((item, i) => {
        const where = `aggregates[${i}]`;
        if (!is_plain_object(item)) bad_request(`${where} must be { op, column }`);
        check_keys(item, ['op', 'column'], where);
        const op = item.op as AggregateOp;
        if (!AGGREGATE_OPS.includes(op)) {
            bad_request(
                `${where}: unknown op ${show(item.op)}. Use one of ${AGGREGATE_OPS.join(', ')}`
            );
        }
        if (item.column === undefined) {
            if (op !== 'count') bad_request(`${where}: ${op} needs a column`);
        }
        const column =
            item.column === undefined ? undefined : table_column(find, item.column, where);
        if (column) {
            const kind = kind_of(column);
            if ((op === 'sum' || op === 'avg') && kind !== 'number') {
                bad_request(
                    `${where}: ${op} only works on number columns; ${column.name} is a ${kind} column`
                );
            }
            if ((op === 'min' || op === 'max') && kind === 'link') {
                bad_request(
                    `${where}: ${op} doesn't work on link columns; ${column.name} is a link column`
                );
            }
        }
        const key = column ? `${op}_${column.name}` : op;
        if (out.some(a => a.op === op && a.column?.field === column?.field)) {
            bad_request(`${where}: ${key} is asked for twice`);
        }
        out.push(column ? { op, column, key } : { op, key });
    });
    return out;
}

export function parse_aggregate_query(
    raw_body: unknown,
    columns: QueryColumn[],
    max_groups = MAX_QUERY_LIMIT
): AggregateQuery {
    const body = check_body(raw_body, AGGREGATE_KEYS);
    const filter = parse_filters(body, columns);
    const group = parse_group_by(body.group_by, columns);
    const aggregates = parse_aggregates(body.aggregates, columns);
    const order = (body.order ?? 'value') as AggregateOrder;
    if (!AGGREGATE_ORDERS.includes(order)) {
        bad_request(`order must be ${AGGREGATE_ORDERS.join(' or ')}`);
    }
    let limit = Math.min(DEFAULT_GROUP_LIMIT, max_groups);
    if (body.limit !== undefined) {
        const given = body.limit;
        if (
            typeof given !== 'number' ||
            !Number.isInteger(given) ||
            given < 1 ||
            given > max_groups
        ) {
            bad_request(`limit must be a whole number from 1 to ${max_groups}`);
        }
        limit = given;
    }
    return { filter, group, aggregates, order, limit };
}

// --- The pipeline ---

// A cell's value when it counts as one of its column's, else null
function cell_value(column: QueryColumn) {
    const f = `$${column.field}`;
    switch (kind_of(column)) {
        case 'number':
            // Infinity would swallow a sum (and isn't JSON)
            return {
                $cond: [
                    {
                        $and: [{ $isNumber: f }, { $gt: [f, -Infinity] }, { $lt: [f, Infinity] }]
                    },
                    f,
                    null
                ]
            };
        case 'date':
            return { $cond: [{ $eq: [{ $type: f }, 'date'] }, f, null] };
        case 'link':
            return {
                $cond: [{ $isArray: f }, { $cond: [{ $eq: [{ $size: f }, 0] }, null, f] }, null]
            };
        default:
            return { $cond: [{ $eq: [{ $ifNull: [f, ''] }, ''] }, null, f] };
    }
}

function group_value({ column, by }: GroupKey) {
    if (column.type !== 'date') return cell_value(column);
    const f = `$${column.field}`;
    const format = by === 'month' ? '%Y-%m' : '%Y-%m-%d';
    return {
        $cond: [{ $eq: [{ $type: f }, 'date'] }, { $dateToString: { format, date: f } }, null]
    };
}

function accumulator({ op, column }: Aggregate) {
    if (!column) return { $sum: 1 };
    if (op === 'count') {
        return { $sum: { $cond: [{ $eq: [cell_value(column), null] }, 0, 1] } };
    }
    // Text's min and max are over its text only: a stray number would sort before every word
    const value =
        kind_of(column) === 'text'
            ? {
                  $cond: [
                      {
                          $and: [
                              { $eq: [{ $type: `$${column.field}` }, 'string'] },
                              { $ne: [`$${column.field}`, ''] }
                          ]
                      },
                      `$${column.field}`,
                      null
                  ]
              }
            : cell_value(column);
    // $sum, $avg, $min and $max all skip null
    return { [`$${op}`]: value };
}

/**
 * The aggregation: one document per group (`_id.g0`..., `v0`...), and one more than the limit
 * to know whether groups were left out. 'value' order is by the first aggregate, largest first;
 * 'group' by the group columns, ascending.
 */
export function aggregate_pipeline(query: AggregateQuery) {
    const id = query.group.length
        ? Object.fromEntries(query.group.map((g, i) => [`g${i}`, group_value(g)]))
        : null;
    const values = Object.fromEntries(query.aggregates.map((a, i) => [`v${i}`, accumulator(a)]));
    // 'group' sorts the whole _id (compared g0 first): link cells are arrays, and Mongo refuses
    // to sort on two array keys (_id.g0 and _id.g1)
    const sort: Record<string, 1 | -1> =
        query.order === 'group' && query.group.length ? { _id: 1 } : { v0: -1, _id: 1 };
    return [
        { $match: query.filter },
        { $group: { _id: id, ...values } },
        { $sort: sort },
        { $limit: query.limit + 1 }
    ];
}

// --- The answer ---

function answer_value(value: unknown) {
    if (value === undefined) return null;
    if (value instanceof Date) return value.toISOString();
    if (typeof value === 'number' && !isFinite(value)) return null;
    return value;
}

/**
 * The aggregation's documents as `{ data: [{ group, values }], truncated }`, keyed by column
 * name. Without group columns there is always one row of totals, even when no row matched.
 */
export function aggregate_result(docs: any[], query: AggregateQuery): AggregateResult {
    let groups = (docs || []).slice(0, query.limit);
    if (query.group.length === 0 && groups.length === 0) groups = [{}];
    const data = groups.map(doc => ({
        // fromEntries makes own keys, so a column named __proto__ is only a name
        group: Object.fromEntries(
            query.group.map((g, i) => [g.column.name, answer_value(doc._id?.[`g${i}`])])
        ),
        values: Object.fromEntries(
            query.aggregates.map((a, i) => {
                const none = a.op === 'count' || a.op === 'sum' ? 0 : null;
                const value = doc[`v${i}`];
                return [a.key, value === undefined ? none : answer_value(value)];
            })
        )
    }));
    return { data, truncated: (docs || []).length > query.limit };
}

/** The error to throw for a failed aggregation: a 400 the caller can act on when it ran too long. */
export function aggregate_error(ex: any) {
    if (ex?.code !== MAX_TIME_EXPIRED) return ex;
    return new HttpException(
        `The aggregation took longer than ${AGGREGATE_TIME_LIMIT_MS / 1000} seconds and was stopped. Narrow the filters (a shorter date range, for example) or group by fewer columns.`,
        HttpStatus.BAD_REQUEST
    );
}
