import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { probeExpression } from '../scripts/probe.mjs';

test('probe expression parses', () => {
  const expr = probeExpression();
  assert.equal(typeof expr, 'string');
  assert.doesNotThrow(() => new vm.Script(expr));
});

test('probe expression has no obvious mutators', () => {
  const expr = probeExpression();
  assert.ok(!expr.includes('.click('));
  assert.ok(!expr.includes('setAttribute('));
  assert.ok(!/dispatch\s*\(/.test(expr), 'dispatch( must not be called');
});
