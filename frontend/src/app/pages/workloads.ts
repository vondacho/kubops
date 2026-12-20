import { Component, effect, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ClusterApi } from '../core/cluster-api';
import { errorMessage } from '../core/auth';
import { Workload, WorkloadUsage } from '../core/models';
import { Ui } from '../core/ui';
import { TimeAgoPipe } from '../shared/time-ago';
import { UsageBars } from '../shared/usage-bars';

@Component({
  selector: 'app-workloads',
  imports: [RouterLink, TimeAgoPipe, UsageBars],
  template: `
    <header class="page-head">
      <h1>Apps</h1>
      <button class="icon" (click)="refresh()" [disabled]="list.isLoading()" aria-label="Refresh">↻</button>
    </header>

    @if (list.error(); as err) {
      <p class="banner bad">{{ message(err) }}</p>
    }
    @if (usage.value(); as u) {
      @if (!u.metrics) {
        <p class="banner muted-banner">Live usage unavailable: {{ u.reason }}. Requests and limits are shown.</p>
      }
    }

    @for (w of list.value(); track w.kind + w.name) {
      <article class="card">
        <div class="row">
          <div class="grow">
            <h2><a class="plain" [routerLink]="['/apps', w.kind, w.name]">{{ w.name }}</a></h2>
            <small class="muted">{{ w.kind }}@if (w.createdAt) { · {{ w.createdAt | timeAgo }} }</small>
          </div>
          <span class="pill" [class.good]="w.ready === w.replicas && w.replicas > 0" [class.warn]="w.ready !== w.replicas">
            {{ w.ready }}/{{ w.replicas }} ready
          </span>
        </div>
        <div class="meter"><span [style.width.%]="w.replicas ? (100 * w.ready) / w.replicas : 0"></span></div>
        @for (img of w.images; track $index) {
          <code class="image">{{ img }}</code>
        }
        @if (usageOf(w); as u) {
          <app-usage-bars [figures]="u" />
        }

        <div class="row actions">
          <div class="stepper" role="group" [attr.aria-label]="'Replicas of ' + w.name">
            <button (click)="step(w, -1)" [disabled]="target(w) <= 0 || busy() === w.name" aria-label="Fewer replicas">−</button>
            <output>{{ target(w) }}</output>
            <button (click)="step(w, 1)" [disabled]="target(w) >= 100 || busy() === w.name" aria-label="More replicas">+</button>
          </div>
          @if (target(w) !== w.replicas) {
            <button class="primary" (click)="applyScale(w)" [disabled]="busy() === w.name">Scale</button>
          } @else {
            <button (click)="restart(w)" [disabled]="busy() === w.name">Restart</button>
          }
          <a class="button ghost" routerLink="/pods" [queryParams]="{ q: w.name }">Pods</a>
        </div>
      </article>
    } @empty {
      @if (!list.isLoading()) {
        <p class="empty">No deployments or statefulsets in this namespace.</p>
      }
    }
  `,
})
export class WorkloadsPage {
  private readonly api = inject(ClusterApi);
  private readonly ui = inject(Ui);
  protected readonly list = this.api.workloads();
  protected readonly usage = this.api.usage();
  protected readonly busy = signal<string | null>(null);
  private readonly pending = signal<Record<string, number>>({});
  protected readonly message = errorMessage;

  constructor() {
    // stepper values belong to the namespace they were set in
    effect(() => {
      this.api.ns();
      this.pending.set({});
    });
  }

  protected refresh() {
    this.list.reload();
    this.usage.reload();
  }

  protected usageOf(w: Workload): WorkloadUsage | undefined {
    return this.usage.value()?.workloads.find((u) => u.kind === w.kind && u.name === w.name);
  }

  protected target(w: Workload) {
    return this.pending()[w.name] ?? w.replicas;
  }

  protected step(w: Workload, delta: number) {
    this.pending.update((p) => ({ ...p, [w.name]: Math.min(100, Math.max(0, this.target(w) + delta)) }));
  }

  protected async applyScale(w: Workload) {
    const n = this.target(w);
    const ok = await this.ui.confirm({
      title: `Scale ${w.name}?`,
      message: `${w.kind} ${w.name} in ${this.api.ns()}: ${w.replicas} → ${n} replicas.`,
      confirmLabel: 'Scale',
      danger: n === 0,
    });
    if (!ok) return;
    await this.run(w, () => this.api.scale(w.kind, w.name, n), `${w.name} scaled to ${n}`);
    this.pending.update(({ [w.name]: _, ...rest }) => rest);
  }

  protected async restart(w: Workload) {
    const ok = await this.ui.confirm({
      title: `Restart ${w.name}?`,
      message: `Performs a rolling restart of all pods of ${w.kind} ${w.name} in ${this.api.ns()}.`,
      confirmLabel: 'Restart',
    });
    if (ok) await this.run(w, () => this.api.restart(w.kind, w.name), `${w.name} restarting`);
  }

  private async run(w: Workload, fn: () => Promise<unknown>, done: string) {
    this.busy.set(w.name);
    try {
      await fn();
      this.ui.toast(done);
      this.refresh();
    } catch (e) {
      this.ui.toast(errorMessage(e), 'error');
    } finally {
      this.busy.set(null);
    }
  }
}
