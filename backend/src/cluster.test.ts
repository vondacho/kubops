import { test } from 'node:test';
import assert from 'node:assert/strict';
import { podResources } from './cluster.js';

test('pod requests are summed; a limit is unknown as soon as one container has none', () => {
  const r = podResources([
    { name: 'app', resources: { requests: { cpu: '250m', memory: '256Mi' }, limits: { cpu: '1', memory: '512Mi' } } },
    { name: 'sidecar', resources: { requests: { cpu: '50m' }, limits: { memory: '64Mi' } } },
  ]);
  assert.deepEqual(r, { cpuRequest: 300, cpuLimit: null, memoryRequest: 256 * 2 ** 20, memoryLimit: 576 * 2 ** 20 });
  assert.deepEqual(podResources([{ name: 'bare' }]), { cpuRequest: null, cpuLimit: null, memoryRequest: null, memoryLimit: null });
});
