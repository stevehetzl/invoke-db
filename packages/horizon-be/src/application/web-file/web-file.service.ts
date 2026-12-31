import {
    Injectable,
    NotFoundException,
    UnauthorizedException,
    HttpException,
    HttpStatus
} from '@nestjs/common';
import { snakeCase } from 'snake-case';
import camelCase from 'camelcase';
import { WebFileManager } from '@app/core/web-file/web-file.manager';
import { default_filter_case } from '@app/core/web-file/filter-case';
import { FileDirectoryService } from '../file-directory/file-directory.service';
import { TrackingManager, estimate_bytes } from '@app/core/tracking/tracking.manager';
import { plan_limit_error } from '@app/core/plan/plans';
import { JobManager } from '@app/core/job/job.manager';
import { WebFilePrcNotifyService } from './web-file-prc-notify.service';
import env from '@app/env';
import _c from '@app/constants';
import logger from '@app/logger';
import { assert_array_body } from '@app/core/helpers/array-body';
import { assert_column_update } from '@app/core/helpers/column-update';
import { build_openapi, build_table_docs, TableDocsInput } from '@app/core/table-docs/table-docs';
import {
    ParsedRowQuery,
    QueryColumn,
    encode_cursor,
    explain_indexes,
    parse_count_query,
    parse_row_query
} from '@app/core/web-file/row-query';
import { aggregate_result, parse_aggregate_query } from '@app/core/web-file/row-aggregate';
import { WebhookService } from '../webhook/webhook.service';
import { AuditService } from '../audit/audit.service';
import { LiveChangeService } from '../live/live-change.service';
import {
    ColumnChange,
    column_changes,
    column_created,
    column_deleted,
    updated_columns
} from '@app/core/audit/audit';
import { assert_key_allows } from '@app/core/api-key/api-key-rules';
import {
    LINK_TYPE,
    assert_link_settings,
    collect_link_ids,
    expand_link_value,
    is_link_column,
    link_display_column,
    parse_expand
} from '@app/core/web-file/link';
import {
    MatchIndex,
    add_to_counts,
    assert_source_columns,
    assert_target_column,
    columns_match_kind,
    empty_counts,
    match_row,
    parse_link_match_body
} from '@app/core/web-file/link-match';
import { AiColumnManager } from '@app/core/ai-column/ai-column.manager';

const fs = require('fs');

// Rows written per update when a link column is filled by matching (#321)
const LINK_MATCH_BATCH = 200;

@Injectable()
export class WebFileService {
    constructor(
        private file_directory_svc: FileDirectoryService,
        private web_file_prc_notify_svc: WebFilePrcNotifyService,
        private web_file_manager: WebFileManager,
        private tracking_manager: TrackingManager,
        private job_manager: JobManager,
        private webhook_svc: WebhookService,
        private audit_svc: AuditService,
        private ai_column_manager: AiColumnManager,
        private live: LiveChangeService
    ) {}

    // Rows were made or changed: the table's AI columns (#205) compute their cells again where
    // the inputs changed. Never fails the request.
    private async ai_columns_changed(account_id, file_id, ids: any[]) {
        try {
            const list = (ids || []).filter(Boolean).map(String);
            if (list.length === 0) return;
            await this.ai_column_manager.rows_changed(account_id, Number(file_id), list);
        } catch (ex) {
            logger.error(`AI columns of file ${file_id} not told of a change: ${ex.message}`);
        }
    }

    // The column changes (#217) a save of these columns would make, worked out before it,
    // since the save takes `_id` off each column
    private async pending_column_changes(account_id, file_id, cols: any[]) {
        const before = await this.web_file_manager.get_columns(account_id, file_id);
        return column_changes(before, cols);
    }

    // The columns a row update sets (#217), worked out before it, like the above
    private async row_update_columns(account_id, file_id, rows: any[]) {
        const cols = await this.web_file_manager.get_columns(account_id, file_id);
        return updated_columns(rows, cols);
    }

    async get_new_column(account, file_id, pending?: Set<string>) {
        // A locked account makes no placeholders either (#182)
        await this.tracking_manager.check_account_lock(account);
        // Nor a read-only one (#184)
        await this.tracking_manager.check_not_read_only(account);
        return await this.web_file_manager.get_new_column(account.id, file_id, pending);
    }

    async validate(account_id, file_directory_id) {
        const file_directory = await this.file_directory_svc.get_by_id(file_directory_id);

        if (!file_directory) {
            throw new NotFoundException();
        }

        if (file_directory.account_id !== account_id) {
            throw new UnauthorizedException();
        }
    }

