import { http } from '@/core/http';

// MCP connectors that sign in with OAuth (#328): the consent page's requests and the Account
// page's connected apps. Tokens never reach the app; the backend hands them to the connector.
export const oauth_http = {
    /**
     * What the consent page shows for an authorization request (the query the connector sent):
     * `{ client_name, redirect_host, tables, connected, max }`, or
     * `{ redirect, redirect_host, error }` for an error the connector must be told about (the
     * page shows a link to it; it never sends the person there by itself).
     * @param {string} search the page's query string, with its `?`
     */
    async consent_info(search) {
        return http.get(http.get_url(`/oauth/consent${search || ''}`));
    },

    /**
     * The person's answer; answers `{ redirect }`, where to send the browser.
     * @param {Record<string, any>} request the authorization request's parameters
     * @param {{ approve: boolean, access?: string, table_ids?: number[] | null }} answer
     * @returns {Promise<{ redirect: string }>}
     */
    async consent(request, answer) {
        return http.post(http.get_url('/oauth/consent'), {
            ...request,
            ...answer
        });
    },

    /** `{ apps, max }` */
    async list() {
        return http.get(http.get_url('/connected-app'));
    },

    /** @param {number} id */
    async revoke(id) {
        return http.delete(
            http.get_url(`/connected-app/${encodeURIComponent(id)}`)
        );
    }
};
