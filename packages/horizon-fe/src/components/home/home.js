// @ts-nocheck: not type-checked yet
import Split from 'split.js';
import h_tree from '@/components/h-tree';
import doc_container from '@/components/doc-container';
import onboarding from '@/components/onboarding';
import AiTableDialog from './ai-table-dialog';
import SchemaDiagram from './schema-diagram';
import MoveFolderDialog from './move-folder-dialog';
import { initial_pane_sizes } from './pane-sizes';
import {
    PHONE_MEDIA,
    level_query,
    list_entries,
    parent_level,
    phone_location,
    query_is_stale,
    row_actions
} from './drill-down';
import { ai_http } from '@/core/context/ai/ai-http';
import { store } from '@/store';
import { bus } from '@/core/bus';
import { error_manager as err_mgr } from '@/core/error/error-manager';
import { tree_manager } from '@/components/h-tree/tree-manager';
import { tab_manager } from '@/components/tabs/tab-manager';
import { TabVo } from '@/components/tabs/tab-vo';
import { tree_consts } from '@/components/h-tree/h-tree-consts';
import { toggle_page_overlay } from '@/components/_page/page-overlay';
import { account_manager } from '@/core/context/account/account-manager';
import { logger } from '@/core/logger/logger';
import { TABLES_CHANGED, debounced, is_own_change } from '@/core/live-changes';

// How long the tree waits for more table changes before reloading (#458)
const TREE_SYNC_MS = 250;

