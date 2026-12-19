import { Component, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { Api } from '../core/api';
import { AuthStore } from '../core/auth';

@Component({
  selector: 'app-login',
  template: `
    <section class="card login">
      <h1>Sign in</h1>
      <p class="muted">This kubops instance requires an access token.</p>
      <form (submit)="$event.preventDefault(); save()">
        <label class="field">
          <span>Access token</span>
          <input type="password" autocomplete="current-password" [value]="token()" (input)="token.set($any($event.target).value)" />
        </label>
        <button class="primary block" type="submit" [disabled]="!token()">Continue</button>
      </form>
    </section>
  `,
})
export class LoginPage {
  private readonly auth = inject(AuthStore);
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  readonly next = input<string>();
  protected readonly token = signal('');

  protected save() {
    this.auth.set(this.token());
    this.api.session.reload();
    this.router.navigateByUrl(this.next() || '/');
  }
}
