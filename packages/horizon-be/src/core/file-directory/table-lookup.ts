// The public API finds a table by its name (`?table=`): any case, spaces at the ends ignored,
// spaces inside kept as they are (#527), so `Job Hunt` (`?table=Job%20Hunt`) is not
// `Job  Hunt`. Only tables: a folder of the same name is never the answer.

export interface NamedItem {
    id: number;
    name: string;
    type: string;
}

export function table_named<T extends NamedItem>(items: T[] | null | undefined, name: string) {
    if (typeof name !== 'string') return undefined;
    const wanted = name.trim().toLowerCase();
    if (!wanted) return undefined;
    return (items || []).find(f => f.type === 'file' && f.name.toLowerCase() === wanted);
}
