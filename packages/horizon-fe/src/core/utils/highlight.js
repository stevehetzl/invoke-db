// highlight.js with just the languages the site uses (the home page's samples, the Docs topics'
// code blocks and the table API dialog's snippets, #427). Bundled from npm so the core and the
// language files are always the same version; the core plus single languages keeps the chunk
// small. Mark each block's language (`class="language-…"` on its <code> or its <pre>) rather
// than relying on auto-detection.
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import python from 'highlight.js/lib/languages/python';

hljs.registerLanguage('bash', bash);
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('json', json);
hljs.registerLanguage('python', python);

/**
 * Highlights every `pre code` block under `root` (the whole page by default).
 * @param {ParentNode} [root]
 */
export function highlight_code_blocks(root = document) {
    /** @type {NodeListOf<HTMLElement>} */ (
        root.querySelectorAll('pre code')
    ).forEach(block => {
        // highlight.js 11 skips elements marked `data-highlighted`, but the home page swaps
        // the contents of the same <code> element between samples, so clear the mark first.
        delete block.dataset.highlighted;
        hljs.highlightElement(block);
    });
}

/**
 * The HTML of `text` highlighted as `language` (escaped, safe for v-html), or the text escaped
 * if the language isn't registered.
 * @param {string} text
 * @param {string} language
 * @returns {string}
 */
export function highlight_code(text, language) {
    const value = text == null ? '' : String(text);
    if (!hljs.getLanguage(language)) {
        return value
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    }
    return hljs.highlight(value, { language, ignoreIllegals: true }).value;
}
