import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agyPaths } from '../lib/paths.mjs';
import { disableLite, backupAndWriteConfig } from '../lib/config.mjs';
import { emptyDir, LOCKED } from '../lib/fsutil.mjs';
import { revertShortcuts } from '../lib/shortcuts.mjs';

export async function main(argv, { runner, log = console.log, warn = console.error, fsImpl = fs } = {}) {
  const homeIdx = argv.indexOf('--home');
  if (homeIdx >= 0 && (!argv[homeIdx + 1] || argv[homeIdx + 1].startsWith('--'))) {
    warn('Thiếu đường dẫn sau --home');
    return 2;
  }
  const paths = agyPaths(homeIdx >= 0 ? { home: argv[homeIdx + 1] } : {});
  const skipShortcuts = argv.includes('--skip-shortcuts');
  let code = 0;

  if (fs.existsSync(paths.configJson)) {
    const next = disableLite(JSON.parse(fs.readFileSync(paths.configJson, 'utf8')));
    backupAndWriteConfig(fs, path, paths, next);
  }

  if (!skipShortcuts) {
    const { failed } = await revertShortcuts(paths.dataDir, runner);
    if (failed.length) {
      warn(`Cảnh báo: không gỡ được cờ debug khỏi các shortcut sau, hãy tự sửa:\n${failed.join('\n')}`);
      code = 1;
    }
  }

  emptyDir(fsImpl, path, paths.installDir);
  try {
    fsImpl.rmdirSync(paths.installDir);
  } catch (e) {
    if (e.code !== 'ENOENT') {
      if (!LOCKED.has(e.code)) throw e;
      warn(`Không xoá hết được thư mục plugin vì Antigravity đang chạy. Hãy đóng Antigravity rồi xoá: ${paths.installDir}`);
    }
  }
  log('Đã gỡ Agy Lite. Có thể bật lại Powertools bằng cách đặt plugins.agy-powertools.enabled thành true, hoặc cài lại Powertools.');
  return code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
