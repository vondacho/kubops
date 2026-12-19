import { DatePipe, JsonPipe } from '@angular/common';
import { Component, effect, inject, signal, untracked } from '@angular/core';
import { Api } from '../core/api';
import { errorMessage } from '../core/auth';
import { JournalEntry } from '../core/models';
import { NamespaceStore } from '../core/namespace';
import { StatusPill } from '../shared/status';

const FILTERS = [
  { label: 'All', kind: '' },
  { label: 'Changes', kind: 'write' },
  { label: 'Shell', kind: 'shell' },
  { label: 'Reads', kind: 'read' },
  { label: 'Auth', kind: 'auth' },
];

@Component({
  selector: 'app-journal',
  imports: [DatePipe, JsonPipe, StatusPill],
  template: `
    <header class="page-head">
      <h1>Journal</h1>
      @if (integrity(); as i) {
        <span class="pill" [class.good]="i.ok" [class.bad]="!i.ok" [title]="i.ok ? 'Hash chain verified' : 'Hash chain broken at #' + i.brokenAt">
          {{ i.ok ? '✓ ' + i.count + ' intact' : '✗ tampered #' + i.brokenAt }}
        </span>
      }
      <button class="icon" (click)="reload()" [disabled]="loading()" aria-label="Refresh">↻</button>
    </header>

    <div class="chips">
      @for (f of filters; track f.kind) {
        <button [class.on]="kind() === f.kind" (click)="kind.set(f.kind); reload()">{{ f.label }}</button>
      }
    </div>
    <div class="chips">
      <button [class.on]="!allNs()" (click)="allNs.set(false); reload()">{{ ns.current() ?? '…' }}</button>
      <button [class.on]="allNs()" (click)="allNs.set(true); reload()">All namespaces</button>
    </div>
    <input type="search" class="search" placeholder="Search action, target, user…" [value]="q()" (change)="q.set($any($event.target).value); reload()" />

    @if (error()) { <p class="banner bad">{{ error() }}</p> }

    <ul class="list">
      @for (e of entries(); track e.id) {
        <li class="static entry" [class.open]="open() === e.id">
          <button class="entry-head" (click)="open.set(open() === e.id ? null : e.id)" [attr.aria-expanded]="open() === e.id">
            <div class="grow">
              <div class="row">
                <strong class="grow ellipsis">{{ e.action }}</strong>
                <small class="muted">{{ e.ts | date: 'MMM d, HH:mm:ss' }}</small>
              </div>
              <small class="muted ellipsis">
                @if (allNs() && e.namespace) { <b>{{ e.namespace }}</b> · }{{ e.user }}@if (e.target) { → {{ e.target }} }@if (e.kind === 'shell' && e.params?.['command']) { · {{ e.params?.['command'] }} }
              </small>
            </div>
            <app-status [value]="e.outcome" />
          </button>
          @if (open() === e.id) {
            <dl class="facts">
              <dt>#</dt><dd>{{ e.seq }}</dd>
              <dt>Kind</dt><dd>{{ e.kind }}</dd>
              @if (e.namespace) { <dt>Namespace</dt><dd>{{ e.namespace }}</dd> }
              @if (e.api) { <dt>API</dt><dd class="ellipsis">{{ e.api }}</dd> }
              <dt>Status</dt><dd>{{ e.status }} · {{ e.durationMs }} ms</dd>
              @if (e.clientIp) { <dt>Client</dt><dd>{{ e.clientIp }}</dd> }
              @if (e.requestId) { <dt>Request</dt><dd class="ellipsis">{{ e.requestId }}</dd> }
              @if (e.exitCode !== undefined) { <dt>Exit</dt><dd>{{ e.exitCode ?? '–' }}</dd> }
              <dt>Hash</dt><dd class="ellipsis">{{ e.hash }}</dd>
            </dl>
            @if (e.error) { <p class="banner bad">{{ e.error }}</p> }
            @if (e.params) { <pre class="terminal">{{ e.params | json }}</pre> }
            @if (e.stdout) { <pre class="terminal">{{ e.stdout }}</pre> }
            @if (e.stderr) { <pre class="terminal err">{{ e.stderr }}</pre> }
          }
        </li>
      } @empty {
        @if (!loading()) { <li class="empty">Nothing recorded yet.</li> }
      }
    </ul>
    @if (more()) {
      <button class="block" (click)="loadMore()" [disabled]="loading()">Load older entries</button>
    }
  `,
})
export class JournalPage {
  private readonly api = inject(Api);
  protected readonly ns = inject(NamespaceStore);
  protected readonly allNs = signal(false);
  protected readonly filters = FILTERS;
  protected readonly kind = signal('write');
  protected readonly q = signal('');
  protected readonly entries = signal<JournalEntry[]>([]);
  protected readonly loading = signal(false);
  protected readonly more = signal(false);
  protected readonly error = signal('');
  protected readonly open = signal<string | null>(null);
  protected readonly integrity = signal<{ ok: boolean; count: number; brokenAt?: number } | null>(null);
  private readonly pageSize = 50;

  constructor() {
    // (re)load when the namespace is known or changes
    effect(() => {
      this.ns.current();
      untracked(() => this.reload());
    });
  }

  protected reload() {
    this.entries.set([]);
    this.fetch();
    this.api.verifyJournal().then((v) => this.integrity.set(v), () => this.integrity.set(null));
  }

  protected loadMore() {
    this.fetch(this.entries().at(-1)?.seq);
  }

  private async fetch(before?: number) {
    this.loading.set(true);
    this.error.set('');
    try {
      const namespace = this.allNs() ? undefined : (this.ns.current() ?? undefined);
      const page = await this.api.journal({ kind: this.kind(), namespace, q: this.q(), before, limit: this.pageSize });
      this.entries.update((e) => [...e, ...page]);
      this.more.set(page.length === this.pageSize);
    } catch (e) {
      this.error.set(errorMessage(e));
    } finally {
      this.loading.set(false);
    }
  }
}
