// A table as cards on a phone (#512): one card per row (phone-cards.js's row_card), a page at a
// time as the list is scrolled, a sort choice and a "+" that adds a row. The grid
// (h-data-grid) does the loading and the editing:
//   load(skip) answers a page of rows `{ data, count }` with the grid's filters, sort and the
//   phone's search; card_of(row) the card; `open` (a card tapped) and `add` open the row sheet;
//   `sort` sets the grid's sort, which the cards then reload with (reload()).
import { defineComponent } from 'vue';

/** @param {any} ex @param {string} fallback */
function message_of(ex, fallback) {
    return (ex && ex.message) || fallback;
}

// Load the next page once the list is scrolled this close to its end
const MORE_MARGIN_PX = 400;

export default defineComponent({
    name: 'RowCards',

    props: {
        load: {
            type: /** @type {import('vue').PropType<(skip: number) => Promise<{ data: any[], count: number }>>} */ (
                Function
            ),
            required: true
        },
        card_of: {
            type: /** @type {import('vue').PropType<(row: any) => { title: string, lines: { label: string, value: string }[] }>} */ (
                Function
            ),
            required: true
        },
        sort_options: {
            type: /** @type {import('vue').PropType<{ value: string, label: string }[]>} */ (
                Array
            ),
            default: () => []
        },
        sort: { type: String, default: '' },
        // The phone's search field has words in it
        searching: { type: Boolean, default: false },
        // A job is running on the table, or it's locked: nothing can be opened or added
        locked: { type: Boolean, default: false }
    },

    emits: ['open', 'add', 'sort'],

    data() {
        return {
            /** @type {any[]} */
            rows: [],
            total: 0,
            loading: false,
            loaded: false,
            /** @type {string | null} */
            error: null,
            // Bumped by each reload, so a page answered after a newer reload is dropped
            token: 0
        };
    },

    computed: {
        // Worked out again whenever the rows change (a page, a save), which is also when the
        // grid's link labels for them arrive
        cards() {
            return this.rows.map(row => ({
                id: String(row._id),
                row,
                ...this.card_of(row)
            }));
        },

        has_more() {
            return this.rows.length < this.total;
        },

        count_text() {
            const n = this.total.toLocaleString();
            if (this.searching)
                return `${n} ${this.total === 1 ? 'match' : 'matches'}`;
            return `${n} ${this.total === 1 ? 'row' : 'rows'}`;
        }
    },

    methods: {
        // The rows again. A new sort, filter or search starts at the first page, at the top.
        // With `keep_place` (a refresh, a row added or deleted, a change elsewhere) the pages
        // already shown are loaded again and the list stays where it was scrolled, as the
        // grid's refreshInfiniteCache does.
        /** @param {{ keep_place?: boolean }} [opts] */
        async reload(opts = {}) {
            const token = ++this.token;
            const keep_place = Boolean(opts.keep_place) && this.loaded;
            const shown = keep_place ? this.rows.length : 0;
            const list = /** @type {HTMLElement | undefined} */ (
                this.$refs.list
            );
            this.loading = true;
            this.error = null;
            try {
                let res = await this.load(0);
                if (token !== this.token) return;
                let rows = (res && res.data) || [];
                let total = (res && res.count) || 0;
                // The other pages that were shown, until as many rows or the end
                while (
                    keep_place &&
                    rows.length < shown &&
                    rows.length < total
                ) {
                    res = await this.load(rows.length);
                    if (token !== this.token) return;
                    const seen = new Set(rows.map(r => String(r._id)));
                    const page = ((res && res.data) || []).filter(
                        r => !seen.has(String(r._id))
                    );
                    if (page.length === 0) break;
                    rows = rows.concat(page);
                    total = (res && res.count) || 0;
                }
                this.rows = rows;
                this.total = Math.max(total, rows.length);
                this.loaded = true;
                // A new sort, filter or search: back to the top. Otherwise the cards stay
                // drawn (Vue reuses them by id) and the list keeps its scroll position.
                if (list && !keep_place) list.scrollTop = 0;
            } catch (ex) {
                if (token !== this.token) return;
                this.error = message_of(ex, 'Could not load the rows');
            } finally {
                if (token === this.token) this.loading = false;
            }
            this.$nextTick(() => this.fill());
        },

        // The next page, after the cards shown
        async more() {
            if (this.loading || !this.has_more) return;
            const token = this.token;
            this.loading = true;
            this.error = null;
            try {
                const res = await this.load(this.rows.length);
                if (token !== this.token) return;
                const seen = new Set(this.rows.map(r => String(r._id)));
                const page = ((res && res.data) || []).filter(
                    r => !seen.has(String(r._id))
                );
                this.rows = this.rows.concat(page);
                this.total = (res && res.count) || 0;
                // Nothing new (rows deleted elsewhere): stop asking
                if (page.length === 0) this.total = this.rows.length;
            } catch (ex) {
                if (token !== this.token) return;
                this.error = message_of(ex, 'Could not load the rows');
            } finally {
                if (token === this.token) this.loading = false;
            }
            this.$nextTick(() => this.fill());
        },

        // A short first page on a tall screen: load until the list scrolls
        fill() {
            const list = /** @type {HTMLElement | undefined} */ (
                this.$refs.list
            );
            if (!list || this.error) return;
            if (list.scrollHeight <= list.clientHeight + MORE_MARGIN_PX) {
                this.more();
            }
        },

        scrolled() {
            const list = /** @type {HTMLElement | undefined} */ (
                this.$refs.list
            );
            if (!list) return;
            const left = list.scrollHeight - list.scrollTop - list.clientHeight;
            if (left < MORE_MARGIN_PX) this.more();
        },

        /** A row saved in the sheet: its card shows the new values. @param {any} row */
        replace_row(row) {
            const i = this.rows.findIndex(
                r => String(r._id) === String(row._id)
            );
            if (i === -1) return false;
            this.rows.splice(i, 1, { ...this.rows[i], ...row });
            return true;
        },

        /** @param {any} row */
        open(row) {
            if (this.locked) return;
            this.$emit('open', row);
        },

        /** @param {Event} e */
        sort_changed(e) {
            this.$emit(
                'sort',
                /** @type {HTMLSelectElement} */ (e.target).value
            );
        }
    }
});
