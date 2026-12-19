import { HttpClient, httpResource } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { JournalEntry, Session } from './models';

/** Session and journal: not tied to a namespace. Cluster calls are in ClusterApi. */
@Injectable({ providedIn: 'root' })
export class Api {
  private readonly http = inject(HttpClient);

  readonly session = httpResource<Session>(() => '/api/session');

  journal(query: { kind?: string; namespace?: string; q?: string; user?: string; before?: number; limit?: number }) {
    const params: Record<string, string> = {};
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '') params[k] = String(v);
    return firstValueFrom(this.http.get<JournalEntry[]>('/api/journal', { params }));
  }

  verifyJournal() {
    return firstValueFrom(this.http.get<{ ok: boolean; count: number; brokenAt?: number }>('/api/journal/verify'));
  }
}