    async get_all(account, file_id, web_file_type, page_params) {
        await this.tracking_manager.check_account_lock(account);
        if (page_params) default_filter_case(page_params.filters);
        const res: any = await this.web_file_manager.get_all(
            account.id,
            file_id,
            web_file_type,
            page_params
        );
        // The grid shows a link cell as its rows' display values (#147)
        const grouped = page_params && page_params.filters && page_params.filters.$group;
        if (web_file_type === 'data_grid_row' && res && Array.isArray(res.data) && !grouped) {
            res.link_labels = await this.web_file_manager.link_labels(
                account.id,
                file_id,
                res.data
            );
        }
        return res;
    }

    /**
     * Checks the link settings of columns about to be saved (#147): a link column's table must
     * be one of the account's own tables. Puts the settings in their stored form.
     */
    private async assert_link_columns(account_id, cols: any[]) {
        for (const col of cols) {
            if (!col || col.col_type !== LINK_TYPE) continue;
            const { table_id, display_field } = assert_link_settings(col);
            const table = await this.file_directory_svc.assert_owned(account_id, table_id);
            if (table.type !== 'file' || table.deleted) {
                throw new HttpException(
                    'A link column must link to a table',
                    HttpStatus.BAD_REQUEST
                );
            }
            col.link_table_id = table_id;
            if (display_field) {
                col.link_display_field = display_field;
            } else {
                const target_cols = await this.web_file_manager.get_columns(account_id, table_id);
                const display = link_display_column(target_cols, '');
                col.link_display_field = display ? display.field : null;
            }
        }
    }

    /** The account's tables a link column can point to, with their columns (#147). */
    async link_targets(account_id) {
        const files = await this.file_directory_svc.get_by_account_id(account_id);
        const tables = (files || [])
            .filter(f => f.type === 'file')
            .sort((a, b) => String(a.name).localeCompare(String(b.name)));
        const out = [];
        for (const table of tables) {
            const cols = await this.web_file_manager.get_columns(account_id, table.id);
            out.push({
                id: table.id,
                name: table.name,
                columns: cols
                    .filter(c => typeof c.headerName === 'string' && c.headerName !== '')
                    .sort((a, b) => (a.order ?? a.col_index ?? 0) - (b.order ?? b.col_index ?? 0))
                    .map(c => ({
                        field: c.field,
                        headerName: c.headerName,
                        col_type: c.col_type || 'string'
                    }))
            });
        }
        return out;
    }

    /** Rows the grid's picker offers for a link cell (#147). */
    async link_options(account, file_id, field, q) {
        await this.tracking_manager.check_account_lock(account);
        if (typeof field !== 'string' || field === '') {
            throw new HttpException(
                `The 'field' query parameter is required`,
                HttpStatus.BAD_REQUEST
            );
        }
        return await this.web_file_manager.link_options(account.id, file_id, field, q);
    }

    /**
     * Fill a link column by matching (#321): `apply: false` answers the counts only; `apply:
     * true` also writes the empty link cells that match, through `batch_update_internal` in
     * batches (locks, read-only state, webhooks and the audit log as for any row update). Both
     * tables are streamed; only the linked table's value → ids map is held in memory. The
     * caller has checked that `file_id` is the account's.
     */
    async link_match(account, file_id, body) {
        await this.tracking_manager.check_account_lock(account);
        const req = parse_link_match_body(body);
        // Refused up front, so a read-only account (#184) isn't shown a preview it can't apply
        if (req.apply) {
            await this.tracking_manager.check_not_read_only(account);
            await this.tracking_manager.check_table_lock(file_id);
        }
        const cols = await this.web_file_manager.get_columns(account.id, file_id);
        const { link, source } = assert_source_columns(req, cols);
        const target_table = await this.file_directory_svc.assert_owned(
            account.id,
            link.link_table_id
        );
        if (target_table.type !== 'file' || target_table.deleted) {
            throw new NotFoundException('The linked table is gone');
        }
        const target_cols = await this.web_file_manager.get_columns(account.id, target_table.id);
        const target = assert_target_column(req, target_cols);
        const index = new MatchIndex(columns_match_kind(source, target));

        const targets = await this.web_file_manager.row_cursor(account.id, target_table.id, {
            [target.field]: 1
        });
        for await (const doc of targets) index.add(doc._id, doc[target.field]);

        const counts = empty_counts();
        const rows = await this.web_file_manager.row_cursor(account.id, file_id, {
            [link.field]: 1,
            [source.field]: 1
        });
        let batch: any[] = [];
        const write = async () => {
            if (batch.length === 0) return;
            const data = batch;
            batch = [];
            await this.batch_update_internal(account, file_id, 'data_grid_row', data);
        };
        try {
            for await (const doc of rows) {
                const res = match_row(doc[link.field], doc[source.field], index);
                add_to_counts(counts, res);
                if (!req.apply || res.outcome !== 'linked') continue;
                batch.push({ _id: String(doc._id), [link.field]: res.ids });
                if (batch.length >= LINK_MATCH_BATCH) await write();
            }
            await write();
        } finally {
            await rows.close();
        }
        return counts;
    }

