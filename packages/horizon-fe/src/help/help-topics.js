// The help topics (#219), in the order the sidebar lists them. Each id is a URL (/help/<id> on
// the site, /app/help/<id> in the app, #409) and a section of help-content.html; add both
// together.

/** @typedef {{ id: string, title: string, icon: string }} HelpTopic */

/** Where the help pages live in each area: the public site, and inside the app (#409) */
export const SITE_HELP = '/help';
export const APP_HELP = '/app/help';

/** @type {HelpTopic[]} */
export const HELP_TOPICS = [
    { id: 'getting-started', title: 'Getting started', icon: 'fa fa-flag' },
    { id: 'demo', title: 'Try the demo', icon: 'fa fa-play' },
    { id: 'tables', title: 'Tables and columns', icon: 'fa fa-table' },
    { id: 'import', title: 'Importing data', icon: 'fa fa-upload' },
    { id: 'links', title: 'Link columns', icon: 'fa fa-link' },
    { id: 'api', title: 'The API', icon: 'fa fa-code' },
    { id: 'api-keys', title: 'API keys', icon: 'fa fa-key' },
    { id: 'agents', title: 'AI agents (MCP)', icon: 'fa fa-robot' },
    { id: 'webhooks', title: 'Webhooks', icon: 'fa fa-bolt' },
    { id: 'views', title: 'Views', icon: 'fa fa-eye' },
    { id: 'ai', title: 'Ask AI', icon: 'fa fa-wand-magic-sparkles' },
    { id: 'account', title: 'Your account', icon: 'fa fa-user' },
    { id: 'limits', title: 'Limits', icon: 'fa fa-gauge' }
];

/**
 * The topic for a URL's :topic, or the first one when it's missing or unknown.
 * @param {unknown} id
 * @returns {HelpTopic}
 */
export function find_topic(id) {
    return HELP_TOPICS.find(t => t.id === id) || HELP_TOPICS[0];
}

/**
 * The topic before (step -1) or after (step 1) a URL's :topic, or null at either end.
 * @param {unknown} id
 * @param {number} step
 * @returns {HelpTopic | null}
 */
export function neighbour_topic(id, step) {
    const i = HELP_TOPICS.indexOf(find_topic(id)) + step;
    return i >= 0 && i < HELP_TOPICS.length ? HELP_TOPICS[i] : null;
}

/**
 * A topic's address under `base` (SITE_HELP or APP_HELP), so a topic's links stay in the area
 * it's shown in.
 * @param {string} base
 * @param {string} id
 * @returns {string}
 */
export function topic_path(base, id) {
    return `${base.replace(/\/+$/, '')}/${id}`;
}
