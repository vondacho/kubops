import { Writable } from 'node:stream';
import * as k8s from '@kubernetes/client-node';

export interface PodSummary {
  name: string;
  phase: string;
  /** Human readable status as kubectl would show it (Running, CrashLoopBackOff...). */
  status: string;
  ready: string;
  restarts: number;
  node?: string;
  ip?: string;
  createdAt?: string;
  owner?: string;
  containers: string[];
  labels: Record<string, string>;
}

export interface WorkloadSummary {
  kind: 'Deployment' | 'StatefulSet';
  name: string;
  replicas: number;
  ready: number;
  updated: number;
  available: number;
  images: string[];
  selector: Record<string, string>;
  createdAt?: string;
}

export interface EventSummary {
  type: string;
  reason: string;
  message: string;
  object: string;
  count: number;
  lastSeen?: string;
}

export interface ExecResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
}

export interface WorkloadRef {
  kind: 'Deployment' | 'StatefulSet';
  name: string;
}

/**
 * Everything the UI can do in a namespace. Kept as an interface so tests can fake it.
 * The caller (app.ts) decides which namespaces are allowed; Kubernetes RBAC enforces it again.
 */
export interface Cluster {
  listPods(ns: string): Promise<PodSummary[]>;
  listWorkloads(ns: string): Promise<WorkloadSummary[]>;
  listEvents(ns: string): Promise<EventSummary[]>;
  podLogs(ns: string, pod: string, opts: { container?: string; tailLines?: number; previous?: boolean }): Promise<string>;
  deletePod(ns: string, pod: string): Promise<void>;
  scale(ns: string, ref: WorkloadRef, replicas: number): Promise<void>;
  restart(ns: string, ref: WorkloadRef): Promise<void>;
  exec(
    ns: string,
    pod: string,
    container: string | undefined,
    command: string,
    opts: { timeoutMs: number; maxBytes: number },
  ): Promise<ExecResult>;
}

function iso(d: Date | string | undefined): string | undefined {
  return d ? new Date(d).toISOString() : undefined;
}

function podStatus(p: k8s.V1Pod): string {
  if (p.metadata?.deletionTimestamp) return 'Terminating';
  for (const cs of p.status?.containerStatuses ?? []) {
    const w = cs.state?.waiting?.reason;
    if (w) return w;
    const t = cs.state?.terminated?.reason;
    if (t && p.status?.phase !== 'Succeeded') return t;
  }
  return p.status?.reason ?? p.status?.phase ?? 'Unknown';
}

class CappedSink extends Writable {
  private chunks: Buffer[] = [];
  private size = 0;
  truncated = false;
  constructor(private readonly max: number) {
    super();
  }
  override _write(chunk: Buffer, _enc: BufferEncoding, cb: () => void) {
    const room = this.max - this.size;
    if (room > 0) {
      const part = chunk.length > room ? chunk.subarray(0, room) : chunk;
      this.chunks.push(part);
      this.size += part.length;
    }
    if (chunk.length > room) this.truncated = true;
    cb();
  }
  text() {
    return Buffer.concat(this.chunks).toString('utf8');
  }
}

export class KubernetesCluster implements Cluster {
  private readonly core: k8s.CoreV1Api;
  private readonly apps: k8s.AppsV1Api;
  private readonly execApi: k8s.Exec;

  constructor(kc: k8s.KubeConfig = KubernetesCluster.defaultConfig()) {
    this.core = kc.makeApiClient(k8s.CoreV1Api);
    this.apps = kc.makeApiClient(k8s.AppsV1Api);
    this.execApi = new k8s.Exec(kc);
  }

  static defaultConfig(): k8s.KubeConfig {
    const kc = new k8s.KubeConfig();
    // KUBECONFIG (e.g. a technical user's kubeconfig mounted from a Secret), else ~/.kube/config,
    // else the pod's in-cluster service account
    kc.loadFromDefault();
    return kc;
  }

