import type { Cluster, EventSummary, ExecResult, PodMetrics, PodResources, PodSummary, WorkloadRef, WorkloadSummary } from './cluster.js';
import { HISTORY_RANGES, stepFor, type HistoryRange, type HistoryTarget, type MetricsHistory, type UsageHistory } from './metrics.js';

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

const Mi = 2 ** 20;
/** Per pod: requests and limits (CPU millicores, memory bytes, null = none) and typical usage. */
const PROFILES: Record<string, PodResources & { cpu: number; memory: number }> = {
  'api-gateway': { cpuRequest: 100, cpuLimit: 500, memoryRequest: 128 * Mi, memoryLimit: 256 * Mi, cpu: 60, memory: 90 * Mi },
  orders: { cpuRequest: 250, cpuLimit: 1000, memoryRequest: 384 * Mi, memoryLimit: 512 * Mi, cpu: 180, memory: 460 * Mi },
  payments: { cpuRequest: 200, cpuLimit: 500, memoryRequest: 256 * Mi, memoryLimit: 512 * Mi, cpu: 0, memory: 0 },
  postgres: { cpuRequest: 500, cpuLimit: 2000, memoryRequest: 1024 * Mi, memoryLimit: 2048 * Mi, cpu: 320, memory: 1130 * Mi },
  catalog: { cpuRequest: 100, cpuLimit: 500, memoryRequest: 192 * Mi, memoryLimit: 384 * Mi, cpu: 40, memory: 150 * Mi },
  search: { cpuRequest: 500, cpuLimit: 2000, memoryRequest: 1024 * Mi, memoryLimit: 2048 * Mi, cpu: 650, memory: 1430 * Mi },
  redis: { cpuRequest: 100, cpuLimit: null, memoryRequest: 256 * Mi, memoryLimit: 512 * Mi, cpu: 25, memory: 210 * Mi },
  grafana: { cpuRequest: 100, cpuLimit: 500, memoryRequest: 128 * Mi, memoryLimit: 512 * Mi, cpu: 15, memory: 160 * Mi },
  prometheus: { cpuRequest: 250, cpuLimit: 1000, memoryRequest: 1024 * Mi, memoryLimit: 2048 * Mi, cpu: 210, memory: 1330 * Mi },
};

/** Small stable number in [0, 1) derived from a string, so each pod keeps its own personality. */
function hash01(s: string): number {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return ((h >>> 0) % 1000) / 1000;
}

/** In-memory namespaces for UI development and demos (KUBOPS_DEMO=true). Not for production. */
export class DemoCluster implements Cluster, MetricsHistory {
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
  podMetrics(ns: string) { return this.ns(ns).podMetrics(); }
  history(ns: string, target: HistoryTarget, range: HistoryRange) { return this.ns(ns).history(target, range); }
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
        resources: PROFILES[w.name] ? { cpuRequest: PROFILES[w.name].cpuRequest, cpuLimit: PROFILES[w.name].cpuLimit, memoryRequest: PROFILES[w.name].memoryRequest, memoryLimit: PROFILES[w.name].memoryLimit } : undefined,
      });
    }
    this.pods.sort((a, b) => a.name.localeCompare(b.name));
  }

  async listPods() { return structuredClone(this.pods); }
  async listWorkloads() { return structuredClone(this.workloads); }
  async listEvents() { return structuredClone(this.events); }

  /** Usage of a running pod at time t (ms): its profile, its own offset, and a slow wave. */
  private usageAt(pod: PodSummary, t: number): { cpu: number; memory: number } | undefined {
    const w = this.workloads.find((w) => pod.owner === `${w.kind}/${w.name}`);
    const p = w && PROFILES[w.name];
    if (!p || pod.status !== 'Running') return undefined;
    const k = hash01(pod.name);
    const day = Math.sin((2 * Math.PI * t) / 86_400_000 - 1.2); // quieter at night
    const hours = Math.sin(t / 5_400_000 + k * 6.28);
    const noise = hash01(`${pod.name}:${Math.floor(t / 300_000)}`) - 0.5; // changes every 5 minutes
    return {
      cpu: Math.max(1, Math.round(p.cpu * (0.85 + 0.3 * k) * (1 + 0.3 * day + 0.12 * hours + 0.2 * noise))),
      memory: Math.round(p.memory * (0.95 + 0.1 * k) * (1 + 0.03 * day + 0.02 * hours + 0.01 * noise)),
    };
  }

  async podMetrics(): Promise<PodMetrics> {
    const pods: PodMetrics['pods'] = {};
    for (const p of this.pods) {
      const u = this.usageAt(p, Date.now());
      if (u) pods[p.name] = u;
    }
    return { available: true, pods };
  }

  async history(target: HistoryTarget, range: HistoryRange): Promise<UsageHistory> {
    const pods =
      'pod' in target
        ? [this.find(target.pod)]
        : (this.workload(target), this.pods.filter((p) => p.owner === `${target.kind}/${target.name}`));
    const step = stepFor(range);
    const end = Math.floor(Date.now() / 1000 / step) * step;
    const cpu: [number, number][] = [];
    const memory: [number, number][] = [];
    for (let s = end - HISTORY_RANGES[range]; s <= end; s += step) {
      let c = 0;
      let m = 0;
      let any = false;
      for (const p of pods) {
        const u = this.usageAt(p, s * 1000);
        if (u) { c += u.cpu; m += u.memory; any = true; }
      }
      if (any) { cpu.push([s, c]); memory.push([s, m]); }
    }
    return { range, step, cpu, memory };
  }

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
