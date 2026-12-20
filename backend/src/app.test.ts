import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { createApp } from './app.js';
import type { Cluster, PodMetrics } from './cluster.js';
import type { MetricsHistory } from './metrics.js';
import { loadConfig } from './config.js';
import { Journal } from './journal.js';

const calls: string[] = [];
let metrics: PodMetrics = { available: true, pods: {} };
const fake: Cluster = {
  podMetrics: async () => metrics,
  listPods: async (ns) => [
    { name: `web-${ns}`, phase: 'Running', status: 'Running', ready: '1/1', restarts: 0, containers: ['web'], labels: {} },
  ],
  listWorkloads: async () => [],
  listEvents: async () => [],
  podLogs: async (_ns, pod) => `logs of ${pod}`,
  deletePod: async (ns, pod) => {
    calls.push(`delete ${ns}/${pod}`);
  },
  scale: async (ns, ref, n) => {
    calls.push(`scale ${ns} ${ref.kind}/${ref.name} ${n}`);
  },
  restart: async (_ns, ref) => {
    if (ref.name === 'forbidden') throw Object.assign(new Error('nope'), { code: 403, body: { message: 'RBAC says no' } });
    calls.push(`restart ${ref.name}`);
  },
  exec: async (_ns, _pod, _c, command) => ({ exitCode: command === 'false' ? 1 : 0, stdout: `ran ${command}`, stderr: '', truncated: false, timedOut: false }),
};

let file: string;
let journal: Journal;

function app(env: Record<string, string> = {}, history?: MetricsHistory) {
  return createApp(loadConfig({ KUBOPS_NAMESPACES: 'shop,payments', ...env }), fake, journal, history);
}

beforeEach(() => {
  file = join(mkdtempSync(join(tmpdir(), 'kubops-')), 'journal.jsonl');
  journal = new Journal(file, { echo: false });
  calls.length = 0;
  metrics = { available: true, pods: {} };
});

test('reads are journaled with the caller identity', async () => {
  const res = await request(app()).get('/api/ns/shop/pods').set('x-forwarded-user', 'alice');
  assert.equal(res.status, 200);
  assert.equal(res.body[0].name, 'web-shop');
  const [e] = journal.query();
  assert.equal(e.user, 'alice');
  assert.equal(e.kind, 'read');
  assert.equal(e.action, 'pods.list');
  assert.equal(e.api, 'GET /api/ns/shop/pods');
  assert.equal(e.namespace, 'shop');
});

test('a Tailscale login header identifies the caller', async () => {
  const res = await request(app({ KUBOPS_USER_HEADER: 'Tailscale-User-Login' }))
    .get('/api/ns/shop/pods')
    .set('Tailscale-User-Login', 'alice@example.com')
    .set('x-forwarded-user', 'mallory');
  assert.equal(res.status, 200);
  assert.equal(journal.query()[0].user, 'alice@example.com');
});

test('reads can be excluded from the journal', async () => {
  await request(app({ KUBOPS_JOURNAL_READS: 'false' })).get('/api/ns/shop/pods');
  assert.equal(journal.query().length, 0);
});

test('scale validates input and journals', async () => {
  const a = app();
  assert.equal((await request(a).post('/api/ns/shop/workloads/Deployment/web/scale').send({ replicas: -1 })).status, 400);
  assert.equal((await request(a).post('/api/ns/shop/workloads/Deployment/web/scale').send({ replicas: 3 })).status, 200);
  assert.deepEqual(calls, ['scale shop Deployment/web 3']);
  const [ok, bad] = journal.query({ kind: 'write' });
  assert.equal(ok.outcome, 'ok');
  assert.deepEqual(ok.params, { replicas: 3 });
  assert.equal(bad.outcome, 'error');
  assert.equal(bad.status, 400);
});

test('kubernetes 403 is reported and journaled as denied', async () => {
  const res = await request(app()).post('/api/ns/shop/workloads/Deployment/forbidden/restart');
  assert.equal(res.status, 403);
  assert.equal(res.body.error, 'RBAC says no');
  assert.equal(journal.query()[0].outcome, 'denied');
});

test('exec output and exit code are journaled', async () => {
  const res = await request(app()).post('/api/ns/shop/pods/web-1/exec').send({ command: 'false' });
  assert.equal(res.body.exitCode, 1);
  const [e] = journal.query({ kind: 'shell' });
  assert.equal(e.exitCode, 1);
  assert.equal(e.outcome, 'error');
  assert.deepEqual(e.params, { container: undefined, command: 'false' } as never);
  assert.equal(e.stdout, 'ran false');
});

