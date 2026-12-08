export const LOCKED = new Set(['EPERM', 'EBUSY', 'ENOTEMPTY']);

// Remove everything inside `dir` but keep directories that cannot be removed (e.g. a sidecar's cwd on Windows).
export function emptyDir(fs, path, dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
  for (const name of names) {
    const p = path.join(dir, name);
    if (fs.lstatSync(p).isDirectory()) {
      emptyDir(fs, path, p);
      try { fs.rmdirSync(p); } catch (e) { if (!LOCKED.has(e.code)) throw e; }
    } else {
      try { fs.rmSync(p, { force: true }); } catch (e) { if (!LOCKED.has(e.code)) throw e; }
    }
  }
}
