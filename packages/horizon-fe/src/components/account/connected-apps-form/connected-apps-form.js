// The account's connected apps (#328): MCP connectors (claude.ai, ChatGPT) the owner approved
// by signing in, each read-only or read-write, for every table or some. Revoking one ends its
// access at once. They have their own limit, apart from API keys.
import { defineComponent } from 'vue';
import { bus } from '@/core/bus';
import { oauth_http } from '@/core/context/oauth/oauth-http';

const ACCESS_LABELS = {
    read: 'Read only',
    read_write: 'Read and write'
};

/** @param {any} ex @param {string} fallback */
function error_message(ex, fallback) {
    if (ex && typeof ex.message === 'string') return ex.message;
    return fallback;
}

/** @param {unknown} s */
function escape_html(s) {
    return String(s).replace(
        /[&<>"']/g,
        c =>
            /** @type {Record<string, string>} */ ({
                '&': '&amp;',
                '<': '&lt;',
                '>': '&gt;',
                '"': '&quot;',
                "'": '&#39;'
            })[c]
    );
}

export default defineComponent({
    name: 'ConnectedAppsForm',

    data() {
        return {
            loading: true,
            load_error: /** @type {string | null} */ (null),
            /** @type {any[]} */
            apps: [],
            max: 0
        };
    },

    async mounted() {
        await this.load();
    },

    methods: {
        async load() {
            try {
                const res = await oauth_http.list();
                this.apps = (res && res.apps) || [];
                this.max = (res && res.max) || 0;
                this.load_error = null;
            } catch (ex) {
                this.load_error = error_message(
                    ex,
                    "Couldn't load your connected apps"
                );
            } finally {
                this.loading = false;
            }
        },

        /** @param {string} access */
        access_label(access) {
            return /** @type {Record<string, string>} */ (ACCESS_LABELS)[
                access
            ];
        },

        /** @param {any} app */
        table_tags(app) {
            if (!app.table_ids) return ['All tables'];
            const names = (app.tables || []).map(
                /** @param {{ name: string }} t */ t => t.name
            );
            return names.length ? names : ['No tables left'];
        },

        /** @param {string | null} value */
        time(value) {
            return value ? new Date(value).toLocaleString() : '';
        },

        /** @param {string | null} value */
        short_time(value) {
            if (!value) return '';
            return new Date(value).toLocaleString(undefined, {
                dateStyle: 'medium',
                timeStyle: 'short'
            });
        },

        /** @param {any} app */
        revoke(app) {
            bus.$emit('confirm-dialog:open', {
                title: 'Revoke the app',
                message: `Revoke <b>${escape_html(app.name)}</b>? It loses access to your tables at once; to use it again, connect it again.`,
                callback: async () => {
                    try {
                        await oauth_http.revoke(app.id);
                        await this.load();
                    } catch (ex) {
                        bus.$emit(
                            'notify:error',
                            error_message(ex, "Couldn't revoke the app")
                        );
                    }
                }
            });
        }
    }
});
