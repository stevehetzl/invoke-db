// One ticket: its details, the linked customer (expand=customer), its comments (a query on the
// Comments table's link column), a form to add one, and status/priority changes.
import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  addComment,
  errorMessage,
  getTicket,
  listComments,
  PRIORITIES,
  STATUSES,
  STATUS_LABELS,
  ticketCustomer,
  updateTicket,
  type Comment,
  type Priority,
  type Status,
  type Ticket,
} from '../api';
import { LiveFeed } from '../live';
import { ErrorNote, formatDate, PriorityBadge, StatusBadge } from '../ui';

const AUTHOR_KEY = 'angular-example:author';
const ROW_ID = /^[0-9a-f]{24}$/i;

@Component({
  selector: 'app-ticket-page',
  imports: [RouterLink, ErrorNote, PriorityBadge, StatusBadge],
  templateUrl: './ticket-page.html',
})
export class TicketPage {
  /** The route's :id (withComponentInputBinding). */
  readonly id = input.required<string>();

  protected readonly statuses = STATUSES;
  protected readonly priorities = PRIORITIES;
  protected readonly statusLabels = STATUS_LABELS;
  protected readonly formatDate = formatDate;

  protected readonly validId = computed(() => ROW_ID.test(this.id()));
  // undefined while loading, null when there's no such ticket
  protected readonly ticket = signal<Ticket | null | undefined>(undefined);
  protected readonly comments = signal<Comment[]>([]);
  protected readonly error = signal<string | null>(null);
  protected readonly author = signal(localStorage.getItem(AUTHOR_KEY) || '');
  protected readonly body = signal('');
  protected readonly saving = signal(false);
  protected readonly customer = computed(() => {
    const t = this.ticket();
    return t ? ticketCustomer(t) : null;
  });
  protected readonly location = computed(() => {
    const c = this.customer();
    return c ? [c.city, c.state].filter(Boolean).join(', ') : '';
  });

  // Bumped to read the ticket again (a change in the live feed)
  private readonly version = signal(0);
  private request = 0;
  private shownId = '';

  constructor() {
    effect(() => {
      const id = this.id();
      this.version();
      untracked(() => this.read(id));
    });
    inject(LiveFeed).onChanges(['Tickets', 'Comments', 'Customers'], () => this.reload());
  }

  private reload() {
    this.version.update((v) => v + 1);
  }

  private async read(id: string) {
    const request = ++this.request;
    if (id !== this.shownId) {
      // Another ticket (a link in the feed): start from "Loading…", not the last one's details
      this.shownId = id;
      this.ticket.set(undefined);
      this.comments.set([]);
      this.error.set(null);
    }
    if (!ROW_ID.test(id)) return;
    try {
      const [t, c] = await Promise.all([getTicket(id), listComments(id)]);
      if (request !== this.request) return;
      this.ticket.set(t);
      this.comments.set(c);
      this.error.set(null);
    } catch (e) {
      if (request === this.request) this.error.set(errorMessage(e));
    }
  }

  protected setStatus(value: string) {
    this.change({ status: value as Status });
  }

  protected setPriority(value: string) {
    this.change({ priority: value as Priority });
  }

  private async change(changes: { status?: Status; priority?: Priority }) {
    const before = this.ticket();
    if (!before) return;
    this.ticket.set({ ...before, ...changes });
    try {
      await updateTicket(before._id, changes);
    } catch (e) {
      this.ticket.set(before);
      this.error.set(errorMessage(e));
    }
  }

  protected async submit(e: Event) {
    e.preventDefault();
    const author = this.author().trim();
    const body = this.body().trim();
    if (!body || !author) return;
    this.saving.set(true);
    try {
      localStorage.setItem(AUTHOR_KEY, author);
      await addComment(this.id(), author, body);
      this.body.set('');
      this.error.set(null);
      this.reload();
    } catch (err) {
      this.error.set(errorMessage(err));
    } finally {
      this.saving.set(false);
    }
  }
}
