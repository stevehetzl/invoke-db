// A new ticket: POST /api/v1/create with the customer as a link cell (an array of row ids).
import { Component, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { createTicket, errorMessage, PRIORITIES, type Priority } from '../api';
import { Customers, ErrorNote } from '../ui';

@Component({
  selector: 'app-new-ticket',
  imports: [ErrorNote],
  templateUrl: './new-ticket.html',
})
export class NewTicket {
  private readonly router = inject(Router);
  protected readonly customers = inject(Customers).load();
  protected readonly priorities = PRIORITIES;

  protected readonly title = signal('');
  protected readonly description = signal('');
  protected readonly priority = signal<Priority>('normal');
  protected readonly customer = signal('');
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);

  protected setPriority(value: string) {
    this.priority.set(value as Priority);
  }

  protected async submit(e: Event) {
    e.preventDefault();
    if (!this.title().trim() || !this.customer()) return;
    this.saving.set(true);
    try {
      const id = await createTicket({
        title: this.title().trim(),
        description: this.description().trim(),
        priority: this.priority(),
        customer: this.customer(),
      });
      await this.router.navigate(id ? ['/tickets', id] : ['/']);
    } catch (err) {
      this.error.set(errorMessage(err));
      this.saving.set(false);
    }
  }
}
