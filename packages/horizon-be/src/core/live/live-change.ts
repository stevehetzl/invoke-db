// Live changes (#458): what the account's open browsers are told when its tables, rows or
// columns change, whoever changed them (the app, /api/v1, MCP, a connected app). Pure rules
// only; `LiveChangeService` sends them over the websocket.
import { AuditActor } from '@app/core/audit/audit';

export const TABLES_CHANGED = 'TABLES_CHANGED';
export const ROWS_CHANGED = 'ROWS_CHANGED';
export const COLUMNS_CHANGED = 'COLUMNS_CHANGED';

// A write of more rows than this sends `many: true` instead of the ids: the grid refreshes
// what it shows either way, and a 500-row create stays one small message
export const LIVE_MAX_IDS = 100;

// The header the app sends with each request, naming the browser tab, so that a tab can tell
// its own changes from the others' (lower case: Node's header names)
export const TAB_HEADER = 'x-invokedb-tab';

export type RowChangeKind = 'created' | 'updated' | 'deleted';
export type TableChangeKind = 'created' | 'renamed' | 'moved' | 'deleted';

export interface LiveActor {
    type: AuditActor['type'];
    label: string;
}

export interface RowsChanged {
    event: typeof ROWS_CHANGED;
    file_id: number;
    kind: RowChangeKind;
    // The rows' `_id`s, or null with `many`
    ids: string[] | null;
    many: boolean;
    count: number;
    actor: LiveActor;
    tab: string | null;
}

export interface ColumnsChanged {
    event: typeof COLUMNS_CHANGED;
    file_id: number;
    actor: LiveActor;
    tab: string | null;
}

export interface TablesChanged {
    event: typeof TABLES_CHANGED;
    kind: TableChangeKind;
    ids: number[];
    actor: LiveActor;
    tab: string | null;
}

export type LiveChange = RowsChanged | ColumnsChanged | TablesChanged;

/** A tab id as the app makes it (`core/tab-id.js`), or null for anything else. */
export function parse_tab(value: unknown): string | null {
    const v = Array.isArray(value) ? value[0] : value;
    if (typeof v !== 'string') return null;
    return /^[A-Za-z0-9_-]{8,64}$/.test(v) ? v : null;
}

/** Who made the change, as History shows it; key ids and grant ids stay out of the message. */
export function live_actor(actor: AuditActor): LiveActor {
    return { type: actor.type, label: actor.label };
}

export function rows_changed(
    file_id: number | string,
    kind: RowChangeKind,
    ids: unknown[],
    actor: AuditActor,
    tab: string | null
): RowsChanged | null {
    const id = Number(file_id);
    const list = [...new Set((ids || []).filter(i => i !== null && i !== undefined).map(String))];
    if (!Number.isInteger(id) || list.length === 0) return null;
    const many = list.length > LIVE_MAX_IDS;
    return {
        event: ROWS_CHANGED,
        file_id: id,
        kind,
        ids: many ? null : list,
        many,
        count: list.length,
        actor: live_actor(actor),
        tab
    };
}

export function columns_changed(
    file_id: number | string,
    actor: AuditActor,
    tab: string | null
): ColumnsChanged | null {
    const id = Number(file_id);
    if (!Number.isInteger(id)) return null;
    return { event: COLUMNS_CHANGED, file_id: id, actor: live_actor(actor), tab };
}

export function tables_changed(
    kind: TableChangeKind,
    ids: unknown[],
    actor: AuditActor,
    tab: string | null
): TablesChanged | null {
    const list = [...new Set((ids || []).map(Number).filter(Number.isInteger))];
    if (list.length === 0) return null;
    return { event: TABLES_CHANGED, kind, ids: list, actor: live_actor(actor), tab };
}
