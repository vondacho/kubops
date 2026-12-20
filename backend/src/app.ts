import express, { NextFunction, Request, Response } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Cluster, WorkloadRef } from './cluster.js';
import type { Config } from './config.js';
import { Journal, JournalInput, JournalKind } from './journal.js';
import { HISTORY_RANGES, type HistoryRange, type HistoryTarget, type MetricsHistory } from './metrics.js';
import { summarizeUsage } from './usage.js';

declare module 'express-serve-static-core' {
  interface Request {
    user: string;
    requestId: string;
  }
}

const NAME = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/** Maps errors (including Kubernetes ApiException) to an HTTP status + message. */
function describeError(e: unknown): { status: number; message: string } {
  if (e instanceof HttpError) return { status: e.status, message: e.message };
  const any = e as { code?: number; body?: unknown; message?: string };
  if (typeof any?.code === 'number' && any.code >= 400 && any.code < 600) {
    let message = any.message ?? 'Kubernetes API error';
    try {
      const body = typeof any.body === 'string' ? JSON.parse(any.body) : any.body;
      if (body?.message) message = body.message;
    } catch {
      /* keep message */
    }
    return { status: any.code, message };
  }
  return { status: 500, message: any?.message ?? String(e) };
}

function name(value: unknown, what: string): string {
  if (typeof value !== 'string' || !NAME.test(value)) throw new HttpError(400, `invalid ${what}`);
  return value;
}

function workloadRef(req: Request): WorkloadRef {
  const kind = req.params.kind;
  if (kind !== 'Deployment' && kind !== 'StatefulSet') throw new HttpError(400, 'kind must be Deployment or StatefulSet');
  return { kind, name: name(req.params.name, 'workload name') };
}

