import { HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { Account } from '@app/core/account/account.entity';
import { KEY_REFUSAL_MESSAGES, KeyOperation, key_refusal } from '@app/core/api-key/api-key-rules';
import { actor_of } from '@app/core/audit/audit';
import {
    APP_KEY_DEFAULT_BURST,
    APP_KEY_DEFAULT_RATE,
    agent_view_answer,
    check_view_args,
    conversion_refusal,
    ConversionLoss,
    LOSS_EXAMPLES,
    loss_example,
    lost_in_conversion,
    MAX_DIRECT_CONVERT_ROWS,
    McpCaller,
    McpContext,
    NewColumn,
    new_column_docs,
    read_only_refusal,
    table_limited_refusal,
    ToolOutcome
} from '@app/core/mcp/mcp';
import { MAX_COLUMNS, account_plan, plan_limit_error } from '@app/core/plan/plans';
import { ApiKeyService } from '@app/application/api-key/api-key.service';
import _c from '@app/constants';
import { TrackingManager } from '@app/core/tracking/tracking.manager';
import { View } from '@app/core/view/view.manager';
import { ViewError, grid_view_query, visible_columns } from '@app/core/view/view';
import { WebFileManager } from '@app/core/web-file/web-file.manager';
import { FileDirectoryService } from '@app/application/file-directory/file-directory.service';
import { ViewService } from '@app/application/view/view.service';
import { WebFileService } from '@app/application/web-file/web-file.service';

interface Table {
    id: number;
    name: string;
    parent_id?: number | null;
}

/** Why a tool refused, in words the agent can act on. */
class ToolRefusal extends Error {}

// Runs the MCP server's tools (#305) for an API key's account. Rows go through the same
// WebFileService paths as /api/v1 (quota and rate limit, locks, read-only state, row and
// storage caps, webhooks, audit log with the key as the actor); list_tables and describe_table
// count as one API call each, like any /api/v1 call.
@Injectable()
export class McpService {
    // The last add_columns queued for each table. The HTTP role runs as one process, so an
    // in-memory queue is enough to keep two calls from picking the same new fields.
    private readonly table_queue = new Map<number, Promise<void>>();

    constructor(
        private readonly file_dir_service: FileDirectoryService,
        private readonly web_file_service: WebFileService,
        private readonly web_file_manager: WebFileManager,
        private readonly tracking_manager: TrackingManager,
        private readonly view_service: ViewService,
        private readonly api_key_service: ApiKeyService
    ) {}

    /**
     * The protocol context for one request made with this API key's account. `api_base`: the
     * public /api/v1 URL, which create_app_key's answer shows.
     */
    context(account: Account, api_base = ''): McpContext {
        const scope = account.key_scope;
        const access =
            scope?.access === 'read_write' || scope?.access === 'app' ? scope.access : 'read';
        return {
            access,
            table_limited: table_limited(account),
            caller: caller_of(account),
            run_tool: (name, args) => this.run(account, name, args, api_base)
        };
    }

    private async run(
        account: Account,
        name: string,
        args: Record<string, any>,
        api_base: string
    ): Promise<ToolOutcome> {
        try {
            return { value: await this.call(account, name, args, api_base) };
        } catch (ex) {
            if (ex instanceof ToolRefusal || ex instanceof ViewError) return { error: ex.message };
            // A 4xx the API would answer (bad filter, plan limit, read-only account...): the
            // agent is told why. Anything else is a server error and fails the request.
            if (ex instanceof HttpException && ex.getStatus() < 500) {
                return { error: refusal_text(ex) };
            }
            throw ex;
        }
    }

    private async call(
        account: Account,
        name: string,
        args: Record<string, any>,
        api_base: string
    ) {
        switch (name) {
            case 'list_tables':
                return await this.list_tables(account);
            case 'describe_table':
                return await this.describe_table(account, args.table);
            case 'query_rows': {
                const table = await this.table(account, args.table);
                const { table: _t, ...body } = args;
                void _t;
                return await this.web_file_service.external_query_rows(
                    account,
                    table.id,
                    body,
                    undefined
                );
            }
            case 'count_rows': {
                const table = await this.table(account, args.table);
                const { table: _t, ...body } = args;
                void _t;
                return await this.web_file_service.external_count_rows(
                    account,
                    table.id,
                    body,
                    undefined
                );
            }
            case 'aggregate_rows': {
                const table = await this.table(account, args.table);
                const { table: _t, ...body } = args;
                void _t;
                return await this.web_file_service.external_aggregate_rows(
                    account,
                    table.id,
                    body,
                    undefined
                );
            }
            case 'list_views':
                return await this.list_views(account, args.table);
            case 'query_view':
                return await this.query_view(account, args);
            case 'create_rows': {
                const table = await this.table(account, args.table, 'add');
                await this.web_file_service.external_create_rows(
                    account,
                    table.id,
                    args.rows,
                    undefined
                );
                return { table: table.name, created: args.rows.length };
            }
            case 'update_rows': {
                const table = await this.table(account, args.table, true);
                const res = await this.web_file_service.external_update_rows(
                    account,
                    table.id,
                    args.rows,
                    undefined
                );
                // A large update runs as a job and answers 'queued'
                return res === 'queued'
                    ? { table: table.name, queued: args.rows.length }
                    : { table: table.name, updated: args.rows.length };
            }
            case 'delete_rows': {
                const table = await this.table(account, args.table, true);
                const deleted = await this.web_file_service.external_delete_rows(
                    account,
                    table.id,
                    args.ids
                );
                return { table: table.name, deleted: typeof deleted === 'number' ? deleted : 0 };
            }
            case 'create_table':
                return await this.create_table(account, args);
            case 'create_folder':
                return await this.create_folder(account, args);
            case 'add_columns':
                return await this.add_columns(account, args);
            case 'rename_table':
                return await this.rename_table(account, args);
            case 'move_table':
                return await this.move_table(account, args);
            case 'update_columns':
                return await this.update_columns(account, args);
            case 'delete_columns':
                return await this.delete_columns(account, args);
            case 'create_app_key':
                return await this.create_app_key(account, args, api_base);
            default:
                throw new ToolRefusal(`Unknown tool: ${name}`);
        }
    }

    // The account's tables this key may use
    private async tables(account: Account): Promise<Table[]> {
        const scope = account.key_scope;
        const all = (await this.file_dir_service.get_by_account_id(account.id)) || [];
        return all
            .filter(f => f.type === 'file')
            .filter(f => !scope || key_refusal(scope, f.id, false) !== 'table')
            .map(f => ({ id: f.id, name: f.name, parent_id: f.parent_id ?? null }));
    }

    /**
     * A table by name or id; refused if the key can't use it. Names are unique per folder
     * only, so a name two usable tables share is refused rather than guessed (the agent is
     * asked for the id), and a tool never changes the wrong table.
     */
    private async table(
        account: Account,
        ref: string | number,
        op: KeyOperation | boolean = 'read'
    ): Promise<Table> {
        const all = (await this.file_dir_service.get_by_account_id(account.id)) || [];
        const files = all.filter(f => f.type === 'file');
        const scope = account.key_scope;
        const named =
            typeof ref === 'string'
                ? files.filter(f => f.name.toLowerCase() === ref.trim().toLowerCase())
                : [];
        const usable_named = named.filter(
            f => !scope || key_refusal(scope, f.id, false) !== 'table'
        );
        if (usable_named.length > 1) {
            throw new ToolRefusal(
                `More than one table is named ${JSON.stringify(ref)}; give its id instead (list_tables shows them)`
            );
        }
        const by_name = usable_named[0] || named[0];
        const id = typeof ref === 'number' ? ref : /^\d+$/.test(ref.trim()) ? Number(ref) : NaN;
        const found = by_name || files.find(f => f.id === id);
        const refusal = found && scope ? key_refusal(scope, found.id, op) : null;
        // Not told apart from a missing table, so a key can't learn names it can't use
        if (!found || refusal === 'table') {
            throw new ToolRefusal(
                `No table ${JSON.stringify(ref)}. list_tables shows the tables you can use.`
            );
        }
        if (refusal === 'read_only') throw new ToolRefusal(read_only_refusal(caller_of(account)));
        // An app key's own permissions on this table (#486)
        if (refusal) throw new ToolRefusal(KEY_REFUSAL_MESSAGES[refusal]);
        return { id: found.id, name: found.name };
    }

    // One API call, like /api/v1's (the quota, the account's rate limit, a locked account)
    private async count_call(account: Account) {
        await this.tracking_manager.check_account_lock(account);
        await this.tracking_manager.update_req_count(account);
    }

    private async list_tables(account: Account) {
        await this.count_call(account);
        const tables = await this.tables(account);
        const counts = await this.tracking_manager.table_row_counts(account);
        const names = new Map(tables.map(t => [t.id, t.name]));
        // Each table's folder by name (#357), null at the top level
        const all = (await this.file_dir_service.get_by_account_id(account.id)) || [];
        const folders = new Map(all.filter(f => f.type === 'dir').map(f => [f.id, f.name]));
        const out = [];
        for (const t of tables) {
            const columns = await this.web_file_manager.get_columns(account.id, t.id);
            out.push({
                id: t.id,
                name: t.name,
                folder: (t.parent_id && folders.get(t.parent_id)) || null,
                rows: row_count(account, t.id, counts),
                columns: describe_columns(columns, names).map(c => ({ name: c.name, type: c.type }))
            });
        }
        return { tables: out };
    }

    // A key for some tables only can't add tables or change columns (#329); handle_message
    // refuses it first, this is the second check
    private assert_schema_access(account: Account) {
        const scope = account.key_scope;
        if (!scope || scope.access !== 'read_write') {
            throw new ToolRefusal(read_only_refusal(caller_of(account)));
        }
        if (table_limited(account)) {
            throw new ToolRefusal(table_limited_refusal(caller_of(account)));
        }
    }

    /**
     * A new table with the agent's columns, made like the app's (FileDirectoryService.create:
     * the table cap, read-only state, email verification, name rules, the audit log), then its
     * columns through WebFileService (column cap, audit log). Everything that can be checked is
     * checked first; if the columns still can't be added, the table is deleted again.
     */
    private async create_table(account: Account, args: Record<string, any>) {
        this.assert_schema_access(account);
        await this.count_call(account);
        await this.tracking_manager.check_not_read_only(account);
        const columns = await this.new_columns(account, args.columns);
        this.check_column_names([], columns);
        await this.check_column_cap(account, 0, columns.length);
        const parent_id = await this.folder(account, args.folder);
        // Agents address tables by name, so a name used in any folder is refused (the app
        // only refuses one in the same folder)
        const all = (await this.file_dir_service.get_by_account_id(account.id)) || [];
        const name = String(args.name).trim();
        if (all.some(f => f.type === 'file' && f.name.toLowerCase() === name.toLowerCase())) {
            throw new ToolRefusal(
                `The table name ${JSON.stringify(name)} is already in use; choose another name`
            );
        }

        const no_file = true;
        const file = await this.file_dir_service.create(
            account.id,
            { name, parent_id, type: 'file', web_file_type: 'data-grid' },
            no_file,
            actor_of(account)
        );
        try {
            const docs = new_column_docs(file.id, columns, null, next_field);
            await this.web_file_service.batch_create_internal(
                account,
                file.id,
                _c.MongoDbCollections.data_grid_column,
                docs
            );
        } catch (ex) {
            await this.file_dir_service.batch_delete(account, { ids: [file.id] });
            throw ex;
        }
        return {
            id: file.id,
            name: file.name,
            rows: 0,
            columns: columns.map(c => ({ name: c.name, type: c.type }))
        };
    }

    /**
     * A new folder at the top level (#357), made like the app's (FileDirectoryService.create).
     * Folders don't count against the table cap.
     */
    private async create_folder(account: Account, args: Record<string, any>) {
        this.assert_schema_access(account);
        await this.count_call(account);
        await this.tracking_manager.check_not_read_only(account);
        // create_table finds a folder by name, so a name any folder has is refused
        const all = (await this.file_dir_service.get_by_account_id(account.id)) || [];
        const name = String(args.name).trim();
        if (all.some(f => f.type === 'dir' && f.name.toLowerCase() === name.toLowerCase())) {
            throw new ToolRefusal(
                `The folder name ${JSON.stringify(name)} is already in use; choose another name`
            );
        }
        const no_file = true;
        const folder = await this.file_dir_service.create(
            account.id,
            { name, parent_id: null, type: 'dir' },
            no_file,
            actor_of(account)
        );
        return { id: folder.id, name: folder.name };
    }

    /** New columns after a table's existing ones, through the same path as the app's. */
    private async add_columns(account: Account, args: Record<string, any>) {
        this.assert_schema_access(account);
        const table = await this.table(account, args.table, true);
        await this.count_call(account);
        // One add_columns per table at a time: the new fields are picked from a read of the
        // columns, so two calls at once would otherwise pick the same fields
        return await this.with_table(table.id, () => this.add_columns_now(account, table, args));
    }

    // Runs fn once every earlier call queued for the same table has finished
    private async with_table<T>(table_id: number, fn: () => Promise<T>): Promise<T> {
        const before = this.table_queue.get(table_id) || Promise.resolve();
        const run = before.then(fn);
        const done = run.then(
            () => undefined,
            () => undefined
        );
        this.table_queue.set(table_id, done);
        try {
            return await run;
        } finally {
            if (this.table_queue.get(table_id) === done) this.table_queue.delete(table_id);
        }
    }

    private async add_columns_now(account: Account, table: Table, args: Record<string, any>) {
        await this.tracking_manager.check_not_read_only(account);
        await this.tracking_manager.check_table_lock(table.id);
        const columns = await this.new_columns(account, args.columns);
        const all = (await this.web_file_manager.get_all_columns(account.id, table.id)) || [];
        const live = all.filter(c => c.deleted !== true);
        this.check_column_names(live, columns);
        const last = all.length ? all[all.length - 1] : null;
        const max_index = all.reduce((m, c) => Math.max(m, Number(c.col_index) || 0), 0);
        const docs = new_column_docs(
            table.id,
            columns,
            last ? { field: String(last.field), col_index: max_index } : null,
            next_field,
            new Set(all.map(c => String(c.field)))
        );
        // The column cap (403 plan_limit), read-only state, locks and the audit log
        await this.web_file_service.batch_create_internal(
            account,
            table.id,
            _c.MongoDbCollections.data_grid_column,
            docs
        );
        const names = new Map((await this.tables(account)).map(t => [t.id, t.name]));
        return {
            table: table.name,
            added: columns.length,
            columns: describe_columns(
                await this.web_file_manager.get_columns(account.id, table.id),
                names
            )
        };
    }

    // create_table's and add_columns' columns, with a link column's table and display column
    // looked up (links_to, display_column)
    private async new_columns(
        account: Account,
        columns: Record<string, any>[]
    ): Promise<NewColumn[]> {
        const out: NewColumn[] = [];
        for (const col of columns) {
            const c: NewColumn = { name: col.name, type: col.type };
            if (col.type === 'link') Object.assign(c, await this.link_settings(account, col));
            out.push(c);
        }
        return out;
    }

    /**
     * A link column's settings from links_to (a table of the account's, by name or id, as any
     * tool finds a table) and display_column (a column of that table, by name; left out for its
     * first column). WebFileService.assert_link_columns checks them again when they're saved.
     */
    private async link_settings(
        account: Account,
        col: { links_to?: string | number; display_column?: string }
    ): Promise<{ link_table_id: number; link_display_field?: string }> {
        const target = await this.table(account, col.links_to);
        if (col.display_column === undefined) return { link_table_id: target.id };
        const columns = await this.web_file_manager.get_columns(account.id, target.id);
        const display = (columns || []).find(c => c.headerName === col.display_column);
        if (!display) {
            throw new ToolRefusal(
                `No column ${JSON.stringify(col.display_column)} in table ${JSON.stringify(target.name)} (display_column)`
            );
        }
        return { link_table_id: target.id, link_display_field: String(display.field) };
    }

    /**
     * A new name for a table (#457), through the app's own rename (FileDirectoryService
     * .update_owned: names in use in its folder, the audit log, here with the key or app as
     * the actor). Agents address tables by name, so a name any other table has is refused.
     */
    private async rename_table(account: Account, args: Record<string, any>) {
        this.assert_schema_access(account);
        const table = await this.table(account, args.table, true);
        await this.count_call(account);
        const name = String(args.name).trim();
        if (name === table.name) return { id: table.id, name, previous_name: table.name };
        const all = (await this.file_dir_service.get_by_account_id(account.id)) || [];
        const taken = all.some(
            f =>
                f.type === 'file' &&
                f.id !== table.id &&
                f.name.toLowerCase() === name.toLowerCase()
        );
        if (taken) {
            throw new ToolRefusal(
                `The table name ${JSON.stringify(name)} is already in use; choose another name`
            );
        }
        const updated = await this.file_dir_service.update_owned(
            account.id,
            table.id,
            { name },
            actor_of(account)
        );
        return { id: table.id, name: updated ? updated.name : name, previous_name: table.name };
    }

    /**
     * Puts a table in a folder, or back at the top level (#484), through the app's own move
     * (FileDirectoryService.update_owned, as the move-folder dialog: the folder must be the
     * account's, a name in use in it is refused, open tabs are told).
     */
    private async move_table(account: Account, args: Record<string, any>) {
        this.assert_schema_access(account);
        const table = await this.table(account, args.table, true);
        await this.count_call(account);
        const parent_id = await this.folder(account, args.folder);
        const all = (await this.file_dir_service.get_by_account_id(account.id)) || [];
        const folder_name = (id: number | null) =>
            id === null ? null : (all.find(f => f.type === 'dir' && f.id === id)?.name ?? null);
        const current = all.find(f => f.id === table.id);
        const previous_id = current?.parent_id ?? null;
        const answer = {
            id: table.id,
            name: table.name,
            folder: folder_name(parent_id),
            previous_folder: folder_name(previous_id)
        };
        if (previous_id === parent_id) return answer;
        const taken = all.some(
            f =>
                f.type === 'file' &&
                f.id !== table.id &&
                (f.parent_id ?? null) === parent_id &&
                f.name.toLowerCase() === table.name.toLowerCase()
        );
        if (taken) {
            const where =
                parent_id === null
                    ? 'at the top level'
                    : `in the folder ${JSON.stringify(answer.folder)}`;
            throw new ToolRefusal(
                `Another table named ${JSON.stringify(table.name)} is already ${where}; rename one of them first (rename_table)`
            );
        }
        await this.file_dir_service.update_owned(
            account.id,
            table.id,
            { parent_id },
            actor_of(account)
        );
        return answer;
    }

    /**
     * Renames columns and/or changes their types (#457) through the app's own column settings
     * (WebFileService.batch_update_internal: locks, read-only state, link checks, the audit log
     * with the key or app as the actor; WebFileManager.update_dg_column converts the values).
     * Every change is checked first, and the values a type change can't keep are counted: if
     * any would be lost, nothing is written unless the change says allow_empty.
     */
    private async update_columns(account: Account, args: Record<string, any>) {
        this.assert_schema_access(account);
        const table = await this.table(account, args.table, true);
        await this.count_call(account);
        // One column change per table at a time, like add_columns
        return await this.with_table(table.id, () => this.update_columns_now(account, table, args));
    }

    private async update_columns_now(account: Account, table: Table, args: Record<string, any>) {
        await this.tracking_manager.check_not_read_only(account);
        await this.tracking_manager.check_table_lock(table.id);
        const live = ((await this.web_file_manager.get_columns(account.id, table.id)) || []).filter(
            c => typeof c.headerName === 'string' && c.headerName.length > 0
        );
        // The names as they'll be when each change is made in turn (update_dg_column checks each
        // new name against the table's other columns at that point)
        const names = new Map<string, string>(live.map(c => [String(c._id), c.headerName]));
        const plans = [];
        for (const change of args.changes as Record<string, any>[]) {
            const col = live.find(c => c.headerName === change.column);
            if (!col) {
                throw new ToolRefusal(
                    `No column ${JSON.stringify(change.column)} in table ${JSON.stringify(table.name)}. Its columns: ${live.map(c => JSON.stringify(c.headerName)).join(', ')}`
                );
            }
            const id = String(col._id);
            const from_type = col.col_type || 'string';
            const to_type: string = change.type ?? from_type;
            const name: string = change.name ?? col.headerName;
            if (name !== names.get(id)) {
                const others = [...names].filter(([k]) => k !== id).map(([, n]) => n);
                this.web_file_manager.validate_column_header(
                    others.map(n => ({ headerName: n })),
                    name
                );
                names.set(id, name);
            }
            const link = to_type === 'link' ? await this.link_settings(account, change) : null;
            const relinked =
                !!link &&
                (from_type !== 'link' ||
                    Number(col.link_table_id) !== link.link_table_id ||
                    (link.link_display_field !== undefined &&
                        link.link_display_field !== col.link_display_field));
            if (name === col.headerName && to_type === from_type && !relinked) continue;
            plans.push({ col, change, from_type, to_type, name, link });
        }
        if (plans.length === 0) return { table: table.name, status: 'unchanged', columns: [] };

        // What the type changes would lose, before anything is written
        const retyped = plans.filter(p => p.to_type !== p.from_type);
        const losses: Record<string, ConversionLoss> =
            await this.web_file_manager.conversion_losses(
                account.id,
                table.id,
                retyped.map(p => ({ field: String(p.col.field), to: p.to_type })),
                lost_in_conversion,
                loss_example,
                LOSS_EXAMPLES
            );
        const loss_of = p => losses[String(p.col.field)] || { count: 0, examples: [] };
        const refused = retyped.filter(p => loss_of(p).count > 0 && p.change.allow_empty !== true);
        if (refused.length) {
            throw new ToolRefusal(
                conversion_refusal(
                    refused.map(p => ({
                        column: p.col.headerName,
                        type: p.to_type,
                        loss: loss_of(p)
                    }))
                )
            );
        }

        const docs = plans.map(p => column_update_doc(p.col, p.name, p.to_type, p.link));
        const counts = await this.tracking_manager.table_row_counts(account);
        const rows = counts.find(c => c.file_id === table.id)?.rows ?? 0;
        const use_job = retyped.length > 0 && rows > MAX_DIRECT_CONVERT_ROWS;
        const res = await this.web_file_service.batch_update_internal(
            account,
            table.id,
            _c.MongoDbCollections.data_grid_column,
            docs,
            use_job
        );
        const queued = res === 'queued';
        return {
            table: table.name,
            status: queued ? 'queued' : 'done',
            ...(queued
                ? {
                      note: 'The values are being converted in the background; describe_table shows the new names and types once that is done.'
                  }
                : {}),
            columns: plans.map(p => {
                const out: Record<string, unknown> = {
                    column: p.col.headerName,
                    name: p.name,
                    type: p.to_type,
                    previous_type: p.from_type
                };
                const loss = loss_of(p);
                if (p.to_type !== p.from_type && loss.count > 0) {
                    out.emptied = loss.count;
                    out.emptied_examples = loss.examples;
                }
                return out;
            })
        };
    }

    /**
     * Deletes columns by name (#461) through the app's own column delete
     * (WebFileService.batch_delete: the account lock, the audit log with the key or app as the
     * actor), which answers once the columns are marked deleted and their cells are gone. Every
     * name is checked first, so an unknown one deletes nothing. Like the app, a column a link,
     * view or AI column refers to isn't refused.
     */
    private async delete_columns(account: Account, args: Record<string, any>) {
        this.assert_schema_access(account);
        const table = await this.table(account, args.table, true);
        await this.count_call(account);
        // One column change per table at a time, like add_columns and update_columns
        return await this.with_table(table.id, () => this.delete_columns_now(account, table, args));
    }

    private async delete_columns_now(account: Account, table: Table, args: Record<string, any>) {
        await this.tracking_manager.check_table_lock(table.id);
        const live = ((await this.web_file_manager.get_columns(account.id, table.id)) || []).filter(
            c => typeof c.headerName === 'string' && c.headerName.length > 0
        );
        const doomed = [];
        for (const name of args.columns as string[]) {
            const col = live.find(c => c.headerName === name);
            if (!col) {
                throw new ToolRefusal(
                    `No column ${JSON.stringify(name)} in table ${JSON.stringify(table.name)}. Nothing was deleted. Its columns: ${live.map(c => JSON.stringify(c.headerName)).join(', ')}`
                );
            }
            doomed.push(col);
        }
        await this.web_file_service.batch_delete(
            account,
            table.id,
            _c.MongoDbCollections.data_grid_column,
            doomed.map(c => String(c._id))
        );
        const names = new Map((await this.tables(account)).map(t => [t.id, t.name]));
        return {
            table: table.name,
            deleted: doomed.map(c => c.headerName),
            columns: describe_columns(
                await this.web_file_manager.get_columns(account.id, table.id),
                names
            )
        };
    }

    // The grid's own column name rules (reserved names, characters, length, no duplicates),
    // before anything is written
    private check_column_names(existing: Record<string, any>[], columns: NewColumn[]) {
        const seen = existing.map(c => ({ headerName: c.headerName }));
        for (const col of columns) {
            this.web_file_manager.validate_column_header(seen, col.name);
            seen.push({ headerName: col.name });
        }
    }

    // The plan's column cap for a table that has `current` columns, as the 403 plan_limit
    // TrackingManager.validate_column_count answers, before a new table is made
    private async check_column_cap(account: Account, current: number, adding: number) {
        const { plan, caps } = await this.tracking_manager.plan(account);
        const cap = Math.min(caps.columns_per_table, MAX_COLUMNS);
        if (current + adding > cap) throw plan_limit_error('columns_per_table', cap, plan);
    }

    // A folder of the account's by id or name (null: the top level)
    private async folder(account: Account, ref: unknown): Promise<number | null> {
        if (ref === undefined || ref === null) return null;
        const all = (await this.file_dir_service.get_by_account_id(account.id)) || [];
        const dirs = all.filter(f => f.type === 'dir');
        let found = [];
        if (typeof ref === 'string' && !/^\d+$/.test(ref.trim())) {
            found = dirs.filter(f => f.name.toLowerCase() === ref.trim().toLowerCase());
        } else {
            found = dirs.filter(f => f.id === Number(ref));
        }
        if (found.length === 0) throw new ToolRefusal(`No folder ${JSON.stringify(ref)}`);
        if (found.length > 1) {
            throw new ToolRefusal(
                `More than one folder is named ${JSON.stringify(ref)}; give its id instead`
            );
        }
        return found[0].id;
    }

    /** A table's saved views (#330): id, name and type. */
    private async list_views(account: Account, ref: string | number) {
        // Views are ways of reading rows: an add-only app key (#486) has none
        const table = await this.table(account, ref, 'read');
        await this.count_call(account);
        const { views } = await this.view_service.list(account.id, table.id);
        return {
            table: table.name,
            views: views.map(v => ({ id: v.id, name: v.name, type: v.type }))
        };
    }

    /**
     * A saved view's rows (grid) or what the app's /view/:id/<type> route answers (kanban,
     * chart, calendar, map), with columns named as in query_rows. One API call.
     */
    private async query_view(account: Account, args: Record<string, any>) {
        const ref = String(args.view).trim();
        const missing = () =>
            new ToolRefusal(`No view ${JSON.stringify(ref)}. list_views shows a table's views.`);
        try {
            const view = (await this.view_service.get(account.id, ref)) as View;
            // A view of a table the key can't use reads as missing, like the table itself
            const table = (await this.tables(account)).find(t => t.id === view.file_id);
            if (!table) throw missing();
            // Its rows: an app key (#486) needs read on the table
            const scope = account.key_scope;
            const refusal = scope ? key_refusal(scope, table.id, 'read') : null;
            if (refusal) throw new ToolRefusal(KEY_REFUSAL_MESSAGES[refusal]);
            const problem = check_view_args(view.type, args);
            if (problem) throw new ToolRefusal(problem);
            const about = { id: view.id, name: view.name, type: view.type, table: table.name };
            if (view.type === 'grid') {
                const grid = await this.view_service.grid(account.id, view.id);
                const page = await this.web_file_service.external_view_rows(
                    account,
                    table.id,
                    max_limit => grid_view_query(grid.view, grid.columns, args, max_limit)
                );
                return { view: about, ...page };
            }
            await this.count_call(account);
            await this.tracking_manager.check_table_lock(table.id);
            const { columns } = await this.view_service.list(account.id, table.id);
            let answer: Record<string, any>;
            if (view.type === 'kanban') {
                answer = await this.view_service.kanban(account.id, view.id);
            } else if (view.type === 'chart') {
                answer = await this.view_service.chart(account.id, view.id);
            } else if (view.type === 'calendar') {
                answer = await this.view_service.calendar(account.id, view.id, args.from, args.to);
            } else if (view.type === 'map') {
                answer = await this.view_service.map(account.id, view.id);
            } else {
                throw new ToolRefusal(`Views of type ${view.type} can't be read here`);
            }
            return {
                view: about,
                ...agent_view_answer(answer, columns, visible_columns(view, columns))
            };
        } catch (ex) {
            // A missing view, or one whose table has gone
            if (ex instanceof NotFoundException) throw missing();
            throw ex;
        }
    }

    /**
     * A key for an app the user shares (#486): `app` access with read/add per table, the app's
     * websites, and a request limit of its own where the plan has per-key limits. Made by
     * ApiKeyService like the Account page's keys (the key cap, a verified email, the audit log),
     * so the owner sees it there and can revoke it. The answer carries the key itself: it's made
     * to be put in the app's public code.
     */
    private async create_app_key(account: Account, args: Record<string, any>, api_base: string) {
        this.assert_schema_access(account);
        await this.count_call(account);
        const permissions = [];
        const names = new Map<number, string>();
        for (const t of args.tables) {
            const table = await this.table(account, t.table, 'describe');
            if (names.has(table.id)) {
                throw new ToolRefusal(`The table ${table.name} is listed twice in tables`);
            }
            names.set(table.id, table.name);
            permissions.push({ table_id: table.id, read: t.read === true, add: t.add === true });
        }
        const per_key_limits = account_plan(account).caps.key_limits_and_logs;
        const rate = args.requests_per_second ?? APP_KEY_DEFAULT_RATE;
        const { key, secret } = await this.api_key_service.create(account.id, {
            name: String(args.app_name).trim(),
            access: 'app',
            permissions,
            allowed_origins: args.websites ?? null,
            ...(per_key_limits
                ? {
                      rate_limit_per_second: rate,
                      rate_limit_burst: Math.max(APP_KEY_DEFAULT_BURST, Math.ceil(rate * 2))
                  }
                : {})
        });
        return {
            key: secret,
            name: key.name,
            tables: permissions.map(p => ({
                table: names.get(p.table_id),
                read: p.read,
                add: p.add
            })),
            websites: key.allowed_origins,
            rate_limit: key.rate_limit,
            api: api_base || null,
            how_to_use: app_key_usage(api_base),
            notes: [
                key.allowed_origins
                    ? 'The key only works from the websites listed (it checks the Origin header browsers send). That keeps casual copying out but is no guarantee: anyone can send any Origin from outside a browser.'
                    : 'No website was given, so the key works from anywhere. Make a new key with websites once the app has its address.',
                key.rate_limit
                    ? null
                    : "This plan has no per-key request limits, so only the account's own limits apply.",
                "Rows the app adds count toward the account's row caps. The owner can revoke the key on the Account page (API keys)."
            ].filter(Boolean)
        };
    }

    private async describe_table(account: Account, ref: string | number) {
        // Its columns, not its rows: an add-only app key (#486) may
        const table = await this.table(account, ref, 'describe');
        await this.count_call(account);
        const tables = await this.tables(account);
        const names = new Map(tables.map(t => [t.id, t.name]));
        const columns = await this.web_file_manager.get_columns(account.id, table.id);
        const counts = await this.tracking_manager.table_row_counts(account);
        return {
            id: table.id,
            name: table.name,
            rows: row_count(account, table.id, counts),
            columns: describe_columns(columns, names)
        };
    }
}

/** An app connected with OAuth (its scope carries a grant, #328) or an API key. */
function caller_of(account: Account): McpCaller {
    return account.key_scope?.grant_id ? 'app' : 'key';
}

/** How an app calls /api/v1 with its key (#486), for create_app_key's answer. */
export function app_key_usage(api_base: string): string {
    const base = api_base || 'https://<the InvokeDB API>/api/v1';
    return [
        `Read rows: fetch('${base}/query?table=<table>', { method: 'POST', headers: { Authorization: 'Bearer <key>', 'Content-Type': 'application/json' }, body: JSON.stringify({ limit: 50 }) }) answers { data: [rows] }.`,
        `Add rows: fetch('${base}/create?table=<table>', { method: 'POST', headers: { Authorization: 'Bearer <key>', 'Content-Type': 'application/json' }, body: JSON.stringify([{ "Column": "value" }]) }).`,
        'Rows are keyed by column name. A 403 means the key may not do that on the table (or the website is not allowed); a 429 means too many requests, so wait and try again.'
    ].join(' ');
}

/** A table's row count, or null for an app key that may only add rows to it (#486). */
function row_count(
    account: Account,
    table_id: number,
    counts: { file_id: number; rows: number }[]
): number | null {
    const scope = account.key_scope;
    if (scope && key_refusal(scope, table_id, 'read')) return null;
    return counts.find(c => c.file_id === table_id)?.rows ?? 0;
}

/** The key is limited to some of the account's tables. */
function table_limited(account: Account): boolean {
    const scope = account.key_scope;
    return !!(scope && Array.isArray(scope.table_ids));
}

const next_field = (field: string) => WebFileManager.prototype.get_next_column_key.call({}, field);

// The settings the grid sends back for a column it saves (data-grid-manager's save_columns), so
// update_dg_column sees the index and link settings as they are and changes only what's asked
const KEPT_COLUMN_KEYS = [
    'col_index',
    'file_directory_id',
    'field',
    'width',
    'order',
    'indexed',
    'link_table_id',
    'link_display_field'
];

/** A column update for update_columns: the column as stored, with its new name and type. */
export function column_update_doc(
    col: Record<string, any>,
    name: string,
    type: string,
    link: { link_table_id: number; link_display_field?: string } | null
) {
    const doc: Record<string, any> = { _id: String(col._id) };
    KEPT_COLUMN_KEYS.forEach(k => col[k] !== undefined && (doc[k] = col[k]));
    doc.headerName = name;
    doc.col_type = type;
    doc.deleted = false;
    if (link) {
        const same_table = Number(col.link_table_id) === link.link_table_id;
        doc.link_table_id = link.link_table_id;
        // Without display_column: kept for the same table, else the linked table's first column
        doc.link_display_field =
            link.link_display_field ?? (same_table ? (col.link_display_field ?? null) : null);
    }
    return doc;
}

/** A table's columns as an agent sees them: names (the keys of its rows) and types. */
function describe_columns(columns: any[], table_names: Map<number, string>) {
    return (columns || [])
        .filter(c => typeof c.headerName === 'string' && c.headerName.length > 0)
        .sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0))
        .map(c => {
            const type = c.col_type || 'string';
            const col: Record<string, unknown> = { name: c.headerName, type };
            if (type === 'link') {
                // Cells are arrays of _id values of rows in the linked table (#147)
                col.links_to = table_names.get(Number(c.link_table_id)) ?? null;
            }
            return col;
        });
}

/** An HttpException's answer as text: its message, then any details (a plan limit's cap...). */
function refusal_text(ex: HttpException): string {
    const res = ex.getResponse();
    if (typeof res === 'string') return res;
    const { message, statusCode, error, ...details } = (res || {}) as Record<string, unknown>;
    void statusCode;
    const text = Array.isArray(message)
        ? message.join('; ')
        : String(message ?? error ?? ex.message);
    return Object.keys(details).length ? `${text} ${JSON.stringify(details)}` : text;
}
