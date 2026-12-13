import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDotGitJobsStore, DOT_GIT_HISTORY_LIMIT } from '../lib/dot-git-jobs.mjs';

const sha = 'a'.repeat(40);
const jobId = i => '11111111-1111-4111-a111-' + i.toString(16).padStart(12, '0');
const record = i => ({ jobId:jobId(i), mode:'summary', mailboxHeadSha:sha, status:'pending', createdAt:i, updatedAt:i });
function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dotgit-store-'));
  t.after(()=>fs.rmSync(dataDir,{recursive:true,force:true}));
  return { dataDir, file:path.join(dataDir,'dot-git-jobs.json'), store:createDotGitJobsStore(dataDir) };
}

test('atomically stores only 50 newest jobs and recovers after restart', async t => {
  const { dataDir, file, store } = fixture(t);
  const parallel = createDotGitJobsStore(dataDir);
  await Promise.all(Array.from({length:57},(_,i)=>(i%2 ? parallel : store).put(record(i))));
  const after = createDotGitJobsStore(dataDir);
  const list = after.list();
  assert.equal(list.length,DOT_GIT_HISTORY_LIMIT);
  assert.equal(list[0].jobId,jobId(56));
  assert.equal(list.at(-1).jobId,jobId(7));
  assert.equal(after.get(jobId(0)),null);
  assert.equal(after.get(jobId(7)).mailboxHeadSha,sha);
  assert.deepEqual(fs.readdirSync(dataDir),[path.basename(file)]);
});

test('history rejects invalid identifiers, drops arbitrary fields/actions and redacts token-like values', async t => {
  const { file, store } = fixture(t);
  const token = 'ghp_' + 'a'.repeat(36);
  const apiSecret = 'sk-' + 'b'.repeat(36);
  const x = {
    ...record(1), status:'done', commentId:91, resultCommentId:94, chat:'do-not-persist-chat',
    token:'do-not-persist-token', prompt:'do-not-persist-prompt',
    summary:'Result noted. Authorization: Bearer ' + token + ' api_key=' + apiSecret + ' ' + 'x'.repeat(1200),
    actions:[
      {tool:'ui.show_summary',arguments:{text:'do-not-persist-action-text',url:'https://example.invalid/'}},
      {tool:'arbitrary-tool',arguments:{command:'do-not-persist-command'}},
      {tool:'ui.offer_test',arguments:{preset:'bridge-unit',label:'do-not-persist-label',argv:['do-not-persist-arg']}},
    ],
  };
  await store.put(x);
  await assert.rejects(store.put({ ...x, jobId:'invalid' }),/Invalid/);
  const bytes = fs.readFileSync(file,'utf8');
  for (const forbidden of [token,apiSecret,'do-not-persist','example.invalid','arbitrary-tool']) assert.ok(!bytes.includes(forbidden));
  const y = store.get(x.jobId);
  assert.equal(y.summary.length,1000);
  assert.match(y.summary,/redacted/);
  assert.equal(y.commentId,91);
  assert.equal(y.resultCommentId,94);
  assert.deepEqual(y.actions,[
    {tool:'ui.show_summary',arguments:{text:y.summary}},
    {tool:'ui.offer_test',arguments:{preset:'bridge-unit',label:'Node: Dot bridge unit tests'},requiresConfirmation:true},
  ]);
  await store.put({...record(1),updatedAt:4,status:'pending'});
  assert.equal(store.get(x.jobId).status,'done');
  await assert.rejects(store.put({...record(1),mailboxHeadSha:'b'.repeat(40)}),/identity changed/);
});

test('can recover after a dead writer without stealing a live writer lock', async t => {
  const { dataDir, file } = fixture(t);
  const lock = file + '.lock';
  const deadPid = 1234567;
  fs.writeFileSync(lock,JSON.stringify({pid:deadPid}));
  const thinksAlive = createDotGitJobsStore(dataDir,{isProcessAlive:()=>true});
  await assert.rejects(thinksAlive.put(record(1)),/history is unavailable/i);
  assert.equal(fs.existsSync(file),false);
  assert.equal(fs.existsSync(lock),true);
  const recovered = createDotGitJobsStore(dataDir,{isProcessAlive:pid=>pid!==deadPid});
  await recovered.put(record(1));
  await recovered.put(record(2));
  assert.deepEqual(recovered.list().map(x=>x.jobId),[jobId(2),jobId(1)]);
  assert.deepEqual(JSON.parse(fs.readFileSync(lock,'utf8')),{pid:deadPid});
  assert.ok(!fs.existsSync(lock+'.1'));
});

test('handles concurrent writes alongside rapid reads cleanly without leftover scratch files', async t => {
  const { dataDir, file, store } = fixture(t);
  const reader = createDotGitJobsStore(dataDir);
  let stop = false;
  const readLoop = (async () => {
    while (!stop) {
      assert.ok(Array.isArray(reader.list()));
      await new Promise(r => setImmediate(r));
    }
  })();
  try {
    await Promise.all(Array.from({ length: 6 }, (_, i) => store.put(record(i + 1))));
  } finally {
    stop = true;
    await readLoop;
  }
  const saved = store.list();
  assert.equal(saved.length, 6);
  assert.deepEqual(saved.map(x => x.jobId), [jobId(6), jobId(5), jobId(4), jobId(3), jobId(2), jobId(1)]);
  assert.deepEqual(fs.readdirSync(dataDir), [path.basename(file)]);
});
