// Stale chunks after a deploy (#372): route pages are lazy-loaded chunks with hashed names, and
// a deploy removes the old ones, so a tab opened before it fails to open a page it hasn't loaded
// yet. A chunk can also fail for a moment for other reasons (a flaky network, a request during
// the deploy's file swap) (#478). When a chunk fails to load, the page is reloaded at the URL
// the user was going to, which fetches the new index.html and chunks. Reloads are remembered in
// sessionStorage, per chunk: each chunk gets up to MAX_RELOADS reloads while they're less than
// RELOAD_WINDOW_MS apart, so a chunk that still fails can't loop: its error goes through as
// before (and to the error tracker), once. Another chunk failing soon after a reload gets its
// own reload (#478: one reload used to block any other for the window, so a second transient
// failure was reported). While a reload is under way, nothing is reported
// (core/error-report.js asks `reloading_for_stale_chunk`). Without sessionStorage there's no
// guard against a loop, so no reload is tried and the error is reported.

export const RELOAD_KEY = 'invokedb:chunk-reload';
export const RELOAD_WINDOW_MS = 10_000;
export const MAX_RELOADS = 2;

// What browsers say when a dynamic import or its module script fails to load (Chrome, Firefox,
// Safari), and Vite's own preload failures (a chunk's CSS or imports)
const CHUNK_ERROR =
    /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS|Failed to load module script/i;

// The chunk's URL or path in those messages
const CHUNK_URL = /(?:https?:\/\/|\/)[^\s'"()]+/;

/** @param {any} err */
function message_of(err) {
    return err && typeof err.message === 'string' ? err.message : '';
}

/** @param {any} err */
export function is_chunk_error(err) {
    return CHUNK_ERROR.test(message_of(err));
}

/**
 * Which chunk failed, from the error's message (its URL or path), else `fallback`.
 * @param {any} err
 * @param {string} fallback
 */
export function chunk_of(err, fallback) {
    const found = message_of(err).match(CHUNK_URL);
    return found ? found[0] : fallback;
}

/**
 * @typedef {{ at: number, tries: Record<string, number> }} ReloadState
 * `at` is the time of the last reload, `tries` the reloads per chunk since the chain began
 */

/**
 * The stored reloads, or null when there are none (or they can't be read).
 * @param {string | null} raw
 * @returns {ReloadState | null}
 */
export function parse_state(raw) {
    if (!raw) return null;
    try {
        const value = JSON.parse(raw);
        if (
            value &&
            typeof value === 'object' &&
            Number.isFinite(value.at) &&
            value.at > 0 &&
            value.tries &&
            typeof value.tries === 'object'
        )
            return { at: value.at, tries: value.tries };
        // Before #478 the value was the last reload's time, for whichever chunk
        if (Number.isFinite(value) && value > 0)
            return { at: value, tries: {} };
    } catch {
        // unreadable: as if there were none
    }
    return null;
}

/**
 * The reloads still within the window at `now`: the last one less than RELOAD_WINDOW_MS ago.
 * @param {ReloadState | null} state
 * @param {number} now
 * @returns {Record<string, number>}
 */
function live_tries(state, now) {
    if (!state) return {};
    const age = now - state.at;
    return age >= 0 && age < RELOAD_WINDOW_MS ? state.tries : {};
}

/**
 * Whether a reload may be tried now for `chunk`, given the stored reloads.
 * @param {ReloadState | null} state
 * @param {string} chunk
 * @param {number} now
 */
export function may_reload(state, chunk, now) {
    return (live_tries(state, now)[chunk] || 0) < MAX_RELOADS;
}

/**
 * The reloads to store when reloading for `chunk` at `now`.
 * @param {ReloadState | null} state
 * @param {string} chunk
 * @param {number} now
 * @returns {ReloadState}
 */
export function after_reload(state, chunk, now) {
    const tries = live_tries(state, now);
    return { at: now, tries: { ...tries, [chunk]: (tries[chunk] || 0) + 1 } };
}

let reloading = false;

/** True once the page is being reloaded for a stale chunk: its errors aren't worth reporting. */
export function reloading_for_stale_chunk() {
    return reloading;
}

/**
 * Reloads the page at `url` for the chunk that failed, unless that chunk has had its reloads.
 * @param {string} url
 * @param {string} chunk
 * @returns {boolean} whether the page is being reloaded
 */
function reload_once(url, chunk) {
    if (reloading) return true;
    const now = Date.now();
    try {
        const state = parse_state(sessionStorage.getItem(RELOAD_KEY));
        if (!may_reload(state, chunk, now)) return false;
        sessionStorage.setItem(
            RELOAD_KEY,
            JSON.stringify(after_reload(state, chunk, now))
        );
    } catch {
        // Without sessionStorage there's no guard against a loop, so no reload either
        return false;
    }
    reloading = true;
    if (url === window.location.href) window.location.reload();
    else window.location.assign(url);
    return true;
}

/** @param {import('vue-router').Router} router */
export function install_stale_chunk_reload(router) {
    // The URL of the navigation under way, if any: a route's chunk loads before the URL changes
    /** @type {string | null} */
    let pending = null;
    /** @param {import('vue-router').RouteLocationNormalized} to */
    const href = to =>
        new URL(router.resolve(to).href, window.location.href).href;

    router.beforeEach(to => {
        pending = href(to);
    });
    router.afterEach(() => {
        pending = null;
    });

    // Vite's dynamic imports (a production build) report a failed chunk here first. Preventing
    // the default makes the import resolve to nothing instead of throwing, which is fine since
    // the page is going away.
    window.addEventListener('vite:preloadError', event => {
        const url = pending || window.location.href;
        // @ts-ignore Vite puts the error on the event
        if (reload_once(url, chunk_of(event.payload, url)))
            event.preventDefault();
    });

    // Imports Vite didn't wrap (the dev server) fail in the navigation instead
    router.onError((err, to) => {
        pending = null;
        if (!is_chunk_error(err)) return;
        const url = href(to);
        reload_once(url, chunk_of(err, url));
    });
}
