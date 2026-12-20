import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Api } from '../core/api';
import { errorMessage } from '../core/auth';
import { ClusterApi } from '../core/cluster-api';
import { HistoryRange, UsageFigures, UsageHistory, WorkloadKind } from '../core/models';
import { formatBytes, formatCpu } from './format';
import { UsageChart } from './usage-chart';

/** CPU and memory history of an app or a pod, with 1h / 6h / 24h chips. */
@Component({
  selector: 'app-usage-history',
  imports: [UsageChart],
  template: `
    <section class="card">
      <div class="row">
        <h2 class="grow">History</h2>
        @if (enabled()) {
          <button class="icon" (click)="load()" [disabled]="loading()" aria-label="Reload history">↻</button>
        }
      </div>
      @if (!enabled()) {
        <p class="muted">History is off. Set <code>KUBOPS_PROMETHEUS_URL</code> to read it from Prometheus.</p>
      } @else {
        <div class="chips" role="group" aria-label="Period">
          @for (r of ranges; track r) {
            <button [class.on]="range() === r" [attr.aria-pressed]="range() === r" (click)="range.set(r)">{{ r }}</button>
          }
        </div>
        @if (error()) {
          <p class="banner bad">{{ error() }}</p>
        } @else if (data(); as d) {
          <h3 class="chart-title">CPU</h3>
          <app-usage-chart label="CPU" [points]="d.cpu" [format]="cpu" [reference]="cpuRef()" />
          <h3 class="chart-title">Memory</h3>
          <app-usage-chart label="Memory" [points]="d.memory" [format]="bytes" [reference]="memoryRef()" [binary]="true" />
        } @else {
          <p class="muted">Loading…</p>
        }
      }
    </section>
  `,
})
export class UsageHistoryCard {
  readonly target = input.required<{ kind: WorkloadKind; name: string } | { pod: string }>();
  /** Requests and limits, drawn as the reference line. */
  readonly figures = input<UsageFigures | undefined>();

  private readonly api = inject(ClusterApi);
  private readonly session = inject(Api).session;
  protected readonly ranges: HistoryRange[] = ['1h', '6h', '24h'];
  protected readonly range = signal<HistoryRange>('1h');
  protected readonly data = signal<UsageHistory | null>(null);
  protected readonly error = signal('');
  protected readonly loading = signal(false);
  protected readonly enabled = computed(() => this.session.value()?.history === true);
  protected readonly cpu = (v: number) => formatCpu(v);
  protected readonly bytes = (v: number) => formatBytes(v);

  protected readonly cpuRef = computed(() => ref(this.figures()?.cpuLimit, this.figures()?.cpuRequest));
  protected readonly memoryRef = computed(() => ref(this.figures()?.memoryLimit, this.figures()?.memoryRequest));

  constructor() {
    effect(() => {
      this.target();
      this.range();
      this.api.ns();
      if (this.enabled()) untracked(() => this.load());
    });
  }

  protected async load() {
    this.loading.set(true);
    this.error.set('');
    this.data.set(null);
    try {
      this.data.set(await this.api.history(this.target(), this.range()));
    } catch (e) {
      this.error.set(errorMessage(e));
    } finally {
      this.loading.set(false);
    }
  }
}

function ref(limit: number | null | undefined, request: number | null | undefined) {
  if (limit != null) return { name: 'limit', value: limit };
  if (request != null) return { name: 'request', value: request };
  return null;
}
