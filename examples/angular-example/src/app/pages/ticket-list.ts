// Tickets with filters and search: POST /api/v1/query with filters, a sort and cursor paging,
// and expand=customer for the linked customer's name.
import { Component, DestroyRef, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  countTickets,
  errorMessage,
  listTickets,
  PRIORITIES,
  STATUSES,
  STATUS_LABELS,
  ticketCustomer,
  type Priority,
  type Status,
  type Ticket,
  type TicketFilters,
} from '../api';
import { LiveFeed } from '../live';
import { Customers, ErrorNote, formatDate, PriorityBadge, StatusBadge } from '../ui';

@Component({
  selector: 'app-ticket-list',
  imports: [RouterLink, ErrorNote, PriorityBadge, StatusBadge],
  templateUrl: './ticket-list.html',
})
export class TicketList {
  protected readonly customers = inject(Customers).load();
  protected readonly statuses = STATUSES;
  protected readonly priorities = PRIORITIES;
  protected readonly statusLabels = STATUS_LABELS;
  protected readonly ticketCustomer = ticketCustomer;
  protected readonly formatDate = formatDate;

  protected readonly filters = signal<TicketFilters>({});
  protected readonly search = signal('');
  protected readonly rows = signal<Ticket[]>([]);
  protected readonly cursor = signal<string | null>(null);
  protected readonly count = signal<number | null>(null);
  protected readonly loaded = signal(false);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  // Bumped to read the first page again (a change in the live feed)
  private readonly version = signal(0);
  // Only the latest read may set the rows
  private request = 0;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    effect(() => {
      const filters = this.filters();
      this.version();
      untracked(() => this.readFirstPage(filters));
    });
    inject(LiveFeed).onChanges(['Tickets', 'Customers'], () => this.version.update((v) => v + 1));
    inject(DestroyRef).onDestroy(() => {
      if (this.searchTimer) clearTimeout(this.searchTimer);
    });
  }

  private async readFirstPage(filters: TicketFilters) {
    const request = ++this.request;
    try {
      const [page, total] = await Promise.all([listTickets(filters), countTickets(filters)]);
      if (request !== this.request) return;
      this.rows.set(page.data);
      this.cursor.set(page.next_cursor);
      this.count.set(total);
      this.error.set(null);
      this.loaded.set(true);
    } catch (e) {
      if (request === this.request) this.error.set(errorMessage(e));
    }
  }

  protected async loadMore() {
    const cursor = this.cursor();
    if (!cursor) return;
    const request = this.request;
    this.loading.set(true);
    try {
      const page = await listTickets(this.filters(), cursor);
      // The first page was read again meanwhile: this page belongs to the old list
      if (request !== this.request) return;
      this.rows.update((r) => [...r, ...page.data]);
      this.cursor.set(page.next_cursor);
    } catch (e) {
      this.error.set(errorMessage(e));
    } finally {
      this.loading.set(false);
    }
  }

  /** The search box waits for a pause in typing. */
  protected onSearch(value: string) {
    this.search.set(value);
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => this.set({ search: value }), 300);
  }

  protected setStatus(value: string) {
    this.set({ status: value as Status | '' });
  }

  protected setPriority(value: string) {
    this.set({ priority: value as Priority | '' });
  }

  protected setCustomer(value: string) {
    this.set({ customer: value });
  }

  private set(patch: Partial<TicketFilters>) {
    this.filters.update((f) => ({ ...f, ...patch }));
  }
}
