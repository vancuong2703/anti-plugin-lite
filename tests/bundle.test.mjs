import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { buildSource } from '../lib/bundle.mjs';

const ctx = (origin = 'https://127.0.0.1:1234') => {
  const g = { location: { origin }, runs: 0 };
  g.window = g; g.top = g; g.globalThis = g;
  return vm.createContext(g);
};
const body = 'globalThis.runs++; globalThis.__agyLite = { version: globalThis.__agyLiteVersion };';
const settings = { enabled: true, outline: false };

test('body runs once per version', () => {
  const c = ctx();
  const src = buildSource({ version: '1.0.0', settings, rendererJs: body });
  vm.runInContext(src, c); vm.runInContext(src, c);
  assert.equal(c.runs, 1);
  vm.runInContext(buildSource({ version: '1.0.1', settings, rendererJs: body }), c);
  assert.equal(c.runs, 2);
});

test('pending flag blocks second evaluate even if body sets nothing', () => {
  const c = ctx();
  const src = buildSource({ version: '1', settings, rendererJs: 'globalThis.runs++;' });
  vm.runInContext(src, c); vm.runInContext(src, c);
  assert.equal(c.runs, 1);
});

test('initial settings embedded; skipped in iframes and foreign origins', () => {
  const c = ctx();
  vm.runInContext(buildSource({ version: '1', settings, rendererJs: body }), c);
  assert.deepEqual(JSON.parse(JSON.stringify(c.__agyLiteInitialSettings)), settings);
  const frame = ctx(); frame.top = {};
  vm.runInContext(buildSource({ version: '1', settings, rendererJs: body }), frame);
  assert.equal(frame.runs, 0);
  const other = ctx('plugin://x');
  vm.runInContext(buildSource({ version: '1', settings, rendererJs: body }), other);
  assert.equal(other.runs, 0);
  const httpLoop = ctx('http://127.0.0.1:63292');
  vm.runInContext(buildSource({ version: '1', settings, rendererJs: body }), httpLoop);
  assert.equal(httpLoop.runs, 1);
});
