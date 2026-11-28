import HelpContent from '@/help/help-content/index.vue';

// The Docs (#219, #409, #412): one page per topic at /docs/:topic, for signed-in and signed-out
// readers alike, under the shared header (the site's shell). The topics themselves are
// help/help-content. The old /help, /app/help, /app/guide and /app/api redirect here (router.js).
export default {
    name: 'Docs',

    components: { 'help-content': HelpContent }
};
