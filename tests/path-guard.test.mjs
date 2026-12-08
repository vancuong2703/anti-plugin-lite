import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPathGuard, isInside, realpathLoose } from '../lib/path-guard.mjs';

const W = (s) => s.replace(/\//g, '\\');

test('isInside is lexical and case-insensitive on Windows', () => {
  assert.ok(isInside(W('C:/a/b'), W('C:/a/b/c.txt')));
  assert.ok(isInside(W('C:/a/b'), W('C:/a/b')));
  assert.ok(!isInside(W('C:/a/b'), W('C:/a/bc')));
  assert.ok(!isInside(W('C:/a/b'), W('C:/a')));
  if (process.platform === 'win32') assert.ok(isInside(W('C:/A/B'), W('c:/a/b/x')));
});

test('realpathLoose resolves the nearest existing parent for new files', (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-pg-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const real = fs.realpathSync.native(d);
  assert.equal(realpathLoose(path.join(d, 'x', 'y.txt')), path.join(real, 'x', 'y.txt'));
});

test('createPathGuard denies roots, profile/AppData ancestors and protected trees', { skip: process.platform !== 'win32' }, () => {
  const home = W('C:/Users/u');
  const env = { APPDATA: W('C:/Users/u/AppData/Roaming'), LOCALAPPDATA: W('C:/Users/u/AppData/Local') };
  const g = createPathGuard({
    home, env,
    dataDir: W('C:/Users/u/.gemini/antigravity/plugin_data/agy-lite'),
    allowInside: [W('C:/Users/u/.gemini/antigravity/brain')],
  });
  for (const bad of ['C:/', 'D:/', 'C:/Users', 'C:/Users/u', 'C:/Users/u/AppData/Roaming', 'C:/Users/u/AppData/Local',
    'C:/Users/u/AppData', 'C:/Users/u/.gemini', 'C:/Users/u/.gemini/antigravity/brain',
    'C:/Users/u/AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup']) {
    assert.ok(g.deniedWorkdir(W(bad)), bad);
  }
  for (const ok of ['C:/Users/u/code/proj', 'D:/work/x', 'C:/Users/u/AppData/Local/Temp/proj']) {
    assert.equal(g.deniedWorkdir(W(ok)), '', ok);
  }
  assert.ok(g.deniedPath(W('C:/Users/u/.gemini/oauth_creds.json')));
  assert.ok(g.deniedPath(W('C:/Users/u/.gemini/antigravity/plugin_data/agy-lite/ai-providers.json')));
  assert.ok(g.deniedPath(W('C:/Users/u/AppData/Roaming/Microsoft/Credentials/x')));
  assert.equal(g.deniedPath(W('C:/Users/u/.gemini/antigravity/brain/c1/task.md')), '');
  assert.equal(g.deniedPath(W('C:/Users/u/code/proj/a.txt')), '');
});