    /**
     * `expand` on /api/v1 (#147): each named link column's ids become the linked rows, as the
     * API returns rows (`_id` and the columns by name, in the same format). Rows that are gone
     * are left out.
     */
    private async expand_links(account, rows: any[], columns: any[], expand, format) {
        const account_id = account.id;
        const named = columns.map(c => ({
            name: this.get_key_from_column_name(c.headerName, format),
            col: c
        }));
        const to_expand = parse_expand(expand, named);
        // The linked rows are another table's: a key limited to some tables must reach it (#138)
        to_expand.forEach(({ col }) => {
            if (col.link_table_id) assert_key_allows(account.key_scope, col.link_table_id);
        });
        for (const { name, col } of to_expand) {
            const ids = collect_link_ids(rows.map(r => r[name]));
            if (ids.length === 0 || !col.link_table_id) continue;
            const target_cols = (
                await this.web_file_manager.get_columns(account_id, col.link_table_id)
            ).filter(c => typeof c.headerName === 'string' && c.headerName !== '');
            const found = await this.web_file_manager.rows_by_ids(
                account_id,
                col.link_table_id,
                ids
            );
            const by_id = new Map<string, any>();
            found.forEach((doc, id) => {
                const linked: any = { _id: doc._id };
                target_cols.forEach(tc => {
                    const value = doc[tc.field] === undefined ? null : doc[tc.field];
                    linked[this.get_key_from_column_name(tc.headerName, format)] =
                        tc.col_type === 'date' && value
                            ? this.web_file_manager.format_date_field(value)
                            : value;
                });
                by_id.set(id, linked);
            });
            rows.forEach(r => {
                if (name in r) r[name] = expand_link_value(r[name], by_id);
            });
        }
    }

    /** Drops deleted rows from every link cell of the account that points at them (#147). */
    private async clear_links_to(account_id, file_id, ids: string[]) {
        if (!Array.isArray(ids) || ids.length === 0) return;
        const files = await this.file_directory_svc.get_by_account_id(account_id);
        for (const table of (files || []).filter(f => f.type === 'file')) {
            await this.web_file_manager.clear_links(account_id, table.id, file_id, ids);
        }
    }

    /**
     * Which of `ids` (rows of `file_id`) a link column of any of the account's tables points at
     * (the table's own included), lowercased.
     */
    async rows_linked_to(account_id, file_id, ids: string[]) {
        const linked = new Set<string>();
        if (!Array.isArray(ids) || ids.length === 0) return linked;
        const files = await this.file_directory_svc.get_by_account_id(account_id);
        for (const table of (files || []).filter(f => f.type === 'file')) {
            const found = await this.web_file_manager.linked_row_ids(
                account_id,
                table.id,
                file_id,
                ids
            );
            found.forEach(id => linked.add(id));
        }
        return linked;
    }

    transform_filters(filters) {
        if (!filters) return;

        const types = ['$ctn', '$eq', '$gt', '$gte', '$lt', '$lte'];

        const transform = column_filter => {
            types.forEach(type => {
                if (typeof column_filter[type] !== 'undefined') {
                    switch (type) {
                        case '$ctn':
                            column_filter.type = 'contains';
                            column_filter.case = column_filter.case || 'insensitive';
                            break;
                        case '$eq':
                            column_filter.type = 'equals';
                            break;
                        case '$gt':
                            column_filter.type = 'greaterThan';
                            break;
                        case '$gte':
                            column_filter.type = 'greaterThanOrEqual';
                            break;
                        case '$lt':
                            column_filter.type = 'lessThan';
                            break;
                        case '$lte':
                            column_filter.type = 'lessThanOrEqual';
                            break;
                        default:
                            break;
                    }
                    column_filter.value = column_filter[type];
                    delete column_filter[type];
                }
            });

            if (column_filter.case) {
                if (column_filter.case === 'i') {
                    column_filter.case = 'insensitive';
                }
                if (column_filter.case === 's') {
                    column_filter.case = 'sensitive';
                }
            }
        };

        const convert = value => {
            if (typeof value === 'string' || typeof value === 'number') {
                const column_filter: any = {};
                column_filter.type = 'equals';
                column_filter.value = value;
                return column_filter;
            }
            return value;
        };

        const _filters = filters.$or || filters;
        const columns = Object.keys(_filters);
        columns.forEach(column => {
            if (column === '$group' || column === '$and' || column === '$or') return;
            if (Array.isArray(_filters[column])) {
                _filters[column].forEach(c => transform(c));
            } else {
                _filters[column] = convert(_filters[column]);
                transform(_filters[column]);
            }
        });
    }

