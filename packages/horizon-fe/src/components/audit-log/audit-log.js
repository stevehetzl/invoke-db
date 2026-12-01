// The audit log (#217): who changed what, newest first, a page at a time. One table's (the
// grid's More menu, through `container-dialog:open` with `props: { file }`) or the whole
// account's (the Account page, `props: {}`).
import { defineComponent } from 'vue';
import { audit_http } from '@/core/context/audit/audit-http';
import { table_display_name } from '../h-data-grid/table-name';
import { bus } from '@/core/bus';
import {
    COLUMNS_CHANGED,
    ROWS_CHANGED,
    TABLES_CHANGED
} from '@/core/live-changes';

const PAGE_SIZE = 50;
// How long the log waits for more live changes before reading the newest entries (#458)
const REFRESH_MS = 500;
const LIVE_EVENTS = [ROWS_CHANGED, COLUMNS_CHANGED, TABLES_CHANGED];

/** @type {Record<string, string>} */
const ACTOR_ICONS = {
    user: 'fa fa-user',
    api_key: 'fa fa-key',
    // A connected app, through the MCP server (#328)
    app: 'fa fa-plug',
    // A submission through a shareable form: entries made before forms were removed (#358)
    form: 'fa fa-list-alt',
    // InvokeDB support acting on the account (#277)
    admin: 'fa fa-user-shield'
};

/** @param {any} ex @param {string} fallback */
function message_of(ex, fallback) {
    return (ex && ex.message) || fallback;
}

export default defineComponent({
    props: ['props'],

    data() {
        return {
            /** @type {any[]} */
            entries: [],
            /** @type {string | null} */
            next_cursor: null,
            /** @type {number | null} */
            keep_days: null,
            loading: true,
            /** @type {string | null} */
            error: null,
            /** @type {ReturnType<typeof setTimeout> | null} */
            refresh_timer: null
        };
    },

    computed: {
        /** @returns {any} the table, or null for the account's log */
        file() {
            return (this.props && this.props.file) || null;
        }
    },

    mounted() {
        this.load(false);
        // New entries show as the changes happen (#458)
        bus.$on('websocket:message', this.live_message);
        bus.$on('websocket:reconnected', this.schedule_refresh);
    },

    beforeUnmount() {
        bus.$off('websocket:message', this.live_message);
        bus.$off('websocket:reconnected', this.schedule_refresh);
        if (this.refresh_timer) clearTimeout(this.refresh_timer);
    },

    methods: {
        /** @param {any} data a live change (#458): this log's table's, or any for the account's */
        live_message(data) {
            if (!data || !LIVE_EVENTS.includes(data.event)) return;
            if (this.file) {
                const id = Number(this.file.id);
                const ours =
                    data.event === TABLES_CHANGED
                        ? Array.isArray(data.ids) && data.ids.includes(id)
                        : Number(data.file_id) === id;
                if (!ours) return;
            }
            this.schedule_refresh();
        },

        // A burst of changes reads the log once
        schedule_refresh() {
            if (this.refresh_timer) clearTimeout(this.refresh_timer);
            this.refresh_timer = setTimeout(() => {
                this.refresh_timer = null;
                this.refresh_top();
            }, REFRESH_MS);
        },

        // The newest entries go on top of the ones shown, keeping the pages loaded below
        async refresh_top() {
            if (this.loading) {
                this.schedule_refresh();
                return;
            }
            try {
                const res = await audit_http.list({
                    table: this.file ? this.file.id : null,
                    cursor: null,
                    limit: PAGE_SIZE
                });
                /** @type {any[]} */
                const page = (res && res.entries) || [];
                const known = new Set(this.entries.map(e => e.id));
                const fresh = page.filter(e => !known.has(e.id));
                if (fresh.length === page.length) {
                    // Nothing shown is on the newest page any more: start again from it
                    this.entries = page;
                    this.next_cursor = (res && res.next_cursor) || null;
                } else {
                    this.entries = [...fresh, ...this.entries];
                }
            } catch (ex) {
                // The next change tries again; what's shown stays
            }
        },

        /** @param {boolean} more the next page, after the ones shown */
        async load(more) {
            this.loading = true;
            this.error = null;
            try {
                const res = await audit_http.list({
                    table: this.file ? this.file.id : null,
                    cursor: more ? this.next_cursor : null,
                    limit: PAGE_SIZE
                });
                const page = (res && res.entries) || [];
                this.entries = more ? [...this.entries, ...page] : page;
                this.next_cursor = (res && res.next_cursor) || null;
                this.keep_days = (res && res.keep_days) || null;
            } catch (ex) {
                this.error = message_of(ex, 'Could not read the history');
            } finally {
                this.loading = false;
            }
        },

        /** @param {number} at */
        when(at) {
            return new Date(at).toLocaleString();
        },

        /** @param {any} entry */
        actor_icon(entry) {
            return ACTOR_ICONS[entry.actor && entry.actor.type] || 'fa fa-user';
        },

        /** @param {any} entry */
        actor_label(entry) {
            const actor = entry.actor || {};
            if (actor.label) return actor.label;
            return actor.type === 'form' ? 'A form' : '';
        },

        /** @param {any} entry */
        table_label(entry) {
            return entry.table_name ? table_display_name(entry.table_name) : '';
        }
    }
});
