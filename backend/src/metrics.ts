import { readFileSync } from 'node:fs';
import type { WorkloadRef } from './cluster.js';

export type HistoryRange = '1h' | '6h' | '24h';
export const HISTORY_RANGES: Record<HistoryRange, number> = { '1h': 3600, '6h': 6 * 3600, '24h': 24 * 3600 };

/** A workload (all its pods, past and present) or a single pod. */
export type HistoryTarget = WorkloadRef | { pod: string };

/** Points are [unix seconds, value]. CPU in millicores, memory in bytes. */
export interface UsageHistory {
  range: HistoryRange;
  step: number;
  cpu: [number, number][];
  memory: [number, number][];
}

export interface MetricsHistory {
  history(ns: string, target: HistoryTarget, range: HistoryRange): Promise<UsageHistory>;
}

/** About 120 points per chart, never finer than Prometheus' usual 15 s scrape. */
export function stepFor(range: HistoryRange): number {
  return Math.max(15, Math.round(HISTORY_RANGES[range] / 120));
}

/**
 * Pod name pattern of a target, so pods that were replaced still count:
 * Deployment pods are <name>-<template hash>-<5 chars>, StatefulSet pods are <name>-<ordinal>.
 * Names are DNS names (validated by the caller): only "." needs escaping. The result goes inside a PromQL string,
 * where a regex backslash is written "\\".
 */
export function podPattern(target: HistoryTarget): string {
  const esc = (s: string) => s.replace(/\./g, '\\\\.');
  if ('pod' in target) return esc(target.pod);
  return target.kind === 'Deployment' ? `${esc(target.name)}-[a-z0-9]+-[a-z0-9]{5}` : `${esc(target.name)}-[0-9]+`;
}

/** The two PromQL queries for a target, on the standard cAdvisor series scraped from the kubelets. */
export function historyQueries(ns: string, target: HistoryTarget, step: number): { cpu: string; memory: string } {
  const sel = `namespace="${ns}",pod=~"${podPattern(target)}",container!="",container!="POD"`;
  const window = Math.max(300, step);
  return {
    cpu: `sum(rate(container_cpu_usage_seconds_total{${sel}}[${window}s]))`,
    memory: `sum(container_memory_working_set_bytes{${sel}})`,
  };
}

function httpError(code: number, message: string) {
  return Object.assign(new Error(message), { code });
}

/** Reads history from Prometheus' HTTP API (query_range). */
export class PrometheusHistory implements MetricsHistory {
  private readonly token?: string;

  constructor(
    private readonly url: string,
    tokenFile?: string,
    private readonly timeoutMs = 10_000,
  ) {
    this.token = tokenFile ? readFileSync(tokenFile, 'utf8').trim() : undefined;
  }

  async history(ns: string, target: HistoryTarget, range: HistoryRange): Promise<UsageHistory> {
    const step = stepFor(range);
    const end = Math.floor(Date.now() / 1000);
    const start = end - HISTORY_RANGES[range];
    const q = historyQueries(ns, target, step);
    const [cpu, memory] = await Promise.all([this.queryRange(q.cpu, start, end, step), this.queryRange(q.memory, start, end, step)]);
    return { range, step, cpu: cpu.map(([t, v]) => [t, Math.round(v * 1000)]), memory: memory.map(([t, v]) => [t, Math.round(v)]) };
  }

  private async queryRange(query: string, start: number, end: number, step: number): Promise<[number, number][]> {
    const u = new URL('api/v1/query_range', this.url.endsWith('/') ? this.url : `${this.url}/`);
    u.search = new URLSearchParams({ query, start: String(start), end: String(end), step: String(step) }).toString();
    let res: Response;
    try {
      res = await fetch(u, {
        headers: this.token ? { Authorization: `Bearer ${this.token}` } : {},
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      const timedOut = (e as Error).name === 'TimeoutError';
      throw httpError(timedOut ? 504 : 502, timedOut ? `Prometheus did not answer within ${this.timeoutMs} ms` : `Prometheus unreachable: ${(e as Error).message}`);
    }
    const body = (await res.json().catch(() => undefined)) as
      | { status?: string; error?: string; data?: { result?: { values?: [number, string][] }[] } }
      | undefined;
    if (!res.ok || body?.status !== 'success') {
      throw httpError(502, `Prometheus: ${body?.error ?? `HTTP ${res.status}`}`);
    }
    const values = body.data?.result?.[0]?.values ?? [];
    return values.map(([t, v]) => [Number(t), Number(v)] as [number, number]).filter(([, v]) => Number.isFinite(v));
  }
}
