import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDotGitJobsStore, DOT_GIT_HISTORY_LIMIT } from '../lib/dot-git-jobs.mjs';

test('Phase 2 stores ref jobs, redacts previews/findings, canonicalizes Draft PR links and rejects changed identity', async t => {
  const { store, file } = fixture(t);
  const repo = 'vancuong2703/Other';
  const secret = 'ghp_' + 'z'.repeat(32);
  const pr = { repo, number:22, branch:'dot/fix', headSha:sha, draft:true, url:'https://evil.invalid' };
  for (const [i, mode] of ['ui','tests','code-review','security','ask','implement'].entries()) {
    const saved = await store.put({ ...record(i + 1), mode, sourceRepo:repo, sourceRef:'feature/work', sourceHeadSha:sha,
      taskPreview:'Inspect ' + secret + ' ' + 'x'.repeat(200), status:'done', resultPr:pr,
      findings:[{ severity:'warning', file:'lib/a.mjs', line:2, message:'token=' + secret, command:'ignored' },
        { severity:'info', file:'../escape', message:'bad' }, { severity:'info', file:'ok', line:0, message:'bad' }],
      actions:[{ tool:'ui.offer_test', arguments:{ preset:'npm-test' } }] });
    assert.equal(saved.sourceRepo, repo);
    assert.equal(saved.sourceRef, 'feature/work');
    assert.equal(saved.taskPreview.length, 160);
    assert.deepEqual(saved.findings, [{ severity:'warning', file:'lib/a.mjs', line:2, message:'[redacted]' }]);
    assert.equal(saved.resultPr.url, 'https://github.com/' + repo + '/pull/22');
    assert.equal(saved.actions[0].arguments.label, 'Node: Full Agy Lite test suite');
    await assert.rejects(store.put({ ...saved, sourceRef:'different' }), /identity changed/);
  }
  assert.equal(fs.readFileSync(file, 'utf8').includes(secret), false);
  for (const sourceRef of ['../bad','a//b','/main','main/', 'a'.repeat(121)]) {
    await assert.rejects(store.put({ ...record(99), mode:'ask', sourceRef, sourceHeadSha:sha }), /Invalid/);
  }
  const badPr = await store.put({ ...record(98), status:'done', resultPr:{ ...pr, branch:'MAIN' } });
  assert.equal(badPr.resultPr, undefined);
  const old = await store.put({ ...record(97), mode:'ui', sourcePr:7, sourceHeadSha:sha });
  assert.equal(old.sourcePr, 7);
  assert.equal(old.sourceRepo, undefined);
});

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

test('reads a valid snapshot even when the filesystem returns short reads', async t => {
  const { store } = fixture(t);
  await store.put(record(1));
  const readSync = fs.readSync;
  t.mock.method(fs, 'readSync', (fd, bytes, offset, length, position) =>
    readSync(fd, bytes, offset, Math.min(length, 17), position));
  await store.put(record(2));
  assert.deepEqual(store.list().map(x => x.jobId), [jobId(2), jobId(1)]);
});

test('does not replace unreadable, malformed or oversized history', async t => {
  const { file, store } = fixture(t);
  assert.deepEqual(store.list(), []);
  for (const data of [
    '{"jobs":',
    '{"jobs":null}',
    Buffer.from([0xff]),
    Buffer.alloc(1024 * 1024 + 1, 0x20),
  ]) {
    fs.writeFileSync(file, data);
    const original = fs.readFileSync(file);
    assert.throws(() => store.list(), /history is unavailable/i);
    await assert.rejects(store.put(record(1)), /history is unavailable/i);
    assert.deepEqual(fs.readFileSync(file), original);
  }
  fs.unlinkSync(file);
  fs.mkdirSync(file);
  await assert.rejects(store.put(record(1)), /history is unavailable/i);
  assert.equal(fs.statSync(file).isDirectory(), true);
});

test('evicts oldest jobs by serialized UTF-8 size before replacing history', async t => {
  const { file, store } = fixture(t);
  const findings = Array.from({length:25}, (_, i) => ({
    severity:'info', file:'lib/a.mjs', line:i + 1, message:'測'.repeat(400),
  }));
  for (let i = 0; i < DOT_GIT_HISTORY_LIMIT; i++) {
    await store.put({ ...record(i), status:'done', findings });
    assert.ok(fs.statSync(file).size <= 1024 * 1024);
  }
  const list = store.list();
  assert.ok(list.length > 1 && list.length < DOT_GIT_HISTORY_LIMIT);
  assert.deepEqual(list.map(x => x.jobId),
    Array.from({length:list.length}, (_, i) => jobId(DOT_GIT_HISTORY_LIMIT - 1 - i)));
});
