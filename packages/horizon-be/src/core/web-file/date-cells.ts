// Row writes to date columns (#460): a value that isn't a date is refused, never stored as the
// Invalid Date that Mongo would keep as 1970-01-01.
import { parse_utc_date } from '../date';

export type DateColumn = { field: string; headerName?: string; col_type?: string };

/** An empty cell: null, undefined or blank text. */
export function is_empty_cell(value: unknown): boolean {
    return value === undefined || value === null || (typeof value === 'string' && !value.trim());
}

/** Whether a value written to a date column is neither empty nor a date. */
export function is_bad_date(value: unknown): boolean {
    return !is_empty_cell(value) && isNaN(parse_utc_date(value).getTime());
}

/** How a refused value is named in the error: text as it was sent, cut short. */
export function bad_date_text(value: unknown): string {
    let text: string;
    try {
        text = typeof value === 'string' ? value : JSON.stringify(value);
    } catch {
        text = String(value);
    }
    text = text === undefined ? String(value) : text;
    return text.length > 50 ? `${text.slice(0, 50)}…` : text;
}

/**
 * The first cell of these rows (keyed by field) that holds a non-date in one of the date
 * columns, with the column's name, or null when every date cell is a date or empty.
 */
export function first_bad_date(
    rows: any[],
    columns: DateColumn[]
): { column: string; value: unknown } | null {
    const dates = columns.filter(c => c && c.col_type === 'date');
    if (dates.length === 0) return null;
    for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        for (const col of dates) {
            if (!Object.prototype.hasOwnProperty.call(row, col.field)) continue;
            if (is_bad_date(row[col.field])) {
                return { column: col.headerName || col.field, value: row[col.field] };
            }
        }
    }
    return null;
}

/** The 400's message for a refused cell. */
export function bad_date_message(bad: { column: string; value: unknown }): string {
    return (
        `"${bad_date_text(bad.value)}" isn't a date (column "${bad.column}"). ` +
        'Send a date such as 2026-11-03 or 2026-11-03T14:30:00Z, or null for an empty cell'
    );
}
