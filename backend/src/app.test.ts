import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { createApp } from './app.js';
import type { Cluster } from './cluster.js';
import { loadConfig } from './config.js';
import { Journal } from './journal.js';

const calls: string[] = [];
const fake: Cluster = {
  namespace: 'shop',
  listPods: async () => [
    { name: 'web-1', phase: 'Running', status: 'Running', ready: '1/1', restarts: 0, containers: ['web'], labels: {} },
  ],
  listWorkloads: async () => [],
  listEvents: async () => [],
  podLogs: async (pod) => `logs of ${pod}`,
  deletePod: async (pod) => {
    calls.push(`delete ${pod}`);
  },
  scale: async (ref, n) => {
    calls.push(`scale ${ref.kind}/${ref.name} ${n}`);
  },
  restart: async (ref) => {
    if (ref.name === 'forbidden') throw Object.assign(new Error('nope'), { code: 403, body: { message: 'RBAC says no' } });
    calls.push(`restart ${ref.name}`);
  },
  exec: async (_pod, _c, command) => ({ exitCode: command === 'false' ? 1 : 0, stdout: `ran ${command}`, stderr: '', truncated: false, timedOut: false }),
};

let file: string;
let journal: Journal;

function app(env: Record<string, string> = {}) {
  return createApp(loadConfig({ KUBOPS_NAMESPACE: 'shop', ...env }), fake, journal);
}

beforeEach(() => {
  file = join(mkdtempSync(join(tmpdir(), 'kubops-')), 'journal.jsonl');
  journal = new Journal(file, { echo: false });
  calls.length = 0;
});

test('reads are journaled with the caller identity', async () => {
  const res = await request(app()).get('/api/pods').set('x-forwarded-user', 'alice');
  assert.equal(res.status, 200);
  assert.equal(res.body[0].name, 'web-1');
  const [e] = journal.query();
  assert.equal(e.user, 'alice');
  assert.equal(e.kind, 'read');
  assert.equal(e.action, 'pods.list');
  assert.equal(e.api, 'GET /api/pods');
});

test('reads can be excluded from the journal', async () => {
  await request(app({ KUBOPS_JOURNAL_READS: 'false' })).get('/api/pods');
  assert.equal(journal.query().length, 0);
});

test('scale validates input and journals', async () => {
  const a = app();
  assert.equal((await request(a).post('/api/workloads/Deployment/web/scale').send({ replicas: -1 })).status, 400);
  assert.equal((await request(a).post('/api/workloads/Deployment/web/scale').send({ replicas: 3 })).status, 200);
  assert.deepEqual(calls, ['scale Deployment/web 3']);
  const [ok, bad] = journal.query({ kind: 'write' });
  assert.equal(ok.outcome, 'ok');
  assert.deepEqual(ok.params, { replicas: 3 });
  assert.equal(bad.outcome, 'error');
  assert.equal(bad.status, 400);
});

test('kubernetes 403 is reported and journaled as denied', async () => {
  const res = await request(app()).post('/api/workloads/Deployment/forbidden/restart');
  assert.equal(res.status, 403);
  assert.equal(res.body.error, 'RBAC says no');
  assert.equal(journal.query()[0].outcome, 'denied');
});

test('exec output and exit code are journaled', async () => {
  const res = await request(app()).post('/api/pods/web-1/exec').send({ command: 'false' });
  assert.equal(res.body.exitCode, 1);
  const [e] = journal.query({ kind: 'shell' });
  assert.equal(e.exitCode, 1);
  assert.equal(e.outcome, 'error');
  assert.deepEqual(e.params, { container: undefined, command: 'false' } as never);
  assert.equal(e.stdout, 'ran false');
});

test('exec allowlist denies other commands', async () => {
  const a = app({ KUBOPS_EXEC_ALLOWLIST: '^ls( |$)\n^env$' });
  assert.equal((await request(a).post('/api/pods/web-1/exec').send({ command: 'ls -la' })).status, 200);
  const res = await request(a).post('/api/pods/web-1/exec').send({ command: 'rm -rf /' });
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
  const res = await request(app()).delete('/api/pods/..%2Fetc');
  assert.equal(res.status, 400);
  assert.deepEqual(calls, []);
});

test('journal is hash-chained, survives restart and detects tampering', async () => {
  const a = app();
  await request(a).delete('/api/pods/web-1');
  await request(a).post('/api/workloads/StatefulSet/db/restart');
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
