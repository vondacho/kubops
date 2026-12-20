import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrometheusHistory, historyQueries, podPattern, stepFor } from './metrics.js';

const requests: { url: URL; auth?: string }[] = [];
let reply: (req: IncomingMessage) => { status: number; body: unknown; delayMs?: number } = () => ({ status: 200, body: {} });
const server = createServer((req, res) => {
  const url = new URL(req.url!, 'http://x');
  requests.push({ url, auth: req.headers.authorization });
  const r = reply(req);
  setTimeout(() => {
    res.writeHead(r.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(r.body));
  }, r.delayMs ?? 0);
});
await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/prom`;
after(() => server.close());

test('pod patterns follow Deployment and StatefulSet pod naming', () => {
  assert.equal(podPattern({ kind: 'Deployment', name: 'orders' }), 'orders-[a-z0-9]+-[a-z0-9]{5}');
  assert.equal(podPattern({ kind: 'StatefulSet', name: 'redis' }), 'redis-[0-9]+');
  assert.equal(podPattern({ pod: 'web.v2-0' }), 'web\\\\.v2-0');
  const re = (p: string) => new RegExp(`^${p.replace(/\\\\/g, '\\')}$`);
  assert.ok(re(podPattern({ kind: 'Deployment', name: 'orders' })).test('orders-5d8f7c9b4-x2k9q'));
  assert.ok(!re(podPattern({ kind: 'Deployment', name: 'orders' })).test('orders-v2-5d8f7c9b4-x2k9q'));
  assert.ok(re(podPattern({ kind: 'StatefulSet', name: 'redis' })).test('redis-12'));
  assert.ok(!re(podPattern({ kind: 'StatefulSet', name: 'redis' })).test('redis-cache-0'));
});

test('queries use the cAdvisor series of the namespace', () => {
  const q = historyQueries('shop', { kind: 'Deployment', name: 'orders' }, 30);
  assert.equal(q.cpu, 'sum(rate(container_cpu_usage_seconds_total{namespace="shop",pod=~"orders-[a-z0-9]+-[a-z0-9]{5}",container!="",container!="POD"}[300s]))');
  assert.equal(q.memory, 'sum(container_memory_working_set_bytes{namespace="shop",pod=~"orders-[a-z0-9]+-[a-z0-9]{5}",container!="",container!="POD"})');
  assert.deepEqual([stepFor('1h'), stepFor('6h'), stepFor('24h')], [30, 180, 720]);
});

test('history reads both series from query_range, with the token', async () => {
  requests.length = 0;
  reply = (req) => {
    const q = new URL(req.url!, 'http://x').searchParams.get('query')!;
    const v = q.startsWith('sum(rate') ? '0.25' : '134217728';
    return { status: 200, body: { status: 'success', data: { resultType: 'matrix', result: [{ metric: {}, values: [[1000, v], [1030, 'NaN']] }] } } };
  };
  const dir = mkdtempSync(join(tmpdir(), 'kubops-'));
  writeFileSync(join(dir, 'token'), 'secret-token\n');
  const h = await new PrometheusHistory(base, join(dir, 'token')).history('shop', { kind: 'StatefulSet', name: 'redis' }, '6h');
  assert.deepEqual(h, { range: '6h', step: 180, cpu: [[1000, 250]], memory: [[1000, 134217728]] });
  assert.equal(requests.length, 2);
  const r = requests[0];
  assert.equal(r.url.pathname, '/prom/api/v1/query_range');
  assert.equal(r.auth, 'Bearer secret-token');
  assert.equal(r.url.searchParams.get('step'), '180');
  assert.equal(Number(r.url.searchParams.get('end')) - Number(r.url.searchParams.get('start')), 6 * 3600);
});

test('Prometheus errors and timeouts become 502 and 504', async () => {
  reply = () => ({ status: 400, body: { status: 'error', error: 'parse error' } });
  await assert.rejects(new PrometheusHistory(base).history('shop', { pod: 'a' }, '1h'), (e: Error & { code?: number }) => e.code === 502 && /parse error/.test(e.message));
  reply = () => ({ status: 200, body: { status: 'success', data: { result: [] } }, delayMs: 300 });
  await assert.rejects(new PrometheusHistory(base, undefined, 50).history('shop', { pod: 'a' }, '1h'), (e: Error & { code?: number }) => e.code === 504);
  await assert.rejects(new PrometheusHistory('http://127.0.0.1:1').history('shop', { pod: 'a' }, '1h'), (e: Error & { code?: number }) => e.code === 502);
});

test('no data is an empty series, not an error', async () => {
  reply = () => ({ status: 200, body: { status: 'success', data: { result: [] } } });
  const h = await new PrometheusHistory(base).history('shop', { pod: 'a' }, '1h');
  assert.deepEqual([h.cpu, h.memory], [[], []]);
});
