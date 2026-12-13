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
    for (const f of ['plugin.json', 'mcp_config.json', 'hooks.json', 'scripts/external-agent-mcp.mjs', 'scripts/fast-tools-mcp.mjs', 'scripts/session-start-hook.mjs', 'scripts/dot-git-mcp.mjs', 'scripts/dot-review-mcp.mjs', 'skills/external-subagent/SKILL.md', 'skills/dot-git-subagent/SKILL.md', 'dist/renderer.js', 'lib/paths.mjs', 'lib/dot-git-jobs.mjs', 'lib/dot-git-ui-snapshot.mjs', 'sidecars/host/main.mjs']) {
      assert.ok(fs.existsSync(path.join(p.installDir, f)), f);
    }
    assert.ok(!fs.existsSync(path.join(p.installDir, 'tests')));
    const dotMcp = JSON.parse(fs.readFileSync(path.join(p.installDir, 'mcp_config.json'), 'utf8')).mcpServers['dot-git-mcp'];
    assert.equal(dotMcp.timeoutSeconds, 720);
    assert.equal(dotMcp.tools.dot_git_capture_ui.eager, false);
    assert.equal(dotMcp.tools.dot_git_subagent_run.background, 'always');
    assert.ok(dotMcp.tools.dot_git_list_jobs);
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

// ---- fix round 1: shortcut state, guards, uninstall backup/errors (fake runner, never real PowerShell) ----
import { installShortcuts, revertShortcuts, setDebugFlag, SET_SCRIPT, LIST_SCRIPT } from '../lib/shortcuts.mjs';
import { main as uninstallMain } from '../scripts/uninstall.mjs';
import { main as installMain } from '../scripts/install.mjs';

const tmpDirs = [];
const tmpDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-lite-sc-')); tmpDirs.push(d); return d; };
test.after(() => { for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true }); });
const listRunner = (infos, onSet = () => {}) => async (script, env) => {
  if (script === LIST_SCRIPT) return JSON.stringify(infos);
  onSet(env);
  return '';
};
const stateOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'launcher-state.json'), 'utf8'));

