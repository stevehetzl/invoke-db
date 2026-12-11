// Unit tests for the home page's starting pane sizes (#502): `npm test` (node:test)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    TREE_MAX_PERCENT,
    TREE_MIN_PX,
    initial_pane_sizes
} from './pane-sizes.js';

test('desktop widths keep 20% for the tree', () => {
    for (const width of [900, 1024, 1400, 2560]) {
        assert.deepEqual(initial_pane_sizes(width), [20, 80]);
    }
});

test('a phone starts the tree wide enough to read table names', () => {
    for (const width of [320, 375, 390, 430, 700]) {
        const [tree, main] = initial_pane_sizes(width);
        assert.ok(
            (width * tree) / 100 >= TREE_MIN_PX - 0.001,
            `${width}: ${tree}%`
        );
        assert.ok(tree <= TREE_MAX_PERCENT);
        assert.equal(tree + main, 100);
    }
});

test('a very narrow page leaves the main pane room', () => {
    assert.deepEqual(initial_pane_sizes(200), [
        TREE_MAX_PERCENT,
        100 - TREE_MAX_PERCENT
    ]);
});

test('an unknown width falls back to 20%', () => {
    assert.deepEqual(initial_pane_sizes(0), [20, 80]);
    assert.deepEqual(initial_pane_sizes(NaN), [20, 80]);
});
