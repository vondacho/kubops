export interface Session {
  user: string;
  /** Default namespace. */
  namespace: string;
  /** Namespaces the user can pick from. */
  namespaces: string[];
  quickCommands: QuickCommand[];
  execRestricted: boolean;
  /** Whether usage history (Prometheus) is configured. */
  history?: boolean;
}

export interface QuickCommand {
  label: string;
  command: string;
  container?: string;
}

export interface Pod {
  name: string;
  phase: string;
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

export type WorkloadKind = 'Deployment' | 'StatefulSet';

export interface Workload {
  kind: WorkloadKind;
  name: string;
  replicas: number;
  ready: number;
  updated: number;
  available: number;
  images: string[];
  selector: Record<string, string>;
  createdAt?: string;
}

export interface KubeEvent {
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

export type JournalKind = 'read' | 'write' | 'shell' | 'auth';

export interface JournalEntry {
  id: string;
  seq: number;
  ts: string;
  requestId?: string;
  user: string;
  clientIp?: string;
  kind: JournalKind;
  namespace?: string;
  action: string;
  target?: string;
  params?: Record<string, unknown>;
  api?: string;
  outcome: 'ok' | 'error' | 'denied';
  status?: number;
  durationMs: number;
  error?: string;
  exitCode?: number | null;
  stdout?: string;
  stderr?: string;
  truncated?: boolean;
  hash: string;
}

/** Usage next to requests and limits. CPU in millicores, memory in bytes; null = unknown or not set. */
export interface UsageFigures {
  cpu: number | null;
  memory: number | null;
  cpuRequest: number | null;
  cpuLimit: number | null;
  memoryRequest: number | null;
  memoryLimit: number | null;
}

export interface WorkloadUsage extends UsageFigures {
  kind: WorkloadKind;
  name: string;
  pods: number;
}

export interface PodUsage extends UsageFigures {
  name: string;
  workload?: string;
}

export interface NamespaceUsage {
  metrics: boolean;
  reason?: string;
  workloads: WorkloadUsage[];
  pods: PodUsage[];
}

export type HistoryRange = '1h' | '6h' | '24h';

/** Points are [unix seconds, value]; CPU in millicores, memory in bytes. */
export interface UsageHistory {
  range: HistoryRange;
  step: number;
  cpu: [number, number][];
  memory: [number, number][];
}
