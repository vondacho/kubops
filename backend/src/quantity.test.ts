import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCpu, parseMemory } from './quantity.js';

test('CPU quantities become millicores', () => {
  assert.equal(parseCpu('250m'), 250);
  assert.equal(parseCpu('1'), 1000);
  assert.equal(parseCpu('1.5'), 1500);
  assert.equal(parseCpu('123456789n'), 123);
  assert.equal(parseCpu('2500u'), 3);
  assert.equal(parseCpu(2), 2000);
});

test('memory quantities become bytes', () => {
  assert.equal(parseMemory('128Mi'), 128 * 2 ** 20);
  assert.equal(parseMemory('1Gi'), 2 ** 30);
  assert.equal(parseMemory('123456Ki'), 123456 * 1024);
  assert.equal(parseMemory('1G'), 1e9);
  assert.equal(parseMemory('500k'), 500_000);
  assert.equal(parseMemory('1e3'), 1000);
  assert.equal(parseMemory('4096'), 4096);
});

test('unknown formats are rejected', () => {
  assert.throws(() => parseMemory('12XB'), /invalid quantity/);
  assert.throws(() => parseCpu('abc'), /invalid quantity/);
});
