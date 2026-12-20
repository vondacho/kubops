import type { PodMetrics, PodResources, PodSummary, WorkloadSummary } from './cluster.js';

/** Usage next to requests and limits. CPU in millicores, memory in bytes; null = unknown or not set. */
export interface UsageFigures extends PodResources {
  cpu: number | null;
  memory: number | null;
}

export interface WorkloadUsage extends UsageFigures {
  kind: WorkloadSummary['kind'];
  name: string;
  pods: number;
}

export interface PodUsage extends UsageFigures {
  name: string;
  /** "Deployment/orders" when the pod belongs to one of the listed workloads. */
  workload?: string;
}

export interface NamespaceUsage {
  /** Whether live usage is available (metrics-server). Requests and limits are shown either way. */
  metrics: boolean;
  reason?: string;
  workloads: WorkloadUsage[];
  pods: PodUsage[];
}

const NO_RESOURCES: PodResources = { cpuRequest: null, cpuLimit: null, memoryRequest: null, memoryLimit: null };

/** Kubernetes' own rule: a pod belongs to a workload when it carries every label of the workload's selector. */
export function matches(selector: Record<string, string>, labels: Record<string, string>): boolean {
  const keys = Object.keys(selector);
  return keys.length > 0 && keys.every((k) => labels[k] === selector[k]);
}

/** Sum that stays null when nothing is known; with `allOrNothing`, one unknown makes the sum unknown (limits). */
function total(values: (number | null)[], allOrNothing: boolean): number | null {
  if (values.length === 0) return null;
  if (allOrNothing && values.some((v) => v === null)) return null;
  const known = values.filter((v): v is number => v !== null);
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
}

export function summarizeUsage(workloads: WorkloadSummary[], pods: PodSummary[], metrics: PodMetrics): NamespaceUsage {
  const podRows: PodUsage[] = pods.map((p) => {
    const m = metrics.pods[p.name];
    const w = workloads.find((w) => matches(w.selector, p.labels));
    return {
      name: p.name,
      workload: w ? `${w.kind}/${w.name}` : undefined,
      cpu: m ? m.cpu : null,
      memory: m ? m.memory : null,
      ...(p.resources ?? NO_RESOURCES),
    };
  });
  const workloadRows: WorkloadUsage[] = workloads.map((w) => {
    const mine = podRows.filter((p) => p.workload === `${w.kind}/${w.name}`);
    return {
      kind: w.kind,
      name: w.name,
      pods: mine.length,
      cpu: total(mine.map((p) => p.cpu), false),
      memory: total(mine.map((p) => p.memory), false),
      cpuRequest: total(mine.map((p) => p.cpuRequest), false),
      cpuLimit: total(mine.map((p) => p.cpuLimit), true),
      memoryRequest: total(mine.map((p) => p.memoryRequest), false),
      memoryLimit: total(mine.map((p) => p.memoryLimit), true),
    };
  });
  return { metrics: metrics.available, reason: metrics.reason, workloads: workloadRows, pods: podRows };
}
