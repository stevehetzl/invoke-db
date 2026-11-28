import { store } from '@/store';
import HelpContent from '@/help/help-content/index.vue';
import { SITE_HELP } from '@/help/help-topics';

// The public help pages (#219): one page per topic at /help/:topic, for signed-out readers and
// shared links, in the site's header and footer. The topics themselves are help/help-content,
// which the app's /app/help/:topic (components/help) shows too (#409).
export default {
    name: 'Help',

    components: { 'help-content': HelpContent },

    data() {
        return { account: null, base: SITE_HELP };
    },

    mounted() {
        store.subscribe('account', account => {
            this.account = account;
        });
    }
};
