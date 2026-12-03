// The New key form's request body (#489), pure so `npm test` covers it (key-body.test.mjs). The
// backend checks it again (`parse_new_key` in api-key-rules.ts) and its errors are shown as is.

/** The Websites box's lines: trimmed, blanks dropped; null when there are none (any website). */
export function site_lines(text) {
    const lines = String(text || '')
        .split(/[\n,]/)
        .map(s => s.trim())
        .filter(Boolean);
    return lines.length ? lines : null;
}

/**
 * An app key's permissions in the order its tables were picked: `[{ table_id, read, add }]`.
 * @param {number[]} table_ids
 * @param {Record<number, { read: boolean, add: boolean }>} perms
 */
export function app_permissions(table_ids, perms) {
    return (table_ids || []).map(id => {
        const p = perms && perms[id];
        return {
            table_id: id,
            read: !!p && p.read === true,
            add: !!p && p.add === true
        };
    });
}

/** Whether the form can be sent: a name, a rate when limited, and tables (each with a right). */
export function form_ready(form) {
    if (!form.name.trim()) return false;
    if (form.limited && !(form.per_second > 0)) return false;
    if (form.access === 'app') {
        const perms = app_permissions(form.table_ids, form.perms);
        return perms.length > 0 && perms.every(p => p.read || p.add);
    }
    return form.all_tables || form.table_ids.length > 0;
}

/** `POST /api-key`'s body from the form. */
export function key_body(form) {
    const app = form.access === 'app';
    return {
        name: form.name.trim(),
        access: form.access,
        // An app key's tables are its permissions' (the backend refuses both)
        table_ids: app || form.all_tables ? null : form.table_ids,
        permissions: app ? app_permissions(form.table_ids, form.perms) : null,
        allowed_origins: site_lines(form.sites),
        // The key's own limit (#216); a blank burst gets the default
        rate_limit_per_second: form.limited ? form.per_second : null,
        rate_limit_burst: form.limited && form.burst ? form.burst : null
    };
}
