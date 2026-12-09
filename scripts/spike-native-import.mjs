// CLI runner for F17 Spike (Way B — native SQLite + Protobuf conversation import).
// Safe by default: runs --dry-run in an isolated temp directory unless --write or --cleanup is passed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { agyPaths } from '../lib/paths.mjs';
import { parseWireFields, readLocalProject } from '../lib/move-conversation.mjs';
import { writeNativeConversation, removeNativeConversation } from '../lib/importers/native-writer.mjs';

function parseArgs(argv) {
  const opts = { mode: 'dry-run', projectId: 'outside-of-project', title: '[Spike] Native Import Test', cleanupId: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') opts.mode = 'dry-run';
    else if (a === '--write') opts.mode = 'write';
    else if (a === '--cleanup') {
      opts.mode = 'cleanup';
      opts.cleanupId = argv[++i] || '';
    } else if (a === '--project') {
      opts.projectId = argv[++i] || 'outside-of-project';
    } else if (a === '--title') {
      opts.title = argv[++i] || opts.title;
    }
  }
  return opts;
}

const SAMPLE_MESSAGES = [
  {
    role: 'user',
    text: 'Xin chào, đây là tin nhắn thử nghiệm Spike Cách B (import lịch sử native SQLite + Protobuf).',
  },
  {
    role: 'assistant',
    thinking: 'Verify native rendering of user and assistant bubbles in Antigravity 2.39.',
    text: 'Chào bạn! Nếu bạn đọc được đầy đủ cả 2 bong bóng chat này và có thể nhắn tiếp bên dưới, **Cách B (Native SQLite + Protobuf)** đã thành công.',
  },
];

function runDryRun({ projectId, title, realProjectsDir }) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-spike-b-'));
  try {
    const appData = path.join(tmpRoot, 'antigravity');
    const projectsDir = path.join(tmpRoot, 'projects');
    fs.mkdirSync(path.join(appData, 'conversations'), { recursive: true });
    fs.mkdirSync(projectsDir, { recursive: true });

    let resolvedProject = { id: 'outside-of-project', name: 'Outside of Project', folderUris: [] };
    if (projectId !== 'outside-of-project' && fs.existsSync(realProjectsDir)) {
      resolvedProject = readLocalProject(realProjectsDir, projectId);
      const srcJson = path.join(realProjectsDir, `${projectId}.json`);
      if (fs.existsSync(srcJson)) fs.copyFileSync(srcJson, path.join(projectsDir, `${projectId}.json`));
    }

    const res = writeNativeConversation({
      title,
      messages: SAMPLE_MESSAGES,
      targetProjectId: resolvedProject.id,
      appData,
      projectsDir,
      modelName: 'imported-spike',
    });

    const db = new DatabaseSync(res.dbPath, { readOnly: true });
    let integrity = 'unknown';
    let stepTypes = [];
    try {
      integrity = db.prepare('PRAGMA integrity_check').get()?.integrity_check ?? 'unknown';
      const rows = db.prepare('SELECT idx, step_type, status, step_payload FROM steps ORDER BY idx').all();
      stepTypes = rows.map((r) => ({
        idx: r.idx,
        stepType: r.step_type,
        status: r.status,
        wireFields: parseWireFields(r.step_payload).map((f) => f.fieldNo),
      }));
    } finally {
      db.close();
    }

    console.log(JSON.stringify({
      ok: true,
      dryRun: true,
      integrity,
      cascadeId: res.cascadeId,
      targetProjectId: res.targetProjectId,
      targetProjectName: res.targetProjectName,
      stepCount: res.stepCount,
      steps: stepTypes,
    }, null, 2));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const paths = agyPaths();

  if (opts.mode === 'cleanup') {
    if (!opts.cleanupId) {
      console.error('Usage: node scripts/spike-native-import.mjs --cleanup <cascadeId>');
      process.exit(2);
    }
    const res = removeNativeConversation({ cascadeId: opts.cleanupId, appData: paths.appData });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (opts.mode === 'write') {
    const res = writeNativeConversation({
      title: opts.title,
      messages: SAMPLE_MESSAGES,
      targetProjectId: opts.projectId,
      appData: paths.appData,
      projectsDir: paths.projectsDir,
      modelName: 'imported-spike',
    });
    console.log(JSON.stringify({
      ...res,
      cleanupCommand: `node scripts/spike-native-import.mjs --cleanup ${res.cascadeId}`,
    }, null, 2));
    return;
  }

  runDryRun({ projectId: opts.projectId, title: opts.title, realProjectsDir: paths.projectsDir });
}

main();
