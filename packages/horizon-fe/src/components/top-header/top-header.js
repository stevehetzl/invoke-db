import { store } from '@/store';
import { APP_PATH } from '@/router';
import { DOCS } from '@/help/help-topics';
import { account_manager } from '@/core/context/account/account-manager';
import { choose_theme, get_theme_choice } from '@/core/theme';
import { get_density, set_density as save_density } from '@/core/density';
import { bus } from '@/core/bus';

/** @typedef {{ id: string, label: string, to: string }} NavItem */

/**
 * Which header item a path belongs to, for its highlight.
 * @param {string} path
 * @returns {string | null}
 */
export function active_item(path) {
    const under = (/** @type {string} */ base) =>
        path === base || path.startsWith(base + '/');
    // The Account page and the admin area are the account menu's
    if (under(`${APP_PATH}/account`) || under(`${APP_PATH}/admin`)) {
        return 'account';
    }
    if (under(APP_PATH)) return 'database';
    if (under(DOCS)) return 'docs';
    if (under('/agents')) return 'agents';
    if (under('/pricing')) return 'pricing';
    if (under('/login')) return 'login';
    return null;
}

// The one header of the site and the app (#412): the logo (to the landing page) on the left, the
// nav and the account menu (signed in) or sign in and sign up (signed out) on the right. The site's
// shell (view/site.vue) and the app's layout (components/layout) both show it; whether the visitor
// is signed in comes from the store's account, which both areas set.
export default {
    name: 'TopHeader',

    data() {
        return {
            /** @type {any} */
            account: null,
            // The phone-width menu (the nav folded into a button)
            menu_open: false,
            // The account menu's theme choice (#290)
            theme: get_theme_choice(),
            themes: [
                {
                    value: 'system',
                    label: 'System',
                    icon: 'fa fa-desktop',
                    title: "Follow this device's light or dark setting"
                },
                {
                    value: 'light',
                    label: 'Light',
                    icon: 'fa fa-sun',
                    title: 'Light'
                },
                {
                    value: 'dark',
                    label: 'Dark',
                    icon: 'fa fa-moon',
                    title: 'Dark'
                }
            ],
            // The account menu's grid density, per device (#361)
            density: get_density(),
            densities: [
                {
                    value: 'comfortable',
                    label: 'Comfortable',
                    icon: 'fa fa-grip-lines',
                    title: 'Taller rows in tables'
                },
                {
                    value: 'compact',
                    label: 'Compact',
                    icon: 'fa fa-bars',
                    title: 'Smaller rows in tables, so more fit on screen'
                }
            ]
        };
    },

    created() {
        this.account_sub = store.subscribe('account', a => {
            this.account = a;
            this.theme = get_theme_choice();
        });
    },

    beforeUnmount() {
        if (this.account_sub) this.account_sub.unsubscribe();
    },

    computed: {
        /** @returns {NavItem[]} */
        nav_items() {
            if (this.account) {
                return [
                    { id: 'database', label: 'Database', to: APP_PATH },
                    { id: 'docs', label: 'Docs', to: DOCS },
                    { id: 'agents', label: 'Agents', to: '/agents' }
                ];
            }
            return [
                { id: 'docs', label: 'Docs', to: DOCS },
                { id: 'agents', label: 'Agents', to: '/agents' },
                { id: 'pricing', label: 'Pricing', to: '/pricing' }
            ];
        },

        /** @returns {string | null} */
        active() {
            return active_item(this.$route.path);
        },

        /** The account menu's avatar: the email's first letter. @returns {string} */
        initial() {
            const email = (this.account && this.account.email) || '';
            return (email.trim()[0] || '?').toUpperCase();
        },

        /**
         * The plan under the email in the account menu (docs/PRICING.md 3.2), as
         * GET /auth/authorize answers it from the backend's plan constant (#275).
         * @returns {string}
         */
        plan_name() {
            const plan = this.account && this.account.plan;
            if (!plan || !plan.name) return '';
            return `${plan.name} plan`;
        }
    },

    watch: {
        $route() {
            this.menu_open = false;
        }
    },

    methods: {
        /** The account menu's theme buttons (#290). @param {'system'|'light'|'dark'} choice */
        async set_theme(choice) {
            this.theme = choice;
            try {
                await choose_theme(choice);
            } catch (ex) {
                // Applied and kept in this browser; the account gets it next time
                console.log(ex);
            }
        },

        /** The account menu's density buttons (#361). @param {'comfortable'|'compact'} choice */
        set_density(choice) {
            save_density(choice);
            this.density = get_density();
        },

        /** The phone's ☰ menu → Schema diagram (#510): the home page opens it */
        open_schema() {
            bus.$emit('home:open-schema');
        },

        /** An item of the account menu. @param {string} command */
        account_command(command) {
            if (command === 'settings')
                this.$router.push(`${APP_PATH}/account`);
            // Only shown to admins (#277)
            else if (command === 'admin')
                this.$router.push(`${APP_PATH}/admin`);
            // Contact is a page of the site area: opened in place, through the router
            else if (command === 'contact') this.$router.push('/contact');
            else if (command === 'logout') this.logout();
        },

        async logout() {
            await account_manager.logout();
            // A full page load on purpose (not the router): it drops everything the app holds
            // in memory for this account and closes the websocket
            window.location.href = '/';
        }
    }
};
