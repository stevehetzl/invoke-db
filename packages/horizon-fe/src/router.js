// @ts-nocheck: not type-checked yet
import { createRouter, createWebHistory } from 'vue-router';

import { toggle_page_overlay } from '@/components/_page/page-overlay';
import { APP_PATH, in_app_path, OLD_APP_PATH } from '@/core/app-path';
import { set_theme_area } from '@/core/theme';
import { DOCS } from '@/help/help-topics';

// Pages are loaded lazily so each area's code (ag-grid, highlight.js, ...) stays out of the
// entry chunk. All CSS is imported by the two shells below, so this doesn't change CSS order.

// Main app (signed in)
const Home = () => import('@/components/home');
const Account = () => import('@/components/account');
// The admin area (#277): only admins see the link; the backend answers 404 to anyone else
const Admin = () => import('@/components/admin');
// The consent page for MCP connectors that sign in with OAuth (#328)
const OAuthConsent = () => import('@/components/oauth-consent');

// Public site (marketing, login, signup)
const SiteHome = () => import('@/view/pages/home');
const Login = () => import('@/view/pages/login');
const CreateAccount = () => import('@/view/pages/create-account');
const ForgotPassword = () => import('@/view/pages/forgot-password');
const ResetPassword = () => import('@/view/pages/reset-password');
const VerifyEmail = () => import('@/view/pages/verify-email');
const Pricing = () => import('@/view/pages/pricing');
const Contact = () => import('@/view/pages/contact');
const Tos = () => import('@/view/pages/tos');
const Privacy = () => import('@/view/pages/privacy');
// The Docs (#412): the help topics, for signed-in and signed-out readers
const Docs = () => import('@/view/pages/docs');
const Changelog = () => import('@/view/pages/changelog');
const Status = () => import('@/view/pages/status');
const Agents = () => import('@/view/pages/agents');
const HowItsBuilt = () => import('@/view/pages/how-its-built');

// The public site and the app were separate apps with separate global stylesheets that clash
// (.page, .home-page, .flex-*, Element theme colours). Each area's shell imports its own CSS
// (view/site-area.scss, app-area.scss) and is loaded lazily. Each stylesheet is scoped to a
// class on <html> that afterEach below sets for the current area, so both can be on the page
// and links between the areas use the router like any other. Logging out is still a full page
// load, on purpose (components/top-header/top-header.js).
const Site = () => import(/* webpackChunkName: "site" */ '@/view/site.vue');
const App = () =>
    import(/* webpackChunkName: "signed-in" */ '@/components/app.vue');

export { APP_PATH };

/**
 * Where an old help link goes (#412): the same topic under /docs, with its query and hash.
 * @param {import('vue-router').RouteLocationNormalized} to
 */
const to_docs = to => ({
    path: to.params.topic ? `${DOCS}/${to.params.topic}` : DOCS,
    query: to.query,
    hash: to.hash
});

/**
 * Where an old /app link goes (#413): the same path under /db, with its query and hash.
 * @param {import('vue-router').RouteLocationNormalized} to
 */
const to_app = to => ({
    path: APP_PATH + to.path.slice(OLD_APP_PATH.length),
    query: to.query,
    hash: to.hash
});

/**
 * Where to scroll for a link to part of a Docs topic: the section under the fixed header, once
 * it's on the page (checked every 50 ms for up to 5 s), else the top.
 * @param {string} hash e.g. '#query'
 * @returns {Promise<{ el: Element, top: number } | { left: number, top: number }>}
 */
const wait_for_section = hash => {
    let id = hash.slice(1);
    try {
        id = decodeURIComponent(id);
    } catch {
        // keep it as it is
    }
    return new Promise(resolve => {
        const started = Date.now();
        const check = () => {
            const el = document.getElementById(id);
            if (el) resolve({ el, top: 76 });
            else if (Date.now() - started > 5000) resolve({ left: 0, top: 0 });
            else setTimeout(check, 50);
        };
        check();
    });
};

