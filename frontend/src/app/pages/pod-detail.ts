import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ClusterApi } from '../core/cluster-api';
import { errorMessage } from '../core/auth';
import { Ui } from '../core/ui';
import { StatusPill } from '../shared/status';
import { TimeAgoPipe } from '../shared/time-ago';
import { UsageBars } from '../shared/usage-bars';
import { UsageHistoryCard } from '../shared/usage-history';

@Component({
  selector: 'app-pod-detail',
  imports: [RouterLink, StatusPill, TimeAgoPipe, UsageBars, UsageHistoryCard],
  template: `
    <header class="page-head">
      <a routerLink="/pods" class="icon" aria-label="Back">‹</a>
      <h1 class="ellipsis">{{ name() }}</h1>
    </header>

    @if (pod(); as p) {
      <article class="card">
        <dl class="facts">
          <dt>Status</dt><dd><app-status [value]="p.status" /></dd>
          <dt>Ready</dt><dd>{{ p.ready }}</dd>
          <dt>Restarts</dt><dd>{{ p.restarts }}</dd>
          <dt>Age</dt><dd>{{ p.createdAt | timeAgo }}</dd>
          @if (p.owner) { <dt>Owner</dt><dd class="ellipsis">{{ p.owner }}</dd> }
          @if (p.node) { <dt>Node</dt><dd class="ellipsis">{{ p.node }}</dd> }
          @if (p.ip) { <dt>IP</dt><dd>{{ p.ip }}</dd> }
        </dl>
        @if (podUsage(); as u) {
          <app-usage-bars [figures]="u" />
        }
        <div class="row actions">
          <a class="button" routerLink="/shell" [queryParams]="{ pod: p.name, container: container() }">Run command</a>
          <button class="danger" (click)="remove()" [disabled]="busy()">Delete pod</button>
        </div>
      </article>
    } @else if (pods.isLoading()) {
      <p class="empty">Loading…</p>
    } @else {
      <p class="banner bad">Pod not found (it may have been replaced).</p>
    }

    @if (pod()) {
      <app-usage-history [target]="historyTarget()" [figures]="podUsage()" />
    }

    <section class="card">
      <div class="row">
        <h2 class="grow">Logs</h2>
        <button class="icon" (click)="loadLogs()" [disabled]="loading()" aria-label="Reload logs">↻</button>
      </div>
      <div class="row wrap">
        @if (containers().length > 1) {
          <select [value]="container()" (change)="container.set($any($event.target).value)" aria-label="Container">
            @for (c of containers(); track c) {
              <option [value]="c" [selected]="c === container()">{{ c }}</option>
            }
          </select>
        }
        <label class="toggle"><input type="checkbox" [checked]="previous()" (change)="previous.set($any($event.target).checked)" /> Previous</label>
        <select [value]="tail()" (change)="tail.set(+$any($event.target).value)" aria-label="Lines">
          <option value="100" [selected]="tail() === 100">100 lines</option>
          <option value="300" [selected]="tail() === 300">300 lines</option>
          <option value="1000" [selected]="tail() === 1000">1000 lines</option>
        </select>
      </div>
      @if (logError()) {
        <p class="banner bad">{{ logError() }}</p>
      }
      <pre class="terminal">{{ logs() || (loading() ? 'Loading…' : '(no output)') }}</pre>
    </section>
  `,
})
export class PodDetailPage {
  private readonly api = inject(ClusterApi);
  private readonly ui = inject(Ui);
  private readonly router = inject(Router);
  readonly name = input.required<string>();

  protected readonly pods = this.api.pods();
  protected readonly pod = computed(() => this.pods.value().find((p) => p.name === this.name()));
  private readonly usage = this.api.usage();
  protected readonly podUsage = computed(() => this.usage.value()?.pods.find((p) => p.name === this.name()));
  protected readonly historyTarget = computed(() => ({ pod: this.name() }));
  protected readonly containers = computed(() => this.pod()?.containers ?? []);
  protected readonly container = signal<string | undefined>(undefined);
  protected readonly previous = signal(false);
  protected readonly tail = signal(300);
  protected readonly logs = signal('');
  protected readonly logError = signal('');
  protected readonly loading = signal(false);
  protected readonly busy = signal(false);

  constructor() {
    const startNs = this.api.ns();
    effect(() => {
      const ns = this.api.ns();
      if (startNs && ns && ns !== startNs) this.router.navigate(['/pods']);
    });
    effect(() => {
      const cs = this.containers();
      if (cs.length && !cs.includes(this.container() ?? '')) this.container.set(cs[0]);
    });
    effect(() => {
      // reload when the selection changes
      this.container();
      this.previous();
      this.tail();
      if (this.pod()) this.loadLogs();
    });
  }

  protected async loadLogs() {
    this.loading.set(true);
    this.logError.set('');
    try {
      const r = await this.api.logs(this.name(), this.container(), this.previous(), this.tail());
      this.logs.set(r.text);
    } catch (e) {
      this.logs.set('');
      this.logError.set(errorMessage(e));
    } finally {
      this.loading.set(false);
    }
  }

  protected async remove() {
    const ok = await this.ui.confirm({
      title: 'Delete pod?',
      message: `${this.name()} in ${this.api.ns()} will be terminated. If it is managed by a controller, a replacement will be created.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    this.busy.set(true);
    try {
      await this.api.deletePod(this.name());
      this.ui.toast(`${this.name()} deleted`);
      this.router.navigate(['/pods']);
    } catch (e) {
      this.ui.toast(errorMessage(e), 'error');
    } finally {
      this.busy.set(false);
    }
  }
}
