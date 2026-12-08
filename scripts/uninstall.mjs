import fs from 'node:fs';
import path from 'node:path';
import { agyPaths } from '../lib/paths.mjs';
import { disableLite } from '../lib/config.mjs';
import { setDebugFlag } from '../lib/shortcuts.mjs';

const argv = process.argv.slice(2);
const homeIdx = argv.indexOf('--home');
const paths = agyPaths(homeIdx >= 0 ? { home: argv[homeIdx + 1] } : {});
const skipShortcuts = argv.includes('--skip-shortcuts');

if (fs.existsSync(paths.configJson)) {
  const next = disableLite(JSON.parse(fs.readFileSync(paths.configJson, 'utf8')));
  const tmp = `${paths.configJson}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
  fs.renameSync(tmp, paths.configJson);
}

if (!skipShortcuts) {
  try {
    const state = JSON.parse(fs.readFileSync(path.join(paths.dataDir, 'launcher-state.json'), 'utf8'));
    await setDebugFlag(Array.isArray(state.added) ? state.added : [], false);
  } catch { /* no launcher state: nothing to revert */ }
}

fs.rmSync(paths.installDir, { recursive: true, force: true });
console.log('Đã gỡ Agy Lite. Có thể bật lại Powertools bằng cách đặt plugins.agy-powertools.enabled thành true, hoặc cài lại Powertools.');
