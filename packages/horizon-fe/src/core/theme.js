// Light and dark theme (#290). A signed-in visitor gets the account's choice (System, Light or
// Dark, in the account menu) in both areas, since the shared header's account menu is on site
// pages too (#412); a signed-out visitor's site follows the device. The choice is saved on the
// account (PUT /account/theme, so it follows the user across devices) and in localStorage, which
// index.html's inline script reads to set the right theme before the first paint.
//
// The theme is two things on <html>: `data-theme="light|dark"` (the app's colour tokens,
// theme-tokens.scss) and the `dark` class (Element Plus's dark mode). Keep index.html's inline
// script in step with apply_theme().

import { http } from '@/core/http';

/** @typedef {'system' | 'light' | 'dark'} ThemeChoice */

export const THEME_STORAGE_KEY = 'invokedb:theme';
/** @type {ThemeChoice[]} */
export const THEME_CHOICES = ['system', 'light', 'dark'];

const media =
    typeof window !== 'undefined' && window.matchMedia
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;

/**
 * `area`: 'app' always uses the account's choice; 'site' uses it when `signed_in`, else the
 * device's. `signed_in` starts from the session cookie (as index.html's script does), so a
 * signed-in reader's site page doesn't flash the device theme before the account loads.
 * @type {{ choice: ThemeChoice, area: 'app' | 'site', signed_in: boolean }}
 */
const state = {
    choice: read_stored_choice(),
    area: 'site',
    signed_in: has_session_cookie()
};

/** @returns {boolean} */
function has_session_cookie() {
    try {
        return /(?:^|;\s*)token=[^;]/.test(document.cookie);
    } catch {
        return false;
    }
}

/** @param {unknown} value @returns {ThemeChoice} */
export function parse_choice(value) {
    return THEME_CHOICES.includes(/** @type {ThemeChoice} */ (value))
        ? /** @type {ThemeChoice} */ (value)
        : 'system';
}

/** @returns {ThemeChoice} */
function read_stored_choice() {
    try {
        return parse_choice(window.localStorage.getItem(THEME_STORAGE_KEY));
    } catch {
        return 'system';
    }
}

/** @param {ThemeChoice} choice */
function store_choice(choice) {
    try {
        window.localStorage.setItem(THEME_STORAGE_KEY, choice);
    } catch {
        // Private mode or blocked storage: the account still has it
    }
}

/** @param {ThemeChoice} choice @returns {'light' | 'dark'} */
export function resolve_theme(choice) {
    if (choice === 'light' || choice === 'dark') return choice;
    return media && media.matches ? 'dark' : 'light';
}

/** Sets <html>'s theme for the current area and choice. */
function apply_theme() {
    const own = state.area === 'app' || state.signed_in;
    const theme = resolve_theme(own ? state.choice : 'system');
    const html = document.documentElement;
    html.dataset.theme = theme;
    html.classList.toggle('dark', theme === 'dark');
}

// System follows the device as it changes (an OS that switches at sunset)
if (media) {
    media.addEventListener('change', () => apply_theme());
}

/**
 * The router calls this on every navigation.
 * @param {'app' | 'site'} area
 */
export function set_theme_area(area) {
    state.area = area;
    apply_theme();
}

/** @returns {ThemeChoice} the account's choice as this page knows it */
export function get_theme_choice() {
    return state.choice;
}

/**
 * Applies the choice the account has (from GET /auth/authorize), when it loads. A choice made on
 * another device wins over this browser's stored one.
 * @param {unknown} account_theme
 */
export function sync_account_theme(account_theme) {
    state.signed_in = true;
    if (account_theme !== undefined && account_theme !== null) {
        const choice = parse_choice(account_theme);
        store_choice(choice);
        state.choice = choice;
    }
    apply_theme();
}

/** No session (it ended, or the cookie was stale): the site follows the device again. */
export function clear_account_theme() {
    state.signed_in = false;
    apply_theme();
}

/**
 * The account menu's choice: applied at once, then saved on the account.
 * @param {ThemeChoice} choice
 */
export async function choose_theme(choice) {
    state.choice = parse_choice(choice);
    store_choice(state.choice);
    apply_theme();
    await http.put(http.get_url('/account/theme'), { theme: state.choice });
}