    async external_get_rows(account, file_id, page_params, format) {
        await this.tracking_manager.check_account_lock(account);
        await this.tracking_manager.update_req_count(account);
        await this.tracking_manager.check_table_lock(file_id);

        const columns = await this.web_file_manager.get_all(
            account.id,
            file_id,
            'data_grid_column'
        );

        const expand = page_params.expand;
        delete page_params.expand;
        // Checked before the query, so a bad `expand` is a 400 whatever the rows
        parse_expand(
            expand,
            columns.data.map(c => ({
                name: this.get_key_from_column_name(c.headerName, format),
                col: c
            }))
        );

        this.transform_filters(page_params.filters);

        this.validate_external_get_rows_filters(page_params.filters);

        if (page_params.filters) {
            page_params.filters = this.get_filters_from_columns(page_params.filters, columns.data);
        }

        if (page_params.sort_by && page_params.sort_dir) {
            columns.data.forEach(c => {
                if (c.headerName === page_params.sort_by) {
                    page_params.sort_by = c.field;
                }
            });
        }

        const rows = await this.web_file_manager.get_all(
            account.id,
            file_id,
            'data_grid_row',
            page_params
        );

        const response = {
            count: rows.count,
            data: rows.data.map(r => {
                const newRow: any = { _id: r._id };
                columns.data.forEach(c => {
                    const key = this.get_key_from_column_name(c.headerName, format);
                    newRow[key] = r[c.field];
                });
                return newRow;
            })
        };

        if (!(page_params.filters && page_params.filters.$group)) {
            await this.expand_links(account, response.data, columns.data, expand, format);
        }
        return response;
    }

    // The table's columns as /api/v1/query sees them (#141)
    private async query_columns(account, file_id, format): Promise<QueryColumn[]> {
        const columns = await this.web_file_manager.get_all(
            account.id,
            file_id,
            'data_grid_column'
        );
        return ((columns && columns.data) || [])
            .filter(c => typeof c.headerName === 'string' && c.headerName.length > 0)
            .map(c => ({
                name: this.get_key_from_column_name(c.headerName, format),
                header_name: c.headerName,
                field: c.field,
                type: c.col_type === 'number' || c.col_type === 'date' ? c.col_type : 'string',
                ...(c.col_type === 'link' && { link: true })
            }));
    }

    private async check_external_request(account, file_id) {
        await this.tracking_manager.check_account_lock(account);
        await this.tracking_manager.update_req_count(account);
        await this.tracking_manager.check_table_lock(file_id);
    }

    // POST /api/v1/query (#141): filters, sort, fields and cursor paging
    async external_query_rows(account, file_id, body, format, expand?) {
        await this.check_external_request(account, file_id);
        const columns = await this.query_columns(account, file_id, format);
        // Only read again when there's something to expand (#147); a bad `expand` is a 400
        const has_expand = expand !== undefined && expand !== null && expand !== '';
        const col_defs = has_expand
            ? (await this.web_file_manager.get_columns(account.id, file_id)).filter(
                  c => typeof c.headerName === 'string' && c.headerName.length > 0
              )
            : [];
        parse_expand(
            expand,
            col_defs.map(c => ({
                name: this.get_key_from_column_name(c.headerName, format),
                col: c
            }))
        );
        // The page size is the plan's (#183): a bigger `limit` is a 400
        const { caps } = await this.tracking_manager.plan(account);
        const query = parse_row_query(body, columns, caps.query_page);
        const res = await this.web_file_manager.query_rows(account.id, file_id, query);
        if (query.explain) {
            return { explain: explain_indexes(res.explain, columns) };
        }
        const page = this.rows_page(res.docs, query);
        if (col_defs.length > 0) {
            await this.expand_links(account, page.data, col_defs, expand, format);
        }
        return page;
    }

    /**
     * A grid view's rows (#330, the MCP server's query_view), counted as one API call like
     * /api/v1/query: `build` makes the query from the plan's page size (grid_view_query).
     */
    async external_view_rows(account, file_id, build: (max_limit: number) => ParsedRowQuery) {
        await this.check_external_request(account, file_id);
        const { caps } = await this.tracking_manager.plan(account);
        const query = build(caps.query_page);
        const res = await this.web_file_manager.query_rows(account.id, file_id, query);
        return this.rows_page(res.docs, query);
    }

    // A query's docs (one more than the page, read to know if there's another) as
    // `{ data, next_cursor }`, rows keyed by column name
    private rows_page(docs_read: any[], query: ParsedRowQuery) {
        const docs = docs_read.slice(0, query.limit);
        const has_more = docs_read.length > query.limit;
        const last = docs[docs.length - 1];
        const data = docs.map(doc => {
            const row: any = { _id: doc._id };
            query.fields.forEach(c => {
                const value = doc[c.field] === undefined ? null : doc[c.field];
                row[c.name] =
                    c.type === 'date' && value
                        ? this.web_file_manager.format_date_field(value)
                        : value;
            });
            return row;
        });
        return {
            data,
            next_cursor: has_more && last ? encode_cursor(last, query.sort, query.signature) : null
        };
    }

