import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { agyPaths } from '../lib/paths.mjs';
import { enableLite } from '../lib/config.mjs';
import { planShortcuts, listShortcutInfos, setDebugFlag } from '../lib/shortcuts.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const argv = process.argv.slice(2);
const homeIdx = argv.indexOf('--home');
const home = homeIdx >= 0 ? argv[homeIdx + 1] : undefined;
const skipShortcuts = argv.includes('--skip-shortcuts');
const paths = agyPaths(home ? { home } : {});
const version = JSON.parse(fs.readFileSync(path.join(root, 'plugin.json'), 'utf8')).version;

execFileSync(process.execPath, [path.join(root, 'scripts', 'build.mjs')], { stdio: 'inherit' });

const FILES = ['plugin.json', 'LICENSE', 'NOTICE', 'sidecars/host/main.mjs', 'sidecars/host/sidecar.json', 'dist/renderer.js'];
fs.rmSync(paths.installDir, { recursive: true, force: true });
for (const f of FILES) {
  fs.mkdirSync(path.dirname(path.join(paths.installDir, f)), { recursive: true });
  fs.copyFileSync(path.join(root, f), path.join(paths.installDir, f));
}
fs.cpSync(path.join(root, 'lib'), path.join(paths.installDir, 'lib'), { recursive: true });

fs.mkdirSync(paths.dataDir, { recursive: true });
let config = {};
if (fs.existsSync(paths.configJson)) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  fs.copyFileSync(paths.configJson, path.join(paths.dataDir, `config.json.bak-${stamp}`));
  config = JSON.parse(fs.readFileSync(paths.configJson, 'utf8'));
}
const { config: next, changed } = enableLite(config);
fs.mkdirSync(path.dirname(paths.configJson), { recursive: true });
const tmp = `${paths.configJson}.tmp`;
fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
fs.renameSync(tmp, paths.configJson);
if (changed.includes('agy-powertools')) console.log('Đã tắt agy-powertools (không chạy song song với Agy Lite).');

if (!skipShortcuts) {
  const { toPatch, preexisting } = planShortcuts(await listShortcutInfos());
  await setDebugFlag(toPatch, true);
  fs.writeFileSync(path.join(paths.dataDir, 'launcher-state.json'), JSON.stringify({ added: toPatch, preexisting }, null, 2));
}

console.log(`Đã cài Agy Lite ${version}. Hãy mở lại Antigravity.`);