export function createApp(cfg: Config, cluster: Cluster, journal: Journal, metricsHistory?: MetricsHistory) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);
  app.use(express.json({ limit: '32kb' }));

  const allowed = new Set(cfg.namespaces);
  const nsParam = (req: Request): string | undefined => (typeof req.params.ns === 'string' ? req.params.ns : undefined);
  const base = (req: Request) => ({
    requestId: req.requestId,
    user: req.user,
    clientIp: req.ip,
    namespace: nsParam(req),
    api: `${req.method} ${req.originalUrl}`,
  });

  /** The namespace of a /ns/:ns/... route, once checked against KUBOPS_NAMESPACES. */
  const nsOf = (req: Request): string => {
    const ns = nsParam(req) ?? '';
    if (!allowed.has(ns)) throw new HttpError(403, `namespace "${ns}" is not enabled in kubops`);
    return ns;
  };

  /**
   * Runs an operation and journals it, whatever the outcome.
   * `extra` lets the handler add result details (e.g. exec output) to the entry.
   */
  async function journaled<T>(
    req: Request,
    res: Response,
    meta: { kind: JournalKind; action: string; target?: string; params?: Record<string, unknown> },
    fn: () => Promise<T>,
    extra?: (result: T) => Partial<JournalInput>,
  ) {
    const started = performance.now();
    try {
      if (nsParam(req) !== undefined) nsOf(req);
      const result = await fn();
      const entry = { ...base(req), ...meta, outcome: 'ok' as const, status: 200, durationMs: Math.round(performance.now() - started) };
      if (meta.kind !== 'read' || cfg.journalReads) journal.record({ ...entry, ...extra?.(result) });
      res.json(result ?? { ok: true });
    } catch (e) {
      const { status, message } = describeError(e);
      journal.record({
        ...base(req),
        ...meta,
        outcome: status === 403 ? 'denied' : 'error',
        status,
        error: message,
        durationMs: Math.round(performance.now() - started),
      });
      res.status(status).json({ error: message });
    }
  }

  const api = express.Router();

  api.get('/healthz', (_req, res) => {
    res.json({ ok: true });
  });

  // --- identity ---------------------------------------------------------------
  api.use((req, res, next) => {
    req.requestId = (req.header('x-request-id') ?? crypto.randomUUID()).slice(0, 64);
    res.setHeader('x-request-id', req.requestId);
    if (cfg.tokens.size > 0) {
      const token = (req.header('authorization') ?? '').replace(/^Bearer\s+/i, '');
      const user = token ? [...cfg.tokens].find(([, t]) => safeEqual(t, token))?.[0] : undefined;
      if (!user) {
        journal.record({
          requestId: req.requestId,
          user: 'unknown',
          clientIp: req.ip,
          kind: 'auth',
          action: 'auth.reject',
          api: `${req.method} ${req.originalUrl}`,
          outcome: 'denied',
          status: 401,
          durationMs: 0,
          error: token ? 'invalid token' : 'missing token',
        });
        res.status(401).json({ error: 'authentication required' });
        return;
      }
      req.user = user;
    } else {
      req.user = req.header(cfg.userHeader) || 'anonymous';
    }
    next();
  });

  api.get('/session', (req, res) => {
    res.json({
      user: req.user,
      namespace: cfg.namespace,
      namespaces: cfg.namespaces,
      quickCommands: cfg.quickCommands,
      execRestricted: cfg.execAllowlist.length > 0,
      history: !!metricsHistory,
    });
  });

  // Everything that touches the cluster lives under /api/ns/:ns/...
  const nsApi = express.Router({ mergeParams: true });
  api.use('/ns/:ns', nsApi);

  // --- reads ------------------------------------------------------------------
  nsApi.get('/pods', (req, res) => journaled(req, res, { kind: 'read', action: 'pods.list' }, () => cluster.listPods(nsOf(req))));
  nsApi.get('/workloads', (req, res) =>
    journaled(req, res, { kind: 'read', action: 'workloads.list' }, () => cluster.listWorkloads(nsOf(req))),
  );
  nsApi.get('/events', (req, res) => journaled(req, res, { kind: 'read', action: 'events.list' }, () => cluster.listEvents(nsOf(req))));
  nsApi.get('/usage', (req, res) =>
    journaled(req, res, { kind: 'read', action: 'usage.read' }, async () => {
      const ns = nsOf(req);
      const [workloads, pods, metrics] = await Promise.all([cluster.listWorkloads(ns), cluster.listPods(ns), cluster.podMetrics(ns)]);
      return summarizeUsage(workloads, pods, metrics);
    }),
  );

  const history = (req: Request, res: Response, target: () => HistoryTarget, label: string) => {
    const range = (typeof req.query.range === 'string' ? req.query.range : '1h') as HistoryRange;
    return journaled(req, res, { kind: 'read', action: 'usage.history', target: label, params: { range } }, async () => {
      const t = target();
      if (!(range in HISTORY_RANGES)) throw new HttpError(400, `range must be one of ${Object.keys(HISTORY_RANGES).join(', ')}`);
      if (!metricsHistory) throw new HttpError(501, 'history needs KUBOPS_PROMETHEUS_URL');
      return metricsHistory.history(nsOf(req), t, range);
    });
  };
  nsApi.get('/workloads/:kind/:name/history', (req, res) =>
    history(req, res, () => workloadRef(req), `${req.params.kind}/${req.params.name}`),
  );
  nsApi.get('/pods/:name/history', (req, res) => history(req, res, () => ({ pod: name(req.params.name, 'pod name') }), `pod/${req.params.name}`));

  nsApi.get('/pods/:name/logs', (req, res) => {
    const pod = req.params.name;
    const params = {
      container: typeof req.query.container === 'string' && req.query.container ? req.query.container : undefined,
      tailLines: Math.min(Number(req.query.tail ?? 200) || 200, 5000),
      previous: req.query.previous === 'true',
    };
    return journaled(req, res, { kind: 'read', action: 'pod.logs', target: `pod/${pod}`, params }, async () => {
      name(pod, 'pod name');
      if (params.container) name(params.container, 'container name');
      return { text: await cluster.podLogs(nsOf(req), pod, params) };
    });
  });

  // --- writes -----------------------------------------------------------------
  nsApi.delete('/pods/:name', (req, res) =>
    journaled(req, res, { kind: 'write', action: 'pod.delete', target: `pod/${req.params.name}` }, async () => {
      await cluster.deletePod(nsOf(req), name(req.params.name, 'pod name'));
      return { ok: true };
    }),
  );

  nsApi.post('/workloads/:kind/:name/scale', (req, res) => {
    const replicas = req.body?.replicas;
    return journaled(
      req,
      res,
      { kind: 'write', action: 'workload.scale', target: `${req.params.kind}/${req.params.name}`, params: { replicas } },
      async () => {
        const ref = workloadRef(req);
        if (!Number.isInteger(replicas) || replicas < 0 || replicas > 100) throw new HttpError(400, 'replicas must be an integer between 0 and 100');
        await cluster.scale(nsOf(req), ref, replicas);
        return { ok: true };
      },
    );
  });

  nsApi.post('/workloads/:kind/:name/restart', (req, res) =>
    journaled(req, res, { kind: 'write', action: 'workload.restart', target: `${req.params.kind}/${req.params.name}` }, async () => {
      await cluster.restart(nsOf(req), workloadRef(req));
      return { ok: true };
    }),
  );

  // --- shell ------------------------------------------------------------------
  nsApi.post('/pods/:name/exec', (req, res) => {
    const command = typeof req.body?.command === 'string' ? req.body.command.trim() : '';
    const container = typeof req.body?.container === 'string' && req.body.container ? req.body.container : undefined;
    return journaled(
      req,
      res,
      { kind: 'shell', action: 'pod.exec', target: `pod/${req.params.name}`, params: { container, command } },
      async () => {
        const pod = name(req.params.name, 'pod name');
        if (container) name(container, 'container name');
        if (!command) throw new HttpError(400, 'command is required');
        if (command.length > 2000) throw new HttpError(400, 'command too long');
        if (cfg.execAllowlist.length > 0 && !cfg.execAllowlist.some((re) => re.test(command))) {
          throw new HttpError(403, 'command not allowed by KUBOPS_EXEC_ALLOWLIST');
        }
        return cluster.exec(nsOf(req), pod, container, command, { timeoutMs: cfg.execTimeoutMs, maxBytes: cfg.maxOutputBytes });
      },
      (r) => ({
        outcome: r.exitCode === 0 ? 'ok' : 'error',
        exitCode: r.exitCode,
        stdout: r.stdout,
        stderr: r.stderr,
        truncated: r.truncated,
        error: r.timedOut ? `timed out after ${cfg.execTimeoutMs} ms` : undefined,
      }),
    );
  });

  // --- journal ----------------------------------------------------------------
  api.get('/journal', (req, res) => {
    const kind = req.query.kind as JournalKind | undefined;
    res.json(
      journal.query({
        kind: kind && ['read', 'write', 'shell', 'auth'].includes(kind) ? kind : undefined,
        namespace: typeof req.query.namespace === 'string' && req.query.namespace ? req.query.namespace : undefined,
        user: typeof req.query.user === 'string' ? req.query.user : undefined,
        q: typeof req.query.q === 'string' ? req.query.q : undefined,
        before: req.query.before ? Number(req.query.before) : undefined,
        limit: req.query.limit ? Number(req.query.limit) : undefined,
      }),
    );
  });
  api.get('/journal/verify', (_req, res) => {
    res.json(journal.verify());
  });

  api.use((_req, res) => {
    res.status(404).json({ error: 'not found' });
  });
  api.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const { status, message } = describeError(err);
    res.status(status).json({ error: message });
  });

  app.use('/api', api);

  // --- frontend (single page app) -----------------------------------------------
  if (cfg.staticDir && existsSync(cfg.staticDir)) {
    const dir = resolve(cfg.staticDir);
    app.use(express.static(dir, { index: false, maxAge: '1h' }));
    app.get(/^(?!\/api\/).*/, (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile('index.html', { root: dir });
    });
  }

  return app;
}