const router = createRouter({
    history: createWebHistory(import.meta.env.BASE_URL),
    routes: [
        // The app's old help pages (#409) and Api page are the Docs now (#412). The Guide was
        // merged into the help topics (#409): old links land on its tour. They were only ever
        // under /app, so that's where they're matched (#413).
        { path: `${OLD_APP_PATH}/help/:topic?`, redirect: to_docs },
        { path: `${OLD_APP_PATH}/guide`, redirect: `${DOCS}/getting-started` },
        {
            path: `${OLD_APP_PATH}/api`,
            redirect: to => ({
                path: `${DOCS}/api`,
                query: to.query,
                hash: to.hash
            })
        },
        // The app moved from /app to /db (#413). Bookmarks, old emails and Stripe return links
        // land on the same page under /db, with their query and hash.
        { path: `${OLD_APP_PATH}/:rest(.*)*`, redirect: to_app },
        {
            path: APP_PATH,
            component: App,
            children: [
                {
                    path: '',
                    name: 'home',
                    component: Home,
                    children: [
                        {
                            path: 'account',
                            name: 'account',
                            components: {
                                page_overlay: Account
                            }
                        },
                        {
                            path: 'admin',
                            name: 'admin',
                            components: {
                                page_overlay: Admin
                            }
                        }
                    ]
                },
                // A connector (claude.ai, ChatGPT) asks for access to the account's tables
                // through the MCP server (#328); the backend's /oauth/authorize sends the
                // browser here with the request in the query
                { path: 'connect', name: 'connect', component: OAuthConsent },
                {
                    path: ':pathMatch(.*)*',
                    redirect: { name: 'home' }
                }
            ]
        },
        {
            path: '/',
            component: Site,
            children: [
                { path: '', name: 'site-home', component: SiteHome },
                { path: 'login', name: 'login', component: Login },
                {
                    path: 'create-account',
                    name: 'create-account',
                    component: CreateAccount
                },
                {
                    path: 'forgot-password',
                    name: 'forgot-password',
                    component: ForgotPassword
                },
                {
                    path: 'reset-password',
                    name: 'reset-password',
                    component: ResetPassword
                },
                {
                    path: 'verify-email',
                    name: 'verify-email',
                    component: VerifyEmail
                },
                { path: 'pricing', name: 'pricing', component: Pricing },
                { path: 'contact', name: 'contact', component: Contact },
                { path: 'tos', name: 'tos', component: Tos },
                { path: 'privacy', name: 'privacy', component: Privacy },
                // The Docs, one page per topic (#219, #409), for signed-in and signed-out readers
                // alike (#412); the old /help links still work
                { path: 'docs/:topic?', name: 'docs', component: Docs },
                { path: 'help/:topic?', redirect: to_docs },
                { path: 'changelog', name: 'changelog', component: Changelog },
                // The public status page, from the backend's own checks (#212)
                { path: 'status', name: 'status', component: Status },
                // The agent quickstart (#331): connect an AI agent to your tables
                { path: 'agents', name: 'agents', component: Agents },
                // The architecture and the agent pipeline, for a technical reader (#332)
                {
                    path: 'how-its-built',
                    name: 'how-its-built',
                    component: HowItsBuilt
                },
                { path: ':pathMatch(.*)*', redirect: { name: 'site-home' } }
            ]
        }
    ],
    scrollBehavior(to) {
        // The site scrolled to the top on every page change; the app never did
        if (in_app_path(to.path)) return;
        // A link to part of a Docs topic (the table API dialog's "Full documentation", #412)
        // lands on it, under the fixed header. The section may not be on the page yet (the
        // page is loaded lazily, and signed out the site's shell renders only once authorize
        // answers), so wait for it.
        if (to.hash && to.path.startsWith(`${DOCS}/`)) {
            return wait_for_section(to.hash);
        }
        return { left: 0, top: 0 };
    }
});

router.afterEach((to, from, failure) => {
    const in_app = in_app_path(to.path);
    // The class that scopes each area's global CSS (see above), unless the navigation failed
    // (the page didn't change). afterEach runs before the new route renders, so the page never
    // shows one area with the other's styles.
    if (!failure) {
        const html = document.documentElement.classList;
        html.toggle('app-area', in_app);
        html.toggle('site-area', !in_app);
        set_theme_area(in_app ? 'app' : 'site');
    }
    if (in_app) toggle_page_overlay(to.path);
});

export default router;
