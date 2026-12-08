const clone = (o) => JSON.parse(JSON.stringify(o ?? {}));

export function enableLite(config) {
  const next = clone(config);
  const changed = [];
  next.plugins = next.plugins && typeof next.plugins === 'object' ? next.plugins : {};
  next.plugins['agy-lite'] = { enabled: true };
  const pt = next.plugins['agy-powertools'];
  if (pt && typeof pt === 'object') {
    pt.enabled = false;
    changed.push('agy-powertools');
  }
  return { config: next, changed };
}

export function disableLite(config) {
  const next = clone(config);
  if (next.plugins) delete next.plugins['agy-lite'];
  if (next.sidecars) {
    for (const k of Object.keys(next.sidecars)) if (k.startsWith('agy-lite/')) delete next.sidecars[k];
  }
  return next;
}

export function backupAndWriteConfig(fs, path, { configJson, dataDir }, next) {
  if (fs.existsSync(configJson)) {
    fs.mkdirSync(dataDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.copyFileSync(configJson, path.join(dataDir, `config.json.bak-${stamp}`));
  }
  fs.mkdirSync(path.dirname(configJson), { recursive: true });
  const tmp = `${configJson}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
  fs.renameSync(tmp, configJson);
}
