// @ts-nocheck: not type-checked yet
import _ from 'lodash';
import { markRaw } from 'vue';
import {
    ColumnApiModule,
    InfiniteRowModelModule,
    ModuleRegistry,
    RenderApiModule,
    RowSelectionModule,
    RowStyleModule,
    TextEditorModule,
    TextFilterModule,
    UndoRedoEditModule,
    ValidationModule
} from 'ag-grid-community';
import { AgGridVue } from 'ag-grid-vue3';
import { data_grid_manager as mgr } from './data-grid-manager';
import { GRID_SIZES, grid_theme_for } from './grid-theme';
import { get_density, on_density_change } from '@/core/density';
import { to_grid, from_grid, col_meta } from './col-def';
import { bus } from '@/core/bus';
import { web_file_http } from '@/core/context/web-file/web-file-http';
import GridHeader from './grid-header';
import GridFilter from './grid-filter';
import GridToast from './grid-toast';
import ApiDialog from './api-dialog';
import WebhooksDialog from './webhooks-dialog';
import AuditLog from '../audit-log';
import AskDialog from './ask-dialog';
import { ai_http } from '@/core/context/ai/ai-http';
import LinkDialog from './link-dialog';
import ViewsDialog from './views-dialog';
import KanbanView from './kanban-view';
import ChartView from './chart-view';
import CalendarView from './calendar-view';
import MapView from './map-view';
import { VIEW_TYPE_ICONS } from './views-dialog/views-dialog';
import { view_http } from '@/core/context/view/view-http';
import { table_display_name } from './table-name';
import AiColumnDialog from './ai-column-dialog';
import RowSheet from './row-sheet';
import RowCards from './row-cards';
import {
    card_sort_options,
    parse_card_sort,
    read_phone_layout,
    row_card,
    write_phone_layout
} from './phone-cards';
import {
    PHONE_MEDIA,
    phone_col_defs,
    search_filter,
    sheet_fields
} from './phone-grid';
import { ai_column_http } from '@/core/context/ai-column/ai-column-http';
import {
    COLUMNS_CHANGED,
    ROWS_CHANGED,
    TableChanges,
    debounced,
    is_own_change
} from '@/core/live-changes';

// Why an AI column's cell is empty (#205), from the row's `_ai` state
const AI_CELL_NOTES = {
    limit: "Not filled: this month's AI rows are used up",
    paused: 'Not filled: AI is paused until next month',
    off: 'Not filled: AI is off',
    error: "Not filled: the AI didn't answer"
};

// Since ag-grid 33 every feature is a module that has to be registered. Only the ones the grid
// uses are, so the rest of ag-grid is left out of the bundle (AllCommunityModule was 1.3 MB).
// Sorting, column moving and resizing, pinned columns (a phone's first column, #511) and header
// components are in the core module. A new
// grid option, column def property or `api.*` call may need a module added here: in dev,
// ValidationModule logs which one is missing (ag-grid error #200).
ModuleRegistry.registerModules([
    InfiniteRowModelModule, // rowModelType: 'infinite', refreshInfiniteCache
    TextFilterModule, // filter: true, the floating filter's parent filter
    TextEditorModule, // editable: true
    UndoRedoEditModule, // undoRedoCellEditing, stopEditing
    RowSelectionModule, // rowSelection, getSelectedNodes, deselectAll
    RowStyleModule, // rowClassRules
    ColumnApiModule, // getAllGridColumns, setColumnsVisible
    RenderApiModule, // refreshHeader
    ...(import.meta.env.DEV ? [ValidationModule] : [])
]);

const PAGE_SIZE = 50;
// Live changes (#458): how long the grid waits for more before refreshing, how often it tries
// again while the user is editing, and how long changed rows stay marked
const LIVE_REFRESH_MS = 300;
const LIVE_RETRY_MS = 1000;
const LIVE_FLASH_MS = 2000;
// The first status check of a locked table, doubling up to the max (#190)
const PENDING_CHECK_FIRST_MS = 5000;
const PENDING_CHECK_MAX_MS = 60000;
const ADD_ROW_MODE_ROW_COUNT = 4;
const LOADING_MESSAGE_DELAY_MS = 400;
// How long a click on a link cell waits for a second click before opening the picker (#320)
const LINK_CLICK_DELAY_MS = 250;
// How long the phone's search field waits for more typing before searching (#511)
const SEARCH_DELAY_MS = 350;

const ROW_INDEX_COLUMN = {
    order: '0',
    width: 70,
    field: 'row_num',
    headerName: 'Row',
    suppressMovable: true,
    suppressHeaderMenuButton: true,
    editable: false,
    lockPosition: true,
    resizable: false
};

