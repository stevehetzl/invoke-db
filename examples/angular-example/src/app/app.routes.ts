import { Component } from '@angular/core';
import { RouterLink, Routes } from '@angular/router';
import { Board } from './pages/board';
import { NewTicket } from './pages/new-ticket';
import { TicketList } from './pages/ticket-list';
import { TicketPage } from './pages/ticket-page';

@Component({
  selector: 'app-not-found',
  imports: [RouterLink],
  template: `
    <section>
      <h1>Not found</h1>
      <a routerLink="/">Back to tickets</a>
    </section>
  `,
})
export class NotFound {}

// The same paths as the React version, under /angular-example/
export const routes: Routes = [
  { path: '', component: TicketList, title: 'Tickets · Support desk (Angular)' },
  { path: 'board', component: Board, title: 'Board · Support desk (Angular)' },
  { path: 'new', component: NewTicket, title: 'New ticket · Support desk (Angular)' },
  { path: 'tickets/:id', component: TicketPage, title: 'Ticket · Support desk (Angular)' },
  { path: '**', component: NotFound, title: 'Not found · Support desk (Angular)' },
];
