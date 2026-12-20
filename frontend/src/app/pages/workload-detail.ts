import { Component, computed, effect, inject, input } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ClusterApi } from '../core/cluster-api';
import { errorMessage } from '../core/auth';
import { WorkloadKind } from '../core/models';
import { formatBytes, formatCpu } from '../shared/format';
import { StatusPill } from '../shared/status';
import { UsageBars } from '../shared/usage-bars';
import { UsageHistoryCard } from '../shared/usage-history';

/** One app: what it uses now, over time, and per pod. */
@Component({
  selector: 'app-workload-detail',
  imports: [RouterLink, StatusPill, UsageBars, UsageHistoryCard],
  template: `
    <header class="page-head">
      <a routerLink="/apps" class="icon" aria-label="Back">‹</a>
      <h1 class="ellipsis grow">{{ name() }}</h1>
      <button class="icon" (click)="refresh()" [disabled]="usage.isLoading()" aria-label="Refresh">↻</button>
    </header>

    @if (usage.error(); as err) {
      <p class="banner bad">{{ message(err) }}</p>
    }

    @if (workload(); as w) {
      <article class="card">
        <div class="row">
          <small class="muted grow">{{ w.kind }} · {{ w.pods }} {{ w.pods === 1 ? 'pod' : 'pods' }}</small>
          @if (!usage.value()?.metrics) {
            <small class="muted">live usage unavailable</small>
          }
        </div>
        <app-usage-bars [figures]="w" />
        <dl class="facts small">
          <dt>Requests</dt><dd>{{ cpu(w.cpuRequest) }} CPU · {{ bytes(w.memoryRequest) }}</dd>
          <dt>Limits</dt><dd>{{ w.cpuLimit === null ? 'no CPU limit' : cpu(w.cpuLimit) + ' CPU' }} · {{ w.memoryLimit === null ? 'no memory limit' : bytes(w.memoryLimit) }}</dd>
        </dl>
      </article>

      <app-usage-history [target]="target()" [figures]="w" />

      <h2 class="section-title">Pods</h2>
      <ul class="list">
        @for (p of pods(); track p.name) {
          <li>
            <a [routerLink]="['/pods', p.name]">
              <div class="grow">
                <strong class="ellipsis">{{ p.name }}</strong>
                <small class="muted">CPU {{ cpu(p.cpu) }} · Memory {{ bytes(p.memory) }}</small>
              </div>
              @if (statusOf(p.name); as s) { <app-status [value]="s" /> }
            </a>
          </li>
        } @empty {
          <li class="empty">No pods.</li>
        }
      </ul>
    } @else if (usage.isLoading() || !usage.value()) {
      <p class="empty">Loading…</p>
    } @else {
      <p class="banner bad">{{ kind() }} {{ name() }} not found in this namespace.</p>
    }
  `,
})
export class WorkloadDetailPage {
  private readonly api = inject(ClusterApi);
  private readonly router = inject(Router);
  readonly kind = input.required<WorkloadKind>();
  readonly name = input.required<string>();

  protected readonly usage = this.api.usage();
  private readonly podList = this.api.pods();
  protected readonly message = errorMessage;
  protected readonly cpu = formatCpu;
  protected readonly bytes = formatBytes;

  protected readonly workload = computed(() => this.usage.value()?.workloads.find((w) => w.kind === this.kind() && w.name === this.name()));
  protected readonly pods = computed(() => this.usage.value()?.pods.filter((p) => p.workload === `${this.kind()}/${this.name()}`) ?? []);
  protected readonly target = computed(() => ({ kind: this.kind(), name: this.name() }));

  constructor() {
    // an app belongs to the namespace it was opened in
    const startNs = this.api.ns();
    effect(() => {
      const ns = this.api.ns();
      if (startNs && ns && ns !== startNs) this.router.navigate(['/apps']);
    });
  }

  protected statusOf(pod: string) {
    return this.podList.value().find((p) => p.name === pod)?.status;
  }

  protected refresh() {
    this.usage.reload();
    this.podList.reload();
  }
}
