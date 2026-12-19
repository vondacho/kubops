import type { Cluster, EventSummary, ExecResult, PodSummary, WorkloadRef, WorkloadSummary } from './cluster.js';

const w = (kind: WorkloadSummary['kind'], name: string, replicas: number, ready: number, image: string): WorkloadSummary => ({
  kind, name, replicas, ready, updated: replicas, available: ready, images: [image], selector: { app: name },
});

/** Contents of the demo namespaces: the first one has problems to fix, the others are healthy. */
const SEEDS: WorkloadSummary[][] = [
  [
    w('Deployment', 'api-gateway', 2, 2, 'ghcr.io/acme/gateway:1.8.2'),
    w('Deployment', 'orders', 3, 2, 'ghcr.io/acme/orders:2.4.0'),
    w('Deployment', 'payments', 1, 0, 'ghcr.io/acme/payments:0.9.1'),
    w('StatefulSet', 'postgres', 1, 1, 'postgres:17'),
  ],
  [
    w('Deployment', 'catalog', 2, 2, 'ghcr.io/acme/catalog:3.1.0'),
    w('Deployment', 'search', 2, 2, 'ghcr.io/acme/search:1.12.4'),
    w('StatefulSet', 'redis', 1, 1, 'redis:8'),
  ],
  [
    w('Deployment', 'grafana', 1, 1, 'grafana/grafana:12.3.0'),
    w('Deployment', 'prometheus', 1, 1, 'prom/prometheus:v3.8.0'),
  ],
];

/** In-memory namespaces for UI development and demos (KUBOPS_DEMO=true). Not for production. */
export class DemoCluster implements Cluster {
  private readonly spaces = new Map<string, DemoNamespace>();

  constructor(namespaces: string[]) {
    namespaces.forEach((ns, i) => this.spaces.set(ns, new DemoNamespace(structuredClone(SEEDS[i % SEEDS.length]))));
  }

  private ns(ns: string) {
    const space = this.spaces.get(ns);
    if (!space) throw Object.assign(new Error(`namespaces "${ns}" not found`), { code: 404 });
    return space;
  }

  listPods(ns: string) { return this.ns(ns).listPods(); }
  listWorkloads(ns: string) { return this.ns(ns).listWorkloads(); }
  listEvents(ns: string) { return this.ns(ns).listEvents(); }
  podLogs(ns: string, pod: string) { return this.ns(ns).podLogs(pod); }
  deletePod(ns: string, pod: string) { return this.ns(ns).deletePod(pod); }
  scale(ns: string, ref: WorkloadRef, replicas: number) { return this.ns(ns).scale(ref, replicas); }
  restart(ns: string, ref: WorkloadRef) { return this.ns(ns).restart(ref); }
  exec(ns: string, pod: string, container: string | undefined, command: string) { return this.ns(ns).exec(pod, container, command); }
}

class DemoNamespace {
  private pods: PodSummary[] = [];
  private events: EventSummary[] = [];

  constructor(private workloads: WorkloadSummary[]) {
    for (const w of this.workloads) this.spawn(w);
    const now = Date.now();
    if (!this.workloads.some((x) => x.name === 'payments')) {
      this.events = [{ type: 'Normal', reason: 'Scheduled', message: 'Successfully assigned pods to node-b', object: `Pod/${this.pods[0]?.name}`, count: 1, lastSeen: new Date(now - 3_600_000).toISOString() }];
      return;
    }
    this.events = [
      { type: 'Warning', reason: 'BackOff', message: 'Back-off restarting failed container payments', object: `Pod/${this.pods.find((p) => p.owner?.includes('payments'))?.name}`, count: 12, lastSeen: new Date(now - 30_000).toISOString() },
      { type: 'Warning', reason: 'Unhealthy', message: 'Readiness probe failed: HTTP probe failed with statuscode: 503', object: `Pod/${this.pods.find((p) => p.owner?.includes('orders'))?.name}`, count: 4, lastSeen: new Date(now - 90_000).toISOString() },
      { type: 'Normal', reason: 'ScalingReplicaSet', message: 'Scaled up replica set orders-5d8f to 3', object: 'Deployment/orders', count: 1, lastSeen: new Date(now - 600_000).toISOString() },
    ];
  }

  private spawn(w: WorkloadSummary) {
    this.pods = this.pods.filter((p) => !p.owner?.endsWith(`/${w.name}`));
    for (let i = 0; i < w.replicas; i++) {
      const ok = i < w.ready;
      this.pods.push({
        name: w.kind === 'StatefulSet' ? `${w.name}-${i}` : `${w.name}-${Math.random().toString(36).slice(2, 7)}`,
        phase: ok ? 'Running' : 'Running',
        status: ok ? 'Running' : w.name === 'payments' ? 'CrashLoopBackOff' : 'Running',
        ready: ok ? '1/1' : '0/1',
        restarts: ok ? 0 : 12,
        node: 'node-a',
        ip: `10.0.0.${10 + this.pods.length}`,
        createdAt: new Date(Date.now() - (i + 1) * 3_600_000).toISOString(),
        owner: `${w.kind}/${w.name}`,
        containers: w.name === 'orders' ? ['orders', 'envoy'] : [w.name],
        labels: w.selector,
      });
    }
    this.pods.sort((a, b) => a.name.localeCompare(b.name));
  }

  async listPods() { return structuredClone(this.pods); }
  async listWorkloads() { return structuredClone(this.workloads); }
  async listEvents() { return structuredClone(this.events); }

  async podLogs(pod: string) {
    this.find(pod);
    const t = Date.now();
    return Array.from({ length: 30 }, (_, i) => `${new Date(t - (30 - i) * 1000).toISOString()} INFO handled request id=${1000 + i} status=200`).join('\n');
  }

  async deletePod(pod: string) {
    const p = this.find(pod);
    const w = this.workloads.find((w) => p.owner === `${w.kind}/${w.name}`);
    this.pods = this.pods.filter((x) => x.name !== pod);
    if (w) this.spawn(w);
  }

  async scale(ref: WorkloadRef, replicas: number) {
    const w = this.workload(ref);
    w.replicas = replicas;
    w.ready = w.name === 'payments' ? 0 : replicas;
    this.spawn(w);
  }

  async restart(ref: WorkloadRef) { this.spawn(this.workload(ref)); }

  async exec(pod: string, _container: string | undefined, command: string): Promise<ExecResult> {
    this.find(pod);
    const out: Record<string, string> = {
      hostname: pod,
      'env | sort': 'HOME=/root\nHOSTNAME=' + pod + '\nPATH=/usr/local/bin:/usr/bin:/bin',
      'df -h': 'Filesystem  Size  Used Avail Use% Mounted on\noverlay      50G   12G   38G  24% /',
      uptime: ' 06:21:00 up 3 days,  2:14,  load average: 0.12, 0.10, 0.05',
    };
    if (command in out) return { exitCode: 0, stdout: out[command] + '\n', stderr: '', truncated: false, timedOut: false };
    return { exitCode: 127, stdout: '', stderr: `sh: ${command.split(' ')[0]}: not found (demo mode)\n`, truncated: false, timedOut: false };
  }

  private find(pod: string) {
    const p = this.pods.find((x) => x.name === pod);
    if (!p) throw Object.assign(new Error(`pods "${pod}" not found`), { code: 404 });
    return p;
  }
  private workload(ref: WorkloadRef) {
    const w = this.workloads.find((x) => x.kind === ref.kind && x.name === ref.name);
    if (!w) throw Object.assign(new Error(`${ref.kind} "${ref.name}" not found`), { code: 404 });
    return w;
  }
}
