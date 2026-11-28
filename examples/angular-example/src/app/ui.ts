// Small shared pieces: badges, dates, the error note, the customer list.
import { Component, Injectable, input, signal } from '@angular/core';
import { listCustomers, STATUS_LABELS, type Customer, type Priority, type Status } from './api';

@Component({
  selector: 'app-status-badge',
  template: `<span class="badge status-{{ status() }}">{{ label() }}</span>`,
})
export class StatusBadge {
  readonly status = input.required<Status>();
  protected label() {
    return STATUS_LABELS[this.status()] || this.status();
  }
}

@Component({
  selector: 'app-priority-badge',
  template: `<span class="badge priority-{{ priority() }}">{{ priority() }}</span>`,
})
export class PriorityBadge {
  readonly priority = input.required<Priority>();
}

@Component({
  selector: 'app-error-note',
  template: `
    @if (error()) {
      <p class="error" role="alert">{{ error() }}</p>
    }
  `,
})
export class ErrorNote {
  readonly error = input<string | null>(null);
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function formatDate(iso: string | null | undefined) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : dateFormat.format(d);
}

export function timeAgo(iso: string | number, now = Date.now()) {
  const t = typeof iso === 'number' ? iso : Date.parse(iso);
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

/** The customers, read once per page load (the app never changes them). */
@Injectable({ providedIn: 'root' })
export class Customers {
  readonly list = signal<Customer[]>([]);
  private loading: Promise<void> | null = null;

  load() {
    this.loading ||= listCustomers().then(
      (c) => this.list.set(c),
      () => {
        this.loading = null; // try again on the next page that needs them
      },
    );
    return this.list;
  }
}