  async listPods(ns: string): Promise<PodSummary[]> {
    const res = await this.core.listNamespacedPod({ namespace: ns });
    return res.items
      .map((p) => {
        const statuses = p.status?.containerStatuses ?? [];
        return {
          name: p.metadata!.name!,
          phase: p.status?.phase ?? 'Unknown',
          status: podStatus(p),
          ready: `${statuses.filter((s) => s.ready).length}/${p.spec?.containers.length ?? 0}`,
          restarts: statuses.reduce((n, s) => n + s.restartCount, 0),
          node: p.spec?.nodeName,
          ip: p.status?.podIP,
          createdAt: iso(p.metadata?.creationTimestamp),
          owner: p.metadata?.ownerReferences?.[0] ? `${p.metadata.ownerReferences[0].kind}/${p.metadata.ownerReferences[0].name}` : undefined,
          containers: (p.spec?.containers ?? []).map((c) => c.name),
          labels: p.metadata?.labels ?? {},
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async listWorkloads(ns: string): Promise<WorkloadSummary[]> {
    const [deps, sts] = await Promise.all([
      this.apps.listNamespacedDeployment({ namespace: ns }),
      this.apps.listNamespacedStatefulSet({ namespace: ns }),
    ]);
    const map = (kind: WorkloadSummary['kind'], w: k8s.V1Deployment | k8s.V1StatefulSet): WorkloadSummary => ({
      kind,
      name: w.metadata!.name!,
      replicas: w.spec?.replicas ?? 0,
      ready: w.status?.readyReplicas ?? 0,
      updated: w.status?.updatedReplicas ?? 0,
      available: (w.status as k8s.V1DeploymentStatus | undefined)?.availableReplicas ?? w.status?.readyReplicas ?? 0,
      images: (w.spec?.template.spec?.containers ?? []).map((c) => c.image ?? ''),
      selector: w.spec?.selector.matchLabels ?? {},
      createdAt: iso(w.metadata?.creationTimestamp),
    });
    return [...deps.items.map((d) => map('Deployment', d)), ...sts.items.map((s) => map('StatefulSet', s))].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
  }

  async listEvents(ns: string): Promise<EventSummary[]> {
    const res = await this.core.listNamespacedEvent({ namespace: ns });
    const ts = (e: k8s.CoreV1Event) => e.lastTimestamp ?? e.eventTime ?? e.metadata?.creationTimestamp;
    return res.items
      .map((e) => ({
        type: e.type ?? 'Normal',
        reason: e.reason ?? '',
        message: e.message ?? '',
        object: `${e.involvedObject.kind}/${e.involvedObject.name}`,
        count: e.count ?? 1,
        lastSeen: iso(ts(e)),
      }))
      .sort((a, b) => (b.lastSeen ?? '').localeCompare(a.lastSeen ?? ''))
      .slice(0, 200);
  }

  async podLogs(ns: string, pod: string, opts: { container?: string; tailLines?: number; previous?: boolean }): Promise<string> {
    return this.core.readNamespacedPodLog({
      name: pod,
      namespace: ns,
      container: opts.container,
      tailLines: opts.tailLines ?? 200,
      previous: opts.previous,
      timestamps: true,
    });
  }

  async deletePod(ns: string, pod: string): Promise<void> {
    await this.core.deleteNamespacedPod({ name: pod, namespace: ns });
  }

  async scale(ns: string, ref: WorkloadRef, replicas: number): Promise<void> {
    const body = { spec: { replicas } };
    const opts = k8s.setHeaderOptions('Content-Type', k8s.PatchStrategy.MergePatch);
    if (ref.kind === 'Deployment') {
      await this.apps.patchNamespacedDeploymentScale({ name: ref.name, namespace: ns, body }, opts);
    } else {
      await this.apps.patchNamespacedStatefulSetScale({ name: ref.name, namespace: ns, body }, opts);
    }
  }

  /** Same as `kubectl rollout restart`. */
  async restart(ns: string, ref: WorkloadRef): Promise<void> {
    const body = {
      spec: { template: { metadata: { annotations: { 'kubectl.kubernetes.io/restartedAt': new Date().toISOString() } } } },
    };
    const opts = k8s.setHeaderOptions('Content-Type', k8s.PatchStrategy.StrategicMergePatch);
    if (ref.kind === 'Deployment') {
      await this.apps.patchNamespacedDeployment({ name: ref.name, namespace: ns, body }, opts);
    } else {
      await this.apps.patchNamespacedStatefulSet({ name: ref.name, namespace: ns, body }, opts);
    }
  }

  async exec(
    ns: string,
    pod: string,
    container: string | undefined,
    command: string,
    opts: { timeoutMs: number; maxBytes: number },
  ): Promise<ExecResult> {
    if (!container) {
      const p = await this.core.readNamespacedPod({ name: pod, namespace: ns });
      container = p.spec?.containers[0]?.name;
      if (!container) throw new Error(`pod ${pod} has no container`);
    }
    const out = new CappedSink(opts.maxBytes);
    const err = new CappedSink(opts.maxBytes);
    return new Promise<ExecResult>((resolve, reject) => {
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      const finish = (exitCode: number | null, timedOut = false) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ exitCode, stdout: out.text(), stderr: err.text(), truncated: out.truncated || err.truncated, timedOut });
      };
      this.execApi
        .exec(ns, pod, container!, ['sh', '-c', command], out, err, null, false, (status) => {
          if (status.status === 'Success') return finish(0);
          const code = status.details?.causes?.find((c) => c.reason === 'ExitCode')?.message;
          if (code !== undefined) return finish(Number(code));
          err.write(`\n${status.message ?? 'exec failed'}`);
          finish(null);
        })
        .then((ws) => {
          timer = setTimeout(() => {
            ws.close();
            finish(null, true);
          }, opts.timeoutMs);
          ws.on('close', () => setTimeout(() => finish(null), 50));
        })
        .catch((e) => {
          if (!settled) {
            settled = true;
            reject(e);
          }
        });
    });
  }
}
