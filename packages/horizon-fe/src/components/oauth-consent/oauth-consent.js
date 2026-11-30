// The consent page (#328): an MCP connector (claude.ai, ChatGPT) asks for access to the
// account's tables. The backend's /oauth/authorize sends the browser here with the request in
// the query; a signed-out visitor signs in first and comes back (core/after-login.js). The
// person picks read-only or read and write, all tables or some, and approves or declines; the
// backend answers where to send the browser (the connector's redirect URI, with a code or an
// error). Tokens never pass through the app.
import { defineComponent } from 'vue';
import { oauth_http } from '@/core/context/oauth/oauth-http';
import { is_demo_account } from '@/core/demo';
import { APP_PATH } from '@/core/app-path';
import DemoOff from '../demo-off/index.vue';

// The authorization request's parameters, sent back with the answer
const REQUEST_PARAMS = [
    'response_type',
    'client_id',
    'redirect_uri',
    'code_challenge',
    'code_challenge_method',
    'state',
    'resource',
    'scope'
];

/** @param {any} ex @param {string} fallback */
function error_message(ex, fallback) {
    if (ex && typeof ex.message === 'string') return ex.message;
    return fallback;
}

/**
 * The request's parameters from the page's query string, the first value of each.
 * @param {string} search
 * @returns {Record<string, string>}
 */
function request_params(search) {
    const params = new URLSearchParams(search);
    /** @type {Record<string, string>} */
    const out = {};
    for (const name of REQUEST_PARAMS) {
        const value = params.get(name);
        if (value !== null) out[name] = value;
    }
    return out;
}

/** @param {Record<string, string>} params */
function query_string(params) {
    const q = new URLSearchParams(params).toString();
    return q ? `?${q}` : '';
}

/** Whether the page is inside a frame (also when the top window can't be compared). */
function is_framed() {
    try {
        return window.top !== window.self;
    } catch {
        return true;
    }
}

export default defineComponent({
    name: 'OAuthConsent',

    components: { DemoOff },

    data() {
        return {
            loading: true,
            sending: false,
            error: /** @type {string | null} */ (null),
            /** @type {{ client_name: string, redirect_host: string,
             *   tables: { id: number, name: string }[], connected: number, max: number } | null} */
            info: null,
            access: 'read',
            all_tables: true,
            /** @type {number[]} */
            table_ids: [],
            app_path: APP_PATH,
            /** The app's error link, for a request it must hear was refused
             * @type {{ url: string, host: string } | null} */
            back: null,
            /** @type {Record<string, string>} */
            request: {}
        };
    },

    computed: {
        demo() {
            return is_demo_account();
        },

        access_hint() {
            return this.access === 'read'
                ? 'It can read rows, but change nothing.'
                : 'It can also add, change and delete rows, and with all tables make tables, columns and folders. Every change is in History under its name.';
        },

        at_max() {
            return !!this.info && this.info.connected >= this.info.max;
        },

        can_approve() {
            if (!this.info || this.sending || this.at_max) return false;
            return this.all_tables || this.table_ids.length > 0;
        }
    },

    async mounted() {
        this.request = request_params(window.location.search);
        // Never inside a frame: another site could frame this page and get a click on
        // Approve (clickjacking, RFC 6819 4.4.1.9). Nothing is fetched, so there's no
        // Approve to click.
        if (is_framed()) {
            this.error =
                "For your safety, this page can't be shown inside another site. Open it in its own tab.";
            this.loading = false;
            return;
        }
        if (this.demo) {
            this.loading = false;
            return;
        }
        try {
            const res = await oauth_http.consent_info(
                query_string(this.request)
            );
            // An error the connector must hear about (no PKCE, a wrong resource...). Shown
            // with a link back that the person clicks: anyone can register an app, so
            // sending them on by itself would make this page an open redirect (RFC 9700
            // 4.11.2).
            if (res && res.redirect) {
                this.error = `This sign-in request can't be used: ${res.error}.`;
                this.back = {
                    url: res.redirect,
                    host: res.redirect_host || ''
                };
                return;
            }
            this.info = res;
        } catch (ex) {
            this.error = error_message(
                ex,
                "This sign-in request can't be used. Try connecting the app again."
            );
        } finally {
            this.loading = false;
        }
    },

    methods: {
        approve() {
            this.answer({
                approve: true,
                access: this.access,
                table_ids: this.all_tables ? null : this.table_ids
            });
        },

        decline() {
            this.answer({ approve: false });
        },

        /** @param {{ approve: boolean, access?: string, table_ids?: number[] | null }} answer */
        async answer(answer) {
            if (this.sending) return;
            this.sending = true;
            this.error = null;
            try {
                const res = await oauth_http.consent(this.request, answer);
                if (res && res.redirect) {
                    window.location.assign(res.redirect);
                    return;
                }
                this.error = "The answer couldn't be sent. Try again.";
            } catch (ex) {
                this.error = error_message(
                    ex,
                    "The answer couldn't be sent. Try again."
                );
            }
            this.sending = false;
        }
    }
});
