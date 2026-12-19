import { Component, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { Api } from './core/api';
import { AuthStore } from './core/auth';
import { NamespaceStore } from './core/namespace';
import { Ui } from './core/ui';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  host: { '(document:keydown.escape)': 'cancel()' },
  template: `
    <header class="topbar">
      <span class="brand">kubops</span>
      @if (api.session.value(); as s) {
        @if (ns.options().length > 1) {
          <label class="ns picker">
            <span class="sr-only">Namespace</span>
            <select [value]="ns.current()" (change)="ns.select($any($event.target).value)" aria-label="Namespace">
              @for (n of ns.options(); track n) {
                <option [value]="n" [selected]="n === ns.current()">{{ n }}</option>
              }
            </select>
          </label>
        } @else {
          <span class="ns" title="Namespace">{{ ns.current() }}</span>
        }
        <span class="user muted ellipsis">{{ s.user }}</span>
        @if (auth.token()) {
          <button class="icon small" (click)="signOut()" aria-label="Sign out">⎋</button>
        }
      }
    </header>

    <main>
      <router-outlet />
    </main>

    <nav class="tabbar">
      @for (t of tabs; track t.path) {
        <a [routerLink]="t.path" routerLinkActive="active" [attr.aria-label]="t.label">
          <span class="ico" aria-hidden="true">{{ t.icon }}</span>
          <span>{{ t.label }}</span>
        </a>
      }
    </nav>

    <div class="toasts" aria-live="polite">
      @for (t of ui.toasts(); track t.id) {
        <div class="toast" [class.bad]="t.tone === 'error'">{{ t.text }}</div>
      }
    </div>

    @if (ui.confirmation(); as c) {
      <div class="backdrop" (click)="c.resolve(false)"></div>
      <section class="sheet" role="alertdialog" aria-modal="true" [attr.aria-label]="c.title">
        <h2>{{ c.title }}</h2>
        <p>{{ c.message }}</p>
        <small class="muted">This action will be recorded in the journal.</small>
        <div class="row actions">
          <button class="grow" (click)="c.resolve(false)">Cancel</button>
          <button class="grow" [class.danger]="c.danger" [class.primary]="!c.danger" (click)="c.resolve(true)">{{ c.confirmLabel }}</button>
        </div>
      </section>
    }
  `,
})
export class App {
  protected readonly api = inject(Api);
  protected readonly auth = inject(AuthStore);
  protected readonly ns = inject(NamespaceStore);
  protected readonly ui = inject(Ui);
  protected readonly tabs = [
    { path: '/apps', label: 'Apps', icon: '▦' },
    { path: '/pods', label: 'Pods', icon: '◉' },
    { path: '/events', label: 'Events', icon: '⚑' },
    { path: '/shell', label: 'Shell', icon: '›_' },
    { path: '/journal', label: 'Journal', icon: '☰' },
  ];

  protected cancel() {
    this.ui.confirmation()?.resolve(false);
  }

  protected signOut() {
    this.auth.set(null);
    location.assign('/login');
  }
}
