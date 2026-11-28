import { store } from '@/store';
import { account_manager } from '@/core/context/account/account-manager';
import { auth_http } from '@/core/context/account/auth-http';
import { choose_theme, get_theme_choice } from '@/core/theme';
import { get_density, set_density as save_density } from '@/core/density';
import { sign_up_from_demo } from '@/core/demo';

export default {
    name: 'Layout',
    data() {
        return {
            account: null,
            active_index: null,
            show_submenu_timeout: 0,
            hide_submenu_timeout: 200,
            submenu_timeout: null,
            nav_listeners: [],
            // The "confirm your email" banner's Resend link (#132)
            resend: { sending: false, sent: false, error: '' },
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

    mounted() {
        store.subscribe('account', a => {
            this.account = a;
            this.theme = get_theme_choice();
        });
        this.set_active();
        this.setup_nav_behavior();
    },

    beforeUnmount() {
        this.nav_listeners.forEach(([el, type, fn]) =>
            el.removeEventListener(type, fn)
        );
        document.body.classList.remove('nav-popper-hidden');
    },

    computed: {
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
        },

        /** When the demo account is deleted (#333), for its banner. @returns {string} */
        demo_end() {
            const at =
                this.account &&
                this.account.demo &&
                this.account.demo.expires_at;
            const d = at ? new Date(at) : null;
            if (!d || isNaN(d.getTime())) return 'a day after it was made';
            return `${d.toLocaleDateString(undefined, {
                month: 'short',
                day: 'numeric'
            })}, ${d.toLocaleTimeString(undefined, {
                hour: 'numeric',
                minute: '2-digit'
            })}`;
        },

        /** When a payment's grace period ends (#184), for its banner. @returns {string} */
        grace_end() {
            const at = this.account && this.account.grace_ends_at;
            const d = at ? new Date(at) : null;
            if (!d || isNaN(d.getTime())) return 'the end of the grace period';
            return d.toLocaleDateString(undefined, {
                year: 'numeric',
                month: 'long',
                day: 'numeric'
            });
        }
    },

    watch: {
        $route() {
            this.set_active();
        }
    },

    methods: {
        set_active() {
            // The nav item is the first two path segments (ex: /app/manage/file-store -> /app/manage)
            const parts = this.$route.path.split('/').filter(p => p);
            this.active_index = '/' + parts.slice(0, 2).join('/');
        },

        setup_nav_behavior() {
            const body = document.body;
            const hide_later = () => {
                this.submenu_timeout = window.setTimeout(
                    () => body.classList.add('nav-popper-hidden'),
                    1500
                );
            };
            const keep_open = () => window.clearTimeout(this.submenu_timeout);
            const listen = (el, type, fn) => {
                el.addEventListener(type, fn);
                this.nav_listeners.push([el, type, fn]);
            };

            const nav = this.$refs.nav.$el;
            body.classList.add('nav-popper-hidden');
            listen(nav, 'click', () =>
                body.classList.remove('nav-popper-hidden')
            );
            listen(nav, 'mouseenter', keep_open);
            listen(nav, 'mouseleave', hide_later);
            document.querySelectorAll('.nav-popper').forEach(popper => {
                listen(popper, 'mouseenter', keep_open);
                listen(popper, 'mouseleave', hide_later);
            });
        },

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

        async resend_verification() {
            if (this.resend.sending) return;
            this.resend.sending = true;
            this.resend.error = '';
            try {
                const res = await auth_http.resend_verification();
                if (res && res.email_verified) {
                    // Verified in another tab meanwhile: the banner goes away
                    await account_manager.refresh_account_store();
                } else {
                    this.resend.sent = true;
                }
            } catch (ex) {
                this.resend.error =
                    (ex && ex.message) || 'Could not send the email';
            } finally {
                this.resend.sending = false;
            }
        },

        // Contact is a page of the site area: opened in place, through the router
        contact() {
            this.$router.push('/contact');
        },

        /** An item of the account menu. @param {string} command */
        account_command(command) {
            if (command === 'settings') this.$router.push('/app/account');
            // Only shown to admins (#277)
            else if (command === 'admin') this.$router.push('/app/admin');
            // The help topics inside the app (#409)
            else if (command === 'help') this.$router.push('/app/help');
            else if (command === 'contact') this.contact();
            else if (command === 'logout') this.logout();
        },

        // Signing up starts a fresh account (#333): the demo is signed out first (a full page
        // load, like logout) and its tables aren't carried over
        sign_up_from_demo() {
            return sign_up_from_demo();
        },

        async logout() {
            await account_manager.logout();
            // A full page load on purpose (not the router): it drops everything the app holds
            // in memory for this account and closes the websocket
            window.location.href = '/';
        },

        async nav_selected(e) {
            if (e === this.$route.path) return;
            this.$router.push(e);
        }
    }
};
