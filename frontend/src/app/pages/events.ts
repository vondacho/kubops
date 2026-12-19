import { Component, computed, inject, signal } from '@angular/core';
import { ClusterApi } from '../core/cluster-api';
import { errorMessage } from '../core/auth';
import { StatusPill } from '../shared/status';
import { TimeAgoPipe } from '../shared/time-ago';

@Component({
  selector: 'app-events',
  imports: [StatusPill, TimeAgoPipe],
  template: `
    <header class="page-head">
      <h1>Events</h1>
      <button class="icon" (click)="list.reload()" [disabled]="list.isLoading()" aria-label="Refresh">↻</button>
    </header>
    <div class="chips">
      <button [class.on]="!warningsOnly()" (click)="warningsOnly.set(false)">All</button>
      <button [class.on]="warningsOnly()" (click)="warningsOnly.set(true)">Warnings</button>
    </div>
    @if (list.error(); as err) {
      <p class="banner bad">{{ message(err) }}</p>
    }
    <ul class="list">
      @for (e of shown(); track $index) {
        <li class="static">
          <div class="grow">
            <div class="row"><strong class="grow ellipsis">{{ e.reason }}</strong><small class="muted">{{ e.lastSeen | timeAgo }}@if (e.count > 1) { · ×{{ e.count }} }</small></div>
            <small class="muted ellipsis">{{ e.object }}</small>
            <p class="msg">{{ e.message }}</p>
          </div>
          <app-status [value]="e.type" />
        </li>
      } @empty {
        @if (!list.isLoading()) { <li class="empty">No events.</li> }
      }
    </ul>
  `,
})
export class EventsPage {
  private readonly api = inject(ClusterApi);
  protected readonly list = this.api.events();
  protected readonly warningsOnly = signal(false);
  protected readonly message = errorMessage;
  protected readonly shown = computed(() => this.list.value().filter((e) => !this.warningsOnly() || e.type !== 'Normal'));
}
