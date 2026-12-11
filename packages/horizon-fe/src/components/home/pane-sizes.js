// The home page's starting split between the table tree and the main pane (#502). Desktop keeps
// 20% for the tree; on a narrow screen 20% leaves the table names a letter or two, so the tree
// starts at least TREE_MIN_PX wide, up to TREE_MAX_PERCENT of the page.

export const TREE_PERCENT = 20;
export const TREE_MIN_PX = 180;
export const TREE_MAX_PERCENT = 60;

/**
 * The panes' starting sizes in percent, [tree, main], for a page this many pixels wide.
 * @param {number} width
 * @returns {[number, number]}
 */
export function initial_pane_sizes(width) {
    let tree = TREE_PERCENT;
    if (width > 0 && (width * TREE_PERCENT) / 100 < TREE_MIN_PX) {
        tree = Math.min(TREE_MAX_PERCENT, (TREE_MIN_PX / width) * 100);
    }
    return [tree, 100 - tree];
}
