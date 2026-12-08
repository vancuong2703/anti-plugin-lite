import test from 'node:test';
import assert from 'node:assert/strict';
import { formatTokens, formatUsd } from '../renderer/core/format.js';

test('formatTokens', () => {
  assert.equal(formatTokens(999), '999');
  assert.equal(formatTokens(12345), '12.3K');
  assert.equal(formatTokens(1234567), '1.23M');
  assert.equal(formatTokens(null), '–');
  assert.equal(formatTokens(999999), '1.00M');
  assert.equal(formatTokens(999949), '999.9K');
});

test('formatUsd', () => {
  assert.equal(formatUsd(0.1234), '~$0.12');
  assert.equal(formatUsd(0.004), '~$0.004');
  assert.equal(formatUsd(null), '');
});
