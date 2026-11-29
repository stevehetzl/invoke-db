import { store } from '@/store';
import { APP_PATH } from '@/core/app-path';
import { highlight_code_blocks } from '@/core/utils/highlight';
import {
    HELP_TOPICS,
    DOCS,
    find_topic,
    neighbour_topic,
    topic_path
} from '../help-topics';

// The help topics' screenshots come from scripts/screenshots.mjs (#399), one recipe per image,
// written to assets/screenshots/<recipe>.png and named after the topic that shows it
// (<topic>-<what>). They're looked up by name, so a recipe whose image hasn't been taken yet
// leaves its topic without a picture rather than breaking the build.
const SCREENSHOTS = Object.fromEntries(
    Object.entries(
        import.meta.glob('../../assets/screenshots/*.png', {
            eager: true,
            import: 'default'
        })
    ).map(([file, url]) => [
        file.replace(/^.*\//, '').replace(/\.png$/, ''),
        String(url)
    ])
);

// The Docs topics (#219, #409, #412): the sidebar, one topic's text and the pager, shown by the
// Docs page at /docs/:topic (view/pages/help) for signed-in and signed-out readers alike. The text
// of every topic is in help-content.html.
export default {
    name: 'HelpContent',

    data() {
        return {
            topics: HELP_TOPICS,
            app_path: APP_PATH,
            /** @type {any} */
            account: null
        };
    },

    created() {
        this.account_sub = store.subscribe('account', a => {
            this.account = a;
        });
    },

    computed: {
        topic() {
            return find_topic(this.$route.params.topic);
        },

        previous() {
            return neighbour_topic(this.$route.params.topic, -1);
        },

        next() {
            return neighbour_topic(this.$route.params.topic, 1);
        },

        /** Read by a signed-in visitor, so it can link to the app's pages. @returns {boolean} */
        in_app() {
            return !!this.account;
        }
    },

    watch: {
        // An unknown topic (an old or mistyped link) goes to the first one
        '$route.params.topic': {
            immediate: true,
            handler(id) {
                if (id && find_topic(id).id !== id) {
                    this.$router.replace(DOCS);
                }
            }
        },

        topic: {
            immediate: true,
            handler(t) {
                document.title = `${t.title} | InvokeDB Docs`;
                // The page is one route, so a new topic doesn't remount it (#427)
                this.$nextTick(() => this.highlight());
            }
        }
    },

    mounted() {
        this.highlight();
    },

    beforeUnmount() {
        if (this.account_sub) this.account_sub.unsubscribe();
        document.title = 'InvokeDB';
    },

    methods: {
        /** Highlights the topic's code blocks (each names its language, #427) */
        highlight() {
            if (this.$el instanceof HTMLElement)
                highlight_code_blocks(this.$el);
        },

        /**
         * A topic's address in this area.
         * @param {string} id
         * @returns {string}
         */
        link(id) {
            return topic_path(DOCS, id);
        },

        /**
         * The URL of a screenshot taken by scripts/screenshots.mjs, or null if it isn't there
         * @param {string} name
         * @returns {string | null}
         */
        shot(name) {
            return SCREENSHOTS[name] || null;
        }
    }
};
