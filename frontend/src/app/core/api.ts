import { HttpClient, httpResource } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ExecResult, JournalEntry, KubeEvent, Pod, Session, Workload, WorkloadKind } from './models';

@Injectable({ providedIn: 'root' })
export class Api {
  private readonly http = inject(HttpClient);

  readonly session = httpResource<Session>(() => '/api/session');

  pods() {
    return httpResource<Pod[]>(() => '/api/pods', { defaultValue: [] });
  }
  workloads() {
    return httpResource<Workload[]>(() => '/api/workloads', { defaultValue: [] });
  }
  events() {
    return httpResource<KubeEvent[]>(() => '/api/events', { defaultValue: [] });
  }

  logs(pod: string, container?: string, previous = false, tail = 300) {
    const params: Record<string, string> = { tail: String(tail), previous: String(previous) };
    if (container) params['container'] = container;
    return firstValueFrom(this.http.get<{ text: string }>(`/api/pods/${encodeURIComponent(pod)}/logs`, { params }));
  }

  deletePod(pod: string) {
    return firstValueFrom(this.http.delete(`/api/pods/${encodeURIComponent(pod)}`));
  }

  scale(kind: WorkloadKind, name: string, replicas: number) {
    return firstValueFrom(this.http.post(`/api/workloads/${kind}/${encodeURIComponent(name)}/scale`, { replicas }));
  }

  restart(kind: WorkloadKind, name: string) {
    return firstValueFrom(this.http.post(`/api/workloads/${kind}/${encodeURIComponent(name)}/restart`, {}));
  }

  exec(pod: string, command: string, container?: string) {
    return firstValueFrom(this.http.post<ExecResult>(`/api/pods/${encodeURIComponent(pod)}/exec`, { command, container }));
  }

  journal(query: { kind?: string; q?: string; user?: string; before?: number; limit?: number }) {
    const params: Record<string, string> = {};
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '') params[k] = String(v);
    return firstValueFrom(this.http.get<JournalEntry[]>('/api/journal', { params }));
  }

  verifyJournal() {
    return firstValueFrom(this.http.get<{ ok: boolean; count: number; brokenAt?: number }>('/api/journal/verify'));
  }
}
