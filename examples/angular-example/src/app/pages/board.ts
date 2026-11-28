// A kanban of tickets by status. Dragging a card to another column is one row update
// (PUT /api/v1/update with the new status); the card moves at once and goes back if the
// update is refused. Changes made elsewhere arrive through the live feed.
import { Component, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  boardTickets,
  errorMessage,
  STATUSES,
  STATUS_LABELS,
  ticketCustomer,
  updateTicket,
  type Status,
  type Ticket,
} from '../api';
import { LiveFeed } from '../live';
import { ErrorNote, PriorityBadge } from '../ui';

type Columns = Record<Status, Ticket[]>;

@Component({
  selector: 'app-board',
  imports: [RouterLink, ErrorNote, PriorityBadge],
  templateUrl: './board.html',
})
export class Board {
  protected readonly statuses = STATUSES;
  protected readonly statusLabels = STATUS_LABELS;
  protected readonly ticketCustomer = ticketCustomer;

  protected readonly columns = signal<Columns | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly over = signal<Status | null>(null);
  // Bumped to read the board again (a change in the live feed)
  private readonly version = signal(0);
  private request = 0;

  constructor() {
    effect(() => {
      this.version();
      untracked(() => this.read());
    });
    inject(LiveFeed).onChanges(['Tickets', 'Customers'], () => this.version.update((v) => v + 1));
  }

  private async read() {
    const request = ++this.request;
    try {
      const columns = await boardTickets();
      if (request !== this.request) return;
      this.columns.set(columns);
      this.error.set(null);
    } catch (e) {
      if (request === this.request) this.error.set(errorMessage(e));
    }
  }

  protected onDragStart(e: DragEvent, ticket: Ticket) {
    e.dataTransfer?.setData('text/plain', ticket._id);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
  }

  protected onDragOver(e: DragEvent, status: Status) {
    e.preventDefault();
    this.over.set(status);
  }

  protected onDragLeave(status: Status) {
    this.over.update((o) => (o === status ? null : o));
  }

  protected async onDrop(e: DragEvent, status: Status) {
    e.preventDefault();
    this.over.set(null);
    const id = e.dataTransfer?.getData('text/plain');
    const columns = this.columns();
    if (!columns || !id) return;
    const from = STATUSES.find((s) => columns[s].some((t) => t._id === id));
    if (!from || from === status) return;
    const ticket = columns[from].find((t) => t._id === id)!;
    this.columns.set({
      ...columns,
      [from]: columns[from].filter((t) => t._id !== id),
      [status]: [{ ...ticket, status }, ...columns[status]],
    });
    try {
      await updateTicket(id, { status });
    } catch (err) {
      this.columns.set(columns);
      this.error.set(errorMessage(err));
    }
  }
}
