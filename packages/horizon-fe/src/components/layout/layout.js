import { store } from '@/store';
import { account_manager } from '@/core/context/account/account-manager';
import { auth_http } from '@/core/context/account/auth-http';
import { sign_up_from_demo } from '@/core/demo';
import { DOCS, topic_path } from '@/help/help-topics';
import TopHeader from '@/components/top-header/index.vue';
import { APP_PATH } from '@/core/app-path';

// The app's frame: the shared header (components/top-header, #412, the same one as the site's),
// the account's banners (verify email, demo, plan state) and the page.
export default {
    name: 'Layout',

    components: { 'top-header': TopHeader },

    data() {
        return {
            /** @type {any} */
            account: null,
            app_path: APP_PATH,
            // The "confirm your email" banner's Resend link (#132)
            resend: { sending: false, sent: false, error: '' }
        };
    },

    created() {
        this.account_sub = store.subscribe('account', a => {
            this.account = a;
        });
    },

    beforeUnmount() {
        if (this.account_sub) this.account_sub.unsubscribe();
    },

    computed: {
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

    methods: {
        /** A Docs topic's address (#412). @param {string} id @returns {string} */
        docs_link(id) {
            return topic_path(DOCS, id);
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

        // Signing up starts a fresh account (#333): the demo is signed out first (a full page
        // load, like logout) and its tables aren't carried over
        sign_up_from_demo() {
            return sign_up_from_demo();
        }
    }
};
