// AGENTS.md is read by every coding agent before every job, so it stays small: detail goes in
// docs/<area>.md, which an agent opens only when it touches that area. This keeps it that way.
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

const MAX_BYTES = 16384;
const root = join(__dirname, '../../..');

// The backend can be tested without the rest of the repo (its Docker build context is this
// package only): nothing to check there. In the repo, a missing AGENTS.md is a failure.
const in_repo = existsSync(join(root, 'packages/horizon-be/package.json'));

(in_repo ? describe : describe.skip)('AGENTS.md', () => {
    const read = () => readFileSync(join(root, 'AGENTS.md'));

    it(`is at most ${MAX_BYTES} bytes`, () => {
        const bytes = read().length;
        if (bytes > MAX_BYTES) {
            throw new Error(
                `AGENTS.md is ${bytes} bytes, over its limit of ${MAX_BYTES}. Put detail in ` +
                    `docs/<area>.md (the file's "Where things are" lists them) and keep here ` +
                    `only what every agent needs, whatever it works on.`
            );
        }
    });

    it('names only docs files that exist', () => {
        const named = [
            ...new Set(
                read()
                    .toString('utf8')
                    .match(/\bdocs\/[\w-]+\.md\b/g) || []
            )
        ];
        expect(named.length).toBeGreaterThan(0);
        expect(named.filter(file => !existsSync(join(root, file)))).toEqual([]);
    });
});