    // POST /api/v1/count (#141): how many rows match the filters
    async external_count_rows(account, file_id, body, format) {
        await this.check_external_request(account, file_id);
        const columns = await this.query_columns(account, file_id, format);
        const query = parse_count_query(body, columns);
        return { count: await this.web_file_manager.count_rows(account.id, file_id, query) };
    }

    // POST /api/v1/aggregate (#541): totals and groups, at most the plan's query page of them
    async external_aggregate_rows(account, file_id, body, format) {
        await this.check_external_request(account, file_id);
        const columns = await this.query_columns(account, file_id, format);
        const { caps } = await this.tracking_manager.plan(account);
        const query = parse_aggregate_query(body, columns, caps.query_page);
        const docs = await this.web_file_manager.aggregate_rows(account.id, file_id, query);
        return aggregate_result(docs, query);
    }

    validate_external_get_rows_filters(filters) {
        if (filters && Array.isArray(filters)) {
            throw new HttpException('Filters must be an object', HttpStatus.BAD_REQUEST);
        }
    }

    get_filters_from_columns(filters, columns) {
        const new_filters: any = {};
        if (filters._id) {
            new_filters._id = filters._id;
        }
        if (filters.$group) {
            columns.forEach(c => {
                if (c.headerName === filters.$group) {
                    filters.$group = c.field;
                }
            });
            new_filters.$group = filters.$group;
        }
        if (filters.$or) {
            new_filters.$or = {};
            Object.assign(new_filters.$or, this.create_new_filters(filters.$or, columns));
        }
        Object.assign(new_filters, this.create_new_filters(filters, columns));
        return new_filters;
    }

    async external_create_rows(account, file_id, body, format) {
        await this.tracking_manager.check_account_lock(account);
        await this.tracking_manager.update_req_count(account);
        // Before the body's checks, so a read-only account (#184) is told why
        await this.tracking_manager.check_not_read_only(account);
        await this.tracking_manager.check_table_lock(file_id);
        const columns = await this.web_file_manager.get_all(
            account.id,
            file_id,
            'data_grid_column'
        );
        const col_defs = columns.data;
        if (format) {
            col_defs.forEach(
                c => (c.headerName = this.get_key_from_column_name(c.headerName, format))
            );
        }

        this.validate_external_create_rows_body(body);
        const { caps } = await this.tracking_manager.plan(account);
        this.validate_external_save_rows_body(body, col_defs, caps.rows_per_write);

        const col_field_map = {};
        col_defs.forEach(col_def => {
            col_field_map[col_def.headerName] = col_def.field;
        });

        const data = [];
        body.forEach(body_obj => {
            const data_obj: any = {};
            Object.keys(body_obj).forEach(body_field => {
                const col_field = col_field_map[body_field];
                data_obj[col_field] = body_obj[body_field];
            });
            data.push(data_obj);
        });

        await this.batch_create(account, file_id, 'data_grid_row', data);
    }

    async external_update_rows(account, file_id, body, format) {
        await this.tracking_manager.check_account_lock(account);
        await this.tracking_manager.update_req_count(account);
        await this.tracking_manager.check_not_read_only(account);
        await this.tracking_manager.check_table_lock(file_id);
        const columns = await this.web_file_manager.get_all(
            account.id,
            file_id,
            'data_grid_column'
        );
        const col_defs = columns.data;
        if (format) {
            col_defs.forEach(
                c => (c.headerName = this.get_key_from_column_name(c.headerName, format))
            );
        }

        this.validate_external_update_rows_body(body);
        const plan = await this.tracking_manager.plan(account);
        this.validate_external_save_rows_body(body, col_defs, plan.caps.rows_per_write);
        // Changed values can make rows bigger: refused when the account is at its storage cap
        await this.tracking_manager.check_storage(account, estimate_bytes(body), plan);

        const col_field_map = {};
        col_defs.forEach(col_def => {
            col_field_map[col_def.headerName] = col_def.field;
        });

        const data = [];
        body.forEach(body_obj => {
            const data_obj: any = {};
            Object.keys(body_obj).forEach(body_field => {
                if (body_field === '_id') {
                    data_obj._id = body_obj[body_field];
                } else {
                    const col_field = col_field_map[body_field];
                    data_obj[col_field] = body_obj[body_field];
                }
            });
            data.push(data_obj);
        });

        return await this.batch_update(account, file_id, 'data_grid_row', data);
    }

    async external_delete_rows(account, file_id, body) {
        await this.tracking_manager.check_account_lock(account);
        await this.tracking_manager.update_req_count(account);
        await this.tracking_manager.check_table_lock(file_id);
        this.validate_external_delete_rows_body(body);
        return await this.batch_delete(account, file_id, 'data_grid_row', body);
    }

    validate_external_create_rows_body(body) {
        body.forEach(body_obj => {
            if (body_obj._id) {
                throw new HttpException(
                    'Objects cannot contain an _id field',
                    HttpStatus.BAD_REQUEST
                );
            }
        });
    }

