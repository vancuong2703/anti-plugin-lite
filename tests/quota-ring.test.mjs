import { test } from 'node:test';
import assert from 'node:assert/strict';
import { quotaRingColor } from '../renderer/features/quota.js';

test('quotaRingColor: base colour above 20%, orange <=20, red <=10', () => {
  const base = '#22c55e';
  assert.equal(quotaRingColor(100, base), base);
  assert.equal(quotaRingColor(21, base), base);
  assert.equal(quotaRingColor(20, base), '#f59e0b');
  assert.equal(quotaRingColor(11, base), '#f59e0b');
  assert.equal(quotaRingColor(10, base), '#ef4444');
  assert.equal(quotaRingColor(0, base), '#ef4444');
  assert.equal(quotaRingColor(null, base), base);
  assert.equal(quotaRingColor(undefined, base), base);
});
