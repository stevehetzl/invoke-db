export function validate_email(email) {
    const re =
        /^(([^<>()\[\]\\.,;:\s@"]+(\.[^<>()\[\]\\.,;:\s@"]+)*)|(".+"))@((\[[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\])|(([a-zA-Z\-0-9]+\.)+[a-zA-Z]{2,}))$/;
    return re.test(String(email).toLowerCase());
}

export function validate_password(password) {
    // Any character that isn't an ASCII letter or digit counts as the special character.
    const re = /^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[^A-Za-z0-9])(?=.{8,})/s;
    return typeof password === 'string' && re.test(password);
}

// A table or folder name (#527): letters, digits, - and _, with spaces between them (never at
// the start or end: `clean_file_dir_name` trims them first). MCP's tool schemas use it too.
export const FILE_DIR_NAME_PATTERN = /^[A-Za-z0-9_-]+(?: +[A-Za-z0-9_-]+)*$/;

/** A name as it is saved: without leading or trailing spaces. Anything else is left as is. */
export function clean_file_dir_name<T>(value: T): T {
    return (typeof value === 'string' ? value.trim() : value) as T;
}

/** Checks a name already cleaned by `clean_file_dir_name`. */
export function validate_file_dir_name(value) {
    return typeof value === 'string' && FILE_DIR_NAME_PATTERN.test(value);
}

export function validate_file_dir_msg() {
    return 'A name can only have letters, digits, spaces, - and _';
}
