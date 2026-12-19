export interface Session {
  user: string;
  /** Default namespace. */
  namespace: string;
  /** Namespaces the user can pick from. */
  namespaces: string[];
  quickCommands: QuickCommand[];
  execRestricted: boolean;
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
