import { bad_date_message, first_bad_date, is_bad_date } from './date-cells';
import { WebFileManager } from './web-file.manager';

describe('date cells (#460)', () => {
    it('is_bad_date: neither empty nor a date', () => {
        for (const v of ['next week', 'TBD', '2026-02-31', true, {}, [], NaN]) {
            expect(is_bad_date(v)).toBe(true);
        }
        for (const v of [
            null,
            undefined,
            '',
            '  ',
            '2026-11-03',
            '2026-11-03T14:30:00Z',
            '2026-11-03 02:30:00 PM',
            new Date('2026-11-03'),
            1_700_000_000_000
        ]) {
            expect(is_bad_date(v)).toBe(false);
        }
    });

    it('first_bad_date names the first date column holding a non-date', () => {
        const columns = [
            { field: 'a', headerName: 'name', col_type: 'string' },
            { field: 'b', headerName: 'due', col_type: 'date' },
            { field: 'c', headerName: 'started', col_type: 'date' }
        ];
        expect(first_bad_date([{ a: 'TBD', b: '2026-11-03' }, { c: null }], columns)).toBeNull();
        expect(first_bad_date([{ b: '2026-11-03' }, { c: 'soon', b: 'later' }], columns)).toEqual({
            column: 'due',
            value: 'later'
        });
        expect(first_bad_date([{ b: 'x' }], [])).toBeNull();
    });

    it('bad_date_message names the value and the column, cut short', () => {
        expect(bad_date_message({ column: 'due', value: 'next week' })).toMatch(
            /^"next week" isn't a date \(column "due"\)/
        );
        expect(bad_date_message({ column: 'due', value: 'x'.repeat(80) })).toContain(
            `"${'x'.repeat(50)}…"`
        );
        expect(bad_date_message({ column: 'due', value: true })).toMatch(/^"true" isn't/);
    });
});

describe('WebFileManager.format_row_value with dates (#460)', () => {
    const m: any = { format_row_value: WebFileManager.prototype.format_row_value };

    it('a date is a Date; text that is no date is an empty cell, never an Invalid Date', () => {
        expect(m.format_row_value('2026-11-03', 'date')).toEqual(new Date('2026-11-03T00:00:00Z'));
        // Mongo would store an Invalid Date as 1970-01-01
        for (const v of ['next week', 'TBD', '2026-02-31', true, '', null]) {
            expect(m.format_row_value(v, 'date')).toBeNull();
        }
    });

    it('format_row leaves no Invalid Date in a row', () => {
        const row = WebFileManager.prototype.format_row.call(
            m,
            { file_directory_id: 3, row_index: 1, a: 'TBD', b: 'next week', c: '2026-11-03' },
            { a: 'string', b: 'date', c: 'date' }
        );
        expect(row).toEqual({
            file_directory_id: 3,
            row_index: 1,
            a: 'TBD',
            b: null,
            c: new Date('2026-11-03T00:00:00Z')
        });
    });
});
