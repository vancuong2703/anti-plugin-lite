import { parseSession, sessionStamp } from './session.mjs';

const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

const checkId = (id) => {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error('INVALID_ID');
  return id;
};

export function createRpc({ settings, appData, version = '0.1.0' }) {
  const methods = {
    health: () => ({ version }),
    'settings.get': () => settings.get(),
    'settings.set': ({ patch } = {}) => settings.set(patch),
    'session.stamp': ({ id } = {}) => sessionStamp(appData, checkId(id)),
    'session.state': ({ id } = {}) => parseSession(appData, checkId(id)),
  };
  return async (method, params = {}) => {
    if (typeof method !== 'string' || !Object.hasOwn(methods, method)) throw new Error(`UNKNOWN_METHOD:${method}`);
    if (!method.startsWith('settings.') && method !== 'health' && settings.get().enabled === false) throw new Error('DISABLED');
    return methods[method](params ?? {});
  };
}
