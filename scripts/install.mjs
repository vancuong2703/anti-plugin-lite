import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { agyPaths } from '../lib/paths.mjs';
import { enableLite, backupAndWriteConfig } from '../lib/config.mjs';
import { emptyDir } from '../lib/fsutil.mjs';
import { installShortcuts } from '../lib/shortcuts.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const FILES = [
  'plugin.json', 'LICENSE', 'NOTICE', 'mcp_config.json', 'hooks.json',
  'scripts/external-agent-mcp.mjs', 'scripts/fast-tools-mcp.mjs', 'scripts/session-start-hook.mjs',
  'scripts/dot-git-mcp.mjs', 'scripts/dot-review-mcp.mjs',
  'skills/external-subagent/SKILL.md', 'skills/dot-git-subagent/SKILL.md',
  'sidecars/host/main.mjs', 'sidecars/host/sidecar.json', 'dist/renderer.js',
];

export async function main(argv, { runner, log = console.log, warn = console.error } = {}) {
  const homeIdx = argv.indexOf('--home');
  if (homeIdx >= 0 && (!argv[homeIdx + 1] || argv[homeIdx + 1].startsWith('--'))) {
    warn('Thiếu đường dẫn sau --home');
    return 2;
  }
  const paths = agyPaths(homeIdx >= 0 ? { home: argv[homeIdx + 1] } : {});
  const skipShortcuts = argv.includes('--skip-shortcuts');
  const version = JSON.parse(fs.readFileSync(path.join(root, 'plugin.json'), 'utf8')).version;

  execFileSync(process.execPath, [path.join(root, 'scripts', 'build.mjs')], { stdio: 'inherit' });

  emptyDir(fs, path, paths.installDir);
  for (const f of FILES) {
    fs.mkdirSync(path.dirname(path.join(paths.installDir, f)), { recursive: true });
    fs.copyFileSync(path.join(root, f), path.join(paths.installDir, f));
  }
  fs.cpSync(path.join(root, 'lib'), path.join(paths.installDir, 'lib'), { recursive: true });

  fs.mkdirSync(paths.dataDir, { recursive: true });
  const config = fs.existsSync(paths.configJson) ? JSON.parse(fs.readFileSync(paths.configJson, 'utf8')) : {};
  const { config: next, changed } = enableLite(config);
  backupAndWriteConfig(fs, path, paths, next);
  if (changed.includes('agy-powertools')) log('Đã tắt agy-powertools (không chạy song song với Agy Lite).');

  if (!skipShortcuts) {
    const { skipped } = await installShortcuts(paths.dataDir, runner);
    if (skipped.length) warn(`Bỏ qua shortcut không hợp lệ:\n${skipped.join('\n')}`);
  }

  log(`Đã cài Agy Lite ${version}. Hãy mở lại Antigravity.`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
