import HelpContent from '@/help/help-content/index.vue';
import { APP_HELP } from '@/help/help-topics';

// The help topics inside the app (#409): /app/help/:topic, a page overlay in the app's layout
// and theme. The same topics as the site's /help/:topic, from the one source in
// help/help-content; the topics' links to each other stay under /app/help.
export default {
    name: 'AppHelp',

    components: { 'help-content': HelpContent },

    data() {
        return { base: APP_HELP };
    },

    watch: {
        // The overlay scrolls, not the window: a new topic starts at its top
        '$route.params.topic'() {
            const page = /** @type {HTMLElement | undefined} */ (
                this.$refs.page
            );
            if (page) page.scrollTop = 0;
        }
    }
};
