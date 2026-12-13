import { pathToFileURL } from 'node:url';
import { readDatabase, readWorkspace } from './database.mjs';

const pad = n => String(n).padStart(2, '0');
export const dayKey = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

// Keep generation timestamps in the transient summary for account-switch attribution.
export function summarize(appData, id) {
  const data = readDatabase(appData, id, { force: true, cache: false });
  if (!data) return null;
  const created = new Map(data.steps.map(s => [s.idx, s.createdAtMs]));
  const days = {};
  for (const g of data.generations) {
    let ms = g.startedAtMs ?? g.finishedAtMs;
    if (ms == null) for (const i of g.stepIndices) { const c = created.get(i); if (c != null) { ms = c; break; } }
    if (ms == null) continue;
    const day = days[dayKey(ms)] ||= { input: 0, output: 0, cacheRead: 0, requests: 0, lastMs: 0, models: {}, generations: [] };
    const model = g.model || '__unknown__';
    const usage = { input: g.usage.input || 0, output: g.usage.output || 0, cacheRead: g.usage.cacheRead || 0, requests: 1, lastMs: ms };
    const bucket = day.models[model] ||= { input: 0, output: 0, cacheRead: 0, requests: 0, lastMs: 0 };
    for (const k of ['input', 'output', 'cacheRead', 'requests']) { day[k] += usage[k]; bucket[k] += usage[k]; }
    day.lastMs = Math.max(day.lastMs, ms);
    bucket.lastMs = Math.max(bucket.lastMs, ms);
    day.generations.push({ model, ...usage });
  }
  return { days, workspace: readWorkspace(appData, id) || '' };
}

export function scanFiles(appData, files) {
  const results = {}, errors = [];
  for (const { name, stamp } of files) {
    try {
      const summary = summarize(appData, name.slice(0, -3));
      if (summary) results[name] = { stamp, ...summary }; else errors.push(name);
    } catch { errors.push(name); }
  }
  return { results, errors };
}

if (process.send && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.once('message', msg => {
    let reply;
    try { reply = scanFiles(msg.appData, msg.files); } catch { reply = { results: {}, errors: ['worker'] }; }
    process.send(reply, () => process.exit(0));
  });
}
