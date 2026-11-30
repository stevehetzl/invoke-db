// Where to go after signing in (#328): a connector's consent page sends a signed-out visitor to
// sign in, and back once they have, by password, two-factor, Google or GitHub. Kept for this
// tab only, and only ever a path of the consent page, so nothing can use it to send a visitor
// elsewhere.
import { APP_PATH } from '@/core/app-path';

const KEY = 'invokedb:after-login';

// The consent page's path (the backend's CONSENT_PAGE_PATH)
export const CONSENT_PATH = `${APP_PATH}/connect`;

/** @param {unknown} path */
function is_consent_path(path) {
    return (
        typeof path === 'string' &&
        (path === CONSENT_PATH || path.startsWith(`${CONSENT_PATH}?`))
    );
}

/** @param {string} path the app path to come back to */
export function remember_after_login(path) {
    if (!is_consent_path(path)) return;
    try {
        sessionStorage.setItem(KEY, path);
    } catch {
        // No storage (private mode): the visitor lands on the app instead
    }
}

/**
 * The path to go to after signing in, once (it's forgotten), or the app's home.
 * @returns {string}
 */
export function take_after_login() {
    let path = null;
    try {
        path = sessionStorage.getItem(KEY);
        sessionStorage.removeItem(KEY);
    } catch {
        // No storage
    }
    return is_consent_path(path) ? /** @type {string} */ (path) : APP_PATH;
}