    validate_external_update_rows_body(body) {
        body.forEach(body_obj => {
            if (!body_obj._id) {
                throw new HttpException('Objects must conain an _id field', HttpStatus.BAD_REQUEST);
            }
        });
    }

    validate_external_delete_rows_body(body) {
        if (!body || !Array.isArray(body)) {
            throw new HttpException(
                'DELETE body must be an array of _id values',
                HttpStatus.BAD_REQUEST
            );
        }
        if (body.length === 0) {
            throw new HttpException('DELETE body is empty', HttpStatus.BAD_REQUEST);
        }
        body.forEach(value => {
            if (typeof value !== 'string') {
                throw new HttpException(
                    'DELETE body must be an array of string _id values',
                    HttpStatus.BAD_REQUEST
                );
            }
        });
    }

    // `max_rows`: the plan's rows per /api/v1 write (#183)
    validate_external_save_rows_body(body, col_defs, max_rows: number) {
        if (!body || !Array.isArray(body)) {
            throw new HttpException('POST body must be an Array', HttpStatus.BAD_REQUEST);
        }

        if (body.length === 0) {
            throw new HttpException('POST body is empty', HttpStatus.BAD_REQUEST);
        }

        if (body.length > max_rows) {
            throw new HttpException(
                `POST body cannot have a length greater than ${max_rows}`,
                HttpStatus.BAD_REQUEST
            );
        }

        body.forEach(body_obj => {
            Object.keys(body_obj).forEach(body_field => {
                if (
                    body_field !== '_id' &&
                    !col_defs.find(col_def => col_def.headerName === body_field)
                ) {
                    throw new HttpException(
                        `${body_field} is not a valid column`,
                        HttpStatus.BAD_REQUEST
                    );
                }
            });
        });
    }

    create_new_filters(filters, columns) {
        const new_filters = {};

        columns
            .filter(c => Object.keys(filters).includes(c.headerName))
            .forEach(c => {
                new_filters[c.field] = filters[c.headerName];
                if (Array.isArray(new_filters[c.field])) {
                    new_filters[c.field].forEach(f => {
                        f.col_type = c.col_type || 'string';
                    });
                } else {
                    new_filters[c.field].col_type = c.col_type || 'string';
                }
            });
        return new_filters;
    }

    // What the per-table API docs (#139) are built from: the table's name, its columns and one
    // row for example values. The caller has checked that the table is the account's.
    private async table_docs_input(account_id, file_id, base_url): Promise<TableDocsInput> {
        const file = await this.file_directory_svc.get_by_id(Number(file_id));
        if (!file || file.type !== 'file' || file.deleted) throw new NotFoundException();
        const columns = await this.web_file_manager.get_all(
            account_id,
            file.id,
            'data_grid_column'
        );
        const col_defs = (columns && columns.data) || [];
        const rows = await this.web_file_manager.get_all(account_id, file.id, 'data_grid_row', {
            skip: '0',
            limit: '1'
        });
        const row = rows && rows.data && rows.data[0];
        let sample_row;
        if (row) {
            sample_row = { _id: String(row._id) };
            col_defs.forEach(c => (sample_row[c.headerName] = row[c.field]));
        }
        // A link column's table, by name (#147), from the account's own tables
        const names = new Map<number, string>();
        if (col_defs.some(c => is_link_column(c))) {
            const files = await this.file_directory_svc.get_by_account_id(account_id);
            (files || [])
                .filter(f => f.type === 'file' && !f.deleted)
                .forEach(f => names.set(Number(f.id), f.name));
        }
        return {
            table: file.name,
            base_url,
            columns: col_defs.map(c => ({
                name: c.headerName,
                type: c.col_type,
                link_table: is_link_column(c) ? names.get(Number(c.link_table_id)) : undefined
            })),
            sample_row,
            max_query_limit: (await this.tracking_manager.plan({ id: account_id })).caps.query_page
        };
    }

    async table_api_docs(account_id, file_id, base_url) {
        return build_table_docs(await this.table_docs_input(account_id, file_id, base_url));
    }

    async table_openapi(account_id, file_id, base_url) {
        return build_openapi(await this.table_docs_input(account_id, file_id, base_url));
    }

    get_key_from_column_name(columnName, format) {
        if (format === 'camelCase') {
            return camelCase(columnName);
        } else if (format === 'snakeCase') {
            return snakeCase(columnName);
        } else {
            return columnName;
        }
    }

