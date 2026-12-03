// The account's API keys (#138): each named, read-only or read-write, for every table or some,
// and revocable. A new key is shown once, here; after that only its first characters. A key can
// have its own rate limit, and its last requests show under it (#216). App keys (#486), made by
// an AI agent for an app the owner shares, are listed here too, with their permissions per table
// and the websites they work from, so the owner can see and revoke them. The New key form makes
// them too, and limits any key to websites (#489).
import { defineComponent } from 'vue';
import copy from 'copy-to-clipboard';
import { bus } from '@/core/bus';
import { store } from '@/store';
import { api_key_http } from '@/core/context/api-key/api-key-http';
// The setups the "Use with AI agents" box shows (#305), shared with the site's /agents page
import {
    AGENT_SETUPS,
    KEY_PLACEHOLDER,
    agent_snippet,
    mcp_url
} from '@/core/agent-setup';
import { app_permissions, form_ready, key_body } from './key-body';

const ACCESS_LABELS = {
    read: 'Read only',
    read_write: 'Read and write',
    // A key for a shared app (#486), made by an AI agent's create_app_key: its own permissions
    // per table, safe to put in the app's public code
    app: 'App key'
};

// An app key's permission on one table, as its tag shows it
function permission_label(p) {
    const what = p.read && p.add ? 'read + add' : p.read ? 'read' : 'add';
    return `${p.name}: ${what}`;
}

// A key's own rate limit (#216), as the backend checks it (api-key-rules.ts)
const MIN_RATE = 0.1;
const MAX_RATE = 1000;
const MAX_BURST = 10000;

function new_form() {
    return {
        name: '',
        access: 'read',
        all_tables: true,
        table_ids: [],
        // An app key's permissions (#489), by table id: a table picked gets read on its own
        perms: {},
        // Allowed websites (#486), one a line; empty: any website
        sites: '',
        limited: false,
        per_second: 5,
        burst: undefined
    };
}

function error_message(ex, fallback) {
    if (ex && typeof ex.message === 'string') return ex.message;
    if (ex && Array.isArray(ex.message)) return ex.message.join(', ');
    return fallback;
}

