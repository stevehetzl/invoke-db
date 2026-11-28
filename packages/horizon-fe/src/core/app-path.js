// Where the signed-in app lives (#413): /db, named after the header's "Database". It was /app
// until then; router.js redirects every old /app link here. A module of its own so components
// can use it without importing the router.
export const APP_PATH = '/db';

/** The app's old path, kept only for the redirects. */
export const OLD_APP_PATH = '/app';

/**
 * Whether a path is in the signed-in app (/db or under /db/, not /dbsomething).
 * @param {string} path
 */
export const in_app_path = path =>
    path === APP_PATH || path.startsWith(`${APP_PATH}/`);
