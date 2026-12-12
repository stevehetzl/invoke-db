// The home page on a phone (#510): no split, but drill-down like the iPhone's Files app. A list
// of the account's folders and top-level tables, a folder as its own list, a table full screen.
// Each level has its own URL (`/db`, `/db?folder=<id>`, `/db?table=<id>`), so the browser's back
// (and iOS's swipe back) goes up one level and a reload stays where it was. Pure: the page
// (home.js) reads and writes the route; this works out what it means.

// Phones: the split is too narrow to use at or below this width
export const PHONE_MAX_WIDTH = 600;
export const PHONE_MEDIA = `(max-width: ${PHONE_MAX_WIDTH}px)`;

/**
 * @typedef {{ id: number, name: string, type: string, parent_id?: number | null,
 *   status?: string | null, children?: TreeItem[] | null }} TreeItem
 * @typedef {{ level: 'top' | 'folder' | 'table', folder: TreeItem | null,
 *   table: TreeItem | null }} PhoneLocation
 * @typedef {{ id: number, name: string, type: string, status: string | null,
 *   count: number | null }} PhoneEntry
 * @typedef {Record<string, any>} Query
 */

/**
 * An id from the query: a positive whole number, or null.
 * @param {unknown} value
 * @returns {number | null}
 */
export function parse_id(value) {
    const raw = Array.isArray(value) ? value[0] : value;
    if (typeof raw !== 'string' && typeof raw !== 'number') return null;
    if (!/^\d+$/.test(String(raw))) return null;
    const id = Number(raw);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/**
 * The tree item with this id, at any depth.
 * @param {TreeItem[]} items
 * @param {number | null} id
 * @returns {TreeItem | null}
 */
export function find_item(items, id) {
    if (id === null) return null;
    for (const item of items || []) {
        if (item.id === id) return item;
        const found = find_item(item.children || [], id);
        if (found) return found;
    }
    return null;
}

/**
 * How many tables a folder holds, at any depth.
 * @param {TreeItem} folder
 * @returns {number}
 */
export function count_tables(folder) {
    let n = 0;
    for (const item of folder.children || []) {
        n += item.type === 'dir' ? count_tables(item) : 1;
    }
    return n;
}

/**
 * Where the query points, in this tree. A table wins over a folder; an id that isn't (or is
 * no longer) a table or folder of the account falls back to the list above it.
 * @param {TreeItem[]} items
 * @param {Query} query
 * @returns {PhoneLocation}
 */
export function phone_location(items, query) {
    const table = find_item(items, parse_id(query.table));
    if (table && table.type !== 'dir') {
        const parent = find_item(items, table.parent_id ?? null);
        return {
            level: 'table',
            folder: parent && parent.type === 'dir' ? parent : null,
            table
        };
    }
    const folder = find_item(items, parse_id(query.folder));
    if (folder && folder.type === 'dir') {
        return { level: 'folder', folder, table: null };
    }
    return { level: 'top', folder: null, table: null };
}

/**
 * The rows of a list: the folder's items, or the top level's.
 * @param {TreeItem[]} items
 * @param {TreeItem | null} folder
 * @returns {PhoneEntry[]}
 */
export function list_entries(items, folder) {
    const level = folder ? folder.children || [] : items || [];
    return level.map(item => ({
        id: item.id,
        name: item.name,
        type: item.type,
        status: item.status || null,
        count: item.type === 'dir' ? count_tables(item) : null
    }));
}

/**
 * The query for a level, keeping any other keys the URL has.
 * @param {Query} query the current query
 * @param {{ folder?: number | null, table?: number | null }} to
 * @returns {Query}
 */
export function level_query(query, to) {
    const out = { ...query };
    delete out.folder;
    delete out.table;
    if (to.table) out.table = String(to.table);
    else if (to.folder) out.folder = String(to.folder);
    return out;
}

/**
 * The level above this one: a table's folder (or the top list), a folder's top list.
 * @param {PhoneLocation} location
 * @returns {{ folder: number | null }}
 */
export function parent_level(location) {
    if (location.level === 'table' && location.folder) {
        return { folder: location.folder.id };
    }
    return { folder: null };
}

/**
 * Whether the query names a level the tree doesn't have (a deleted table, a bad id), so the
 * URL should be replaced with the one the page shows.
 * @param {Query} query
 * @param {PhoneLocation} location
 * @returns {boolean}
 */
export function query_is_stale(query, location) {
    const has_table = query.table !== undefined;
    const has_folder = query.folder !== undefined;
    if (location.level === 'table') return has_folder;
    if (location.level === 'folder') return has_table;
    return has_table || has_folder;
}

/**
 * @typedef {{ command: 'rename' | 'move' | 'delete', label: string, icon: string }} RowAction
 */

/**
 * What a list row's "…" menu offers (#513), the tree's right-click menu on a phone: Rename and
 * Delete for both, and "Move to folder…" for tables only (folders stay at the top level).
 * @param {PhoneEntry} entry
 * @returns {RowAction[]}
 */
export function row_actions(entry) {
    /** @type {RowAction[]} */
    const out = [{ command: 'rename', label: 'Rename', icon: 'fa-edit' }];
    if (entry.type !== 'dir') {
        out.push({
            command: 'move',
            label: 'Move to folder…',
            icon: 'fa-folder'
        });
    }
    out.push({ command: 'delete', label: 'Delete', icon: 'fa-trash' });
    return out;
}
