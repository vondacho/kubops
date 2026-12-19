import { computed, effect, inject, Injectable, signal } from '@angular/core';
import { Api } from './api';

const KEY = 'kubops.namespace';

/** The namespace the user is working in. Remembered on the device, limited to the ones the backend allows. */
@Injectable({ providedIn: 'root' })
export class NamespaceStore {
  private readonly api = inject(Api);
  private readonly chosen = signal<string | null>(localStorage.getItem(KEY));

  readonly options = computed(() => this.api.session.value()?.namespaces ?? []);
  /** null until the session is known. */
  readonly current = computed(() => {
    const s = this.api.session.value();
    if (!s) return null;
    const c = this.chosen();
    return c && s.namespaces.includes(c) ? c : s.namespace;
  });

  constructor() {
    effect(() => {
      const c = this.chosen();
      if (c) localStorage.setItem(KEY, c);
    });
  }

  select(ns: string) {
    this.chosen.set(ns);
  }
}
