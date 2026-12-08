import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { agyPaths } from '../lib/paths.mjs';

const env = { APPDATA: 'C:/A', LOCALAPPDATA: 'C:/L' };
const fwd = (p) => path.normalize(p).split(path.sep).join('/');

test('paths derive from home and env', () => {
  const p = agyPaths({ home: 'C:/H', env });
  assert.equal(path.normalize(p.devToolsPortFile), path.normalize('C:/A/Antigravity/DevToolsActivePort'));
  assert.equal(path.normalize(p.agyCli), path.normalize('C:/L/agy/bin/agy.exe'));
  assert.ok(fwd(p.installDir).endsWith('.gemini/config/plugins/agy-lite'));
  assert.ok(fwd(p.dataDir).endsWith('.gemini/antigravity/plugin_data/agy-lite'));
  assert.ok(fwd(p.appData).endsWith('.gemini/antigravity'));
  assert.ok(fwd(p.conversationsDir).endsWith('.gemini/antigravity/conversations'));
  assert.ok(fwd(p.brainDir).endsWith('.gemini/antigravity/brain'));
  assert.ok(fwd(p.configJson).startsWith(fwd(p.gemini)));
});

test('ANTIGRAVITY_APP_DATA_DIR overrides appData', () => {
  const p = agyPaths({ home: 'C:/H', env: { ...env, ANTIGRAVITY_APP_DATA_DIR: 'D:/X' } });
  assert.equal(path.normalize(p.appData), path.normalize('D:/X'));
  assert.equal(path.normalize(p.conversationsDir), path.normalize('D:/X/conversations'));
});
