import {
    validate_email,
    validate_password,
    validate_file_dir_name,
    clean_file_dir_name,
    validate_file_dir_msg
} from './validators';

describe('validate_email', () => {
    it.each(['a@b.co', 'demo2@invokedb.com', 'First.Last+tag@sub.example.org'])('accepts %s', e =>
        expect(validate_email(e)).toBe(true)
    );

    it.each(['', 'plain', 'a@b', '@b.co', 'a b@c.co', 'a@b.c'])('rejects "%s"', e =>
        expect(validate_email(e)).toBe(false)
    );
});

describe('validate_password', () => {
    it('accepts 8+ characters with lower, upper, digit and symbol', () => {
        expect(validate_password('Abcdef1!')).toBe(true);
    });

    it.each([
        'My-pass-2024',
        'hello_World.9',
        'Smoke-test-1A',
        'Pass word 1',
        'Abcdef1~',
        'Abcdef1/',
        'Abcdef1"',
        'Abcdéf12'
    ])('accepts any non-alphanumeric character as the symbol: "%s"', p =>
        expect(validate_password(p)).toBe(true)
    );

    it.each([
        ['too short', 'Abcde1!'],
        ['no upper case', 'abcdef1!'],
        ['no lower case', 'ABCDEF1!'],
        ['no digit', 'Abcdefg!'],
        ['no symbol', 'Abcdefg1'],
        ['only letters and digits', 'MyPass2024abc'],
        ['an empty value', ''],
        ['a missing value', undefined]
    ])('rejects a password with %s', (_why, p) => expect(validate_password(p)).toBe(false));
});

describe('validate_file_dir_name', () => {
    it.each(['people', 'Sales_2026', 'a-b_c', 'Job Hunt', 'Job  Hunt', 'a b-c d_2'])(
        'accepts "%s"',
        n => expect(validate_file_dir_name(n)).toBe(true)
    );

    it.each([
        '',
        ' ',
        '   ',
        ' Job Hunt',
        'Job Hunt ',
        'tab\there',
        'new\nline',
        'dot.name',
        'slash/name',
        '$where',
        'Job Hunt!',
        undefined,
        null,
        7
    ])('rejects %p', n => expect(validate_file_dir_name(n)).toBe(false));
});

describe('clean_file_dir_name (#527)', () => {
    it('trims leading and trailing spaces, keeping the ones inside', () => {
        expect(clean_file_dir_name('  Job Hunt  ')).toBe('Job Hunt');
        expect(clean_file_dir_name('Job  Hunt')).toBe('Job  Hunt');
        expect(validate_file_dir_name(clean_file_dir_name(' Job Hunt '))).toBe(true);
    });

    it('an all-space name is still refused once trimmed', () => {
        expect(validate_file_dir_name(clean_file_dir_name('    '))).toBe(false);
    });

    it('leaves anything that is not a string as it is', () => {
        expect(clean_file_dir_name(undefined)).toBeUndefined();
        expect(clean_file_dir_name(5)).toBe(5);
    });

    it('the refusal message names the rule', () => {
        expect(validate_file_dir_msg()).toMatch(/letters, digits, spaces, - and _/);
    });
});
