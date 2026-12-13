import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDotGitSessionRouter, dispatchDotGitSessionJob } from '../lib/dot-git-session-router.mjs';

const mailbox = 'a'.repeat(40);
const job = n => 'c97d7d6d-baa9-42af-9ee0-' + String(n).padStart(12,'0');
const req = (n, prior, fields = {}) => ({
  job_id:job(n), head_sha:mailbox, source_repo:'vancuong2703/anti-plugin-lite', source_ref:'main',
  source_head_sha:'b'.repeat(40), mode:'ask', delivery:'read_only',
  session: prior === undefined ? {intent:'new'} : {intent:'resume', previous_job_id:job(prior)}, ...fields,
});
const ident = n => ({jobId:job(n), headSha:mailbox});
const worker = {id:'test-thread', model:'gpt-6.3-astra', effort:'xhigh', speed:'fast'};

test('receiver resumes exactly one worker across reopen without resending first-turn context', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'dot-worker-chain-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const file = path.join(dir,'registry.sqlite');
  let router = createDotGitSessionRouter(file);
  let opens = 0, looks = 0;
  const state = new Map();
  const adapter = {
    openWorker:async opts => { opens++; assert.deepEqual(opts,{model:worker.model,effort:'xhigh',speed:'fast'}); return worker; },
    lookupWorker:async id => { looks++; assert.equal(id,worker.id); return worker; },
    runAuthorized:async (route, request) => {
      if (request.task.startsWith('remember ')) state.set(route.id,request.task.slice(9));
      return {status:'done',summary:state.get(route.id),worker:route};
    },
  };
  assert.equal((await dispatchDotGitSessionJob(router,req(1,undefined,{task:'remember blue-orchid-31'}),adapter)).session.disposition,'started');
  router.close();
  router = createDotGitSessionRouter(file);
  t.after(() => router.close());
  const continued = await dispatchDotGitSessionJob(router,req(2,1,{task:'what was the word?'}),adapter);
  assert.deepEqual(continued.session,{disposition:'resumed',model:worker.model,effort:'xhigh',speed:'fast'});
  assert.equal(continued.result.summary,'blue-orchid-31');
  assert.deepEqual(await dispatchDotGitSessionJob(router,req(2,1,{task:'what was the word?'}),adapter), {status:'duplicate',jobStatus:'done'});
  assert.equal(opens,1);
  assert.equal(looks,1);
  assert.ok(!JSON.stringify(continued).includes(worker.id));
});

test('independent jobs can be claimed together; follow-ups serialize and must use latest successful job', t => {
  const r = createDotGitSessionRouter(':memory:'); t.after(() => r.close());
  assert.equal(r.claim(req(1)).action,'start');
  assert.equal(r.claim(req(8)).action,'start');
  assert.deepEqual(r.claim(req(2,1)),{status:'busy'});
  assert.equal(r.bindWorker({...ident(1),workerId:worker.id}),true);
  assert.equal(r.bindWorker({...ident(8),workerId:worker.id}),false);
  assert.equal(r.finish({...ident(1),worker}).status,'done');
  assert.equal(r.claim(req(2,1)).workerId,worker.id);
  assert.equal(r.claim(req(3,1)).status,'busy');
  assert.equal(r.finish({...ident(2),worker}).status,'done');
  assert.equal(r.claim(req(3,1)).reason,'not-latest-job');
  assert.equal(r.claim(req(3,2)).action,'resume');
});

test('missing, expired, different permission, and different source fail closed', t => {
  let time = 0;
  const r = createDotGitSessionRouter(':memory:',{now:()=>time,maxIdleMs:99}); t.after(() => r.close());
  assert.equal(r.claim(req(2,1)).reason,'session-unavailable');
  r.claim(req(1));
  r.bindWorker({...ident(1),workerId:worker.id});
  r.finish({...ident(1),worker});
  for (const change of [
    {source_ref:'staging'}, {source_repo:'vancuong2703/Other'},
    {delivery:'draft_pr',mode:'implement',allow_main_push:false},
  ]) assert.equal(r.claim(req(2,1,change)).reason,'session-scope-changed');
  time = 99;
  assert.equal(r.claim(req(2,1)).reason,'session-unavailable');
});

test('resume never opens replacement or runs a turn on mismatch', async t => {
  const r = createDotGitSessionRouter(':memory:'); t.after(() => r.close());
  r.claim(req(1));
  r.bindWorker({...ident(1),workerId:worker.id});
  r.finish({...ident(1),worker});
  const bad = await dispatchDotGitSessionJob(r,req(2,1),{
    openWorker:async () => { assert.fail('must not open'); },
    lookupWorker:async () => ({...worker,model:'gpt-6.2-sol'}),
    runAuthorized:async () => { assert.fail('must not dispatch'); },
  });
  assert.deepEqual(bad,{status:'blocked',reason:'session-unavailable'});
  assert.equal(r.claim(req(3,1)).reason,'session-unavailable');
  assert.equal(r.claim(req(2,1)).jobStatus,'blocked');
});

test('a completed turn without actual worker telemetry never receives a receipt', async t => {
  const r = createDotGitSessionRouter(':memory:'); t.after(() => r.close());
  const outcome = await dispatchDotGitSessionJob(r,req(1),{
    openWorker:async () => worker, lookupWorker:async () => worker,
    runAuthorized:async () => ({status:'done',summary:'No telemetry'}),
  });
  assert.deepEqual(outcome,{status:'blocked',reason:'worker-unverified'});
  assert.equal(r.claim(req(2,1)).reason,'session-unavailable');
});
