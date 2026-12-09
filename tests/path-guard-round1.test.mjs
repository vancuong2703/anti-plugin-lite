import test from 'node:test';
import assert from 'node:assert/strict';
import { createPathGuard } from '../lib/path-guard.mjs';

const W = (s) => s.replace(/\//g, '\\');

test('N-m2: UNC paths other than WSL shares are refused; credential folders are protected', { skip: process.platform !== 'win32' }, () => {
  const g = createPathGuard({ home: W('C:/Users/u'), env: { APPDATA: W('C:/Users/u/AppData/Roaming'), LOCALAPPDATA: W('C:/Users/u/AppData/Local') } });
  const startupViaShare = '\\\\localhost\\C$\\Users\\u\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup';
  assert.equal(g.deniedWorkdir(startupViaShare), 'unc');
  assert.equal(g.deniedPath(startupViaShare + '\\x.cmd'), 'unc');
  assert.equal(g.deniedWorkdir('\\\\?\\UNC\\host\\share\\x'), 'unc');
  assert.equal(g.deniedPath('\\\\fileserver\\share\\doc.pdf'), 'unc');
  assert.equal(g.deniedWorkdir('\\\\wsl$\\Ubuntu\\home\\u\\proj'), '');
  assert.equal(g.deniedPath('\\\\wsl.localhost\\Ubuntu\\home\\u\\a.txt'), '');
  for (const p of ['.ssh/id_ed25519', '.aws/credentials', '.config/gh/hosts.yml', '.git-credentials', 'Documents/WindowsPowerShell/profile.ps1', 'Documents/PowerShell/x.ps1']) {
    assert.equal(g.deniedPath(W(`C:/Users/u/${p}`)), 'protected', p);
  }
  assert.ok(g.deniedWorkdir(W('C:/Users/u/.ssh')));
  assert.equal(g.deniedPath(W('C:/Users/u/Documents/notes.txt')), '');
});
