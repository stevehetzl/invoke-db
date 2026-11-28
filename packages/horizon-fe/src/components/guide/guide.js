import { scroll_spy } from '@/components/_page/scroll-spy';

// The Guide's screenshots come from scripts/screenshots.mjs (#399, #400), one recipe per
// image, written to assets/screenshots/<recipe>.png. They're looked up by name so a recipe
// whose image hasn't been taken yet leaves its section without a picture rather than
// breaking the build.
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

// The sections, in order: the left nav and the scroll spy follow them
const SECTIONS = [
    { id: 'overview', title: 'What InvokeDB is' },
    { id: 'create-table', title: 'Create a table' },
    { id: 'rows-columns', title: 'Work with rows and columns' },
    { id: 'views', title: 'Filter, sort and save views' },
    { id: 'link-tables', title: 'Link tables' },
    { id: 'ask-ai', title: 'Ask AI' },
    { id: 'api-agents', title: 'Use the API and AI agents' },
    { id: 'account', title: 'Your account and plan' },
    { id: 'help', title: 'Get help' }
];

export default {
    name: 'Guide',

    data() {
        return {
            sections: SECTIONS
        };
    },

    mounted() {
        window.addEventListener('popstate', this.go_to_hash);
        this.$nextTick(() => {
            this.go_to_hash();

            this.stop_scroll_spy = scroll_spy({
                container: '.guide-page',
                links: '.guide-nav > a',
                sections: '.guide-section-title',
                offset: 150
            });
        });
    },

    beforeUnmount() {
        if (this.stop_scroll_spy) this.stop_scroll_spy();
        window.removeEventListener('popstate', this.go_to_hash);
    },

    methods: {
        /**
         * The URL of a screenshot taken by scripts/screenshots.mjs, or null if it isn't there
         * @param {string} name
         * @returns {string | null}
         */
        shot(name) {
            return SCREENSHOTS[name] || null;
        },

        go_to_hash() {
            const { hash } = window.location;
            if (hash && hash.length > 1) {
                const element = document.querySelector(hash);
                if (element) {
                    element.scrollIntoView();
                }
            }
        }
    }
};
