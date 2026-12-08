import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { enableLite, disableLite } from '../lib/config.mjs';
import { planShortcuts } from '../lib/shortcuts.mjs';
import { agyPaths } from '../lib/paths.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

test('enableLite turns Powertools off and keeps other plugins', () => {
  const cfg = { plugins: { 'agy-powertools': { enabled: true }, canva: { enabled: true, x: 1 } } };
  const { config, changed } = enableLite(cfg);
  assert.deepEqual(changed, ['agy-powertools']);
  assert.equal(config.plugins['agy-powertools'].enabled, false);
  assert.deepEqual(config.plugins['agy-lite'], { enabled: true });
  assert.deepEqual(config.plugins.canva, cfg.plugins.canva);
  assert.equal(cfg.plugins['agy-powertools'].enabled, true);
});

test('enableLite without Powertools changes nothing else', () => {
  const { config, changed } = enableLite({});
  assert.deepEqual(changed, []);
  assert.deepEqual(config.plugins, { 'agy-lite': { enabled: true } });
});

test('disableLite removes only lite keys', () => {
  const cfg = {
    plugins: { 'agy-lite': { enabled: true }, canva: { enabled: true } },
    sidecars: { 'agy-lite/host': { a: 1 }, 'agy-powertools/inspector': { b: 2 } },
  };
  assert.deepEqual(disableLite(cfg), {
    plugins: { canva: { enabled: true } },
    sidecars: { 'agy-powertools/inspector': { b: 2 } },
  });
});

test('planShortcuts splits patch vs preexisting', () => {
  assert.deepEqual(planShortcuts([
    { path: 'a', isAntigravity: true, hasDebugFlag: false },
    { path: 'b', isAntigravity: true, hasDebugFlag: true },
    { path: 'c', isAntigravity: false, hasDebugFlag: false },
  ]), { toPatch: ['a'], preexisting: ['b'] });
});

test('install and uninstall against a temp home', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-lite-install-'));
  try {
    const p = agyPaths({ home, env: {} });
    fs.mkdirSync(path.dirname(p.configJson), { recursive: true });
    fs.writeFileSync(p.configJson, JSON.stringify({
      plugins: { 'agy-powertools': { enabled: true }, canva: { enabled: true } },
      sidecars: { 'agy-powertools/inspector': { schemaVersion: 1 } },
    }));
    const run = (script) => spawnSync(process.execPath, [path.join(root, 'scripts', script), '--home', home, '--skip-shortcuts'], { encoding: 'utf8' });

    const inst = run('install.mjs');
    assert.equal(inst.status, 0, inst.stderr);
    assert.match(inst.stdout, /Đã cài Agy Lite 0\.1\.0\. Hãy mở lại Antigravity\./);
    for (const f of ['plugin.json', 'dist/renderer.js', 'lib/paths.mjs', 'sidecars/host/main.mjs']) {
      assert.ok(fs.existsSync(path.join(p.installDir, f)), f);
    }
    assert.ok(!fs.existsSync(path.join(p.installDir, 'tests')));
    const sc = JSON.parse(fs.readFileSync(path.join(p.installDir, 'sidecars/host/sidecar.json'), 'utf8'));
    assert.equal(sc.command, 'node');
    assert.deepEqual(sc.args, ['main.mjs']);
    assert.equal(sc.restart_policy, 'always');
    assert.equal(sc.has_web_ui, false);
    assert.equal(sc.display_name, 'Agy Lite');
    assert.ok(fs.readdirSync(p.dataDir).some((n) => n.startsWith('config.json.bak-')));
    const cfg = JSON.parse(fs.readFileSync(p.configJson, 'utf8'));
    assert.equal(cfg.plugins['agy-powertools'].enabled, false);
    assert.equal(cfg.plugins['agy-lite'].enabled, true);

    const un = run('uninstall.mjs');
    assert.equal(un.status, 0, un.stderr);
    assert.ok(!fs.existsSync(p.installDir));
    const after = JSON.parse(fs.readFileSync(p.configJson, 'utf8'));
    assert.equal(after.plugins['agy-lite'], undefined);
    assert.deepEqual(after.plugins['agy-powertools'], { enabled: false });
    assert.ok(after.sidecars['agy-powertools/inspector']);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
