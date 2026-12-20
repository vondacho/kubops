import { HttpClient, httpResource } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ExecResult, HistoryRange, KubeEvent, NamespaceUsage, Pod, UsageHistory, Workload, WorkloadKind } from './models';
import { NamespaceStore } from './namespace';

/**
 * Calls to the cluster, always in the namespace picked in the top bar.
 * List resources reload by themselves when the namespace changes.
 */
@Injectable({ providedIn: 'root' })
export class ClusterApi {
  private readonly http = inject(HttpClient);
  private readonly store = inject(NamespaceStore);
  readonly ns = this.store.current;

  private url(path: string, ns = this.ns()): string {
    if (!ns) throw new Error('no namespace selected yet');
    return `/api/ns/${encodeURIComponent(ns)}${path}`;
  }
  private resourceUrl(path: string) {
    return () => (this.ns() ? this.url(path) : undefined);
  }

  pods() {
    return httpResource<Pod[]>(this.resourceUrl('/pods'), { defaultValue: [] });
  }
  workloads() {
    return httpResource<Workload[]>(this.resourceUrl('/workloads'), { defaultValue: [] });
  }
  events() {
    return httpResource<KubeEvent[]>(this.resourceUrl('/events'), { defaultValue: [] });
  }

  /** Live usage, requests and limits of every app and pod (one call for the whole namespace). */
  usage() {
    return httpResource<NamespaceUsage>(this.resourceUrl('/usage'));
  }

  /** History of an app (`kind` and `name`) or of a pod (`pod`). */
  history(target: { kind: WorkloadKind; name: string } | { pod: string }, range: HistoryRange) {
    const path = 'pod' in target ? `/pods/${encodeURIComponent(target.pod)}/history` : `/workloads/${target.kind}/${encodeURIComponent(target.name)}/history`;
    return firstValueFrom(this.http.get<UsageHistory>(this.url(path), { params: { range } }));
  }

  logs(pod: string, container?: string, previous = false, tail = 300) {
    const params: Record<string, string> = { tail: String(tail), previous: String(previous) };
    if (container) params['container'] = container;
    return firstValueFrom(this.http.get<{ text: string }>(this.url(`/pods/${encodeURIComponent(pod)}/logs`), { params }));
  }

  deletePod(pod: string) {
    return firstValueFrom(this.http.delete(this.url(`/pods/${encodeURIComponent(pod)}`)));
  }

  scale(kind: WorkloadKind, name: string, replicas: number) {
    return firstValueFrom(this.http.post(this.url(`/workloads/${kind}/${encodeURIComponent(name)}/scale`), { replicas }));
  }

  restart(kind: WorkloadKind, name: string) {
    return firstValueFrom(this.http.post(this.url(`/workloads/${kind}/${encodeURIComponent(name)}/restart`), {}));
  }

  exec(pod: string, command: string, container?: string) {
    return firstValueFrom(this.http.post<ExecResult>(this.url(`/pods/${encodeURIComponent(pod)}/exec`), { command, container }));
  }
}
