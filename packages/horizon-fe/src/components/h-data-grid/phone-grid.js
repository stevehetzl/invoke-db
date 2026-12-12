// The grid on a phone (#511, after #510's drill-down). At PHONE_MAX_WIDTH and below the grid
// scrolls sideways under its first column, which stays put, with no Row column; cells aren't
// edited in place but in a full-screen sheet of the whole row (row-sheet), which also adds
// rows; and the top bar is a search field and a "⋯" menu. Pure: h-data-grid applies it.

import { parse_utc_date } from '../../core/date.js';

export { PHONE_MEDIA } from '../home/drill-down.js';

// A column is never narrower than this on a phone, so its values can be read
export const PHONE_MIN_COL_WIDTH = 120;

const ROW_FIELD = 'row_num';

/**
 * @typedef {Record<string, any>} ColDef A flat column (col-def.js's from_grid)
 * @typedef {{ field: string, label: string, type: string, link_table_id: number | null,
 *   link_display_field: string | null }} SheetField
 */

/**
 * The columns as the grid shows them on a phone, or (phone false) as on a desktop. On a phone:
 * the Row column is hidden, the first column the user sees is pinned to the left, every
 * column is at least PHONE_MIN_COL_WIDTH wide, and there's no filter row (the top bar's
 * search field instead). The desktop undoes each of those, so the same
 * columns can go from one to the other (a phone turned sideways).
 * @param {ColDef[]} defs
 * @param {{ phone: boolean, hidden?: Set<string> }} opts hidden: the fields a view hides
 * @returns {ColDef[]}
 */
export function phone_col_defs(defs, { phone, hidden = new Set() }) {
    const first = phone
        ? defs.find(d => d.field !== ROW_FIELD && !hidden.has(d.field))
        : null;
    return defs.map(d => {
        const def = { ...d };
        // The search field takes the filter row's place
        if (phone) def.floatingFilter = false;
        else if (def.floatingFilter === false) delete def.floatingFilter;
        if (def.field === ROW_FIELD) {
            def.hide = phone;
            return def;
        }
        if (phone) {
            def.pinned = d === first ? 'left' : null;
            def.lockPinned = true;
            def.minWidth = PHONE_MIN_COL_WIDTH;
        } else {
            if (def.pinned) def.pinned = null;
            delete def.lockPinned;
            if (def.minWidth === PHONE_MIN_COL_WIDTH) delete def.minWidth;
        }
        return def;
    });
}

/**
 * The sheet's fields: every column but the Row column, in the grid's order, each with the
 * input its type needs (string, number, date, boolean or link).
 * @param {ColDef[]} defs
 * @returns {SheetField[]}
 */
export function sheet_fields(defs) {
    return defs
        .filter(d => d.field && d.field !== ROW_FIELD)
        .map(d => ({
            field: d.field,
            label: String(d.headerName ?? d.field),
            type: ['number', 'date', 'boolean', 'link'].includes(d.col_type)
                ? d.col_type
                : 'string',
            link_table_id: d.link_table_id ?? null,
            link_display_field: d.link_display_field ?? null
        }));
}

/**
 * A date as the sheet's date-and-time input takes it (UTC, like the grid shows dates):
 * `YYYY-MM-DDTHH:mm:ss`, or '' when it's empty or not a date.
 * @param {unknown} value
 * @returns {string}
 */
export function date_input_value(value) {
    if (value === null || value === undefined || value === '') return '';
    const date = parse_utc_date(value);
    if (isNaN(date.getTime())) return '';
    return date.toISOString().slice(0, 19);
}

/**
 * A cell's value as its sheet input starts: text for strings and numbers, the input's own
 * format for dates, true/false for checkboxes, the row ids for links.
 * @param {SheetField} f
 * @param {unknown} value
 * @returns {any}
 */
export function to_input(f, value) {
    if (f.type === 'link') return Array.isArray(value) ? value.slice() : [];
    if (f.type === 'boolean') return value === true || value === 'true';
    if (f.type === 'date') return date_input_value(value);
    if (value === null || value === undefined) return '';
    return String(value);
}

/**
 * An input's value as the row saves it: null when empty, a number for a number column (text
 * that isn't one is kept, so the server says what's wrong), ISO 8601 for a date.
 * @param {SheetField} f
 * @param {any} input
 * @returns {any}
 */
export function from_input(f, input) {
    if (f.type === 'link') {
        return Array.isArray(input) && input.length > 0 ? input.slice() : null;
    }
    if (f.type === 'boolean') return !!input;
    const text = input === null || input === undefined ? '' : String(input);
    if (text.trim() === '') return null;
    if (f.type === 'number') {
        const n = Number(text.trim());
        return Number.isFinite(n) ? n : text;
    }
    if (f.type === 'date') {
        // datetime-local answers UTC here; Safari may leave out the seconds
        const date = parse_utc_date(text.length === 16 ? `${text}:00` : text);
        return isNaN(date.getTime()) ? text : date.toISOString();
    }
    return text;
}

/**
 * The sheet's inputs for a row (an empty object for a new one)
 * @param {SheetField[]} fields
 * @param {Record<string, any> | null} row
 * @returns {Record<string, any>}
 */
export function sheet_draft(fields, row) {
    /** @type {Record<string, any>} */
    const draft = {};
    fields.forEach(
        f => (draft[f.field] = to_input(f, row ? row[f.field] : null))
    );
    return draft;
}

/**
 * What Save changes: the fields whose input differs from where it started, as saved values.
 * A date shown the same as before keeps its stored value (and its milliseconds).
 * @param {SheetField[]} fields
 * @param {Record<string, any> | null} row
 * @param {Record<string, any>} draft
 * @returns {Record<string, any>}
 */
export function sheet_changes(fields, row, draft) {
    const start = sheet_draft(fields, row);
    /** @type {Record<string, any>} */
    const changes = {};
    fields.forEach(f => {
        const was = start[f.field];
        const now = draft[f.field];
        const same =
            f.type === 'link'
                ? JSON.stringify(was) === JSON.stringify(now)
                : was === now;
        if (!same) changes[f.field] = from_input(f, now);
    });
    return changes;
}

/**
 * The filter the phone's search field adds to the row query: any text column containing the
 * words, ignoring case (`filters.$or`, which the rows route already takes). Null when there's
 * nothing to search or no text column to search in.
 * @param {ColDef[]} defs
 * @param {string} text
 * @returns {Record<string, { value: string, type: string, col_type: string, case: string }> | null}
 */
export function search_filter(defs, text) {
    const value = String(text || '').trim();
    if (!value) return null;
    const fields = defs.filter(
        d =>
            d.field &&
            d.field !== ROW_FIELD &&
            (!d.col_type || d.col_type === 'string')
    );
    if (fields.length === 0) return null;
    /** @type {Record<string, any>} */
    const filter = {};
    fields.forEach(d => {
        filter[d.field] = {
            value,
            type: 'contains',
            col_type: 'string',
            case: 'insensitive'
        };
    });
    return filter;
}