test('re-install keeps previously added shortcuts in added', async () => {
  const dir = tmpDir();
  try {
    fs.writeFileSync(path.join(dir, 'launcher-state.json'), JSON.stringify({ added: ['C:/a.lnk'], preexisting: [] }));
    const infos = [
      { path: 'C:/a.lnk', isAntigravity: true, hasDebugFlag: true },
      { path: 'C:/b.lnk', isAntigravity: true, hasDebugFlag: true },
      { path: 'C:/c.lnk', isAntigravity: true, hasDebugFlag: false },
    ];
    await installShortcuts(dir, listRunner(infos));
    assert.deepEqual(stateOf(dir), { added: ['C:/c.lnk', 'C:/a.lnk'], preexisting: ['C:/b.lnk'] });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('state is written before patching', async () => {
  const dir = tmpDir();
  try {
    const infos = [{ path: 'C:/a.lnk', isAntigravity: true, hasDebugFlag: false }];
    const runner = async (script) => {
      if (script === LIST_SCRIPT) return JSON.stringify(infos);
      throw new Error('PS_FAILED');
    };
    await assert.rejects(installShortcuts(dir, runner), /PS_FAILED/);
    assert.deepEqual(stateOf(dir).added, ['C:/a.lnk']);
    assert.ok(!fs.existsSync(path.join(dir, 'launcher-state.json.tmp')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('set script has guards and UTF-8 output; list script is UTF-8 too', () => {
  assert.match(SET_SCRIPT, /Test-Path -LiteralPath/);
  assert.match(SET_SCRIPT, /Antigravity\.exe/);
  assert.match(SET_SCRIPT, /OutputEncoding = \[Text\.Encoding\]::UTF8/);
  assert.match(LIST_SCRIPT, /OutputEncoding = \[Text\.Encoding\]::UTF8/);
});

test('setDebugFlag passes paths via env and reports skipped', async () => {
  let seen;
  const skipped = await setDebugFlag(['C:/x.lnk'], true, async (script, env) => { seen = env; return 'SKIPPED:C:/x.lnk\n'; });
  assert.deepEqual(JSON.parse(seen.AGY_LITE_PATHS), ['C:/x.lnk']);
  assert.deepEqual(skipped, ['C:/x.lnk']);
});

test('revertShortcuts only touches added and reports failures', async () => {
  const dir = tmpDir();
  try {
    fs.writeFileSync(path.join(dir, 'launcher-state.json'), JSON.stringify({ added: ['C:/a.lnk'], preexisting: ['C:/b.lnk'] }));
    let paths;
    await revertShortcuts(dir, async (s, env) => { paths = JSON.parse(env.AGY_LITE_PATHS); return ''; });
    assert.deepEqual(paths, ['C:/a.lnk']);
    const r = await revertShortcuts(dir, async () => { throw new Error('boom'); });
    assert.deepEqual(r.failed, ['C:/a.lnk']);
    assert.deepEqual(await revertShortcuts(tmpDir(), async () => { throw new Error('no call'); }), { failed: [], skipped: [] });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('uninstall backs up config, warns and exits 1 when the runner fails', async () => {
  const home = tmpDir();
  try {
    const p = agyPaths({ home, env: {} });
    fs.mkdirSync(path.dirname(p.configJson), { recursive: true });
    fs.mkdirSync(p.dataDir, { recursive: true });
    fs.mkdirSync(p.installDir, { recursive: true });
    const original = JSON.stringify({ plugins: { 'agy-lite': { enabled: true } } });
    fs.writeFileSync(p.configJson, original);
    fs.writeFileSync(path.join(p.dataDir, 'launcher-state.json'), JSON.stringify({ added: ['C:/a.lnk'], preexisting: [] }));
    const warns = [];
    const code = await uninstallMain(['--home', home], {
      runner: async () => { throw new Error('boom'); }, log: () => {}, warn: (m) => warns.push(m),
    });
    assert.equal(code, 1);
    assert.ok(warns.join(' ').includes('C:/a.lnk'));
    assert.ok(!fs.existsSync(p.installDir));
    assert.equal(JSON.parse(fs.readFileSync(p.configJson, 'utf8')).plugins['agy-lite'], undefined);
    const bak = fs.readdirSync(p.dataDir).find((n) => n.startsWith('config.json.bak-'));
    assert.ok(bak);
    assert.equal(fs.readFileSync(path.join(p.dataDir, bak), 'utf8'), original);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('install main with fake runner records state and passes env paths', async () => {
  const home = tmpDir();
  try {
    const p = agyPaths({ home, env: {} });
    const infos = [{ path: 'C:/a.lnk', isAntigravity: true, hasDebugFlag: false }];
    let set;
    const code = await installMain(['--home', home], { runner: listRunner(infos, (e) => { set = e; }), log: () => {}, warn: () => {} });
    assert.equal(code, 0);
    assert.deepEqual(stateOf(p.dataDir), { added: ['C:/a.lnk'], preexisting: [] });
    assert.deepEqual(JSON.parse(set.AGY_LITE_PATHS), ['C:/a.lnk']);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

// ---- locked plugin folder (Windows: sidecar cwd) ----
import { emptyDir } from '../lib/fsutil.mjs';

test('reinstall over an existing installDir drops stale files and keeps sidecars/host', async () => {
  const home = tmpDir();
  try {
    const p = agyPaths({ home, env: {} });
    fs.mkdirSync(path.join(p.installDir, 'sidecars', 'host'), { recursive: true });
    fs.writeFileSync(path.join(p.installDir, 'old.txt'), 'x');
    fs.writeFileSync(path.join(p.installDir, 'sidecars', 'host', 'stale.mjs'), 'x');
    const code = await installMain(['--home', home, '--skip-shortcuts'], { log: () => {}, warn: () => {} });
    assert.equal(code, 0);
    assert.ok(!fs.existsSync(path.join(p.installDir, 'old.txt')));
    assert.ok(!fs.existsSync(path.join(p.installDir, 'sidecars', 'host', 'stale.mjs')));
    assert.ok(fs.existsSync(path.join(p.installDir, 'sidecars', 'host', 'main.mjs')));
    assert.ok(fs.existsSync(path.join(p.installDir, 'plugin.json')));
    assert.ok(fs.statSync(path.join(p.installDir, 'sidecars', 'host')).isDirectory());
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('emptyDir deletes files but tolerates a locked directory', () => {
  const dir = tmpDir();
  try {
    fs.mkdirSync(path.join(dir, 'sidecars', 'host'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
    fs.writeFileSync(path.join(dir, 'sidecars', 'host', 'b.mjs'), 'x');
    const locked = (e) => Object.assign(new Error('locked'), { code: e });
    const fakeFs = {
      readdirSync: (d) => fs.readdirSync(d),
      lstatSync: (d) => fs.lstatSync(d),
      rmdirSync: () => { throw locked('EPERM'); },
      rmSync: (f, o) => {
        if (fs.lstatSync(f).isDirectory()) throw locked('EBUSY');
        fs.rmSync(f, o);
      },
    };
    assert.doesNotThrow(() => emptyDir(fakeFs, path, dir));
    assert.ok(!fs.existsSync(path.join(dir, 'a.txt')));
    assert.ok(!fs.existsSync(path.join(dir, 'sidecars', 'host', 'b.mjs')));
    assert.ok(fs.statSync(path.join(dir, 'sidecars', 'host')).isDirectory());
    assert.throws(() => emptyDir({ ...fakeFs, rmdirSync: () => { throw locked('EACCES'); } }, path, dir), /locked/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('emptyDir skips a locked file (EBUSY) and still deletes the others', () => {
  const dir = tmpDir();
  try {
    fs.writeFileSync(path.join(dir, 'locked.log'), 'x');
    fs.writeFileSync(path.join(dir, 'b.txt'), 'x');
    const fakeFs = {
      readdirSync: (d) => fs.readdirSync(d),
      lstatSync: (d) => fs.lstatSync(d),
      rmdirSync: (d) => fs.rmdirSync(d),
      rmSync: (f, o) => {
        if (f.endsWith('locked.log')) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        fs.rmSync(f, o);
      },
    };
    assert.doesNotThrow(() => emptyDir(fakeFs, path, dir));
    assert.ok(fs.existsSync(path.join(dir, 'locked.log')));
    assert.ok(!fs.existsSync(path.join(dir, 'b.txt')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('uninstall warns with the path and keeps the exit code when installDir is locked', async () => {
  const run = async (locked) => {
    const home = tmpDir();
    try {
      const p = agyPaths({ home, env: {} });
      fs.mkdirSync(p.installDir, { recursive: true });
      fs.writeFileSync(path.join(p.installDir, 'locked.log'), 'x');
      const fsImpl = {
        readdirSync: (d) => fs.readdirSync(d),
        lstatSync: (d) => fs.lstatSync(d),
        rmSync: (f, o) => {
          if (locked && f.endsWith('locked.log')) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
          fs.rmSync(f, o);
        },
        rmdirSync: (d) => {
          if (locked) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
          fs.rmdirSync(d);
        },
      };
      const warns = [];
      const code = await uninstallMain(['--home', home, '--skip-shortcuts'], { log: () => {}, warn: (m) => warns.push(m), fsImpl });
      return { code, warns, installDir: p.installDir };
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
  };
  const ok = await run(false);
  const bad = await run(true);
  assert.equal(bad.code, ok.code);
  assert.equal(ok.warns.length, 0);
  assert.equal(bad.warns.length, 1);
  assert.match(bad.warns[0], /Antigravity đang chạy/);
  assert.ok(bad.warns[0].includes(bad.installDir));
});

test('bare --home (no value or flag-like value) exits 2 with a Vietnamese message, no fallback to the real home', async () => {
  for (const [name, main] of [['install', installMain], ['uninstall', uninstallMain]]) {
    for (const argv of [['--home'], ['--home', '--skip-shortcuts']]) {
      const warns = [];
      const code = await main(argv, { log: () => {}, warn: (m) => warns.push(m) });
      assert.equal(code, 2, `${name} ${argv.join(' ')}`);
      assert.deepEqual(warns, ['Thiếu đường dẫn sau --home']);
    }
  }
});
