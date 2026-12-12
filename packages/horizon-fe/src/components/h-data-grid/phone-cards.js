// A table as cards on a phone (#512, after #511's phone grid): one card per row, its first
// column as the title and the next few as `label: value` lines, and a Grid | Cards switch in
// the top bar, remembered per table. Pure: h-data-grid and row-cards apply it.

import { grid_date_text } from '../../core/date.js';

/** @typedef {'grid' | 'cards'} PhoneLayout */

// How many columns after the title a card shows (empty ones are left out)
export const CARD_LINES = 4;

// A value longer than this is cut off with an ellipsis
export const CARD_VALUE_MAX = 80;

// What a phone shows a table as when it hasn't been switched
export const DEFAULT_PHONE_LAYOUT = 'cards';

const ROW_FIELD = 'row_num';
const STORAGE_PREFIX = 'invokedb:phone-layout:';

/**
 * @typedef {Record<string, any>} ColDef A flat column (col-def.js's from_grid)
 * @typedef {{ label: string, value: string }} CardLine
 * @typedef {{ title: string, lines: CardLine[] }} Card
 */

/**
 * The columns a card can show, in the grid's order: every column but the Row column and the
 * ones the current view hides.
 * @param {ColDef[]} defs
 * @param {Set<string>} [hidden]
 * @returns {ColDef[]}
 */
export function card_columns(defs, hidden = new Set()) {
    return defs.filter(
        d => d.field && d.field !== ROW_FIELD && !hidden.has(d.field)
    );
}

/**
 * Text cut to `max` characters, ending in an ellipsis when it was longer. Line breaks become
 * spaces, so a value stays on its line.
 * @param {string} text
 * @param {number} [max]
 * @returns {string}
 */
export function cut_text(text, max = CARD_VALUE_MAX) {
    const flat = String(text).replace(/\s+/g, ' ').trim();
    if (flat.length <= max) return flat;
    return `${flat.slice(0, max - 1).trimEnd()}…`;
}

/**
 * A cell as a card shows it, or null when it's empty: dates as the grid shows them, Yes/No for
 * checkboxes, a link's rows by their labels, the rest as text, all cut to CARD_VALUE_MAX.
 * @param {ColDef} def
 * @param {unknown} value
 * @param {Record<string, Record<string, string>>} [link_labels] { field: { row id: label } }
 * @returns {string | null}
 */
export function card_value(def, value, link_labels = {}) {
    if (value === null || value === undefined || value === '') return null;
    let text;
    if (def.col_type === 'link') {
        if (!Array.isArray(value) || value.length === 0) return null;
        const labels = link_labels[def.field] || {};
        text = value.map(id => labels[id] || String(id)).join(', ');
    } else if (def.col_type === 'date') {
        text = grid_date_text(value);
    } else if (def.col_type === 'boolean') {
        text = value === true || value === 'true' ? 'Yes' : 'No';
    } else if (typeof value === 'object') {
        text = JSON.stringify(value);
    } else {
        text = String(value);
    }
    if (text === null || text.trim() === '') return null;
    return cut_text(text);
}

/**
 * A row as a card: its first column as the title (`Row <n>` when that's empty) and the next
 * CARD_LINES columns as lines, leaving out the empty ones.
 * @param {ColDef[]} defs
 * @param {Record<string, any>} row
 * @param {{ hidden?: Set<string>, link_labels?: Record<string, Record<string, string>>,
 *   lines?: number }} [opts]
 * @returns {Card}
 */
export function row_card(defs, row, opts = {}) {
    const { hidden = new Set(), link_labels = {}, lines = CARD_LINES } = opts;
    const cols = card_columns(defs, hidden);
    const [first, ...rest] = cols;
    const title = first
        ? card_value(first, row[first.field], link_labels)
        : null;
    /** @type {CardLine[]} */
    const card_lines = [];
    rest.slice(0, lines).forEach(d => {
        const value = card_value(d, row[d.field], link_labels);
        if (value !== null) {
            card_lines.push({ label: String(d.headerName ?? d.field), value });
        }
    });
    return {
        title: title ?? (row[ROW_FIELD] ? `Row ${row[ROW_FIELD]}` : 'Row'),
        lines: card_lines
    };
}

/**
 * The cards' sort choices: the grid's order, then each column that sorts (not links), up and
 * down. A choice's value is `<field>:asc` or `<field>:desc`; '' is no sort.
 * @param {ColDef[]} defs
 * @returns {{ value: string, label: string }[]}
 */
export function card_sort_options(defs) {
    const options = [{ value: '', label: 'Table order' }];
    card_columns(defs).forEach(d => {
        if (d.col_type === 'link' || d.sortable === false) return;
        const label = String(d.headerName ?? d.field);
        const [up, down] =
            d.col_type === 'number' || d.col_type === 'date'
                ? ['low → high', 'high → low']
                : ['A → Z', 'Z → A'];
        options.push({ value: `${d.field}:asc`, label: `${label}, ${up}` });
        options.push({ value: `${d.field}:desc`, label: `${label}, ${down}` });
    });
    return options;
}

/**
 * A sort choice (card_sort_options' value) as { field, dir }, or null for none.
 * @param {string} value
 * @returns {{ field: string, dir: 'asc' | 'desc' } | null}
 */
export function parse_card_sort(value) {
    const m = /^(.+):(asc|desc)$/.exec(String(value || ''));
    if (!m) return null;
    return { field: m[1], dir: /** @type {'asc' | 'desc'} */ (m[2]) };
}

/**
 * Where a table's Grid | Cards choice is kept (localStorage)
 * @param {number | string} table_id
 * @returns {string}
 */
export function phone_layout_key(table_id) {
    return `${STORAGE_PREFIX}${table_id}`;
}

/**
 * A table's Grid | Cards choice, Cards when it was never switched (or storage can't be read)
 * @param {{ getItem(key: string): string | null } | null | undefined} storage
 * @param {number | string} table_id
 * @returns {PhoneLayout}
 */
export function read_phone_layout(storage, table_id) {
    let kept = null;
    try {
        kept = storage ? storage.getItem(phone_layout_key(table_id)) : null;
    } catch (ex) {
        kept = null;
    }
    return kept === 'grid' || kept === 'cards' ? kept : DEFAULT_PHONE_LAYOUT;
}

/**
 * Keeps a table's Grid | Cards choice; a storage that refuses (private mode) is ignored.
 * @param {{ setItem(key: string, value: string): void } | null | undefined} storage
 * @param {number | string} table_id
 * @param {PhoneLayout} layout
 */
export function write_phone_layout(storage, table_id, layout) {
    try {
        if (storage) storage.setItem(phone_layout_key(table_id), layout);
    } catch (ex) {
        // Remembered for this visit only
    }
}