export default {
    name: 'HDataGrid',

    props: ['file_directory_id', 'web_file_type', 'file'],

    // GridHeader and GridFilter are registered so the grid can find them by name
    // (defaultColDef.headerComponent, colDef.floatingFilterComponent).
    components: {
        'ag-grid-vue': AgGridVue,
        'grid-toast': GridToast,
        'kanban-view': KanbanView,
        'chart-view': ChartView,
        'calendar-view': CalendarView,
        'map-view': MapView,
        'row-sheet': RowSheet,
        'row-cards': RowCards,
        GridHeader,
        GridFilter
    },

    data() {
        return {
            table_lock: false,
            total_rows: 0,
            processing: false,
            top_bar_show: false,
            top_bar_message: null,
            total_rows_with_row_filter: null,
            edit_column_mode: false,
            edit_column_changes: {},
            edit_column_count: 0,
            saving_columns: false,
            disable_add_column: false,
            delete_columns: [],
            add_row_mode: false,
            show_delete_rows: false,
            // Where the table was imported from (#144), or null
            url_source: null,
            // Saved views (#146): the table's, and the one shown (null: the plain grid)
            views: [],
            current_view: null,
            // Bumped to reload the kanban board or chart
            view_version: 0,
            view_icons: VIEW_TYPE_ICONS,
            // AI is on (#148, #149): shows "Ask" and "Generate rows"
            ai_available: false,
            // How many of toolbar_order are folded into the More menu (fit_toolbar)
            toolbar_tucked: 0,
            // A phone (#511): the first column frozen, rows edited in the row sheet, and a
            // search field and the "⋯" menu for a top bar
            is_phone: false,
            // The phone's search field: any text column containing it
            search_text: '',
            // A phone shows the table as cards or as the grid (#512), remembered per table
            phone_view: read_phone_layout(
                window.localStorage,
                this.file_directory_id
            ),
            // The cards' sort choice (the grid's sort) and its choices (phone-cards.js)
            card_sort: '',
            card_sort_list: []
        };
    },

    // ag-grid owns and mutates its options, column defs and row data, so they stay out of
    // Vue's reactivity (Vue would wrap them in proxies).
    created() {
        this.toast = null;
        this.grid_api = null;
        this.cached_col_defs = [];
        this.add_data = [];
        this.new_rows = [];
        // What link cells (#147) show: { field: { row id: label } }, from the row pages
        this.link_labels = {};
        // A link cell's picker is open (a double-click's first click opens it)
        this.link_picker_open = false;
        // A single click on a link cell, waiting to see if it's a double-click
        this.link_click_timer = null;
        // The table's AI columns (#205), by field
        this.ai_fields = new Set();
        // Fields the current view hides (#146); column_visible() leaves them hidden
        this.hidden_fields = new Set();
        // fit_toolbar's observer of the top bar, its pending frame and its re-entry guard
        this.toolbar_observer = null;
        this.toolbar_frame = null;
        this.fitting_toolbar = false;
        // show_loading's pending "Loading..." message
        this.loading_timer = null;
        // While the table is locked waiting for a job (or after a failed load), a timer checks
        // the table's status and reloads it once it isn't PENDING (#190)
        this.pending_timer = null;
        this.pending_delay = 0;
        this.pending_token = 0;
        // Removes the density listener (set in mounted)
        this.stop_density = null;
        // Live changes (#458): the ones waiting to be shown, the rows to flash, and the
        // debounced refresh (and its retry while the user is busy)
        this.live_changes = new TableChanges();
        this.live_flash = new Set();
        this.live_flash_timer = null;
        this.live_refresh = debounced(
            () => this.apply_live_changes(),
            LIVE_REFRESH_MS
        );
        this.live_retry = debounced(
            () => this.apply_live_changes(),
            LIVE_RETRY_MS
        );
        // A phone (#511), known before the first columns are set. phone_layout: the columns
        // were last laid out for a phone (so a desktop layout has something to undo).
        this.phone_media = window.matchMedia
            ? window.matchMedia(PHONE_MEDIA)
            : null;
        this.is_phone = !!(this.phone_media && this.phone_media.matches);
        this.phone_layout = false;
        // The columns the cards were last loaded with (#512)
        this.card_defs = [];
        this.cards_reload_queued = false;
        this.cards_reset_queued = false;
        // The search runs once typing pauses
        this.search_refresh = debounced(
            () => this.grid_api && this.refresh_clicked(false),
            SEARCH_DELAY_MS
        );
        this.grid_options = markRaw({
            // The theme and sizes follow the account menu's density (#361); stylesheet.scss
            // draws the same sizes (grid-theme.js's GRID_SIZES)
            ...this.density_options(get_density()),
            rowData: null,
            columnDefs: null,
            // ag-grid 36 adds a clear (×) button to its text inputs; the Row column's
            // built-in floating filter would show it as a second box once it has a value
            suppressInputClearButton: true,
            rowModelType: 'infinite',
            rowSelection: this.row_selection(),
            cacheBlockSize: PAGE_SIZE,
            defaultColDef: this.get_default_col_def(),
            rowClassRules: this.get_row_class_rules(),
            onGridReady: params => this.grid_ready(params),
            onColumnVisible: this.column_visible,
            onCellValueChanged: this.cell_value_changed,
            onSelectionChanged: this.selection_changed,
            onCellClicked: this.cell_clicked,
            onCellDoubleClicked: this.cell_double_clicked,
            onViewportChanged: this.viewport_changed,
            onDragStopped: e => this.drag_stopped(e),
            // The cards (#512) follow the grid's sort and filters
            onSortChanged: () => this.reload_cards(),
            onFilterChanged: () => this.reload_cards(),
            onBodyScroll: e => this.body_scrolled(e),
            undoRedoCellEditing: true
        });
    },

    /*** Start: Mounted ***/
    mounted() {
        this.toast = this.$refs.grid_toast;
        this.setup_websocket_handler();
        this.watch_toolbar();
        this.stop_density = on_density_change(this.density_changed);
        if (this.phone_media) {
            this.phone_media.addEventListener('change', this.phone_changed);
        }
    },

    beforeUnmount() {
        if (this.toolbar_observer) this.toolbar_observer.disconnect();
        if (this.toolbar_frame) cancelAnimationFrame(this.toolbar_frame);
        clearTimeout(this.link_click_timer);
        this.cancel_loading();
        bus.$off('websocket:message', this.websocket_message);
        bus.$off('websocket:reconnected', this.websocket_reconnected);
        this.live_refresh.cancel();
        this.live_retry.cancel();
        this.search_refresh.cancel();
        clearTimeout(this.live_flash_timer);
        this.stop_pending_check();
        if (this.stop_density) this.stop_density();
        if (this.phone_media) {
            this.phone_media.removeEventListener('change', this.phone_changed);
        }
    },
    /*** End: Mounted ***/

    computed: {
        // The top bar's buttons, in the order they fold into the More menu when the bar
        // doesn't fit (from the right); Views keeps its button and only drops its label
        toolbar_order() {
            const order = ['ask', 'webhooks', 'api', 'views_label'];
            return this.ai_available ? order : order.slice(1);
        },

        // A kanban board or chart is shown instead of the grid
        other_view() {
            return !!this.current_view && this.current_view.type !== 'grid';
        },

        // A phone shows the rows as cards (#512), over the grid, which stays loaded behind
        // them. Editing columns and new rows waiting to be saved (rows Ask AI proposed) are
        // done in the grid.
        show_cards() {
            return (
                this.is_phone &&
                this.phone_view === 'cards' &&
                !this.other_view &&
                !this.add_row_mode &&
                !this.edit_column_mode
            );
        },

        /*** Start: Debounced grid handlers ***/
        drag_stopped() {
            return _.debounce(e => {
                // A phone's layout (#511: the Row column hidden, the first column pinned and
                // widened) isn't the table's: it's never saved as its widths and order
                if (this.is_phone) return;
                this.show_top_bar_info('Saving...', 1000);
                const orig_defs = e.api
                    .getAllGridColumns()
                    .map(c => c.getColDef());
                const new_defs = e.api
                    .getAllGridColumns()
                    .filter((c, i) => {
                        const col_def = c.getColDef();
                        const meta = col_meta(col_def);
                        if (
                            col_def.width !== c.getActualWidth() ||
                            parseInt(meta.order) !== i
                        ) {
                            col_def.width = c.getActualWidth();
                            col_def.context = { ...meta, order: i };
                            return true;
                        }
                        return false;
                    })
                    .map(column => column.getColDef());

                mgr.save_columns(
                    this.file_directory_id,
                    orig_defs.map(from_grid),
                    new_defs.map(from_grid)
                );
            }, 100);
        }
        /*** End: Debounced grid handlers ***/
    },

    watch: {
        // Back to the cards (switched, a view closed, columns saved): show them as they are now
        show_cards(shown) {
            if (shown) this.reload_cards();
        }
    },

    methods: {
        /** The grid options a density (#361) sets. */
        density_options(density) {
            const sizes = GRID_SIZES[density];
            return {
                theme: grid_theme_for(density),
                rowHeight: sizes.row,
                headerHeight: sizes.header,
                floatingFiltersHeight: sizes.filter
            };
        },

        /** The account menu's density changed (#361): resize the open grid at once. */
        density_changed(density) {
            const api = this.grid_api;
            if (!api || api.isDestroyed()) return;
            api.updateGridOptions(this.density_options(density));
            api.resetRowHeights();
        },

        // Click selects a row (ctrl/shift for more); no checkbox column. On a phone (#511) a tap
        // opens the row sheet instead.
        row_selection() {
            return {
                mode: 'multiRow',
                enableClickSelection: !this.is_phone,
                enableSelectionWithoutKeys: false,
                checkboxes: false,
                headerCheckbox: false
            };
        },

        /*** Start: Phone (#511) ***/
        // The window crossed the phone width (a phone turned sideways, a window resized)
        phone_changed(e) {
            this.is_phone = e.matches;
            if (!this.is_phone && this.search_text) {
                this.search_text = '';
                this.search_refresh.cancel();
                if (this.grid_api) this.refresh_clicked();
            }
            if (this.grid_api && !this.grid_api.isDestroyed()) {
                this.grid_api.setGridOption(
                    'rowSelection',
                    this.row_selection()
                );
                this.set_column_defs(this.col_defs());
            }
        },

        search_changed() {
            this.search_refresh();
        },

        search_cleared() {
            this.search_text = '';
            this.search_refresh.cancel();
            this.refresh_clicked(false);
        },

        // A row's title in the sheet: its first text column's value, else its row number
        sheet_title(fields, row) {
            if (!row) return 'New row';
            const first = fields.find(f => f.type === 'string');
            const value = first ? row[first.field] : null;
            if (value !== null && value !== undefined && value !== '') {
                return String(value);
            }
            return row.row_num ? `Row ${row.row_num}` : 'Row';
        },

        // The row sheet doesn't open while the table is busy
        sheet_blocked() {
            return this.table_lock || this.processing || this.saving_columns;
        },

        // Tapping a cell on a phone: the row in the sheet
        open_row_sheet(node) {
            if (!node || !node.data || !node.data._id) return;
            if (this.sheet_blocked()) return;
            this.grid_api.deselectAll();
            const row = { ...node.data };
            this.open_sheet_for(row, saved => {
                // A refresh can reuse the node for another row
                if (
                    saved &&
                    saved._id &&
                    node.data &&
                    node.data._id === row._id
                ) {
                    saved.row_num = node.data.row_num;
                    node.setData(saved);
                } else {
                    this.refresh_clicked();
                }
            });
        },

        // Tapping a card (#512): the row in the sheet; Save shows the new values on its card
        open_card_sheet(card_row) {
            if (!card_row || !card_row._id || this.sheet_blocked()) return;
            const row = { ...card_row };
            this.open_sheet_for(row, saved => {
                const cards = /** @type {any} */ (this.$refs.cards);
                if (
                    saved &&
                    saved._id &&
                    cards &&
                    cards.replace_row({ ...saved, row_num: row.row_num })
                ) {
                    // The grid behind the cards
                    this.grid_api.refreshInfiniteCache();
                } else {
                    this.refresh_clicked();
                }
            });
        },

        // The sheet on a row (a copy); `on_saved` gets the row as saved
        open_sheet_for(row, on_saved) {
            const fields = sheet_fields(this.col_defs());
            this.$refs.row_sheet.open({
                title: this.sheet_title(fields, row),
                file: this.file,
                fields,
                row,
                link_labels: this.link_labels,
                on_save: async (changes, labels) => {
                    this.merge_link_labels(labels);
                    // The row the sheet opened with, not the grid's node.data: a refresh can
                    // reuse the node for another row
                    const saved = await mgr.update_row(this.file_directory_id, {
                        ...row,
                        ...changes
                    });
                    on_saved(saved);
                    this.show_top_bar_success('Saved', 1000);
                },
                on_delete: async () => {
                    await mgr.remove_rows(this.file_directory_id, [row._id]);
                    this.refresh_clicked();
                    this.show_top_bar_success('Deleted', 1000);
                }
            });
        },

        // Add Row on a phone (and the cards' "+"): the sheet, empty; Save adds the row
        open_new_row_sheet() {
            if (this.sheet_blocked()) return;
            const fields = sheet_fields(this.col_defs());
            this.$refs.row_sheet.open({
                title: 'New row',
                file: this.file,
                fields,
                row: null,
                link_labels: this.link_labels,
                on_save: async (changes, labels) => {
                    this.merge_link_labels(labels);
                    await mgr.save_rows(this.file_directory_id, [
                        {
                            ...changes,
                            file_directory_id: this.file_directory_id
                        }
                    ]);
                    this.refresh_clicked();
                    this.show_top_bar_success('Saved', 1500);
                }
            });
        },

        // Labels of rows picked in the sheet's link fields, so their chips read right
        merge_link_labels(labels) {
            Object.keys(labels || {}).forEach(field => {
                this.link_labels[field] = Object.assign(
                    this.link_labels[field] || {},
                    labels[field]
                );
            });
        },

        /*** Start: Cards (#512) ***/
        // The Grid | Cards switch: shown at once, and kept for this table
        set_phone_view(view) {
            if (view !== 'grid' && view !== 'cards') return;
            if (this.phone_view === view) return;
            this.phone_view = view;
            write_phone_layout(
                window.localStorage,
                this.file_directory_id,
                view
            );
        },

        // The cards again, with the grid's sort and filters and the search. Once per tick: a
        // view sets the filters and the sort, then refreshes. `keep_place` (a refresh, a
        // change elsewhere) keeps the cards loaded and the scroll position; without it (a new
        // sort, filter or search) they start again at the top. A reset in the tick wins.
        reload_cards(keep_place = false) {
            if (!this.show_cards) return;
            if (!keep_place) this.cards_reset_queued = true;
            if (this.cards_reload_queued) return;
            this.cards_reload_queued = true;
            this.$nextTick(() => {
                const reset = this.cards_reset_queued;
                this.cards_reload_queued = false;
                this.cards_reset_queued = false;
                this.load_cards(!reset);
            });
        },

        /** @param {boolean} [keep_place] */
        load_cards(keep_place = false) {
            if (!this.show_cards || !this.grid_api) return;
            if (this.grid_api.isDestroyed()) return;
            const defs = this.col_defs();
            // No columns yet: the table is still loading, and load_table calls again
            if (defs.length === 0) return;
            this.card_defs = defs;
            this.card_sort_list = card_sort_options(defs);
            const sorted = this.grid_api.getColumnState().find(s => s.sort);
            const col = sorted ? this.grid_api.getColumn(sorted.colId) : null;
            const field = col && col.getColDef().field;
            this.card_sort = field ? `${field}:${sorted.sort}` : '';
            const cards = /** @type {any} */ (this.$refs.cards);
            if (cards) cards.reload({ keep_place });
        },

        // A page of cards, `skip` rows on, as the grid would load it
        async load_card_page(skip) {
            const sort_model = this.grid_api
                .getColumnState()
                .filter(s => s.sort)
                .map(s => ({ colId: s.colId, sort: s.sort }));
            const res = await mgr.get_rows(
                this.file_directory_id,
                {
                    startRow: skip,
                    sortModel: sort_model,
                    filterModel: this.grid_api.getFilterModel()
                },
                PAGE_SIZE,
                search_filter(this.card_defs, this.search_text)
            );
            this.add_link_labels(res);
            return res;
        },

        // A row as its card: the first column the view shows, then the next few
        card_of(row) {
            return row_card(this.card_defs, row, {
                hidden: this.hidden_fields,
                link_labels: this.link_labels
            });
        },

        // The cards' sort choice is the grid's sort (sortChanged reloads the cards)
        cards_sorted(value) {
            if (!this.grid_api) return;
            const sort = parse_card_sort(value);
            const col = sort ? this.grid_column_by_field(sort.field) : null;
            this.grid_api.applyColumnState({
                state: col ? [{ colId: col.getColId(), sort: sort.dir }] : [],
                defaultState: { sort: null }
            });
        },
        /*** End: Cards ***/
        /*** End: Phone ***/

        grid_ready(params) {
            this.grid_api = markRaw(params.api);
            this.load_url_source();
            this.load_views();
            this.load_ai_status();
            if (this.file.status === 'PENDING') {
                this.set_table_load_pending();
            } else if (this.file.status === 'ERROR') {
                this.set_table_load_error(this.file);
            } else {
                this.load_table();
            }
        },

        // ag-grid scrolls the header by setting scrollLeft on .ag-header-viewport, but
        // stylesheet.scss makes that viewport overflow: visible (so the column-type and
        // filter-type menus can hang below the header), which stops it scrolling. Move the
        // header along with the body ourselves.
        body_scrolled(e) {
            if (e.direction !== 'horizontal') return;
            const header = this.$el.querySelector(
                '.ag-header-viewport .ag-header-container'
            );
            if (header) header.style.transform = `translateX(${-e.left}px)`;
        },

        setup_websocket_handler() {
            bus.$on('websocket:message', this.websocket_message);
            bus.$on('websocket:reconnected', this.websocket_reconnected);
        },

        websocket_message(data) {
            const { event, message } = data;
            if (
                (event === ROWS_CHANGED || event === COLUMNS_CHANGED) &&
                Number(data.file_id) === Number(this.file_directory_id)
            ) {
                this.live_change(data);
                return;
            }
            if (
                message &&
                message.file &&
                message.file.id === this.file_directory_id
            ) {
                switch (event) {
                    case 'WEB_FILE_PROCESS_START':
                        // The backend sends START and COMPLETE without waiting for each
                        // other, so a START can arrive after its COMPLETE. Its file is read
                        // when it's sent: if that isn't PENDING, the job is already done.
                        if (message.file.status !== 'PENDING') break;
                        this.set_table_load_pending();
                        break;
                    case 'WEB_FILE_PROCESS_COMPLETE':
                        this.load_table();
                        this.load_url_source();
                        break;
                    case 'WEB_FILE_PROCESS_ERROR':
                        this.set_table_load_error(message.file, data.error);
                        this.load_url_source();
                        break;
                    case 'AI_COLUMN_FILLED':
                        this.ai_column_filled();
                        break;
                }
            }
        },

        /*** Start: Live changes (#458) ***/
        // Rows or columns of this table changed elsewhere (the API, an AI agent through MCP,
        // another tab). Changes are merged and shown together a moment later, so a bulk
        // write, or a burst of them, is one refresh. This tab's own changes already show.
        live_change(data) {
            if (is_own_change(data)) return;
            this.live_changes.add(data);
            this.live_refresh();
        },

        // Changes made while the websocket was down weren't heard: refresh once
        websocket_reconnected() {
            this.live_changes.many = true;
            this.live_refresh();
        },

        // The user is in the middle of something a refresh would undo: an edit in a cell,
        // new rows or column changes not saved yet, the link picker, the phone's row sheet
        live_busy() {
            const sheet = /** @type {any} */ (this.$refs.row_sheet);
            return (
                this.add_row_mode ||
                this.edit_column_mode ||
                this.saving_columns ||
                this.link_picker_open ||
                Boolean(sheet && sheet.visible) ||
                this.grid_api.getEditingCells().length > 0
            );
        },

        async apply_live_changes() {
            this.live_retry.cancel();
            if (this.live_changes.empty) return;
            if (!this.grid_api || this.grid_api.isDestroyed()) return;
            // A job is running on the table (or it failed to load): its end reloads it
            if (this.table_lock || this.processing) {
                this.live_changes.clear();
                return;
            }
            if (this.live_busy()) {
                // Kept, and tried again once the user is done
                this.live_retry();
                return;
            }
            const changes = this.live_changes;
            this.live_changes = new TableChanges();
            this.flash_rows(changes.rows);
            if (changes.columns) {
                await this.reload_columns();
            } else {
                this.refresh_clicked();
            }
        },

        // The changed rows flash as they're shown again (rowClassRules' `live-changed`)
        flash_rows(ids) {
            clearTimeout(this.live_flash_timer);
            this.live_flash = new Set(ids);
            this.live_flash_timer = setTimeout(() => {
                this.live_flash = new Set();
            }, LIVE_FLASH_MS);
        },

        // The columns again (added, renamed, retyped or deleted elsewhere), then the rows,
        // keeping the scroll position, sort and filters (load_table resets the rows)
        async reload_columns() {
            try {
                this.ai_fields = await this.load_ai_columns();
                await mgr.get_columns(
                    this.file_directory_id,
                    this.grid_api,
                    { ...ROW_INDEX_COLUMN },
                    this.render_link_cell
                );
                // A phone lays the columns out its own way (#511)
                if (this.ai_fields.size > 0 || this.is_phone) {
                    this.set_column_defs(
                        this.col_defs().map(c => this.ai_col_def(c))
                    );
                }
                this.cache_columns();
                this.grid_api.refreshHeader();
                this.restore_view_columns();
                this.refresh_clicked();
            } catch (ex) {
                // The next change, or the refresh button, tries again
            }
        },
        /*** End: Live changes ***/

        set_table_load_pending() {
            this.table_lock = true;
            this.processing = true;
            this.pending_delay = 0;
            this.schedule_pending_check();
        },

        // A START whose COMPLETE was missed (or came first) would leave the grid locked, so
        // while it's locked, check the table's status with a growing delay and reload it as
        // soon as no job is running on it.
        schedule_pending_check() {
            this.stop_pending_check();
            this.pending_delay = Math.min(
                this.pending_delay
                    ? this.pending_delay * 2
                    : PENDING_CHECK_FIRST_MS,
                PENDING_CHECK_MAX_MS
            );
            const token = this.pending_token;
            this.pending_timer = window.setTimeout(
                () => this.check_pending(token),
                this.pending_delay
            );
        },

        stop_pending_check() {
            if (this.pending_timer) window.clearTimeout(this.pending_timer);
            this.pending_timer = null;
            // A check already waiting on the server is ignored when it returns
            this.pending_token++;
        },

        async check_pending(token) {
            let file;
            try {
                file = await web_file_http.get_file(this.file_directory_id);
            } catch (ex) {
                if (token === this.pending_token) this.schedule_pending_check();
                return;
            }
            if (token !== this.pending_token) return;
            this.pending_timer = null;
            // The table is gone: the tree closes its tab
            if (!file) return;
            if (file.status === 'PENDING') {
                this.schedule_pending_check();
                return;
            }
            // The tree and tab may still show the table as processing
            bus.$emit('table:status', file);
            if (file.status === 'ERROR') {
                this.set_table_load_error(file);
            } else {
                this.load_table();
            }
        },

        set_table_load_error(file, error) {
            let err_msg = file.status_reason ? file.status_reason : null;
            if (err_msg) {
                this.stop_pending_check();
                this.toast.error(err_msg);
                this.table_lock = true;
                this.processing = false;
            } else {
                // A failed URL re-sync (#144) leaves the table as it was
                if (error) this.toast.error(`Sync failed: ${error}`);
                this.load_table();
            }
        },

        async load_url_source() {
            try {
                const res = await web_file_http.get_url_source(
                    this.file_directory_id
                );
                this.url_source = (res && res.source) || null;
            } catch (ex) {
                this.url_source = null;
            }
        },

        url_source_clicked() {
            this.$bus.$emit('url-import-dialog:open', {
                source: this.url_source,
                callback: async (form, sync_now) => {
                    try {
                        const res = await web_file_http.update_url_source(
                            this.file_directory_id,
                            {
                                url: form.url,
                                mode: form.mode,
                                key_column: form.key_column,
                                schedule: form.schedule
                            }
                        );
                        this.url_source = (res && res.source) || null;
                        if (sync_now) {
                            await web_file_http.sync_url_source(
                                this.file_directory_id
                            );
                            this.set_table_load_pending();
                        }
                        this.$bus.$emit('url-import-dialog:close');
                    } catch (ex) {
                        this.$bus.$emit(
                            'notify:error',
                            (ex && ex.message) || 'Could not save the source'
                        );
                        this.$bus.$emit('url-import-dialog:processing', false);
                    }
                }
            });
        },

        async load_table() {
            this.stop_pending_check();
            this.table_lock = false;
            this.processing = false;
            this.show_loading();

            try {
                // Get Columns
                this.link_labels = {};
                this.ai_fields = await this.load_ai_columns();
                await mgr.get_columns(
                    this.file_directory_id,
                    this.grid_api,
                    { ...ROW_INDEX_COLUMN },
                    this.render_link_cell
                );
                // A phone lays the columns out its own way (#511)
                if (this.ai_fields.size > 0 || this.is_phone) {
                    this.set_column_defs(
                        this.col_defs().map(c => this.ai_col_def(c))
                    );
                }
                this.cache_columns();

                this.edit_column_changes = {};
                this.delete_columns = [];
                this.set_column_lock(false);
                this.set_all_columns_edit_mode(false);
                this.edit_column_mode = false;
                this.edit_column_count = Object.keys(
                    this.edit_column_changes
                ).length;
                this.grid_api.refreshHeader();
                this.restore_view_columns();
                this.set_datasource(this.get_rows);
                this.table_lock = false;
                this.saving_columns = false;
                this.processing = false;
                this.pending_delay = 0;
                this.reload_cards();

                if (this.file.locked && this.file.locked_reason) {
                    this.toast.error(this.file.locked_reason, 3000, {
                        lock: true
                    });
                }
                this.hide_top_bar_msg();
                this.toast.hide();
            } catch (ex) {
                this.hide_top_bar_msg();
                this.toast.hide();
                this.table_lock = true;
                // A column save waiting on this reload mustn't keep its overlay over the grid
                this.saving_columns = false;
                if (ex && ex.status === 403) {
                    this.toast.error(ex.message);
                } else {
                    this.toast.error('Error loading table data');
                    // Refresh is disabled while locked, so try again by itself
                    this.schedule_pending_check();
                }
            }
        },

        /*** Start: Info Bar ***/
        show_top_bar_msg(msg, duration) {
            this.cancel_loading();
            const show = () => {
                this.top_bar_message = msg;
                this.top_bar_show = true;
            };

            if (duration) {
                show();
                window.setTimeout(() => this.hide_top_bar_msg(), duration);
            } else {
                show();
            }
        },

        show_top_bar_info(msg, duration) {
            this.show_top_bar_msg(
                `<i class="info-icon fa fa-info-circle"></i> ${msg}`,
                duration
            );
        },

        show_top_bar_success(msg, duration) {
            console.log(msg);
            this.show_top_bar_msg(
                `<i class="success-icon fa fa-check"></i> ${msg}`,
                duration
            );
        },

        hide_top_bar_msg() {
            this.cancel_loading();
            this.top_bar_show = false;
        },

        // "Loading..." only once a load takes long enough to notice; shown and hidden on
        // every quick fetch (a refresh, scrolling a page in), it just flashed
        show_loading() {
            this.cancel_loading();
            this.loading_timer = window.setTimeout(() => {
                this.loading_timer = null;
                this.show_top_bar_info('Loading...');
            }, LOADING_MESSAGE_DELAY_MS);
        },

        cancel_loading() {
            if (this.loading_timer) {
                window.clearTimeout(this.loading_timer);
                this.loading_timer = null;
            }
        },

        /*** End: Info Bar ***/

        /*** Start: Grid Option Configuration ***/
        get_row_class_rules() {
            return {
                'add-row-mode': () => this.add_row_mode,
                'new-row': params => params.data && !params.data._id,
                // Changed elsewhere just now (#458)
                'live-changed': params =>
                    !!params.data &&
                    !!params.data._id &&
                    this.live_flash.has(String(params.data._id))
            };
        },

        get_default_col_def() {
            return {
                editable: this.cell_editable,
                sortable: true,
                filter: true,
                floatingFilter: true,
                resizable: true,
                headerComponent: 'GridHeader',
                headerComponentParams: {
                    edit_mode: false,
                    delete_header: this.delete_header,
                    header_clicked: this.header_clicked,
                    header_value_change: this.header_value_change,
                    header_type_change: this.header_type_change,
                    header_index_change: this.header_index_change
                }
            };
        },
        /*** End: Grid Option Configuration ***/

        /*** Start: Retrieve paged rows from server ***/
        async get_rows(params) {
            this.show_loading();
            const col_defs = this.col_defs();
            let res;
            try {
                res = await mgr.get_rows(
                    this.file_directory_id,
                    params,
                    PAGE_SIZE,
                    // The phone's search field (#511)
                    this.is_phone
                        ? search_filter(col_defs, this.search_text)
                        : null
                );
            } catch (ex) {
                // Answer the page anyway (#355): unanswered, the infinite row model keeps its
                // placeholder row on screen under "Loading..."
                params.successCallback([], params.startRow);
                this.hide_top_bar_msg();
                this.toast.error(
                    (ex && ex.message) || 'Could not load the rows'
                );
                return;
            }
            this.add_link_labels(res);
            this.total_rows = res.count;
            let last_row = res.count <= params.endRow ? res.count : -1;
            params.successCallback(res.data, last_row);
            this.hide_top_bar_msg();
            this.toast.hide();
        },

        // A cell is edited only on a loaded row (#355): the infinite row model's placeholder
        // rows, shown while a page loads, have no data and are never saved
        // On a phone (#511) a row is edited in the row sheet, not in its cells; only new rows
        // waiting to be saved (rows Ask AI proposed) are edited in place
        cell_editable(params) {
            if (this.is_phone && !this.add_row_mode) return false;
            return !!(params && params.data);
        },
        /*** End: Retrieve paged rows from server ***/

        /*** Start: AgGrid - event handlers ***/
        viewport_changed(e) {
            if (e.lastRow < 0) return;
            if (this.add_row_mode) {
                this.cover_add_row_mode_header();
                this.cover_add_row_mode_rows();
            } else {
                this.clear_add_row_mode_covers();
            }
        },

        selection_changed(e) {
            this.show_delete_rows = this.grid_api.getSelectedNodes().length > 0;
        },

        // Columns stay visible, except the ones the current view hides (and a phone's Row
        // column, #511)
        column_visible(e) {
            if (
                e.column &&
                !(this.is_phone && e.column.getColDef().field === 'row_num') &&
                !this.hidden_fields.has(e.column.getColDef().field)
            ) {
                e.api.setColumnsVisible([e.column], true);
            }
        },

        async cell_value_changed(e) {
            let oldValue =
                e.oldValue === '' ||
                e.oldValue === null ||
                e.oldValue === undefined
                    ? null
                    : e.oldValue;
            let newValue =
                e.newValue === '' ||
                e.newValue === null ||
                e.newValue === undefined
                    ? null
                    : e.newValue;

            try {
                if (col_meta(e.colDef).col_type === 'number') {
                    oldValue = parseInt(oldValue, 10);
                    newValue = parseInt(newValue, 10);
                }
            } catch (ex) {}

            if (this.add_row_mode || newValue === oldValue) return;
            try {
                const row = await mgr.update_row(
                    this.file_directory_id,
                    e.data
                );
                if (row && row._id) {
                    row.row_num = e.data.row_num;
                    e.node.setData(row);
                }
                this.show_top_bar_success('Saved', 1000);
            } catch (ex) {
                if (ex && ex.status === 403) {
                    this.toast.error(ex.message, 3000);
                } else {
                    this.toast.error('Error saving rows', 2000);
                }
                const field = e.colDef.field;
                const data = Object.assign({}, e.data, {
                    [field]: oldValue
                });
                e.node.setData(data);
            }
        },

        // A click on a link cell picks its rows (#320); a click on one of its chips opens the
        // linked table instead (the chip's own handler). It opens a moment later, so that the
        // second click of a double-click doesn't land on the dialog's overlay and close it;
        // a double-click opens it at once.
        // On a phone (#511) a tap opens the row sheet instead.
        cell_clicked(e) {
            const target = e.event && e.event.target;
            if (target && target.closest && target.closest('.link-chip')) {
                return;
            }
            if (this.is_phone && !this.add_row_mode && !this.edit_column_mode) {
                this.open_row_sheet(e.node);
                return;
            }
            if (col_meta(e.colDef).col_type !== 'link') return;
            clearTimeout(this.link_click_timer);
            this.link_click_timer = setTimeout(() => {
                this.link_click_timer = null;
                this.pick_links(e);
            }, LINK_CLICK_DELAY_MS);
        },

        cell_double_clicked(e) {
            if (this.is_phone && !this.add_row_mode) return;
            if (col_meta(e.colDef).col_type !== 'link') return;
            clearTimeout(this.link_click_timer);
            this.link_click_timer = null;
            this.pick_links(e);
        },
        /*** End: AgGrid - event handlers ***/

        /*** Start: Link columns (#147) ***/
        add_link_labels(res) {
            const labels = (res && res.link_labels) || {};
            Object.keys(labels).forEach(field => {
                this.link_labels[field] = Object.assign(
                    this.link_labels[field] || {},
                    labels[field]
                );
            });
        },

        // A link cell: one chip per linked row, labelled by its display column. Clicking a
        // chip opens the linked table; clicking the rest of the cell picks its rows.
        render_link_cell(params) {
            const cell = document.createElement('span');
            cell.className = 'link-cell';
            const ids = Array.isArray(params.value) ? params.value : [];
            const field = params.colDef.field;
            const labels = this.link_labels[field] || {};
            ids.forEach(id => {
                const chip = document.createElement('span');
                chip.className = 'link-chip';
                chip.textContent = labels[id] || id;
                chip.title = 'Open the linked table';
                chip.addEventListener('click', ev => {
                    ev.stopPropagation();
                    this.open_linked_table(col_meta(params.colDef));
                });
                cell.appendChild(chip);
            });
            return cell;
        },

        open_linked_table(col_def) {
            if (col_def && col_def.link_table_id) {
                this.$bus.$emit('table:open', col_def.link_table_id);
            }
        },

        pick_links(e) {
            if (
                this.edit_column_mode ||
                this.table_lock ||
                this.saving_columns ||
                // Already open: the click before a double-click opened it
                this.link_picker_open
            ) {
                return;
            }
            const field = e.colDef.field;
            const is_new = this.add_row_mode || !e.data._id;
            if (this.add_row_mode && !is_new) return;
            const labels = this.link_labels[field] || {};
            const current = Array.isArray(e.data[field]) ? e.data[field] : [];
            const meta = col_meta(e.colDef);
            this.link_picker_open = true;
            this.$bus.$emit('container-dialog:open', {
                title: `${e.colDef.headerName}: linked rows`,
                props: {
                    mode: 'pick',
                    file: this.file,
                    field,
                    column_name: e.colDef.headerName,
                    link_table_id: meta.link_table_id,
                    link_display_field: meta.link_display_field,
                    on_cancel: () => (this.link_picker_open = false),
                    selected: current.map(id => ({
                        _id: id,
                        label: labels[id] || id
                    })),
                    on_save: async chosen => {
                        // The modal dialog closes after this (or shows an error over the grid)
                        this.link_picker_open = false;
                        const ids = chosen.map(c => c._id);
                        this.link_labels[field] = this.link_labels[field] || {};
                        chosen.forEach(
                            c => (this.link_labels[field][c._id] = c.label)
                        );
                        const value = ids.length > 0 ? ids : null;
                        if (is_new) {
                            // Saved with the other new rows
                            e.data[field] = value;
                            this.grid_api.refreshCells({
                                rowNodes: [e.node],
                                columns: [field],
                                force: true
                            });
                            return;
                        }
                        const row = await mgr.update_row(
                            this.file_directory_id,
                            {
                                ...e.data,
                                [field]: value
                            }
                        );
                        if (row && row._id) {
                            row.row_num = e.data.row_num;
                            e.node.setData(row);
                        }
                        this.show_top_bar_success('Saved', 1000);
                    }
                },
                component: LinkDialog
            });
        },

        // Which table a link column points to, and which of its columns names a row
        edit_link_settings(field, revert) {
            const col_def = this.col_defs().find(c => c.field === field) || {};
            const change = this.edit_column_changes[field] || {};
            this.$bus.$emit('container-dialog:open', {
                title: 'Link column',
                props: {
                    mode: 'settings',
                    file: this.file,
                    // Filling by matching (#321) needs the column saved as a link to the table
                    field,
                    saved_link_table_id:
                        col_def._id && col_def.col_type === 'link'
                            ? col_def.link_table_id
                            : null,
                    on_matched: () => this.refresh_clicked(),
                    link_table_id:
                        change.link_table_id || col_def.link_table_id,
                    link_display_field:
                        change.link_display_field || col_def.link_display_field,
                    on_save: settings => {
                        this.edit_column_changes[field] =
                            this.edit_column_changes[field] || {};
                        Object.assign(this.edit_column_changes[field], {
                            col_type: 'link',
                            link_table_id: settings.link_table_id,
                            link_display_field: settings.link_display_field
                        });
                        this.edit_column_count = Object.keys(
                            this.edit_column_changes
                        ).length;
                    },
                    on_cancel: () => {
                        if (revert) revert();
                    }
                },
                component: LinkDialog
            });
        },
        /*** End: Link columns ***/

        /*** Start: Header controls - event handlers ***/
        // The rows again where they are. A new search passes `keep_place` false, so the
        // cards start at the top (the grid's sort and filter events reset them too).
        refresh_clicked(keep_place = true) {
            this.grid_api.refreshInfiniteCache();
            if (this.other_view) this.view_version++;
            this.reload_cards(keep_place);
        },

        upload_clicked() {
            logger.debug('upload_clicked');
        },

        refresh_col_defs() {
            this.set_column_defs(this.col_defs());
        },

        edit_columns_clicked() {
            // Every column can be edited, the ones the view hides too
            this.hidden_fields = new Set();
            this.apply_hidden_columns();
            this.cache_columns();
            this.edit_column_mode = true;
            this.set_all_columns_edit_mode(true);
            this.set_column_lock(true);
        },

        cache_columns() {
            this.cached_col_defs = this.col_defs().map(c =>
                Object.assign({}, c)
            );
        },

        async add_column_clicked() {
            this.disable_add_column = true;
            let col_defs = this.col_defs();

            // Columns added in this edit and not saved yet, including ones deleted again in it
            // (their batch delete runs on save): the server won't hand them out again
            const saved = new Set(
                (this.cached_col_defs || []).map(c => String(c._id))
            );
            const pending = [...col_defs, ...(this.delete_columns || [])]
                .filter(c => c._id && !saved.has(String(c._id)))
                .map(c => String(c._id));
            const new_col = await mgr.get_new_column(
                this.file_directory_id,
                pending
            );
            col_defs.push(new_col);

            this.set_column_defs(col_defs);

            col_defs = this.col_defs();
            const length = col_defs.length;

            this.set_column_edit_mode(col_defs[length - 1], true);
            this.set_column_defs(col_defs);
            this.set_column_lock(true);
            this.scroll_horizontal_end();
            this.disable_add_column = false;
        },

        scroll_horizontal_end() {
            const $scoll_container = this.$el.querySelector(
                '.ag-body-horizontal-scroll-viewport'
            );
            const width = $scoll_container.scrollWidth;
            $scoll_container.scrollLeft = width;
        },

        cancel_clicked() {
            if (this.add_row_mode) {
                this.reset_rows();
                this.add_row_mode = false;
            } else if (this.edit_column_mode) {
                this.reset_columns();
            }

            this.grid_api.deselectAll();
            this.grid_api.stopEditing();
        },

        reset_columns() {
            this.set_column_defs(
                this.cached_col_defs.map(c => Object.assign({}, c))
            );
            this.cached_col_defs = [];
            this.delete_columns = [];
            this.edit_column_changes = {};
            this.edit_column_mode = false;
            this.edit_column_count = 0;
            this.restore_view_columns();
        },

        async save_clicked() {
            if (this.edit_column_mode) {
                this.saving_columns = true;
                try {
                    this.table_lock = true;
                    this.processing = true;
                    const edit_map = this.edit_column_changes;

                    await this.save_columns_from_edit_map(edit_map);
                } catch (ex) {
                    // The overlays come off first, whatever the error (#378): left on,
                    // they cover the grid and it ignores every click
                    this.saving_columns = false;
                    this.processing = false;
                    this.table_lock = false;
                    if (ex && (ex.name === 'Validation' || ex.status === 403)) {
                        this.toast.error(ex.message, 3000);
                    } else {
                        this.toast.error('Error saving columns', 2000);
                    }
                }
            } else if (this.add_row_mode) {
                this.show_top_bar_info('Saving...');
                this.grid_api.stopEditing();
                try {
                    await mgr.save_rows(this.file_directory_id, this.new_rows);
                    this.reset_rows();
                    console.log('here');
                    this.show_top_bar_success('Saved', 1500);
                } catch (ex) {
                    this.hide_top_bar_msg();
                    if (ex && ex.status === 403) {
                        this.toast.error(ex.message, 3000);
                    } else {
                        this.toast.error('Error saving rows', 2000);
                    }
                }
            }
        },

        is_header_name_valid(names, name) {
            const regex = new RegExp(/^[A-Za-z0-9-_\s\.\$!]+$/, 'g');
            if (names.includes(name)) {
                throw {
                    name: 'Validation',
                    message: `Header name already exists: ${name}`
                };
            } else if (name.trim() === '') {
                throw {
                    name: 'Validation',
                    message: 'Header name cannot be empty'
                };
            } else if (!regex.test(name)) {
                throw {
                    name: 'Validation',
                    message:
                        'Column names can only contain: A-Za-z0-9-_$!. and spaces'
                };
            } else if (name.length > 100) {
                throw {
                    name: 'Validation',
                    message:
                        'Column value cannot be greater than 100 characters'
                };
            }
        },

        async save_columns_from_edit_map(edit_map) {
            const header_names = [];

            const col_defs = this.col_defs().map(col_def => {
                const colDef = Object.assign({}, col_def);
                const { field } = colDef;

                if (edit_map[field]) {
                    if (edit_map[field].value) {
                        colDef.headerName = edit_map[field].value;
                    }
                    if (edit_map[field].col_type) {
                        colDef.col_type = edit_map[field].col_type;
                    }
                    if (edit_map[field].link_table_id) {
                        colDef.link_table_id = edit_map[field].link_table_id;
                        colDef.link_display_field =
                            edit_map[field].link_display_field;
                    }
                    if (edit_map[field].indexed === true) {
                        colDef.indexed = true;
                    } else {
                        delete colDef.indexed;
                    }
                }

                this.is_header_name_valid(header_names, colDef.headerName);

                header_names.push(colDef.headerName);

                return colDef;
            });

            const filtered = col_defs.filter(c => edit_map[c.field]);

            const res = await mgr.save_columns(
                this.file_directory_id,
                this.col_defs(),
                filtered,
                this.delete_columns
            );

            // 'queued': the change runs as a job, and the grid waits for it
            if (res === 'queued') {
                this.set_table_load_pending();
            } else {
                // 'done', or an answer it doesn't know: reload, which takes the overlays off
                this.load_table();
            }
        },

        delete_header(grid_def) {
            const col_def = from_grid(grid_def);
            const col_defs = this.col_defs().filter(
                def => def.field !== col_def.field
            );
            if (col_def._id) {
                this.delete_columns.push(col_def);
            }
            this.set_column_defs(col_defs);
        },

        header_clicked() {
            this.show_delete_rows = false;
        },

        header_value_change(data) {
            const { field, value } = data;
            this.edit_column_changes[field] =
                this.edit_column_changes[field] || {};
            this.edit_column_changes[field].value = value;
            this.edit_column_count = Object.keys(
                this.edit_column_changes
            ).length;
        },

        header_type_change(data) {
            const { field, col_type } = data;
            // A link column needs its table first; the change counts once that's saved
            if (col_type === 'link') {
                this.edit_link_settings(field, data.revert);
                return;
            }
            this.edit_column_changes[field] =
                this.edit_column_changes[field] || {};
            this.edit_column_changes[field].col_type = col_type;
            this.edit_column_count = Object.keys(
                this.edit_column_changes
            ).length;
        },

        header_index_change(data) {
            const { field, indexed } = data;
            this.edit_column_changes[field] =
                this.edit_column_changes[field] || {};
            this.edit_column_changes[field].indexed = indexed;
            this.edit_column_count = Object.keys(
                this.edit_column_changes
            ).length;
        },

        set_all_columns_edit_mode(mode) {
            const col_defs = this.col_defs().map(c =>
                this.set_column_edit_mode(c, mode)
            );
            this.set_column_defs(col_defs);
        },

        set_column_edit_mode(col_def, mode) {
            if (col_def.field !== 'row_num') {
                const p = Object.assign({}, col_def.headerComponentParams);
                p.edit_mode = mode;
                col_def.headerComponentParams = p;
            }
            return col_def;
        },

        set_column_lock(lock) {
            const col_defs = this.col_defs().map(def => {
                let col_def = Object.assign({}, def);
                if (col_def.field === 'row_num') {
                    col_def.sortable = !lock;
                    col_def.filter = !lock;
                } else if (col_def.col_type === 'link') {
                    // Picked in a dialog (double-click), not typed, sorted or filtered
                    col_def.lockPosition = lock;
                    col_def.sortable = false;
                    col_def.filter = false;
                    col_def.editable = false;
                } else {
                    col_def.lockPosition = lock;
                    col_def.sortable = !lock;
                    col_def.filter = !lock;
                    // col_def.resizable = !lock;
                    col_def.editable = lock ? false : this.cell_editable;
                }

                return col_def;
            });

            this.set_column_defs(col_defs);
        },

        async add_row_clicked() {
            // A phone adds a row in the row sheet (#511)
            if (this.is_phone) {
                this.open_new_row_sheet();
                return;
            }
            await this.set_add_row_mode();
        },

        async delete_rows_clicked() {
            let selected = this.grid_api.getSelectedNodes();
            if (this.add_row_mode) {
                let selected_indexes = selected.map(s => s.data.new_row_index);
                this.new_rows = this.new_rows.filter(
                    r => selected_indexes.indexOf(r.new_row_index) === -1
                );
                // Paged, as there can be many new rows once rows are generated (#148)
                this.set_datasource(this.generated_rows_get_rows);
            } else {
                this.show_top_bar_info('Saving...', 1500);
                let ids = selected.map(s => s.data._id);
                await mgr.remove_rows(this.file_directory_id, ids);
                this.grid_api.refreshInfiniteCache();
                this.show_top_bar_success('Saved', 1000);
            }
            this.grid_api.deselectAll();
        },

        api_btn_clicked() {
            this.$bus.$emit('container-dialog:open', {
                title: table_display_name(this.file.name),
                props: {
                    file: this.file
                },
                component: ApiDialog
            });
        },

        webhooks_btn_clicked() {
            this.$bus.$emit('container-dialog:open', {
                title: `${table_display_name(this.file.name)}: webhooks`,
                props: {
                    file: this.file
                },
                component: WebhooksDialog
            });
        },

        // The top bar's More menu: room for table tools without widening the bar
        more_command(command) {
            if (command === 'api') this.api_btn_clicked();
            if (command === 'webhooks') this.webhooks_btn_clicked();
            if (command === 'ask') this.ask_btn_clicked();
            if (command === 'history') this.history_btn_clicked();
            if (command === 'ai_columns') this.ai_columns_btn_clicked();
            // A phone's top bar has only the search and this menu (#511)
            if (command === 'add_row') this.add_row_clicked();
            if (command === 'refresh') this.refresh_clicked();
            if (command === 'sync') this.url_source_clicked();
            if (command === 'edit_columns') this.edit_columns_clicked();
        },

        /*** Start: Top bar fit (#297) ***/
        // Is this top-bar button folded into the More menu?
        // On a phone (#511) they all are.
        tucked(name) {
            if (this.is_phone) return this.toolbar_order.includes(name);
            const i = this.toolbar_order.indexOf(name);
            return i !== -1 && i < this.toolbar_tucked;
        },

        // Refit whenever the bar or what's on it changes size: the pane is resized, or a
        // button, the view's name or a message comes and goes
        watch_toolbar() {
            if (typeof ResizeObserver === 'undefined') return;
            this.toolbar_observer = new ResizeObserver(() => {
                if (this.toolbar_frame) return;
                this.toolbar_frame = requestAnimationFrame(() => {
                    this.toolbar_frame = null;
                    this.fit_toolbar();
                });
            });
            [this.$refs.top, this.$refs.top_left, this.$refs.top_info]
                .filter(Boolean)
                .forEach(el => this.toolbar_observer.observe(el));
        },

        // Shows every button, then folds them one at a time until the bar fits. It all
        // happens before the browser paints, so nothing flickers; if even the folded bar is
        // too wide, it still scrolls sideways (#226)
        async fit_toolbar() {
            const top = this.$refs.top;
            if (!top || this.fitting_toolbar) return;
            this.fitting_toolbar = true;
            try {
                this.toolbar_tucked = 0;
                await this.$nextTick();
                while (
                    top.scrollWidth > top.clientWidth &&
                    this.toolbar_tucked < this.toolbar_order.length
                ) {
                    this.toolbar_tucked++;
                    await this.$nextTick();
                }
            } finally {
                this.fitting_toolbar = false;
            }
        },
        /*** End: Top bar fit ***/

        /*** Start: AI columns (#205) ***/
        ai_columns_btn_clicked() {
            this.$bus.$emit('container-dialog:open', {
                title: `${table_display_name(this.file.name)}: AI columns`,
                props: {
                    file: this.file,
                    on_change: columns => this.ai_columns_changed(columns)
                },
                component: AiColumnDialog
            });
        },

        // Which columns are AI columns: their empty cells show why they weren't filled
        async load_ai_columns() {
            try {
                const res = await ai_column_http.list(this.file_directory_id);
                return new Set(((res && res.columns) || []).map(c => c.field));
            } catch (ex) {
                return new Set();
            }
        },

        ai_columns_changed(columns) {
            const fields = new Set(columns.map(c => c.field));
            const same =
                fields.size === this.ai_fields.size &&
                [...fields].every(f => this.ai_fields.has(f));
            this.ai_fields = fields;
            if (!same && this.grid_api && !this.edit_column_mode) {
                this.set_column_defs(
                    this.col_defs().map(c => this.ai_col_def(c))
                );
            }
        },

        // An AI column's cells use render_ai_cell; others go back to the default
        ai_col_def(col_def) {
            if (col_def.col_type === 'link' || col_def.field === 'row_num') {
                return col_def;
            }
            const def = { ...col_def };
            if (this.ai_fields.has(def.field)) {
                def.cellRenderer = this.render_ai_cell;
                def.cellClass = 'ai-cell';
            } else if (def.cellRenderer === this.render_ai_cell) {
                delete def.cellRenderer;
                delete def.cellClass;
            }
            return def;
        },

        // An AI cell: its value, or a note when the AI stopped before filling it
        render_ai_cell(params) {
            const cell = document.createElement('span');
            const value = params.value;
            const field = params.colDef.field;
            const state =
                params.data && params.data._ai && params.data._ai[field];
            const empty = value === null || value === undefined || value === '';
            if (empty && state && state.s) {
                cell.className = 'ai-cell-note';
                cell.textContent =
                    AI_CELL_NOTES[state.s] || 'Not filled by the AI';
                cell.title = 'Fill the column again from More → AI columns';
            } else {
                // As formatted (a date column's dates readably, #356)
                const text = params.valueFormatted ?? value;
                cell.textContent = empty ? '' : String(text);
            }
            return cell;
        },

        // The AI filled some cells: show them, unless the user is in the middle of something
        ai_column_filled() {
            if (!this.grid_api || this.table_lock) return;
            if (this.add_row_mode || this.edit_column_mode) return;
            if (this.grid_api.getEditingCells().length > 0) return;
            this.refresh_clicked();
        },
        /*** End: AI columns ***/

        // Who changed what in this table (#217)
        history_btn_clicked() {
            this.$bus.$emit('container-dialog:open', {
                title: `${table_display_name(this.file.name)}: history`,
                props: {
                    file: this.file
                },
                component: AuditLog
            });
        },

        // AI on and the email verified: shows "Ask" and "Generate rows"
        async load_ai_status() {
            this.ai_available = await ai_http.enabled();
        },

        ask_btn_clicked() {
            this.$bus.$emit('container-dialog:open', {
                title: `${table_display_name(this.file.name)}: ask AI`,
                props: {
                    file: this.file,
                    // Rows the AI proposed (#234) become new rows to review, then Save
                    on_generated: rows => this.add_proposed_rows(rows),
                    // An AI edit (#204) was applied or undone: show the new values
                    on_edited: () => this.grid_api && this.refresh_clicked()
                },
                component: AskDialog
            });
        },
        /*** End: Header controls event handlers ***/

        /*** Start: Saved views (#146) ***/
        async load_views() {
            try {
                const res = await view_http.list(this.file_directory_id);
                this.views = (res && res.views) || [];
            } catch (ex) {
                this.views = [];
            }
        },

        view_command(command) {
            if (command === 'manage') {
                this.views_btn_clicked();
            } else if (command === 'grid') {
                this.select_view(null);
            } else {
                const view = this.views.find(v => v.id === command);
                if (view) this.select_view(view);
            }
        },

        views_btn_clicked() {
            this.$bus.$emit('container-dialog:open', {
                title: `${table_display_name(this.file.name)}: views`,
                props: {
                    file: this.file,
                    state: () => this.grid_state(),
                    current_id: this.current_view ? this.current_view.id : null,
                    on_select: view => this.select_view(view),
                    on_change: views => this.views_changed(views)
                },
                component: ViewsDialog
            });
        },

        views_changed(views) {
            this.views = views.slice();
            if (this.current_view) {
                const current = this.views.find(
                    v => v.id === this.current_view.id
                );
                if (!current) this.select_view(null);
                else this.current_view = current;
            }
        },

        // Shows a view (null: the plain grid). The grid takes the view's filters, sort and
        // hidden columns, whatever its type, so switching back to the grid keeps them.
        select_view(view) {
            if (this.add_row_mode || this.edit_column_mode) return;
            this.current_view = view;
            this.view_version++;
            this.apply_view_to_grid(view);
        },

        grid_column_by_field(field) {
            return this.grid_api
                .getAllGridColumns()
                .find(c => c.getColDef().field === field);
        },

        apply_view_to_grid(view) {
            if (!this.grid_api) return;
            this.hidden_fields = new Set((view && view.hidden_fields) || []);
            this.apply_hidden_columns();

            // The same model the filter row (grid-filter.js) makes
            const model = {};
            ((view && view.filters) || []).forEach(f => {
                const col = this.grid_column_by_field(f.field);
                if (!col) return;
                model[col.getColId()] = {
                    filterType: 'text',
                    type: 'contains',
                    filter: JSON.stringify({
                        col_type: col_meta(col.getColDef()).col_type,
                        filter_type: f.type,
                        filter_value: f.value
                    })
                };
            });
            this.grid_api.setFilterModel(model);

            const sort = view && view.sort;
            const col = sort ? this.grid_column_by_field(sort.field) : null;
            this.grid_api.applyColumnState({
                state: col ? [{ colId: col.getColId(), sort: sort.dir }] : [],
                defaultState: { sort: null }
            });
        },

        apply_hidden_columns() {
            if (!this.grid_api) return;
            // A phone pins the first column the view shows (#511)
            if (this.is_phone) this.set_column_defs(this.col_defs());
            const cols = this.grid_api
                .getAllGridColumns()
                .filter(c => c.getColDef().field !== 'row_num');
            const hidden = c => this.hidden_fields.has(c.getColDef().field);
            const show = cols.filter(c => !hidden(c));
            const hide = cols.filter(hidden);
            if (show.length > 0) this.grid_api.setColumnsVisible(show, true);
            if (hide.length > 0) this.grid_api.setColumnsVisible(hide, false);
        },

        // After the columns were edited or reloaded: hide the view's hidden columns again
        restore_view_columns() {
            this.hidden_fields = new Set(
                (this.current_view && this.current_view.hidden_fields) || []
            );
            this.apply_hidden_columns();
        },

        // The grid's filters, sort and hidden columns, as a view stores them
        grid_state() {
            const filters = [];
            const model = this.grid_api.getFilterModel() || {};
            Object.keys(model).forEach(col_id => {
                const col = this.grid_api.getColumn(col_id);
                const field = col && col.getColDef().field;
                if (!field || field === 'row_num') return;
                let f;
                try {
                    f = JSON.parse(model[col_id].filter);
                } catch (ex) {
                    return;
                }
                if (
                    !f ||
                    f.filter_value === null ||
                    f.filter_value === undefined
                )
                    return;
                if (String(f.filter_value).trim() === '') return;
                filters.push({
                    field,
                    type: f.filter_type,
                    value: String(f.filter_value)
                });
            });

            let sort = null;
            const sorted = this.grid_api.getColumnState().find(s => s.sort);
            if (sorted) {
                const col = this.grid_api.getColumn(sorted.colId);
                const field = col && col.getColDef().field;
                if (field) sort = { field, dir: sorted.sort };
            }

            const hidden_fields = this.grid_api
                .getAllGridColumns()
                .filter(c => !c.isVisible())
                .map(c => c.getColDef().field)
                .filter(f => f && f !== 'row_num');
            return { filters, sort, hidden_fields };
        },

        // A card moved on the board: the grid's rows are stale
        view_row_saved() {
            this.grid_api.refreshInfiniteCache();
            this.show_top_bar_success('Saved', 1000);
        },
        /*** End: Saved views ***/

        /*** Start: Add Mode ***/
        async set_add_row_mode() {
            this.set_column_defs(
                this.col_defs().map(c => Object.assign({}, c))
            );
            this.show_delete_rows = false;
            this.set_datasource(this.add_row_mode_get_rows);
        },

        // Add-row mode shows the table's last few rows (covered) above the new ones
        async load_add_row_mode_data() {
            this.show_loading();
            this.add_row_mode = true;

            const { count } = await mgr.get_rows(
                this.file_directory_id,
                { startRow: 0 },
                1
            );

            let params = mgr.get_add_row_mode_params(
                count,
                ADD_ROW_MODE_ROW_COUNT
            );
            let res = await mgr.get_rows(
                this.file_directory_id,
                params,
                PAGE_SIZE
            );
            this.add_link_labels(res);
            this.add_data = res.data;
        },

        async add_row_mode_get_rows(params) {
            if (!this.add_row_mode) {
                await this.load_add_row_mode_data();
            }
            // One blank row per click, not per block of rows the grid asks for: with generated
            // rows (#148) there can be more new rows than one block
            if (params.startRow > 0)
                return this.generated_rows_get_rows(params);
            let data = mgr.add_new_row(
                this.add_data,
                this.new_rows,
                this.total_rows,
                this.file_directory_id
            );
            params.successCallback(
                data.slice(params.startRow, params.endRow),
                data.length
            );
            this.hide_top_bar_msg();
        },

        /*** Start: Generated rows (#148, asked for in Ask AI, #234) ***/
        /**
         * Rows proposed in Ask AI, shown as new rows to review. Answers null when they're shown,
         * or why they can't be yet, so the dialog stays open with its rows (already paid for).
         * A kanban or chart view is left for the plain grid, where the rows show.
         * @param {any[]} rows
         * @returns {string | null}
         */
        add_proposed_rows(rows) {
            if (!this.grid_api)
                return 'The table is still loading. Try again in a moment.';
            if (this.table_lock || this.processing) {
                return 'The table is updating. Try again in a moment.';
            }
            if (this.edit_column_mode) {
                return 'Save or cancel your column changes first, then add the rows.';
            }
            if (this.other_view) this.select_view(null);
            this.preview_generated_rows(rows);
            return null;
        },

        // The generated rows become new rows of add-row mode: the user can edit or delete
        // them, then Save inserts them (row limit, locks, webhooks) or Cancel drops them.
        async preview_generated_rows(rows) {
            if (!this.grid_api || this.edit_column_mode) return;
            const last = this.new_rows[this.new_rows.length - 1];
            let index = last ? last.new_row_index + 1 : 0;
            // An untouched blank row of add-row mode isn't kept
            this.new_rows = this.new_rows.filter(r =>
                Object.keys(r).some(
                    k =>
                        k !== 'new_row_index' &&
                        k !== 'file_directory_id' &&
                        k !== 'row_num'
                )
            );
            rows.forEach(r =>
                this.new_rows.push({
                    ...r,
                    new_row_index: index++,
                    file_directory_id: this.file_directory_id
                })
            );
            if (!this.add_row_mode) {
                this.set_column_defs(
                    this.col_defs().map(c => Object.assign({}, c))
                );
                this.show_delete_rows = false;
            }
            this.set_datasource(this.generated_rows_get_rows);
            this.toast.info(
                `${rows.length} generated rows. Edit or delete any, then Save to add them.`,
                5000
            );
        },

        // Like add_row_mode_get_rows, without a blank row, a block at a time
        async generated_rows_get_rows(params) {
            if (!this.add_row_mode) {
                await this.load_add_row_mode_data();
            }
            const data = mgr.number_new_rows(
                this.add_data.concat(this.new_rows),
                this.total_rows
            );
            params.successCallback(
                data.slice(params.startRow, params.endRow),
                data.length
            );
            this.hide_top_bar_msg();
        },
        /*** End: Generated rows ***/

        cover_add_row_mode_header() {
            this.$el
                .querySelectorAll('.ag-header-container .ag-header-row')
                .forEach(row => {
                    const cover = document.createElement('div');
                    cover.className = 'header-cover';
                    row.prepend(cover);
                });
        },

        cover_add_row_mode_rows() {
            const container = this.$el.querySelector(
                '.ag-center-cols-container'
            );
            if (!container) return;
            const rows_to_cover =
                ADD_ROW_MODE_ROW_COUNT > this.total_rows
                    ? this.total_rows
                    : ADD_ROW_MODE_ROW_COUNT;
            const first_row = container.querySelector('.ag-row[row-id="0"]');
            const height = first_row ? first_row.offsetHeight : 0;
            for (let i = 0; i < rows_to_cover; i++) {
                const cover = document.createElement('div');
                cover.className = 'row-cover';
                cover.style.height = height + 'px';
                cover.style.top = height * i + 'px';
                container.prepend(cover);
            }
        },

        clear_add_row_mode_covers() {
            this.$el
                .querySelectorAll('.header-cover, .row-cover')
                .forEach(el => el.remove());
        },

        /*** End: Add Mode ***/

        /*** Start: Grid Helpers ***/
        reset_rows() {
            this.new_rows = [];
            this.add_data = [];
            this.add_row_mode = false;
            this.set_datasource(this.get_rows);
            this.grid_api.deselectAll();
        },

        // Copies, so changing one and passing it back counts as a change to the grid
        col_defs() {
            return this.grid_api
                .getAllGridColumns()
                .map(c => from_grid(c.getColDef()));
        },

        set_column_defs(col_defs) {
            // On a phone (#511) the Row column is hidden and the first column pinned; once
            // laid out for one, the desktop layout undoes it
            let defs = col_defs;
            if (this.is_phone || this.phone_layout) {
                defs = phone_col_defs(col_defs, {
                    phone: this.is_phone,
                    hidden: this.hidden_fields
                });
                this.phone_layout = this.is_phone;
            }
            this.grid_api.setGridOption('columnDefs', defs.map(to_grid));
        },

        set_datasource(get_rows) {
            this.grid_api.setGridOption('datasource', { getRows: get_rows });
        }
        /*** End: Grid Helpers ***/
    }
};