test('exec allowlist denies other commands', async () => {
  const a = app({ KUBOPS_EXEC_ALLOWLIST: '^ls( |$)\n^env$' });
  assert.equal((await request(a).post('/api/ns/shop/pods/web-1/exec').send({ command: 'ls -la' })).status, 200);
  const res = await request(a).post('/api/ns/shop/pods/web-1/exec').send({ command: 'rm -rf /' });
  assert.equal(res.status, 403);
  assert.equal(journal.query()[0].outcome, 'denied');
});

test('token auth identifies users and journals rejections', async () => {
  const a = app({ KUBOPS_TOKENS: 'alice:s3cret,bob:other' });
  assert.equal((await request(a).get('/api/session')).status, 401);
  assert.equal((await request(a).get('/api/session').set('authorization', 'Bearer wrong')).status, 401);
  const res = await request(a).get('/api/session').set('authorization', 'Bearer other');
  assert.equal(res.body.user, 'bob');
  assert.equal(journal.query({ kind: 'auth' }).length, 2);
});

test('invalid names are rejected', async () => {
  const res = await request(app()).delete('/api/ns/shop/pods/..%2Fetc');
  assert.equal(res.status, 400);
  assert.deepEqual(calls, []);
});

test('journal is hash-chained, survives restart and detects tampering', async () => {
  const a = app();
  await request(a).delete('/api/ns/shop/pods/web-1');
  await request(a).post('/api/ns/shop/workloads/StatefulSet/db/restart');
  assert.deepEqual(journal.verify(), { ok: true, count: 2 });

  const reloaded = new Journal(file, { echo: false });
  reloaded.record({ user: 'x', kind: 'write', action: 'test', outcome: 'ok', durationMs: 0 });
  assert.deepEqual(reloaded.verify(), { ok: true, count: 3 });

  writeFileSync(file, readFileSync(file, 'utf8').replace('pod/web-1', 'pod/web-2'));
  assert.equal(reloaded.verify().ok, false);
});

test('journal query filters and paginates', async () => {
  for (let i = 0; i < 5; i++) journal.record({ user: i % 2 ? 'bob' : 'alice', kind: 'write', action: `a${i}`, outcome: 'ok', durationMs: 0 });
  const res = await request(app()).get('/api/journal?user=alice&limit=2');
  assert.deepEqual(res.body.map((e: { action: string }) => e.action), ['a4', 'a2']);
  const next = await request(app()).get(`/api/journal?user=alice&before=${res.body[1].seq}`);
  assert.deepEqual(next.body.map((e: { action: string }) => e.action), ['a0']);
});

test('namespaces: the session lists them, the first is the default', async () => {
  const res = await request(app()).get('/api/session');
  assert.equal(res.body.namespace, 'shop');
  assert.deepEqual(res.body.namespaces, ['shop', 'payments']);
  const res2 = await request(app({ KUBOPS_NAMESPACE: 'payments' })).get('/api/session');
  assert.deepEqual(res2.body.namespaces, ['payments', 'shop']);
});

test('namespaces: each call goes to the namespace in its URL', async () => {
  const a = app();
  assert.equal((await request(a).get('/api/ns/payments/pods')).body[0].name, 'web-payments');
  await request(a).delete('/api/ns/payments/pods/web-1');
  assert.deepEqual(calls, ['delete payments/web-1']);
  assert.equal(journal.query({ kind: 'write' })[0].namespace, 'payments');
});

test('namespaces: one that is not enabled is refused and journaled as denied', async () => {
  const res = await request(app()).post('/api/ns/kube-system/pods/etcd-0/exec').send({ command: 'id' });
  assert.equal(res.status, 403);
  assert.match(res.body.error, /not enabled/);
  assert.deepEqual(calls, []);
  const [e] = journal.query();
  assert.equal(e.outcome, 'denied');
  assert.equal(e.namespace, 'kube-system');
  assert.equal(e.action, 'pod.exec');
});

test('namespaces: the journal can be filtered by namespace', async () => {
  const a = app();
  await request(a).get('/api/ns/shop/pods');
  await request(a).get('/api/ns/payments/pods');
  const res = await request(a).get('/api/journal?namespace=payments');
  assert.deepEqual(res.body.map((e: { namespace: string }) => e.namespace), ['payments']);
});

test('namespaces: invalid names in the configuration are rejected at startup', () => {
  assert.throws(() => loadConfig({ KUBOPS_NAMESPACES: 'shop,Bad_Name' }), /invalid namespace/);
});

