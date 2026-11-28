// The live activity feed: every row change, from this app, the React version, the InvokeDB grid
// or the API, as it arrives from the server's event stream.
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LiveFeed, type FeedEvent, type FeedTable } from '../live';
import { timeAgo } from '../ui';

const VERB: Record<FeedEvent, string> = {
  'row.created': 'added',
  'row.updated': 'changed',
  'row.deleted': 'deleted',
};

const NOUN: Record<FeedTable, string> = {
  Customers: 'customer',
  Tickets: 'ticket',
  Comments: 'comment',
};

@Component({
  selector: 'app-activity-feed',
  imports: [RouterLink],
  template: `
    <section class="panel feed" aria-live="polite">
      <h2>
        Live activity
        <span
          class="dot"
          [class.on]="feed.connected()"
          [class.off]="!feed.connected()"
          [title]="feed.connected() ? 'Live' : 'Reconnecting'"
        ></span>
      </h2>
      <p class="muted small">
        Every row change, from this app, the InvokeDB grid or the API, arrives here by webhook.
      </p>
      @if (feed.items().length === 0) {
        <p class="muted">Nothing yet. Change a ticket to see it.</p>
      }
      <ul>
        @for (item of feed.items(); track item.id) {
          <li [class]="'feed-' + item.event.replace('row.', '')">
            <div>
              <strong>{{ noun[item.table] }} {{ verb[item.event] }}</strong>
              {{ ' ' }}<span class="muted small">{{ timeAgo(item.receivedAt, now()) }}</span>
            </div>
            @if (item.label) {
              @if (item.table === 'Tickets' && item.event !== 'row.deleted') {
                <a [routerLink]="['/tickets', item.rowId]">{{ item.label }}</a>
              } @else {
                <span>{{ item.label }}</span>
              }
            }
            @if (item.detail) {
              <div class="muted small">{{ item.detail }}</div>
            }
          </li>
        }
      </ul>
    </section>
  `,
})
export class ActivityFeed {
  protected readonly feed = inject(LiveFeed);
  protected readonly verb = VERB;
  protected readonly noun = NOUN;
  protected readonly timeAgo = timeAgo;
  // Ticks every 5 s for the "5s ago" labels
  protected readonly now = signal(Date.now());

  constructor() {
    this.feed.connect();
    const timer = setInterval(() => this.now.set(Date.now()), 5000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }
}
