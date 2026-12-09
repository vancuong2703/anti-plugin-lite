import test from 'node:test';
import assert from 'node:assert/strict';
import { createRpcClient, APPROVAL_RPC_TIMEOUT_MS, APPROVAL_METHODS } from '../renderer/core/rpc.js';

test('approval-capable RPCs wait 130 s by default; others keep the client timeout (I2)', async () => {
  assert.equal(APPROVAL_RPC_TIMEOUT_MS, 130_000);
  assert.deepEqual([...APPROVAL_METHODS].sort(), ['external.run', 'file.attach', 'file.openWith', 'file.reveal', 'import.apply', 'import.pickFile', 'providers.upsert', 'settings.set']);
  const timers = [];
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms) => { timers.push(ms); return realSetTimeout(() => {}, 0); };
  try {
    const rpc = createRpcClient({ host: () => {}, timeoutMs: 15_000 });
    for (const m of APPROVAL_METHODS) rpc.call(m, {}).catch(() => {});
    rpc.call('health').catch(() => {});
    rpc.call('settings.set', {}, { timeoutMs: 5_000 }).catch(() => {});
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
  assert.deepEqual(timers, [130_000, 130_000, 130_000, 130_000, 130_000, 130_000, 130_000, 130_000, 15_000, 5_000]);
});