test('usage adds up each app\'s pods, matched by selector', async () => {
  const Mi = 2 ** 20;
  const res0 = (cpuLimit: number | null) => ({ cpuRequest: 100, cpuLimit, memoryRequest: 128 * Mi, memoryLimit: 256 * Mi });
  const cluster: Cluster = {
    ...fake,
    listWorkloads: async () => [
      { kind: 'Deployment', name: 'web', replicas: 2, ready: 2, updated: 2, available: 2, images: [], selector: { app: 'web' } },
      { kind: 'StatefulSet', name: 'db', replicas: 1, ready: 0, updated: 1, available: 0, images: [], selector: { app: 'db' } },
    ],
    listPods: async () => [
      { name: 'web-a', phase: 'Running', status: 'Running', ready: '1/1', restarts: 0, containers: ['web'], labels: { app: 'web', x: '1' }, resources: res0(500) },
      { name: 'web-b', phase: 'Running', status: 'Running', ready: '1/1', restarts: 0, containers: ['web'], labels: { app: 'web' }, resources: res0(500) },
      { name: 'db-0', phase: 'Running', status: 'CrashLoopBackOff', ready: '0/1', restarts: 3, containers: ['db'], labels: { app: 'db' }, resources: res0(null) },
      { name: 'job-x', phase: 'Running', status: 'Running', ready: '1/1', restarts: 0, containers: ['job'], labels: {} },
    ],
  };
  metrics = { available: true, pods: { 'web-a': { cpu: 40, memory: 100 * Mi }, 'web-b': { cpu: 60, memory: 120 * Mi }, 'job-x': { cpu: 5, memory: Mi } } };
  const res = await request(createApp(loadConfig({ KUBOPS_NAMESPACES: 'shop' }), cluster, journal)).get('/api/ns/shop/usage');
  assert.equal(res.status, 200);
  assert.equal(res.body.metrics, true);
  const [web, db] = res.body.workloads;
  assert.deepEqual(web, { kind: 'Deployment', name: 'web', pods: 2, cpu: 100, memory: 220 * Mi, cpuRequest: 200, cpuLimit: 1000, memoryRequest: 256 * Mi, memoryLimit: 512 * Mi });
  // no metrics for the crashing pod, and one container without a CPU limit means no limit
  assert.equal(db.cpu, null);
  assert.equal(db.cpuLimit, null);
  assert.equal(db.memoryLimit, 256 * Mi);
  assert.deepEqual(res.body.pods.find((p: { name: string }) => p.name === 'job-x'), { name: 'job-x', cpu: 5, memory: Mi, cpuRequest: null, cpuLimit: null, memoryRequest: null, memoryLimit: null });
  assert.equal(journal.query()[0].action, 'usage.read');
});

test('usage still answers without metrics-server', async () => {
  metrics = { available: false, reason: 'no metrics API (is metrics-server installed?)', pods: {} };
  const res = await request(app()).get('/api/ns/shop/usage');
  assert.equal(res.status, 200);
  assert.equal(res.body.metrics, false);
  assert.match(res.body.reason, /metrics-server/);
  assert.equal(res.body.pods[0].cpu, null);
});

test('history is 501 until Prometheus is configured, and checks its input', async () => {
  let res = await request(app()).get('/api/ns/shop/workloads/Deployment/web/history?range=1h');
  assert.equal(res.status, 501);
  assert.match(res.body.error, /KUBOPS_PROMETHEUS_URL/);
  assert.equal((await request(app()).get('/api/session')).body.history, false);

  const seen: string[] = [];
  const history: MetricsHistory = {
    history: async (ns, target, range) => {
      seen.push(`${ns} ${JSON.stringify(target)} ${range}`);
      return { range, step: 30, cpu: [[1, 2]], memory: [[1, 3]] };
    },
  };
  res = await request(app({}, history)).get('/api/ns/shop/workloads/Deployment/web/history?range=6h');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.cpu, [[1, 2]]);
  res = await request(app({}, history)).get('/api/ns/payments/pods/web-1/history');
  assert.equal(res.status, 200);
  assert.deepEqual(seen, ['shop {"kind":"Deployment","name":"web"} 6h', 'payments {"pod":"web-1"} 1h']);
  assert.equal((await request(app({}, history)).get('/api/session')).body.history, true);

  assert.equal((await request(app({}, history)).get('/api/ns/shop/pods/web-1/history?range=7d')).status, 400);
  assert.equal((await request(app({}, history)).get('/api/ns/shop/workloads/Job/x/history')).status, 400);
  assert.equal((await request(app({}, history)).get('/api/ns/kube-system/pods/x/history')).status, 403);
  const e = journal.query({ namespace: 'kube-system' })[0];
  assert.equal(e.action, 'usage.history');
  assert.equal(e.outcome, 'denied');
});
