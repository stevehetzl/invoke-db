// The Home Screen icon (#505): iOS uses <link rel="apple-touch-icon"> when a page is saved to
// the Home Screen from Safari. Vite copies public/ into the build's root unchanged, and Caddy
// serves it as a file (image/png), so /apple-touch-icon.png is this file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const index_html = readFileSync(new URL('index.html', root), 'utf8');

test('index.html links the apple-touch-icon and names the web app', () => {
    const link = index_html.match(/<link\s[^>]*rel="apple-touch-icon"[^>]*>/);
    assert.ok(link, 'no <link rel="apple-touch-icon">');
    assert.match(link[0], /\shref="\/apple-touch-icon\.png(\?v=\d+)?"/);
    assert.match(link[0], /\ssizes="180x180"/);
    assert.match(
        index_html,
        /<meta\s+name="apple-mobile-web-app-title"\s+content="InvokeDB"\s*\/?>/
    );
});

test('/apple-touch-icon.png is an opaque 180x180 PNG', () => {
    const png = readFileSync(new URL('public/apple-touch-icon.png', root));
    assert.deepEqual(
        [...png.subarray(0, 8)],
        [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
        'not a PNG'
    );
    assert.equal(png.toString('latin1', 12, 16), 'IHDR');
    assert.equal(png.readUInt32BE(16), 180, 'width');
    assert.equal(png.readUInt32BE(20), 180, 'height');
    // Colour type 2 (truecolour, no alpha) with no tRNS chunk: iOS would fill transparent
    // pixels with black
    assert.equal(png[25], 2, 'has an alpha channel');
    assert.equal(png.indexOf('tRNS', 0, 'latin1'), -1, 'has transparency');
});