    async update(account, file_id, web_file_type, data) {
        await this.tracking_manager.check_account_lock(account);
        await this.tracking_manager.check_not_read_only(account);
        await this.tracking_manager.check_table_lock(file_id);
        let col_changes: ColumnChange[] = [];
        let row_columns: string[] = [];
        if (web_file_type === 'data_grid_column') {
            data = assert_column_update(data);
            await this.assert_link_columns(account.id, [data]);
            // 403 if this turns a new column on past the column limit (#182)
            await this.tracking_manager.add_columns(account, { columns: [data], file_id });
            col_changes = await this.pending_column_changes(account.id, file_id, [data]);
        } else if (web_file_type === 'data_grid_row') {
            await this.tracking_manager.check_storage(account, estimate_bytes(data));
            // 400 for a date column given something that isn't a date (#460)
            await this.web_file_manager.assert_row_dates(account.id, file_id, [data]);
            await this.web_file_manager.resolve_links(account.id, file_id, [data], true);
            row_columns = await this.row_update_columns(account.id, file_id, [data]);
        }
        const res = await this.web_file_manager.update(account.id, file_id, web_file_type, data);
        if (web_file_type === 'data_grid_row' && res) {
            await this.webhook_svc.emit(account.id, file_id, 'row.updated', [res]);
            await this.audit_svc.rows(account, file_id, 'row.updated', [res._id], row_columns);
            await this.ai_columns_changed(account.id, file_id, [res._id]);
            this.live.rows(account, file_id, 'updated', [res._id]);
        } else if (web_file_type === 'data_grid_column') {
            await this.audit_svc.columns(account, file_id, col_changes);
            this.live.columns(account, file_id);
        }
        return res;
    }

    async batch_update_internal(account, file_id, web_file_type, data, use_job = false) {
        await this.tracking_manager.check_account_lock(account);
        await this.tracking_manager.check_table_lock(file_id);
        const res = await this.batch_update(account, file_id, web_file_type, data, use_job);
        return res;
    }

    private async batch_update(account, file_id, web_file_type, data, use_job = false) {
        data = assert_array_body(data);
        await this.tracking_manager.check_account_lock(account);
        // Row and column updates alike (#184)
        await this.tracking_manager.check_not_read_only(account);
        if (web_file_type === 'data_grid_column') {
            // Check every column before tracking or queueing anything, so a bad one is a 400.
            data.forEach(col => assert_column_update(col));
            await this.assert_link_columns(account.id, data);
            // 403 if turning on new columns would take the table past the column limit (#163)
            await this.tracking_manager.add_columns(account, { columns: data, file_id });
            const col_changes = await this.pending_column_changes(account.id, file_id, data);
            try {
                if (!use_job) {
                    const res = await this.web_file_manager.batch_update_column(
                        account.id,
                        file_id,
                        'data_grid_column',
                        data
                    );
                    await this.audit_svc.columns(account, file_id, col_changes);
                    this.live.columns(account, file_id);
                    return res;
                } else {
                    await this.file_directory_svc.update(file_id, {
                        status: 'PENDING'
                    });
                    await this.job_manager.create({
                        account_id: account.id,
                        file_id,
                        status: 'PENDING',
                        event: 'COLUMN_UPDATE',
                        data: JSON.stringify(data)
                    });
                    this.web_file_prc_notify_svc.job_start(
                        _c.HORIZON_BE_WS_CLIENT_ID,
                        account.id,
                        file_id
                    );
                    // Logged when queued: the processor makes the change the caller asked for
                    await this.audit_svc.columns(account, file_id, col_changes);
                    return 'queued';
                }
            } catch (ex) {
                logger.error(ex);
                throw new HttpException('Error updating columns', HttpStatus.INTERNAL_SERVER_ERROR);
            }
        } else {
            let row_columns: string[] = [];
            if (web_file_type === 'data_grid_row') {
                await this.tracking_manager.check_storage(account, estimate_bytes(data));
                // Every row before any is written, so a bad date updates nothing (#460)
                await this.web_file_manager.assert_row_dates(account.id, file_id, data);
                await this.web_file_manager.resolve_links(account.id, file_id, data, true);
                row_columns = await this.row_update_columns(account.id, file_id, data);
            }
            const updated = [];
            const res = await this.web_file_manager.batch_update_row(
                account.id,
                file_id,
                web_file_type,
                data,
                updated
            );
            await this.webhook_svc.emit(account.id, file_id, 'row.updated', updated);
            if (web_file_type === 'data_grid_row') {
                const ids = updated.map(r => r._id);
                await this.audit_svc.rows(account, file_id, 'row.updated', ids, row_columns);
                await this.ai_columns_changed(account.id, file_id, ids);
                this.live.rows(account, file_id, 'updated', ids);
            }
            return res;
        }
    }

    async batch_create_internal(account, file_id, web_file_type, data) {
        await this.tracking_manager.check_account_lock(account);
        await this.tracking_manager.check_table_lock(file_id);
        await this.batch_create(account, file_id, web_file_type, data);
    }

