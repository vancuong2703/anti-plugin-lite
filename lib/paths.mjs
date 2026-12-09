import os from 'node:os';
import path from 'node:path';

export function agyPaths({ home = os.homedir(), env = process.env } = {}) {
  const gemini = path.join(home, '.gemini');
  const appData = env.ANTIGRAVITY_APP_DATA_DIR || path.join(gemini, 'antigravity');
  return {
    gemini,
    configJson: path.join(gemini, 'config', 'config.json'),
    projectsDir: path.join(gemini, 'config', 'projects'),
    installDir: path.join(gemini, 'config', 'plugins', 'agy-lite'),
    dataDir: path.join(gemini, 'antigravity', 'plugin_data', 'agy-lite'),
    appData,
    conversationsDir: path.join(appData, 'conversations'),
    brainDir: path.join(appData, 'brain'),
    devToolsPortFile: path.join(env.APPDATA || '', 'Antigravity', 'DevToolsActivePort'),
    agyCli: path.join(env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe'),
  };
}
