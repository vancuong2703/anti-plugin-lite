import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { agyPaths } from '../../lib/paths.mjs';
import { createSettingsStore } from '../../lib/settings.mjs';
import { createRpc } from '../../lib/rpc.mjs';
import { createHost } from '../../lib/cdp.mjs';
import { buildSource } from '../../lib/bundle.mjs';

const root = new URL('../../', import.meta.url);
const paths = agyPaths();
const settings = createSettingsStore(paths.dataDir);
const version = JSON.parse(fs.readFileSync(new URL('plugin.json', root), 'utf8')).version;
const rendererFile = fileURLToPath(new URL('dist/renderer.js', root));
let rendererJs = null;

const host = createHost({
  portFile: paths.devToolsPortFile,
  getSource: () => {
    rendererJs ??= fs.readFileSync(rendererFile, 'utf8');
    return buildSource({ version, settings: settings.get(), rendererJs });
  },
  dispatch: createRpc({ settings, appData: paths.appData, dataDir: paths.dataDir, version }),
});

const shutdown = () => { host.stop(); process.exit(0); };
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
host.start();
