// The live activity feed. InvokeDB sends a webhook to the support desk's server on every row
// change (from this app, from the React version, from someone editing the tables in InvokeDB, or
// from the API); the server checks its signature and passes it on to every browser over
// server-sent events (GET <base>/events). One EventSource for the whole page, opened on first use.
import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { BASE } from './api';

export type FeedTable = 'Customers' | 'Tickets' | 'Comments';
export type FeedEvent = 'row.created' | 'row.updated' | 'row.deleted';

export interface FeedItem {
  id: string;
  at: string;
  event: FeedEvent;
  table: FeedTable;
  rowId: string;
  label: string;
  detail: string;
  // When this browser received it
  receivedAt: number;
}

// null: everything changed (the data was reset)
type ChangeListener = (item: FeedItem | null) => void;

const MAX_ITEMS = 50;

@Injectable({ providedIn: 'root' })
export class LiveFeed {
  /** The feed's items, newest first. */
  readonly items = signal<FeedItem[]>([]);
  /** Whether the stream is open. */
  readonly connected = signal(false);

  private source: EventSource | null = null;
  private readonly changeListeners = new Set<ChangeListener>();

  connect() {
    if (this.source) return;
    const source = new EventSource(`${BASE}events`);
    this.source = source;
    source.onopen = () => this.connected.set(true);
    source.onerror = () => {
      // EventSource reconnects by itself (the server asks for 3 s), except after a refusal
      // (429 too many feeds from this address, 503 full): then it's closed for good, so try
      // again later
      this.connected.set(false);
      if (source.readyState === EventSource.CLOSED) {
        this.source = null;
        setTimeout(() => this.connect(), 30_000);
      }
    };
    source.addEventListener('change', (e) => {
      const item = { ...JSON.parse((e as MessageEvent).data), receivedAt: Date.now() } as FeedItem;
      if (this.items().some((i) => i.id === item.id)) return; // sent again after a reconnect
      this.items.update((items) => [item, ...items].slice(0, MAX_ITEMS));
      this.changeListeners.forEach((l) => l(item));
    });
    source.addEventListener('reset', (e) => {
      const data = JSON.parse((e as MessageEvent).data);
      if (data.state === 'done') {
        this.items.set([]);
        this.changeListeners.forEach((l) => l(null));
      }
    });
  }

  /**
   * Calls `onChange` (at most every 400 ms) when a row of one of `tables` changes, so a page can
   * read its data again: the board moves a card someone dragged in another browser, the ticket
   * page shows a comment added through the API. Stops when the calling component is destroyed.
   */
  onChanges(tables: FeedTable[], onChange: () => void, destroyRef = inject(DestroyRef)) {
    this.connect();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const listener: ChangeListener = (item) => {
      if (item && !tables.includes(item.table)) return;
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        onChange();
      }, 400);
    };
    this.changeListeners.add(listener);
    destroyRef.onDestroy(() => {
      this.changeListeners.delete(listener);
      if (timer) clearTimeout(timer);
    });
  }
}
