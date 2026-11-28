import {
    HELP_TOPICS,
    APP_HELP,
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

// The help topics (#219, #409): the sidebar, one topic's text and the pager. The one source of
// the help pages: the site's /help/:topic (view/pages/help) and the app's /app/help/:topic
// (components/help) both show this, each under its own `base`, so a topic's links to other
// topics stay in the area it's shown in. The text of every topic is in help-content.html.
export default {
    name: 'HelpContent',

    props: {
        // Where the topics live: SITE_HELP or APP_HELP
        base: { type: String, required: true }
    },

    data() {
        return { topics: HELP_TOPICS };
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

        /** Shown inside the signed-in app (it can link to the app's pages). @returns {boolean} */
        in_app() {
            return this.base === APP_HELP;
        }
    },

    watch: {
        // An unknown topic (an old or mistyped link) goes to the first one
        '$route.params.topic': {
            immediate: true,
            handler(id) {
                if (id && find_topic(id).id !== id) {
                    this.$router.replace(this.base);
                }
            }
        },

        topic: {
            immediate: true,
            handler(t) {
                document.title = `${t.title} | InvokeDB Help`;
            }
        }
    },

    beforeUnmount() {
        document.title = 'InvokeDB';
    },

    methods: {
        /**
         * A topic's address in this area.
         * @param {string} id
         * @returns {string}
         */
        link(id) {
            return topic_path(this.base, id);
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