    private async batch_create(account, file_id, web_file_type, data) {
        data = assert_array_body(data);
        // Nothing to add (e.g. Save with no new rows): no limits, webhooks or audit entries
        if (data.length === 0) return 0;
        // Rows and columns alike, the API included (#184)
        await this.tracking_manager.check_not_read_only(account);
        if (web_file_type === 'data_grid_column') {
            await this.assert_link_columns(account.id, data);
            // 403 if the new columns would take the table past the column limit (#182)
            await this.tracking_manager.create_columns(account, { columns: data, file_id });
        }
        let release: (() => Promise<void>) | null = null;
        if (web_file_type === 'data_grid_row') {
            // Before the row count goes up, so a bad date (#460) or link (#147) adds nothing
            await this.web_file_manager.assert_row_dates(account.id, file_id, data);
            await this.web_file_manager.resolve_links(account.id, file_id, data);
            // Holds room for the rows until they're written, so parallel writes can't pass the
            // row limit together (#182)
            release = await this.tracking_manager.add_rows(account, {
                rows_to_be_added: data.length,
                file_id,
                // For the storage cap (#183)
                bytes: estimate_bytes(data)
            });
        }
        const inserted = [];
        let res;
        try {
            res = await this.web_file_manager.batch_create(
                account.id,
                file_id,
                web_file_type,
                data,
                inserted
            );
        } finally {
            if (release) await release();
        }
        if (web_file_type === 'data_grid_row') {
            await this.webhook_svc.emit(account.id, file_id, 'row.created', inserted);
            const ids = inserted.map(r => r._id);
            await this.audit_svc.rows(account, file_id, 'row.created', ids);
            await this.ai_columns_changed(account.id, file_id, ids);
            this.live.rows(account, file_id, 'created', ids);
        } else if (web_file_type === 'data_grid_column') {
            const named = data.filter(c => c && typeof c.headerName === 'string' && c.headerName);
            await this.audit_svc.columns(account, file_id, named.map(column_created));
            this.live.columns(account, file_id);
        }
        return res;
    }

    async batch_delete(account, file_id, web_file_type, data) {
        // A locked account deletes nothing, like create and update (#172)
        await this.tracking_manager.check_account_lock(account);
        // Which rows are really there, for the webhooks that want deletes (#140) and the audit
        // log (#217)
        let deleted_ids: string[] = [];
        let col_changes: ColumnChange[] = [];
        const is_rows = web_file_type === 'data_grid_row';
        if (is_rows && Array.isArray(data)) {
            const ids = data.filter(d => typeof d === 'string');
            deleted_ids = await this.web_file_manager.existing_row_ids(account.id, file_id, ids);
        } else if (web_file_type === 'data_grid_column' && Array.isArray(data)) {
            const ids = new Set(data.map(String));
            const before = await this.web_file_manager.get_columns(account.id, file_id);
            col_changes = before
                .filter(c => ids.has(String(c._id)) && c.headerName)
                .map(column_deleted);
        }
        const removed_rows_count = await this.web_file_manager.batch_delete(
            account.id,
            file_id,
            web_file_type,
            data
        );
        if (is_rows) {
            if (typeof removed_rows_count === 'number' && removed_rows_count > 0) {
                await this.clear_links_to(
                    account.id,
                    file_id,
                    data.filter(d => typeof d === 'string')
                );
            }
            await this.tracking_manager.deleted_rows(account, {
                file_id
            });
            await this.webhook_svc.emit(account.id, file_id, 'row.deleted', deleted_ids);
            await this.audit_svc.rows(account, file_id, 'row.deleted', deleted_ids);
            this.live.rows(account, file_id, 'deleted', deleted_ids);
        } else {
            await this.audit_svc.columns(account, file_id, col_changes);
            if (col_changes.length > 0) this.live.columns(account, file_id);
        }
        return removed_rows_count;
    }

    /**
     * A CSV upload of `size` bytes: 403 for a locked account, 413 `plan_limit` past the plan's
     * upload size, 403 when it would take the account past its storage cap (#183).
     */
    async check_upload(account, size: number) {
        await this.tracking_manager.check_account_lock(account);
        // A read-only account (#184) uploads nothing
        await this.tracking_manager.check_not_read_only(account);
        const plan = await this.tracking_manager.plan(account);
        const cap = plan.caps.csv_upload_bytes;
        if (Number.isFinite(cap) && size > cap) {
            throw plan_limit_error(
                'csv_upload_bytes',
                cap,
                plan.plan,
                HttpStatus.PAYLOAD_TOO_LARGE
            );
        }
        await this.tracking_manager.check_storage(account, size, plan);
    }

    async file_upload(account, form_data) {
        await this.tracking_manager.check_account_lock(account);
        await this.job_manager.create({
            account_id: account.id,
            file_id: form_data.file_id,
            file_name: form_data.file_name,
            status: 'PENDING',
            event: 'FILE_UPLOAD'
        });

        this.web_file_prc_notify_svc.job_start(
            _c.HORIZON_FS_WS_CLIENT_ID,
            account.id,
            form_data.file_id
        );
    }

    remove_file(file_path) {
        try {
            fs.unlinkSync(file_path);
        } catch (ex) {
            logger.debug(ex.message);
        }
    }
}
