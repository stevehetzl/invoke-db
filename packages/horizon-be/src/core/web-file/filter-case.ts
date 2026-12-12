/**
 * The app's row filters match text ignoring case unless they say otherwise. Sets `case` on
 * each column's filter, including the ones under `$or` (the phone's search, #511), but never
 * on `$or` itself or on `$group` / `$and`: a `case` key in `$or` reads as a column with no
 * filter, and the query is refused.
 */
export function default_filter_case(filters: any) {
    if (!filters || typeof filters !== 'object') return;
    Object.keys(filters).forEach(key => {
        if (key === '$group' || key === '$and') return;
        if (key === '$or') {
            default_filter_case(filters.$or);
            return;
        }
        const filter = filters[key];
        if (filter && typeof filter === 'object' && !Array.isArray(filter)) {
            filter.case = filter.case || 'insensitive';
        }
    });
}
