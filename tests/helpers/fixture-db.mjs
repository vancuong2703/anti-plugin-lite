import { DatabaseSync } from 'node:sqlite';

const varint = value => { const a = []; let n = BigInt(value); do { let b = Number(n & 127n); n >>= 7n; if (n) b |= 128; a.push(b); } while (n); return Buffer.from(a); };
const integer = (n, value) => Buffer.concat([varint(n * 8), varint(value)]);
const bytes = (n, value) => { const b = Buffer.from(value); return Buffer.concat([varint(n * 8 + 2), varint(b.length), b]); };
const concat = (...parts) => Buffer.concat(parts);

// Builds a minimal conversation DB. gens: [{ input, output, cacheRead, ms }]; each generation covers one step created at `ms`.
export function writeConversationDb(path, gens = []) {
  const db = new DatabaseSync(path);
  try {
    db.exec('CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY,data BLOB); CREATE TABLE steps(idx INTEGER PRIMARY KEY,step_type INTEGER,status INTEGER,metadata BLOB); CREATE TABLE trajectory_metadata_blob(id TEXT PRIMARY KEY,data BLOB);');
    gens.forEach((g, i) => {
      const gen = bytes(1, concat(bytes(4, concat(integer(2, g.input), integer(3, g.output), integer(5, g.cacheRead || 0)))));
      db.prepare('INSERT INTO gen_metadata VALUES (?,?)').run(i, concat(gen, integer(2, i + 1)));
      db.prepare('INSERT INTO steps VALUES (?,?,?,?)').run(i + 1, 15, 3, bytes(1, integer(1, Math.floor(g.ms / 1000))));
    });
  } finally { db.close(); }
}