export default defineComponent({
    name: 'ApiKeyForm',

    data() {
        return {
            loading: true,
            load_error: null,
            keys: [],
            tables: [],
            max: 0,
            // Days a revoked key is kept (and listed) before the backend deletes it (#178)
            revoked_kept_days: 0,
            // Revoked keys are hidden unless asked for, except those revoked on this visit
            show_revoked: false,
            revoked_here: [],
            show_new: false,
            saving: false,
            form: new_form(),
            // The backend's refusal of the last Make key, shown in the form (#489)
            form_error: null,
            // The key whose recent requests are shown under it (#216), and those requests
            open_requests: null,
            requests: [],
            requests_max: 0,
            requests_loading: false,
            requests_error: null,
            min_rate: MIN_RATE,
            max_rate: MAX_RATE,
            max_burst: MAX_BURST,
            // The key just made: { key, secret }, shown until the page is left or it's dismissed
            created: null,
            show_copied_popup: false,
            copied_timer: null,
            // The "Use with AI agents" box (#305)
            agent_setups: AGENT_SETUPS,
            agent_setup: AGENT_SETUPS[0].value,
            agent_copied: false,
            // Whether the box is open: null until the user (or a new key) decides, then the
            // box is open only while the account has no key (#345)
            agents_open: null,
            backend_url: (store.get('env') || {}).HORIZON_BE_PUB_HTTP_URL || ''
        };
    },

    created() {
        store.subscribe('env', env => {
            this.backend_url = (env && env.HORIZON_BE_PUB_HTTP_URL) || '';
        });
    },

    computed: {
        // The MCP server's address: the backend's public URL (api.invokedb.com in production)
        mcp_url() {
            return mcp_url(this.backend_url);
        },

        // The key just made goes straight into the setup; otherwise a placeholder
        agent_snippet() {
            const key = this.created ? this.created.secret : KEY_PLACEHOLDER;
            return agent_snippet(this.agent_setup, this.mcp_url, key);
        },

        agent_note() {
            return this.created
                ? 'Your new key is filled in above.'
                : 'Replace YOUR_API_KEY with a key; a new key is filled in for you.';
        },

        agents_expanded() {
            if (this.agents_open !== null) return this.agents_open;
            if (this.created) return true;
            return !this.loading && this.live_count === 0;
        },

        live_count() {
            return this.keys.filter(k => !k.revoked_datetime).length;
        },

        revoked_count() {
            return this.keys.length - this.live_count;
        },

        shown_keys() {
            if (this.show_revoked) return this.keys;
            return this.keys.filter(
                k => !k.revoked_datetime || this.revoked_here.includes(k.id)
            );
        },

        revoked_toggle_label() {
            return this.show_revoked
                ? 'Hide revoked keys'
                : `Show revoked keys (${this.revoked_count})`;
        },

        at_max() {
            return this.max > 0 && this.live_count >= this.max;
        },

        can_save() {
            return !this.saving && form_ready(this.form);
        },

        is_app() {
            return this.form.access === 'app';
        },

        // The New key form's rows of permissions, one per table picked for an app key
        app_permissions() {
            if (!this.is_app) return [];
            const names = new Map(this.tables.map(t => [t.id, t.name]));
            return app_permissions(
                this.form.table_ids.filter(id => this.form.perms[id]),
                this.form.perms
            ).map(p => ({
                ...p,
                name: names.get(p.table_id) || '#' + p.table_id
            }));
        },

        // What the backend gives a key with no burst set: two seconds' worth
        default_burst() {
            const rate = Number(this.form.per_second) || 1;
            return Math.min(MAX_BURST, Math.max(1, Math.ceil(rate * 2)));
        }
    },

    watch: {
        // Every table picked for an app key gets its permissions, read by default
        'form.table_ids': {
            handler(ids) {
                for (const id of ids || []) {
                    if (!this.form.perms[id]) {
                        this.form.perms[id] = { read: true, add: false };
                    }
                }
            },
            immediate: true
        }
    },

    mounted() {
        this.load();
    },

    beforeUnmount() {
        window.clearTimeout(this.copied_timer);
    },

    methods: {
        access_label(access) {
            return ACCESS_LABELS[access] || access;
        },

        // The Tables column's tags: one per table, or a single "All tables". An app key's
        // (#486) say what it may do on each table.
        table_tags(key) {
            if (key.permissions) {
                if (key.permissions.length === 0) return ['No tables left'];
                return key.permissions.map(permission_label);
            }
            if (!key.table_ids) return ['All tables'];
            if (!key.tables || key.tables.length === 0)
                return ['No tables left'];
            return key.tables.map(t => t.name);
        },

        toggle_agents() {
            this.agents_open = !this.agents_expanded;
        },

        limit_label(key) {
            const limit = key.rate_limit;
            if (!limit) return "Account's";
            return `${limit.per_second}/s, bursts of ${limit.burst}`;
        },

        async toggle_requests(key) {
            if (this.open_requests === key.id) {
                this.open_requests = null;
                return;
            }
            this.open_requests = key.id;
            this.requests = [];
            await this.load_requests(key);
        },

        async load_requests(key) {
            this.requests_loading = true;
            this.requests_error = null;
            try {
                const res = await api_key_http.requests(key.id);
                if (this.open_requests !== key.id) return;
                this.requests = (res && res.requests) || [];
                this.requests_max = (res && res.max) || 0;
            } catch (ex) {
                if (this.open_requests !== key.id) return;
                this.requests_error = error_message(
                    ex,
                    "Couldn't load the key's requests"
                );
            } finally {
                if (this.open_requests === key.id) {
                    this.requests_loading = false;
                }
            }
        },

        time(value) {
            return value ? new Date(value).toLocaleString() : '';
        },

        // The keys table's "Last used": short enough for one line; the full time is its tooltip
        short_time(value) {
            if (!value) return '';
            return new Date(value).toLocaleString(undefined, {
                dateStyle: 'medium',
                timeStyle: 'short'
            });
        },

        async load() {
            try {
                const res = await api_key_http.list();
                this.keys = res.keys || [];
                this.tables = res.tables || [];
                this.max = res.max || 0;
                this.revoked_kept_days = res.revoked_kept_days || 0;
                this.load_error = null;
            } catch (ex) {
                this.load_error = error_message(ex, "Couldn't load your keys");
            }
            this.loading = false;
        },

        open_new() {
            this.form = new_form();
            this.form_error = null;
            this.show_new = true;
        },

        async save() {
            if (!this.can_save) return;
            this.saving = true;
            this.form_error = null;
            try {
                this.created = await api_key_http.create(key_body(this.form));
                this.show_new = false;
                // The snippet now has the new key in it: show it
                this.agents_open = true;
                await this.load();
            } catch (ex) {
                // Shown in the form too, next to what it's about (a website that isn't one)
                this.form_error = error_message(ex, "Couldn't make the key");
                bus.$emit('notify:error', this.form_error);
            }
            this.saving = false;
        },

        copy_secret() {
            if (!this.created) return;
            copy(this.created.secret);
            this.show_copied_popup = true;
            window.clearTimeout(this.copied_timer);
            this.copied_timer = window.setTimeout(
                () => (this.show_copied_popup = false),
                1500
            );
        },

        copy_agent_snippet() {
            copy(this.agent_snippet);
            this.agent_copied = true;
            window.setTimeout(() => (this.agent_copied = false), 1500);
        },

        revoke(key) {
            bus.$emit('confirm-dialog:open', {
                title: 'Revoke the key',
                message: `Revoke <b>${escape_html(key.name)}</b>? Anything using it stops working at once. This can't be undone.`,
                callback: async () => {
                    try {
                        await api_key_http.revoke(key.id);
                        this.revoked_here.push(key.id);
                        if (this.created && this.created.key.id === key.id) {
                            this.created = null;
                        }
                        await this.load();
                    } catch (ex) {
                        bus.$emit(
                            'notify:error',
                            error_message(ex, "Couldn't revoke the key")
                        );
                    }
                }
            });
        }
    }
});

function escape_html(s) {
    return String(s).replace(
        /[&<>"']/g,
        c =>
            ({
                '&': '&amp;',
                '<': '&lt;',
                '>': '&gt;',
                '"': '&quot;',
                "'": '&#39;'
            })[c]
    );
}
