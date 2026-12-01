import {
    COLUMNS_CHANGED,
    LIVE_MAX_IDS,
    ROWS_CHANGED,
    TABLES_CHANGED,
    columns_changed,
    parse_tab,
    rows_changed,
    tables_changed
} from './live-change';
import { run_with_tab, current_tab } from './request-tab';

const user = { type: 'user', label: 'a@b.c' } as const;
const key = { type: 'api_key', label: 'Agent (abc123…)', key_id: 5, key_prefix: 'abc123' } as any;

describe('live changes (#458)', () => {
    it('names the rows changed, once each, as strings', () => {
        expect(rows_changed('3', 'updated', ['a', 'b', 'a', null], user, 'tab12345')).toEqual({
            event: ROWS_CHANGED,
            file_id: 3,
            kind: 'updated',
            ids: ['a', 'b'],
            many: false,
            count: 2,
            actor: { type: 'user', label: 'a@b.c' },
            tab: 'tab12345'
        });
    });

    it('says "many" instead of listing a large write', () => {
        const ids = Array.from({ length: LIVE_MAX_IDS + 1 }, (_, i) => `r${i}`);
        const msg = rows_changed(3, 'created', ids, user, null);
        expect(msg).toMatchObject({ ids: null, many: true, count: LIVE_MAX_IDS + 1 });
    });

    it('sends nothing for no rows or no table', () => {
        expect(rows_changed(3, 'deleted', [], user, null)).toBeNull();
        expect(rows_changed('x', 'deleted', ['a'], user, null)).toBeNull();
        expect(tables_changed('deleted', [], user, null)).toBeNull();
        expect(columns_changed('x', user, null)).toBeNull();
    });

    it("keeps a key's id and prefix out of the actor", () => {
        expect(columns_changed(4, key, null)).toEqual({
            event: COLUMNS_CHANGED,
            file_id: 4,
            actor: { type: 'api_key', label: 'Agent (abc123…)' },
            tab: null
        });
        expect(tables_changed('renamed', ['7', 7], key, null)).toEqual({
            event: TABLES_CHANGED,
            kind: 'renamed',
            ids: [7],
            actor: { type: 'api_key', label: 'Agent (abc123…)' },
            tab: null
        });
    });

    it('takes only tab ids the app could have made', () => {
        expect(parse_tab('k3J_9-aZ0q')).toBe('k3J_9-aZ0q');
        expect(parse_tab(['k3J_9-aZ0q', 'other'])).toBe('k3J_9-aZ0q');
        expect(parse_tab('short')).toBeNull();
        expect(parse_tab('has spaces in it')).toBeNull();
        expect(parse_tab('x'.repeat(65))).toBeNull();
        expect(parse_tab(undefined)).toBeNull();
    });

    it('keeps the tab for the length of a request, across awaits', async () => {
        expect(current_tab()).toBeNull();
        const seen = await run_with_tab('tab12345', async () => {
            await new Promise(resolve => setTimeout(resolve, 1));
            return current_tab();
        });
        expect(seen).toBe('tab12345');
        expect(current_tab()).toBeNull();
    });
});
