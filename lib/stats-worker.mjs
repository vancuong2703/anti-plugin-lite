import { pathToFileURL } from 'node:url';
import { readDatabase } from './database.mjs';

const pad = n => String(n).padStart(2, '0');
export const dayKey = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

// Per-file summary: { 'YYYY-MM-DD': {input,output,cacheRead,requests,lastMs} }; null when unreadable.
export function summarize(appData, id) {
  const data = readDatabase(appData, id, { force: true, cache: false });
  if (!data) return null;
  const created = new Map(data.steps.map(s => [s.idx, s.createdAtMs]));
  const days = {};
  for (const g of data.generations) {
    let ms = g.startedAtMs ?? g.finishedAtMs;
    if (ms == null) for (const i of g.stepIndices) { const c = created.get(i); if (c != null) { ms = c; break; } }
    if (ms == null) continue;
    const key = dayKey(ms);
    const day = days[key] || (days[key] = { input: 0, output: 0, cacheRead: 0, requests: 0, lastMs: 0 });
    day.input += g.usage.input || 0;
    day.output += g.usage.output || 0;
    day.cacheRead += g.usage.cacheRead || 0;
    day.requests += 1;
    day.lastMs = Math.max(day.lastMs, ms);
  }
  return days;
}

export function scanFiles(appData, files) {
  const results = {}, errors = [];
  for (const { name, stamp } of files) {
    try {
      const days = summarize(appData, name.slice(0, -3));
      if (days) results[name] = { stamp, days }; else errors.push(name);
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
