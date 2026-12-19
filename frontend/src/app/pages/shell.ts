import { Component, computed, effect, inject, input, linkedSignal, signal } from '@angular/core';
import { Api } from '../core/api';
import { ClusterApi } from '../core/cluster-api';
import { errorMessage } from '../core/auth';
import { ExecResult, QuickCommand } from '../core/models';
import { Ui } from '../core/ui';

interface Run {
  ns: string;
  pod: string;
  container?: string;
  command: string;
  at: Date;
  result?: ExecResult;
  error?: string;
}

const HISTORY_KEY = 'kubops.history';

@Component({
  selector: 'app-shell',
  template: `
    <header class="page-head"><h1>Shell</h1></header>

    <section class="card">
      <label class="field">
        <span>Pod</span>
        <select [value]="pod()" (change)="pod.set($any($event.target).value)">
          <option value="" disabled [selected]="!pod()">Select a pod…</option>
          @for (p of pods.value(); track p.name) {
            <option [value]="p.name" [selected]="p.name === pod()">{{ p.name }} ({{ p.status }})</option>
          }
        </select>
      </label>
      @if (containers().length > 1) {
        <label class="field">
          <span>Container</span>
          <select [value]="container()" (change)="container.set($any($event.target).value)">
            @for (c of containers(); track c) {
              <option [value]="c" [selected]="c === container()">{{ c }}</option>
            }
          </select>
        </label>
      }

      @if (quick().length) {
        <div class="chips scroll">
          @for (q of quick(); track q.label) {
            <button (click)="useQuick(q)" [title]="q.command">{{ q.label }}</button>
          }
        </div>
      }

      <form class="command" (submit)="$event.preventDefault(); run()">
        <span class="prompt">$</span>
        <input
          [value]="command()"
          (input)="command.set($any($event.target).value)"
          placeholder="command, run with sh -c"
          autocapitalize="off"
          autocomplete="off"
          autocorrect="off"
          spellcheck="false"
          enterkeyhint="send"
          aria-label="Command"
        />
        <button class="primary" type="submit" [disabled]="!canRun()">{{ running() ? '…' : 'Run' }}</button>
      </form>
      <small class="muted">
        Every command and its output are recorded in the journal.
        @if (session.value()?.execRestricted) { Only allow-listed commands are accepted. }
      </small>
    </section>

    @for (r of runs(); track r.at) {
      <section class="card run">
        <div class="row">
          <code class="grow ellipsis">{{ r.ns }}/{{ r.pod }}{{ r.container ? '/' + r.container : '' }} $ {{ r.command }}</code>
          @if (r.result; as res) {
            <span class="pill" [class.good]="res.exitCode === 0" [class.bad]="res.exitCode !== 0">
              {{ res.timedOut ? 'timeout' : 'exit ' + (res.exitCode ?? '?') }}
            </span>
          } @else if (r.error) {
            <span class="pill bad">failed</span>
          } @else {
            <span class="pill">running</span>
          }
        </div>
        @if (r.error) { <p class="banner bad">{{ r.error }}</p> }
        @if (r.result; as res) {
          @if (res.stdout) { <pre class="terminal">{{ res.stdout }}</pre> }
          @if (res.stderr) { <pre class="terminal err">{{ res.stderr }}</pre> }
          @if (!res.stdout && !res.stderr) { <small class="muted">(no output)</small> }
          @if (res.truncated) { <small class="muted">Output truncated.</small> }
        }
        <button class="ghost small" (click)="command.set(r.command)">Edit again</button>
      </section>
    }

    @if (history().length) {
      <section class="card">
        <h2>Recent commands</h2>
        <div class="chips">
          @for (h of history(); track h) {
            <button (click)="command.set(h)">{{ h }}</button>
          }
        </div>
      </section>
    }
  `,
})
export class ShellPage {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly cluster = inject(ClusterApi);
  protected readonly session = this.api.session;
  protected readonly pods = this.cluster.pods();

  /** Query params ?pod=&container= preselect the target. */
  readonly podParam = input<string>(undefined, { alias: 'pod' });
  readonly containerParam = input<string>(undefined, { alias: 'container' });

  /** Starts from ?pod=, and is cleared when the namespace changes. */
  protected readonly pod = linkedSignal<string | null, string>({
    source: this.cluster.ns,
    computation: (ns, prev) => (prev && prev.source && ns !== prev.source ? '' : (prev?.value ?? this.podParam() ?? '')),
  });
  protected readonly containers = computed(() => this.pods.value().find((p) => p.name === this.pod())?.containers ?? []);
  protected readonly container = linkedSignal<string[], string | undefined>({
    source: this.containers,
    computation: (cs, prev) => {
      const wanted = prev?.value ?? this.containerParam();
      return wanted && cs.includes(wanted) ? wanted : cs[0];
    },
  });
  protected readonly command = signal('');
  protected readonly running = signal(false);
  protected readonly runs = signal<Run[]>([]);
  protected readonly history = signal<string[]>(JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]'));
  protected readonly quick = computed(() => this.session.value()?.quickCommands ?? []);
  protected readonly canRun = computed(() => !!this.pod() && !!this.command().trim() && !this.running());

  constructor() {
    effect(() => localStorage.setItem(HISTORY_KEY, JSON.stringify(this.history())));
  }

  protected useQuick(q: QuickCommand) {
    this.command.set(q.command);
    if (q.container && this.containers().includes(q.container)) this.container.set(q.container);
  }

  protected async run() {
    if (!this.canRun()) return;
    const command = this.command().trim();
    const run: Run = { ns: this.cluster.ns() ?? '', pod: this.pod(), container: this.container(), command, at: new Date() };
    this.runs.update((r) => [run, ...r].slice(0, 20));
    this.history.update((h) => [command, ...h.filter((x) => x !== command)].slice(0, 15));
    this.running.set(true);
    try {
      const result = await this.cluster.exec(run.pod, command, run.container);
      this.patch(run, { result });
    } catch (e) {
      const error = errorMessage(e);
      this.patch(run, { error });
      this.ui.toast(error, 'error');
    } finally {
      this.running.set(false);
    }
  }

  private patch(run: Run, changes: Partial<Run>) {
    this.runs.update((rs) => rs.map((r) => (r === run ? { ...r, ...changes } : r)));
  }
}
