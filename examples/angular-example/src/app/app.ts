import { Component } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { ActivityFeed } from './components/activity-feed';
import { HowItWorks } from './components/how-it-works';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, ActivityFeed, HowItWorks],
  template: `
    <div class="app">
      <header class="top">
        <a routerLink="/" class="brand">Support desk</a>
        <span class="muted small">an InvokeDB example, in Angular</span>
        <nav>
          <a
            routerLink="/"
            class="tab"
            routerLinkActive="active"
            [routerLinkActiveOptions]="{ exact: true }"
            >Tickets</a
          >
          <a routerLink="/board" class="tab" routerLinkActive="active">Board</a>
          <a routerLink="/new" class="tab" routerLinkActive="active">New ticket</a>
        </nav>
      </header>
      <div class="layout">
        <main>
          <router-outlet />
        </main>
        <aside class="side">
          <app-activity-feed />
          <app-how-it-works />
        </aside>
      </div>
    </div>
  `,
})
export class App {}
