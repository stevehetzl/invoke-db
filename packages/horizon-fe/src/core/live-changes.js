// Live changes (#458): the backend tells the account's open tabs when its tables, rows or
// columns change, whoever changed them (this app, the API, an AI agent through MCP), over the
// websocket. Every request this tab makes names it (`X-InvokeDB-Tab`), and the messages its
// own changes cause carry that id back, so the tab can skip them: it already shows them.

export const TABLES_CHANGED = 'TABLES_CHANGED';
export const ROWS_CHANGED = 'ROWS_CHANGED';
export const COLUMNS_CHANGED = 'COLUMNS_CHANGED';

export const TAB_HEADER = 'X-InvokeDB-Tab';

/** @returns {string} 16 random characters the backend accepts as a tab id */
function new_tab_id() {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    return btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, '-')
        .replace(/\//g, '_');
}

// One per page load: a second tab of the same account is someone else
export const TAB_ID = new_tab_id();

/**
 * A live-change message caused by this tab's own request.
 * @param {any} data
 */
export function is_own_change(data) {
    return !!data && data.tab === TAB_ID;
}

/**
 * The changes to one table that arrived since the last refresh, merged: a bulk write of 500
 * rows, or a burst of single-row writes, comes out as one refresh.
 */
export class TableChanges {
    constructor() {
        this.clear();
    }

    clear() {
        /** @type {Set<string>} rows created or updated */
        this.rows = new Set();
        // Rows changed that the ids don't name (a large write, deletes)
        this.many = false;
        this.columns = false;
    }

    /** @param {any} data a ROWS_CHANGED or COLUMNS_CHANGED message */
    add(data) {
        if (data.event === COLUMNS_CHANGED) {
            this.columns = true;
        } else if (data.event === ROWS_CHANGED) {
            if (
                data.kind === 'deleted' ||
                data.many ||
                !Array.isArray(data.ids)
            ) {
                this.many = true;
            }
            if (data.kind !== 'deleted' && Array.isArray(data.ids)) {
                data.ids.forEach(
                    /** @param {unknown} id */ id => this.rows.add(String(id))
                );
            }
        }
    }

    get empty() {
        return !this.columns && !this.many && this.rows.size === 0;
    }
}

/**
 * Calls `fn` once, `wait` ms after the last call; `cancel` drops a pending call.
 * @param {() => void} fn
 * @param {number} wait
 */
export function debounced(fn, wait) {
    /** @type {ReturnType<typeof setTimeout> | null} */
    let timer = null;
    const call = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
            timer = null;
            fn();
        }, wait);
    };
    call.cancel = () => {
        if (timer) clearTimeout(timer);
        timer = null;
    };
    return call;
}
