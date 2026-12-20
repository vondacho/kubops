import { readFileSync, existsSync } from 'node:fs';

export interface QuickCommand {
  label: string;
  command: string;
  container?: string;
}

export interface Config {
  port: number;
  /** Namespace selected by default. */
  namespace: string;
  /** Namespaces users can pick from (always contains `namespace`). */
  namespaces: string[];
  journalFile: string;
  journalReads: boolean;
  staticDir?: string;
  /** user -> token. Empty map = no token auth (rely on upstream auth proxy). */
  tokens: Map<string, string>;
  /** Header set by an upstream auth proxy (oauth2-proxy, ingress auth...). */
  userHeader: string;
  execAllowlist: RegExp[];
  execTimeoutMs: number;
  maxOutputBytes: number;
  quickCommands: QuickCommand[];
  /** Prometheus base URL for usage history; unset = no history. */
  prometheusUrl?: string;
  /** File holding a bearer token for Prometheus (optional). */
  prometheusTokenFile?: string;
}

function parseTokens(raw: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  for (const pair of (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const idx = pair.indexOf(':');
    if (idx <= 0) throw new Error(`KUBOPS_TOKENS entry must be "user:token", got "${pair}"`);
    map.set(pair.slice(0, idx), pair.slice(idx + 1));
  }
  return map;
}

function parseQuickCommands(file: string | undefined): QuickCommand[] {
  if (!file || !existsSync(file)) return [];
  const data = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(data)) throw new Error(`${file} must contain a JSON array`);
  return data as QuickCommand[];
}

function readNamespaceFromServiceAccount(): string | undefined {
  const f = '/var/run/secrets/kubernetes.io/serviceaccount/namespace';
  return existsSync(f) ? readFileSync(f, 'utf8').trim() : undefined;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const listed = (env.KUBOPS_NAMESPACES ?? '').split(/[\s,]+/).filter(Boolean);
  const namespace = env.KUBOPS_NAMESPACE || listed[0] || readNamespaceFromServiceAccount() || 'default';
  const namespaces = [...new Set([namespace, ...listed])];
  for (const ns of namespaces) {
    if (!/^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/.test(ns)) throw new Error(`invalid namespace name "${ns}"`);
  }
  const prometheusUrl = env.KUBOPS_PROMETHEUS_URL?.trim() || undefined;
  if (prometheusUrl && !/^https?:\/\/[^\s]+$/.test(prometheusUrl)) throw new Error(`KUBOPS_PROMETHEUS_URL must be an http(s) URL, got "${prometheusUrl}"`);
  return {
    port: Number(env.PORT ?? 8080),
    namespace,
    namespaces,
    journalFile: env.KUBOPS_JOURNAL_FILE ?? './data/journal.jsonl',
    journalReads: (env.KUBOPS_JOURNAL_READS ?? 'true') !== 'false',
    staticDir: env.KUBOPS_STATIC_DIR,
    tokens: parseTokens(env.KUBOPS_TOKENS),
    userHeader: (env.KUBOPS_USER_HEADER ?? 'x-forwarded-user').toLowerCase(),
    execAllowlist: (env.KUBOPS_EXEC_ALLOWLIST ?? '')
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => new RegExp(s)),
    execTimeoutMs: Number(env.KUBOPS_EXEC_TIMEOUT_MS ?? 30_000),
    maxOutputBytes: Number(env.KUBOPS_MAX_OUTPUT_BYTES ?? 64 * 1024),
    quickCommands: parseQuickCommands(env.KUBOPS_QUICK_COMMANDS_FILE),
    prometheusUrl,
    prometheusTokenFile: env.KUBOPS_PROMETHEUS_TOKEN_FILE?.trim() || undefined,
  };
}
