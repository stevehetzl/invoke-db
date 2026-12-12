// The phone's row sheet (#511): one row full screen, every column a labelled field with the
// input its type needs, and Save and Cancel. Tapping a cell opens it on that row; Add Row opens
// it empty. The grid (h-data-grid) opens it with `open()` and does the saving:
//   open({ title, file, fields, row, link_labels, on_save, on_delete })
// `fields` are phone-grid.js's sheet_fields; `row` the row (null for a new one); `on_save` gets
// only the changed fields (phone-grid.js's sheet_changes) and the link fields' labels, and
// answers a promise, which closes the sheet or shows its error; `on_delete` (existing rows
// only) deletes the row after asking.
// Cancel and closing change nothing.
import { defineComponent, markRaw } from 'vue';
import { bus } from '@/core/bus';
import LinkDialog from '../link-dialog/index.vue';
import { sheet_changes, sheet_draft } from '../phone-grid';

/** @param {any} ex @param {string} fallback */
function message_of(ex, fallback) {
    return (ex && ex.message) || fallback;
}

let sheet_count = 0;

export default defineComponent({
    name: 'RowSheet',

    data() {
        return {
            visible: false,
            saving: false,
            /** @type {string | null} */
            error: null,
            title: '',
            /** @type {any[]} */
            fields: [],
            /** @type {Record<string, any> | null} */
            row: null,
            /** @type {Record<string, any>} */
            draft: {},
            // { field: { row id: label } } for the link fields' chips
            /** @type {Record<string, Record<string, string>>} */
            labels: {},
            /** @type {any} */
            file: null,
            /** @type {((changes: Record<string, any>, labels: Record<string, Record<string, string>>) => Promise<any>) | null} */
            on_save: null,
            /** @type {(() => Promise<any>) | null} */
            on_delete: null,
            uid: ++sheet_count
        };
    },

    methods: {
        /** @param {any} opts */
        open(opts) {
            this.title = opts.title || '';
            this.fields = opts.fields || [];
            this.row = opts.row || null;
            this.file = opts.file || null;
            this.on_save = opts.on_save || null;
            this.on_delete = opts.on_delete || null;
            this.labels = {};
            const given = opts.link_labels || {};
            Object.keys(given).forEach(f => (this.labels[f] = { ...given[f] }));
            this.draft = sheet_draft(this.fields, this.row);
            this.error = null;
            this.saving = false;
            this.visible = true;
            this.$nextTick(() => this.grow_all());
        },

        /** @param {{ field: string }} f */
        input_id(f) {
            return `row-sheet-${this.uid}-${f.field}`;
        },

        /** @param {{ field: string }} f @param {string} id */
        link_label(f, id) {
            const labels = this.labels[f.field] || {};
            return labels[id] || id;
        },

        // A text field grows with what's in it, so a long value can be read whole
        /** @param {Event} e */
        grow(e) {
            const el = /** @type {HTMLTextAreaElement} */ (e.target);
            el.style.height = 'auto';
            el.style.height = `${el.scrollHeight}px`;
        },

        grow_all() {
            // The dialog is appended to the body, outside this component's element
            document
                .querySelectorAll('.row-sheet .row-sheet-text')
                .forEach(el => {
                    const area = /** @type {HTMLTextAreaElement} */ (el);
                    area.style.height = 'auto';
                    area.style.height = `${area.scrollHeight}px`;
                });
        },

        // A link field's rows are picked in the link dialog (#147), over the sheet
        /** @param {any} f */
        pick(f) {
            const current = this.draft[f.field] || [];
            bus.$emit('container-dialog:open', {
                title: `${f.label}: linked rows`,
                props: {
                    mode: 'pick',
                    file: this.file,
                    field: f.field,
                    column_name: f.label,
                    link_table_id: f.link_table_id,
                    link_display_field: f.link_display_field,
                    selected: current.map(
                        /** @param {string} id */ id => ({
                            _id: id,
                            label: this.link_label(f, id)
                        })
                    ),
                    /** @param {{ _id: string, label: string }[]} chosen */
                    on_save: chosen => {
                        const labels = { ...(this.labels[f.field] || {}) };
                        chosen.forEach(c => (labels[c._id] = c.label));
                        this.labels[f.field] = labels;
                        this.draft[f.field] = chosen.map(c => c._id);
                    }
                },
                component: markRaw(LinkDialog)
            });
        },

        async save() {
            if (this.saving || !this.on_save) return;
            const changes = sheet_changes(this.fields, this.row, this.draft);
            // Nothing changed on a row: nothing to save. A new row needs something in it.
            if (Object.keys(changes).length === 0) {
                if (this.row) {
                    this.visible = false;
                } else {
                    this.error = 'Fill in at least one field.';
                }
                return;
            }
            this.saving = true;
            this.error = null;
            try {
                await this.on_save(changes, this.labels);
                this.visible = false;
            } catch (ex) {
                this.error = message_of(ex, 'Could not save the row');
            } finally {
                this.saving = false;
            }
        },

        cancel() {
            if (this.saving) return;
            this.visible = false;
        },

        remove() {
            if (!this.on_delete || this.saving) return;
            const on_delete = this.on_delete;
            bus.$emit('confirm-dialog:open', {
                title: 'Delete Row',
                message: 'Delete this row?',
                callback: async () => {
                    this.saving = true;
                    this.error = null;
                    try {
                        await on_delete();
                        this.visible = false;
                    } catch (ex) {
                        this.error = message_of(ex, 'Could not delete the row');
                    } finally {
                        this.saving = false;
                    }
                }
            });
        },

        closed() {
            this.draft = {};
            this.fields = [];
            this.row = null;
            this.on_save = null;
            this.on_delete = null;
            this.error = null;
        }
    }
});
