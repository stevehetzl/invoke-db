// Unit tests for the refusal messages (#526): `npm test` (node:test)
import test from 'node:test';
import assert from 'node:assert/strict';
import { error_manager } from './error-manager.js';

const NAME_MSG = 'A name can only have letters, digits, spaces, - and _';

test('a refused name shows the backend message, not the fallback', () => {
    // What the backend answers for PUT /file-directory/:id with { name: 'Job Hunt' }:
    // Nest's ValidationPipe message, passed on by AllExceptionFilter without rules
    const ex = { status: 400, message: NAME_MSG };
    assert.equal(
        error_manager.refusal_msg('name', ex, 'Item rename error'),
        NAME_MSG
    );
});

test('a rule for the property wins over the message', () => {
    const ex = {
        status: 400,
        message: 'Validation error',
        rules: [
            { property: 'other', constraints: { x: 'Other is wrong' } },
            { property: 'name', constraints: { fileDirName: NAME_MSG } }
        ]
    };
    assert.equal(error_manager.refusal_msg('name', ex, 'fallback'), NAME_MSG);
});

test('"Validation error" with no rule for the property falls back', () => {
    const ex = {
        status: 400,
        message: 'Validation error',
        rules: [{ property: 'other', constraints: { x: 'Other is wrong' } }]
    };
    assert.equal(error_manager.refusal_msg('name', ex, 'fallback'), 'fallback');
});

test('no error body, or no message, gives the fallback', () => {
    for (const ex of [undefined, null, 'text', {}, { message: '  ' }]) {
        assert.equal(
            error_manager.refusal_msg('name', ex, 'fallback'),
            'fallback'
        );
    }
});

test('any other refusal shows its message', () => {
    const ex = {
        status: 409,
        message: 'A table with that name already exists'
    };
    assert.equal(
        error_manager.refusal_msg('name', ex, 'fallback'),
        'A table with that name already exists'
    );
});
