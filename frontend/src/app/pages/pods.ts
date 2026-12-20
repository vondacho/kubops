import { Component, computed, inject, input, linkedSignal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ClusterApi } from '../core/cluster-api';
import { errorMessage } from '../core/auth';
import { StatusPill } from '../shared/status';
import { TimeAgoPipe } from '../shared/time-ago';
import { formatBytes, formatCpu } from '../shared/format';

@Component({
  selector: 'app-pods',
  imports: [RouterLink, StatusPill, TimeAgoPipe],
  template: `
    <header class="page-head">
      <h1>Pods</h1>
      <button class="icon" (click)="list.reload(); usage.reload()" [disabled]="list.isLoading()" aria-label="Refresh">↻</button>
    </header>
    <input type="search" class="search" placeholder="Filter pods…" [value]="filter()" (input)="setFilter($any($event.target).value)" />

    @if (list.error(); as err) {
      <p class="banner bad">{{ message(err) }}</p>
    }
    <ul class="list">
      @for (p of filtered(); track p.name) {
        <li>
          <a [routerLink]="['/pods', p.name]">
            <div class="grow">
              <strong class="ellipsis">{{ p.name }}</strong>
              <small class="muted">{{ p.ready }} ready · {{ p.restarts }} restarts · {{ p.createdAt | timeAgo }}</small>
              @if (usageOf(p.name); as u) {
                <small class="muted">CPU {{ cpu(u.cpu) }} · Memory {{ bytes(u.memory) }}</small>
              }
            </div>
            <app-status [value]="p.status" />
          </a>
        </li>
      } @empty {
        @if (!list.isLoading()) {
          <li class="empty">No pods.</li>
        }
      }
    </ul>
  `,
})
export class PodsPage {
  private readonly api = inject(ClusterApi);
  private readonly router = inject(Router);
  /** Bound from the `q` query parameter. */
  readonly q = input<string>();
  protected readonly filter = linkedSignal(() => this.q() ?? '');
  protected readonly list = this.api.pods();
  protected readonly message = errorMessage;
  protected readonly usage = this.api.usage();
  protected readonly cpu = formatCpu;
  protected readonly bytes = formatBytes;

  protected usageOf(pod: string) {
    const u = this.usage.value()?.pods.find((p) => p.name === pod);
    return u && u.cpu !== null ? u : undefined;
  }
  protected readonly filtered = computed(() => {
    const f = this.filter().toLowerCase();
    return this.list.value().filter((p) => !f || p.name.toLowerCase().includes(f) || p.status.toLowerCase().includes(f));
  });

  protected setFilter(v: string) {
    this.filter.set(v);
    this.router.navigate([], { queryParams: { q: v || null }, replaceUrl: true });
  }
}
