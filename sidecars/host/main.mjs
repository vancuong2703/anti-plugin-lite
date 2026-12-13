import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { agyPaths } from '../../lib/paths.mjs';
import { createSettingsStore } from '../../lib/settings.mjs';
import { createRpc } from '../../lib/rpc.mjs';
import { createDotGitJobsStore } from '../../lib/dot-git-jobs.mjs';
import { getDotGitStatus } from '../../scripts/dot-git-mcp.mjs';
import { createHost } from '../../lib/cdp.mjs';
import { buildSource } from '../../lib/bundle.mjs';
import { createApprovalBroker } from '../../lib/approval.mjs';
import { confirmNative } from '../../lib/confirm.mjs';

const root = new URL('../../', import.meta.url);
const paths = agyPaths();
const settings = createSettingsStore(paths.dataDir);
const dotGitJobs = createDotGitJobsStore(paths.dataDir);
const version = JSON.parse(fs.readFileSync(new URL('plugin.json', root), 'utf8')).version;
const rendererFile = fileURLToPath(new URL('dist/renderer.js', root));
let rendererJs = null;

// Approvals: in-app card in the hub page (isolated world, lib/cdp.mjs) first, native dialog as
// fallback. `host` is assigned below; showInApp is only called later, from an RPC.
const approval = createApprovalBroker({
  showInApp: (request) => host.showInApp(request),
  nativeConfirm: confirmNative,
});

const host = createHost({
  portFile: paths.devToolsPortFile,
  getSource: () => {
    rendererJs ??= fs.readFileSync(rendererFile, 'utf8');
    return buildSource({ version, settings: settings.get(), rendererJs });
  },
  dispatch: createRpc({ settings, appData: paths.appData, dataDir: paths.dataDir, projectsDir: paths.projectsDir, configJson: paths.configJson, version, deps: { approval, dotGitJobs, dotGitStatus: () => getDotGitStatus({ settingsStore: settings }) } }),
});

// Last-resort guard (I7): a failed launch or a stray rejection is logged, never fatal.
const logFatal = (kind) => (e) => {
  try { process.stderr.write(`[agy-lite] ${kind}: ${e?.stack || e?.message || e}\n`); } catch { /* ignore */ }
};
process.on('uncaughtException', logFatal('uncaughtException'));
process.on('unhandledRejection', logFatal('unhandledRejection'));

const shutdown = () => { host.stop(); process.exit(0); };
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
host.start();