// Names go into the confirm dialog's HTML
function escape_html(text) {
    return String(text).replace(
        /[&<>"']/g,
        c =>
            ({
                '&': '&amp;',
                '<': '&lt;',
                '>': '&gt;',
                '"': '&quot;',
                "'": '&#39;'
            })[c]
    );
}

// The tables inside a folder, at any depth
function tables_in(folder) {
    const out = [];
    (folder.children || []).forEach(function visit(item) {
        if (item.type === 'dir') (item.children || []).forEach(visit);
        else out.push(item);
    });
    return out;
}

export default {
    name: 'Home',

    components: {
        'h-tree': h_tree,
        'doc-container': doc_container,
        onboarding
    },

    data: function () {
        return {
            h_tree_state: [],
            tree_items: [],
            highlighted_tree_items: [],
            selected_tree_items: [],
            active_tab_name: null,
            tabs: [],
            dialog_visible: false,
            // The phone's drill-down (#510): at or below PHONE_MAX_WIDTH the split gives way to
            // a list, a folder's list or one table, from the home route's query
            is_phone: false,
            phone_query: {},
            // The table of the active tab when phone_follow_tab last ran
            phone_tab_id: null,
            // The tree has been loaded once, so an id it lacks is really gone
            tree_loaded: false,
            // The server has an AI model (#148): the "+" offers a table from a description
            ai_enabled: false
        };
    },

    computed: {
        /** Where the phone's drill-down is (#510) */
        phone() {
            return phone_location(this.tree_items, this.phone_query);
        },

        /** The rows of the phone's list */
        phone_entries() {
            return list_entries(this.tree_items, this.phone.folder);
        },

        /** Where the phone's back button goes */
        phone_back_label() {
            if (this.phone.level === 'table' && this.phone.folder) {
                return this.phone.folder.name;
            }
            return 'Tables';
        }
    },

    watch: {
        $route: {
            immediate: true,
            handler(to) {
                // Only the home route's query: the Account page (and, kept alive, the Docs)
                // leave the drill-down where it was
                if (to.name !== 'home') return;
                this.phone_query = { ...to.query };
                this.phone_follow_route();
            }
        },

        tree_items() {
            this.phone_follow_route();
        },

        is_phone(phone) {
            if (phone) this.phone_follow_route();
        },

        active_tab_name() {
            this.phone_follow_tab();
        }
    },

    async mounted() {
        toggle_page_overlay(this.$route.path);
        this.setup_websocket_handler();
        this.setup_panes();
        this.setup_phone();
        ai_http.enabled().then(enabled => (this.ai_enabled = enabled));
        await this.setup_tree();
        this.dom_remove_bindings(); // HMR Fix
        this.dom_add_bindings();
    },

    unmounted() {
        this.dom_remove_bindings();
        bus.$off('websocket:message', this.websocket_message);
        bus.$off('table:open', this.open_table);
        bus.$off('table:status', this.table_status);
        bus.$off('websocket:reconnected', this.tables_changed);
        bus.$off('home:open-schema', this.open_schema);
        if (this.phone_media) {
            this.phone_media.removeEventListener('change', this.phone_changed);
        }
        this.tables_changed.cancel();
    },

    created() {
        // A burst of changes (an agent making several tables) reloads the tree once (#458)
        this.tables_changed = debounced(() => this.sync_tree(), TREE_SYNC_MS);
    },

    methods: {
        /*** Start: Websocket handler ***/
        setup_websocket_handler() {
            bus.$on('websocket:message', this.websocket_message);
            // A link cell's chip opens the table it links to (#147)
            bus.$on('table:open', this.open_table);
            // A grid found its table's job done without a COMPLETE message (#190)
            bus.$on('table:status', this.table_status);
            // Changes made while the websocket was down weren't heard (#458)
            bus.$on('websocket:reconnected', this.tables_changed);
            // The ☰ menu's "Schema diagram" on a phone (#510), where the tree is hidden
            bus.$on('home:open-schema', this.open_schema);
        },

        table_status(file) {
            this.setup_tree();
            this.refresh_tabs(file);
        },

        open_table(id) {
            const tree_item = this.file_tree_item_by_id(id);
            if (!tree_item || tree_item.type === 'dir') {
                this.$bus.$emit('notify:error', 'The linked table is gone');
                return;
            }
            // On a phone the URL opens it (#510), even when it's the tab already open
            if (this.is_phone) {
                this.phone_open(tree_item);
                return;
            }
            this.tree_item_selected(tree_item);
            if (this.$refs.h_tree) this.$refs.h_tree.select_tree_item_by_id(id);
        },

        websocket_message(data) {
            const { event, message, error } = data;
            switch (event) {
                // Tables or folders made, renamed, moved or deleted elsewhere (#458): this
                // tab's own changes already show
                case TABLES_CHANGED:
                    if (!is_own_change(data)) this.tables_changed();
                    break;
                case 'WEB_FILE_PROCESS_START':
                    this.web_file_process_start(message);
                    break;
                case 'WEB_FILE_PROCESS_COMPLETE':
                    this.web_file_process_complete(message);
                    break;
                case 'WEB_FILE_PROCESS_ERROR':
                    this.web_file_process_error(message, error);
                    break;
            }
        },

        web_file_process_start(message) {
            this.setup_tree();
            this.refresh_tabs(message.file);
        },

        web_file_process_complete(message) {
            this.setup_tree();
            this.refresh_tabs(message.file);
            this.$bus.$emit(
                'notify:success',
                `Table ${message.file.name} is ready`
            );
        },

        web_file_process_error(message, error) {
            this.setup_tree();
            this.refresh_tabs(message.file);
            this.$bus.$emit(
                'notify:error',
                `Error processing ${message.file.name}: ${
                    error || 'Server Error'
                }`
            );
        },

        // The tree again, keeping the open folders (h-tree keeps them) and the open table;
        // the tabs of tables gone close, and renamed ones take the new name
        async sync_tree() {
            await this.setup_tree();
            const active = this.get_tab_from_name(this.active_tab_name);
            const gone = [];
            let tabs = this.tabs;
            this.tabs.forEach(tab => {
                const item = this.file_tree_item_by_id(tab.id);
                if (!item) {
                    gone.push(tab.id);
                    return;
                }
                const name = tab_manager.decorate_item(new TabVo(item)).name;
                if (tab.name !== name && tab.actual_name !== name) {
                    tabs = tab_manager.update_tab(tabs, new TabVo(item));
                }
            });
            if (tabs !== this.tabs) {
                this.tabs = tab_manager.handle_duplicate_names(
                    tab_manager.clear_sequence_numbers(tabs)
                );
                const again = active && this.tabs.find(t => t.id === active.id);
                if (again) this.active_tab_name = again.name;
                this.handle_duplicate_opened_names();
            }
            if (gone.length > 0) this.remove_tabs(gone);
            await this.$nextTick();
            const open = this.get_tab_from_name(this.active_tab_name);
            if (open && this.$refs.h_tree) {
                this.$refs.h_tree.select_tree_item_by_id(open.id);
            }
        },

        refresh_tabs(file) {
            let active_tab = null;
            this.tabs.forEach(t => {
                if (t.name === this.active_tab_name) active_tab = t;
            });
            this.tabs = tab_manager.update_tab(this.tabs, new TabVo(file));
            this.tabs.filter(t => {
                if (t.id === active_tab.id) this.active_tab_name = t.name;
            });
        },
        /*** End: Websocket handler ***/

        /*** Start: Setup resizable layout ***/
        // The tree starts wider on a phone (#502); the gutter's CSS gives it a finger-sized
        // hit area and `touch-action: none`
        setup_panes() {
            const width = this.$el ? this.$el.clientWidth : window.innerWidth;
            Split(['.left-pane', '.right-pane'], {
                sizes: initial_pane_sizes(width || window.innerWidth),
                minSize: 1,
                gutterSize: 8
            });
        },
        /*** End: Setup resizable layout ***/

        /*** Start: Refresh tree data from server ***/
        async setup_tree() {
            try {
                this.tree_items = await tree_manager.get_tree();
                this.tree_loaded = true;
            } catch (ex) {
                this.$bus.$emit('notify:error', {
                    e: ex || 'Error retrieving tree data'
                });
            }
        },
        /*** End: Refresh tree data from server ***/

        /*** Start: Phone drill-down (#510) ***/
        setup_phone() {
            if (!window.matchMedia) return;
            this.phone_media = window.matchMedia(PHONE_MEDIA);
            this.phone_media.addEventListener('change', this.phone_changed);
            this.is_phone = this.phone_media.matches;
        },

        phone_changed(e) {
            this.is_phone = e.matches;
        },

        // The route says where to be: a URL the tree can't show as it is (a table deleted
        // since, a bad id) is replaced, and the table it names opens as the phone's only tab
        phone_follow_route() {
            if (!this.is_phone || !this.tree_loaded) return;
            if (this.$route.name !== 'home') return;
            const loc = this.phone;
            if (query_is_stale(this.phone_query, loc)) {
                this.$router.replace({
                    name: 'home',
                    query: level_query(this.phone_query, {
                        table: loc.table ? loc.table.id : null,
                        folder: loc.folder ? loc.folder.id : null
                    })
                });
                return;
            }
            if (loc.level !== 'table') return;
            const tab = this.get_tab_from_name(this.active_tab_name);
            if (!tab || tab.id !== loc.table.id) {
                this.tree_item_selected(loc.table);
                if (this.$refs.h_tree) {
                    this.$refs.h_tree.select_tree_item_by_id(loc.table.id);
                }
            }
            // One table at a time on a phone: the others' grids would only use memory
            let other;
            while ((other = this.tabs.find(t => t.id !== loc.table.id))) {
                this.remove_tab(other.name);
            }
        },

        // A table opened another way (a new table, a link cell's chip, the schema diagram)
        // gets its own URL, so back returns to where the phone was
        // Only a change of table counts, not a new name: the table left open behind the list
        // being renamed (from its … menu, or by another tab) mustn't open it again (#513)
        phone_follow_tab() {
            const tab = this.get_tab_from_name(this.active_tab_name);
            const id = tab ? tab.id : null;
            const same_table = id !== null && id === this.phone_tab_id;
            this.phone_tab_id = id;
            if (same_table) return;
            if (!this.is_phone || !this.tree_loaded) return;
            if (this.$route.name !== 'home') return;
            const loc = this.phone;
            if (tab) {
                if (loc.level === 'table' && loc.table.id === tab.id) return;
                this.$router.push({
                    name: 'home',
                    query: level_query(this.phone_query, { table: tab.id })
                });
            } else if (loc.level === 'table') {
                // The open table's tab closed (the table was deleted): up to its list
                this.$router.replace({
                    name: 'home',
                    query: level_query(this.phone_query, parent_level(loc))
                });
            }
        },

        // A row of the list: a folder opens its list, a table opens full screen
        phone_open(entry) {
            const to =
                entry.type === 'dir'
                    ? { folder: entry.id }
                    : { table: entry.id };
            this.$router.push({
                name: 'home',
                query: level_query(this.phone_query, to)
            });
        },

        // Up one level. When the page before is that level (the usual way here) it's the
        // browser's back, so the history is what a swipe back leaves; otherwise (a link
        // straight to a table) the level above replaces this one.
        phone_back() {
            const location = {
                name: 'home',
                query: level_query(this.phone_query, parent_level(this.phone))
            };
            const target = this.$router.resolve(location).fullPath;
            const state = window.history.state;
            if (state && state.back === target) this.$router.back();
            else this.$router.replace(location);
        },

        // The list header's "+": new tables go in the folder on screen
        phone_add(type) {
            const parent_id =
                this.phone.level === 'folder' ? this.phone.folder.id : null;
            this.add_tree_item(type, parent_id);
        },

        // A row's "…" menu (#513): what the tree's right-click menu offers
        phone_row_actions(entry) {
            return row_actions(entry);
        },

        // Through the tree's own handlers, with the tree's item (the row is a copy)
        phone_row_action(command, entry) {
            const item = this.file_tree_item_by_id(entry.id);
            if (!item) return;
            if (command === 'rename') this.edit_tree_items([item]);
            else if (command === 'move') this.move_to_folder(item);
            else if (command === 'delete') this.remove_tree_items([item.id]);
        },
        /*** End: Phone drill-down (#510) ***/

        /*** Start: Page level DOM bindings ***/
        dom_add_bindings() {
            document.body.addEventListener('click', this.body_clicked);
        },

        dom_remove_bindings() {
            document.body.removeEventListener('click', this.body_clicked);
        },

        // Clicking anywhere but the tree (or a dialog) clears the managed tree item
        body_clicked(e) {
            if (e.target.closest('.left-pane, .gutter, .dialog')) return;
            if (this.$refs.h_tree) this.$refs.h_tree.clear_managed_nodes();
        },
        /*** End: Page level DOM bindings ***/

        /*** Start: Tree Handlers ***/
        handle_duplicate_opened_names() {
            this.tree_items = tree_manager.set_duplicate_opened_file_seq(
                this.tree_items,
                this.tabs
            );
        },

        async tree_item_selected(tree_item) {
            if (tree_item.type === 'dir') return;
            let tab = new TabVo(tree_item);
            if (tab_manager.tab_exists(this.tabs, tab)) {
                let active_tab_name = tab_manager.select_tab(this.tabs, tab);
                if (active_tab_name) this.active_tab_name = active_tab_name;
            } else {
                this.create_tab(tab);
            }
        },

        // A folder goes with the tables in it (#357): the server deletes them through the same
        // path as a table deleted on its own; the warning says how many go
        async remove_tree_items(tree_item_ids) {
            const tree_item = this.file_tree_item_by_id(tree_item_ids[0]);
            if (!tree_item) return;
            const name = escape_html(tree_item.name);
            const is_dir = tree_item.type === 'dir';
            const contained = is_dir ? tables_in(tree_item) : [];
            let message = `Are you sure you want to delete table <b>${name}</b>?`;
            if (is_dir && contained.length === 0) {
                message = `Delete the empty folder <b>${name}</b>?`;
            } else if (is_dir) {
                const n = contained.length;
                message =
                    `The folder <b>${name}</b> has ${n} ${
                        n === 1 ? 'table' : 'tables'
                    } in it. Deleting the folder deletes ${
                        n === 1 ? 'that table' : `all ${n} tables`
                    } too, with their rows, views and webhooks. ` +
                    'Delete them?';
            }
            const closing = [...tree_item_ids, ...contained.map(t => t.id)];
            this.$bus.$emit('confirm-dialog:open', {
                title: is_dir ? 'Delete Folder' : 'Delete Table',
                message,
                callback: async () => {
                    try {
                        await tree_manager.remove_items(tree_item_ids);
                        await account_manager.refresh_account_store();
                        this.$refs.h_tree.clear_managed_nodes();
                        this.remove_tabs(closing);
                        this.setup_tree();
                    } catch (ex) {
                        this.$bus.$emit('notify:error', {
                            e: ex || 'Item remove error'
                        });
                    }
                }
            });
        },

        async add_tree_item(type, parent_id) {
            if (type === 'upload') {
                this.upload_file(parent_id);
            } else if (type === 'template') {
                this.add_from_template(parent_id);
            } else if (type === 'url') {
                this.add_from_url(parent_id);
            } else if (type === 'ai') {
                this.add_from_description(parent_id);
            } else {
                this.add_web_file(type, parent_id);
            }
        },

        async add_web_file(type, parent_id) {
            const name = type === 'dir' ? 'folder' : 'table';
            const title = 'Add ' + name;
            const placeholder =
                name.substring(0, 1).toUpperCase() +
                name.substring(1) +
                ' name';
            const callback = await this.add_web_file_confirmed.bind(
                this,
                type,
                parent_id
            );

            this.$bus.$emit('input-dialog:open', {
                title,
                placeholder,
                callback
            });
        },

        async add_web_file_confirmed(type, parent_id, name) {
            try {
                this.$bus.$emit('input-dialog:processing', true);
                let fid = await tree_manager.add_item({
                    type,
                    parent_id,
                    name
                });
                await this.setup_tree();
                this.create_tab_from_tree_id(fid);
                this.select_and_manage_tree_item_by_id(fid);
                this.$bus.$emit('input-dialog:close');
            } catch (ex) {
                const r_msg = err_mgr.first_rule_msg('name', ex.rules);
                this.$bus.$emit(
                    'notify:error',
                    r_msg || ex.message || 'File add error'
                );
                this.$bus.$emit('input-dialog:processing', false);
            }
        },

        async add_from_template(parent_id) {
            let templates;
            try {
                templates = await tree_manager.get_templates();
            } catch (ex) {
                this.$bus.$emit(
                    'notify:error',
                    ex.message || 'Could not load the templates'
                );
                return;
            }
            this.$bus.$emit('template-dialog:open', {
                templates,
                callback: async (template_id, name) => {
                    try {
                        const fid = await tree_manager.add_from_template(
                            template_id,
                            { name, parent_id }
                        );
                        await this.setup_tree();
                        this.create_tab_from_tree_id(fid);
                        this.select_and_manage_tree_item_by_id(fid);
                        this.$bus.$emit('template-dialog:close');
                    } catch (ex) {
                        const r_msg = err_mgr.first_rule_msg('name', ex.rules);
                        this.$bus.$emit(
                            'notify:error',
                            r_msg || ex.message || 'Table create error'
                        );
                        this.$bus.$emit('template-dialog:processing', false);
                    }
                }
            });
        },

        // A table from a Google Sheet or a CSV / JSON URL (#144). The server fetches it in the
        // background; the new tab shows "updating" until it's loaded, or the error.
        add_from_url(parent_id) {
            this.$bus.$emit('url-import-dialog:open', {
                callback: async form => {
                    try {
                        const fid = await tree_manager.add_from_url({
                            ...form,
                            parent_id
                        });
                        await this.setup_tree();
                        this.create_tab_from_tree_id(fid);
                        this.select_and_manage_tree_item_by_id(fid);
                        this.$bus.$emit('url-import-dialog:close');
                    } catch (ex) {
                        const r_msg = err_mgr.first_rule_msg(
                            'name',
                            ex && ex.rules
                        );
                        this.$bus.$emit(
                            'notify:error',
                            r_msg || (ex && ex.message) || 'Import error'
                        );
                        this.$bus.$emit('url-import-dialog:processing', false);
                    }
                }
            });
        },

        // A table the AI designs from a description (#148): previewed in the dialog, which
        // creates it; then it opens like any new table
        add_from_description(parent_id) {
            this.$bus.$emit('container-dialog:open', {
                title: 'New table from a description',
                props: {
                    parent_id,
                    on_created: async fid => {
                        await this.setup_tree();
                        this.create_tab_from_tree_id(fid);
                        this.select_and_manage_tree_item_by_id(fid);
                    }
                },
                component: AiTableDialog
            });
        },

        // The schema diagram (#208): every table and the links between them; clicking a
        // table opens it (through `table:open`)
        // It opens on the open table's folder, or Unfiled for a top-level table (#376)
        // On a phone's list, the folder on screen (#510)
        open_schema() {
            const tab = this.tabs.find(t => t.name === this.active_tab_name);
            let table = tab ? this.file_tree_item_by_id(tab.id) : null;
            let open_folder = null;
            if (this.is_phone && this.phone.level !== 'table') {
                table = null;
                if (this.phone.folder) open_folder = this.phone.folder.id;
            }
            if (table && table.type !== 'dir') {
                open_folder = table.parent_id ? table.parent_id : 'unfiled';
            }
            this.$bus.$emit('container-dialog:open', {
                title: 'Schema diagram',
                dialog_class: 'wide',
                props: { open_folder },
                component: SchemaDiagram
            });
        },

        upload_file(parent_id) {
            const title = 'Upload CSV';
            const options = [
                {
                    name: 'CSV to Data Grid',
                    id: 'csv-to-grid',
                    file_types: 'csv',
                    upload_type: 'csv_to_data_grid'
                }
            ];
            const http_handler = async (
                file_ctx,
                new_name,
                selected_option
            ) => {
                let account = store.get('account');

                let data = {};
                if (parent_id) data.parent_id = parent_id;
                data.new_name = new_name;
                data.account_id = account.id;
                data.upload_type = selected_option.upload_type;

                await tree_manager.validate_file_directory(
                    Object.assign({}, data, {
                        type: 'file'
                    })
                );

                file_ctx.data = data;

                await tree_manager.file_upload(file_ctx);
            };

            const on_success = async fid => {
                await this.setup_tree();
                this.create_tab_from_tree_id(fid);
                this.select_and_manage_tree_item_by_id(fid);
            };

            this.$bus.$emit('upload-dialog:open', {
                title,
                options,
                http_handler,
                on_success
            });
        },

        async edit_tree_items(items) {
            // Just supporting 1 item for now:
            let item = items[0];

            const name = item.type === 'dir' ? 'folder' : 'table';
            const title = 'Rename ' + name;
            const placeholder =
                name.substring(0, 1).toUpperCase() +
                name.substring(1) +
                ' name';
            const input_text = item.name;
            const callback = await this.handle_rename_tree_item.bind(
                this,
                item
            );

            this.$bus.$emit('input-dialog:open', {
                title,
                input_text,
                placeholder,
                callback
            });
        },

        async handle_rename_tree_item(item, input_text) {
            // Create new item with new name entered in dialog
            let new_item = Object.assign({}, item, { name: input_text });
            // Store current active tab for later
            let active_tab = null;
            this.tabs.forEach(t => {
                if (t.name === this.active_tab_name) active_tab = t;
            });

            try {
                // Try and update item on server
                let res = await tree_manager.update_item(new_item);
                await this.setup_tree();
                // Update the tab with the new name
                this.tabs = tab_manager.update_tab(this.tabs, new TabVo(res));
                // Restore active tab
                this.tabs.filter(t => {
                    if (t.id === active_tab.id) this.active_tab_name = t.name;
                });
                this.$bus.$emit('input-dialog:close');
            } catch (ex) {
                this.$bus.$emit(
                    'notify:error',
                    err_mgr.first_rule_msg('name', ex.rules) ||
                        'Item rename error'
                );
            }
        },

        async move_tree_item(data) {
            let { moved_node, parent_id } = data;
            moved_node.parent_id = parent_id;

            try {
                await tree_manager.update_item(moved_node);
                await this.setup_tree();
            } catch (ex) {
                // The tree already shows the drop: put it back as the server has it
                this.setup_tree();
                this.$bus.$emit('notify:error', {
                    e: ex || 'Item move error'
                });
            }
        },

        // "Move to folder…" in a table's right-click menu (#357)
        move_to_folder(item) {
            const folders = this.tree_items
                .filter(t => t.type === 'dir')
                .map(t => ({ id: t.id, name: t.name }));
            this.$bus.$emit('container-dialog:open', {
                title: 'Move to folder',
                props: {
                    item,
                    folders,
                    on_move: async parent_id => {
                        try {
                            await tree_manager.update_item({
                                ...item,
                                parent_id
                            });
                            await this.setup_tree();
                        } catch (ex) {
                            this.$bus.$emit('notify:error', {
                                e: ex || 'Item move error'
                            });
                            throw ex;
                        }
                    }
                },
                component: MoveFolderDialog
            });
        },

        file_tree_item_by_id(id) {
            let found_item = null;

            this.tree_items.forEach(function is_item(tree_item) {
                if (tree_item.id === parseInt(id)) found_item = tree_item;
                else if (tree_item.children && tree_item.children.length > 0)
                    tree_item.children.forEach(is_item);
            });

            return found_item;
        },

        select_and_manage_tree_item_by_id(id) {
            this.$refs.h_tree.select_tree_item_by_id(id);
            this.$refs.h_tree.managed_tree_item_by_id(id);
        },
        /*** End: Tree Handlers ***/

        /*** Start: Tab Handlers ***/
        create_tab(tab) {
            let { tabs, active_tab_name } = tab_manager.create_tab(
                this.tabs,
                this.active_tab_name,
                tab
            );
            this.tabs = tabs;
            this.active_tab_name = active_tab_name;
            this.handle_duplicate_opened_names();
        },

        create_tab_from_tree_id(id) {
            let tree_item = this.file_tree_item_by_id(id);

            if (tree_item.type === 'dir') return;
            let tab = new TabVo(tree_item);
            this.create_tab(tab);
        },

        remove_tab(targetName) {
            let { tabs, active_tab_name, active_tab } = tab_manager.remove_tab(
                this.tabs,
                this.active_tab_name,
                targetName
            );
            this.tabs = tabs;
            this.active_tab_name = active_tab_name;
            this.handle_duplicate_opened_names();
            let id = active_tab ? active_tab.id : null;
            this.$refs.h_tree.select_tree_item_by_id(id);
            this.$refs.h_tree.managed_tree_item_by_id(id);
        },

        remove_tabs(ids) {
            this.tabs.forEach(tab => {
                if (ids.indexOf(tab.id) > -1) {
                    this.remove_tab(tab.name);
                }
            });
        },

        tab_clicked(pane) {
            let tab = this.get_tab_from_name(pane.paneName);
            this.$refs.h_tree.select_tree_item_by_id(tab.id);
        },

        get_tab_from_name(name) {
            let tab = null;
            this.tabs.forEach(t => {
                if (t.name === name) tab = t;
            });
            return tab;
        },

        // Tab names end in a type suffix (.g grid, .p processing, .e error; see tab-manager),
        // shown as an icon instead

        tab_label(name) {
            return /\.[gpe]$/.test(name) ? name.slice(0, -2) : name;
        },

        tab_icon(name) {
            switch (name.slice(-2)) {
                case '.g':
                    return tree_consts.ICON_GRID;
                case '.p':
                    return tree_consts.ICON_PROCESSING;
                case '.e':
                    return tree_consts.ICON_ERROR;
                default:
                    return '';
            }
        }
        /*** End: Tab Handlers ***/
    }
};
