import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createDotGitHandler, getDotGitStatus } from '../scripts/dot-git-mcp.mjs';
import { encodeComment, MAILBOX, OWNER, REPO } from '../scripts/dot-review-mcp.mjs';
import { createDotGitJobsStore } from '../lib/dot-git-jobs.mjs';

test('Phase 2 tool schema, fresh allowlist and task previews persist and recover v2 findings/Draft PRs', async t => {
  const { jobsStore } = storeFixture(t);
  const settings = { enabled:true, dotGitEnabled:true, dotGitAllowImplement:false, dotGitAllowedRepos:REPO };
  const calls = [];
  const target = OWNER + '/Other';
  const finding = { severity:'warning', file:'lib/a.mjs', line:2, message:'Inspect validation' };
  const api = async a => {
    calls.push(a);
    if (a[0] === '/user') return owner;
    if (a[0] === '/repos/' + MAILBOX + '/pulls/1') return mailbox;
    if (a[0] === '/repos/' + target) return { owner, default_branch:'main' };
    if (a[0].includes('/commits/')) return { sha:SOURCE_HEAD };
    if (a[0] === '--method') return { id:19, user:owner };
    if (a[0].includes('/issues/1/comments?')) return [{ id:23, user:owner, body:encodeComment('agy-dot-result/v2', {
      job_id:JOB, head_sha:HEAD, status:'done', summary:'Draft created', actions:[{ type:'offer_test', preset:'npm-test' }],
      findings:[finding], pr:{ repo:target, number:33, branch:'dot/fix', head_sha:SOURCE_HEAD, draft:true },
    }) }];
    throw Error('Unexpected API');
  };
  const handler = createDotGitHandler({ settingsStore:{ get:()=>settings }, jobsStore, api, makeId:()=>JOB });
  const listed = await handler({ id:1, method:'tools/list' });
  const schema = listed.result.tools.find(x => x.name === 'dot_git_subagent_run').inputSchema;
  assert.deepEqual(schema.properties.mode.enum, ['summary','ui','tests','code-review','security','ask','implement']);
  assert.equal(schema.properties.paths.maxItems, 12);
  const args = { mode:'implement', sourceRepo:target, sourceRef:'feature/a', task:'Fix validation ' + 'x'.repeat(200), paths:['lib/a.mjs'], wait:false };
  assert.equal((await call(handler, 'dot_git_subagent_run', args)).isError, true);
  assert.equal(calls.length, 0);
  settings.dotGitAllowImplement = true;
  assert.equal((await call(handler, 'dot_git_subagent_run', args)).isError, true);
  assert.equal(calls.length, 0);
  settings.dotGitAllowedRepos = target;
  const submitted = (await call(handler, 'dot_git_subagent_run', args)).structuredContent;
  assert.equal(submitted.delivery, 'draft_pr');
  assert.equal(submitted.taskPreview.length, 160);
  assert.equal(submitted.sourceRef, 'feature/a');
  assert.equal(submitted.sourceRepo, target);
  const body = requestBody(calls.at(-1));
  assert.ok(body.startsWith('agy-dot-request/v3'));
  assert.equal(JSON.parse(body.split('\n')[2]).allow_main_push, false);
  assert.equal(jobsStore.get(JOB).taskPreview, submitted.taskPreview);
  const answer = (await call(handler, 'dot_git_subagent_result', { jobId:JOB, headSha:HEAD })).structuredContent;
  assert.deepEqual(answer.findings, [finding]);
  assert.equal(answer.resultPr.url, 'https://github.com/' + target + '/pull/33');
  assert.equal(answer.sourceRepo, target);
  assert.deepEqual(jobsStore.get(JOB).resultPr, answer.resultPr);
  assert.deepEqual(jobsStore.get(JOB).findings, [finding]);
  assert.equal(calls.filter(a => a[0] === '--method').length, 1);
});

test('Phase 2 secret guard blocks before GitHub and implement revocation blocks every subsequent API call', async t => {
  const { jobsStore } = storeFixture(t);
  const f = fixture();
  for (const args of [
    { mode:'ask', task:'Bearer abcdefgh' }, { mode:'security', task:'api-key=abc' },
    { mode:'security', paths:['config/token=fixture'] },
    { mode:'security', paths:['../bad'] }, { mode:'ask', task:'x'.repeat(3001) },
  ]) assert.equal((await call(f.handler, 'dot_git_subagent_run', args)).isError, true);
  assert.equal(f.calls.length, 0);
  for (const stopAt of ['/user', '/repos/' + REPO, '/commits/', '--method']) {
    const settings = { enabled:true, dotGitEnabled:true, dotGitAllowImplement:true };
    const calls = [];
    const handler = createDotGitHandler({ settingsStore:{ get:()=>settings }, jobsStore, makeId:()=>JOB, api:async a => {
      calls.push(a);
      if (a[0].includes(stopAt)) settings.dotGitAllowImplement = false;
      if (a[0] === '/user') return owner;
      if (a[0] === '/repos/' + MAILBOX + '/pulls/1') return mailbox;
      if (a[0] === '/repos/' + REPO) return { owner, default_branch:'main' };
      if (a[0].includes('/commits/')) return { sha:SOURCE_HEAD };
      if (a[0] === '--method') return { id:19, user:owner };
      throw Error('Unexpected API');
    } });
    const answer = await call(handler, 'dot_git_subagent_run', { mode:'implement', task:'Fix validation' });
    assert.ok(calls.at(-1)[0].includes(stopAt));
    if (stopAt === '--method') {
      assert.equal(answer.structuredContent.status, 'disabled');
      const count = calls.length;
      assert.equal((await call(handler, 'dot_git_subagent_result', { jobId:JOB, headSha:HEAD })).structuredContent.status, 'disabled');
      assert.equal(calls.length, count);
    } else assert.equal(calls.some(a => a[0] === '--method'), false);
  }
});

test('GitHub submit uses live allowlist for both review protocols', async () => {
  for (const args of [
    { mode:'security', sourceRef:'main' },
    { mode:'ui', sourcePr:7 },
  ]) {
    const settings = { enabled:true, dotGitEnabled:true, dotGitAllowedRepos:REPO };
    let postCount = 0;
    const handler = createDotGitHandler({
      settingsStore:{ get:()=>settings }, makeId:()=>JOB,
      api:async a => {
        if (a[0] === '/user') return owner;
        if (a[0] === '/repos/' + MAILBOX + '/pulls/1') return mailbox;
        if (a[0] === '/repos/' + REPO) return { owner, default_branch:'main' };
        if (a[0].includes('/commits/') || a[0].endsWith('/pulls/7')) {
          settings.dotGitAllowedRepos = OWNER + '/Other';
          return a[0].endsWith('/pulls/7') ? source : { sha:SOURCE_HEAD };
        }
        if (a[0] === '--method') { postCount++; return { id:19, user:owner }; }
        throw Error('Unexpected API');
      },
    });
    assert.equal((await call(handler, 'dot_git_subagent_run', args)).structuredContent.status, 'disabled');
    assert.equal(postCount, 0);
  }
});

const HEAD = 'a'.repeat(40);
const SOURCE_HEAD = 'b'.repeat(40);
const JOB = '5ac3194c-17b2-45dc-8b3f-f0b1f222f201';
const owner = { login:OWNER, id:187089000 };
const mailboxRepo = { full_name:MAILBOX, private:true };
const mailbox = {
  number:1, state:'open', draft:true, title:'[dot-review] Mailbox', user:owner,
  head:{ repo:mailboxRepo, ref:'mailbox/inbox', sha:HEAD }, base:{ repo:mailboxRepo, ref:'main' },
};
const source = {
  number:7, state:'open', user:owner,
  head:{ repo:{ full_name:REPO }, sha:SOURCE_HEAD }, base:{ repo:{ full_name:REPO } },
};
const call = (handler, name, args = {}) => handler({ id:1, method:'tools/call', params:{ name, arguments:args } }).then(r => r.result);
const requestBody = args => args.find(a => a.startsWith('body='))?.slice(5);

function fixture({ settings = { enabled:true, dotGitEnabled:true }, sourcePr = source, mailboxPr = mailbox, comments = [],
  extra, delayUntil, apiPost, jobsStore } = {}) {
  const calls = [];
  const polls = [];
  let elapsed = 0;
  const api = async (args, options) => {
    calls.push(args);
    extra?.(args, options, elapsed);
    if (args[0] === '/user') return owner;
    if (args[0] === '/repos/' + MAILBOX + '/pulls/1') return mailboxPr;
    if (args[0] === '/repos/' + REPO) return { owner, default_branch:'main' };
    if (args[0].includes('/commits/')) return { sha:SOURCE_HEAD };
    if (args[0] === '/repos/' + REPO + '/pulls/7') return sourcePr;
    if (args[0] === '--method') return apiPost ? apiPost(args) : { id:19, user:owner };
    if (args[0].includes('/issues/1/comments?')) {
      polls.push(elapsed);
      return typeof comments === 'function' ? comments(polls.length) : comments;
    }
    throw Error('Unexpected call');
  };
  return {
    settings, calls, polls, time:()=>elapsed, api,
    handler:createDotGitHandler({ settingsStore:{ get:()=>settings }, api, jobsStore, makeId:()=>JOB, clock:()=>elapsed,
      timestamp:()=>1_000_000 + elapsed, delay:ms=>{ elapsed += ms; delayUntil?.(elapsed); } }),
  };
}

function storeFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dotgit-jobs-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return { dir, jobsStore:createDotGitJobsStore(dir) };
}

const reply = ({ status='done', summary='Reviewed', actions=[{type:'show_summary'}] } = {}) => ({
  id:23,user:owner,body:encodeComment('agy-dot-result/v1',{job_id:JOB,head_sha:HEAD,status,summary,actions}),
});

test('special status is disabled without touching GitHub and checks fresh consent for every tool', async () => {
  const f = fixture({ settings:{ enabled:true, dotGitEnabled:false } });
  for (const name of ['dot_git_status','dot_git_subagent_run','dot_git_subagent_result']) {
    assert.deepEqual((await call(f.handler,name)).structuredContent, { provider:'dot-git-mcp', enabled:false, status:'disabled' });
  }
  assert.equal(f.calls.length, 0);
  f.settings.dotGitEnabled = true;
  assert.deepEqual((await call(f.handler,'dot_git_status')).structuredContent, { provider:'dot-git-mcp', enabled:true, status:'ready', pr:1 });
  assert.deepEqual(f.calls, [['/repos/'+MAILBOX+'/pulls/1'],['/user']]);
  assert.equal((await getDotGitStatus({ settingsStore:{ get:()=>f.settings }, api:f.api })).status,'ready');
  f.settings.enabled = false;
  assert.equal((await call(f.handler,'dot_git_status')).structuredContent.status,'disabled');
  assert.equal(f.calls.length, 4);
});

test('disabling during submitted reviews allows no further API calls or writes', async () => {
  const settings = { enabled:true, dotGitEnabled:true };
  const f = fixture({ settings, extra: args => {
    if (args[0] === '/user') settings.dotGitEnabled = false;
  } });
  const blocked = await call(f.handler,'dot_git_subagent_run',{mode:'summary'});
  assert.equal(blocked.structuredContent.status,'disabled');
  assert.deepEqual(f.calls, [['/repos/'+MAILBOX+'/pulls/1'], ['/user']]);
});

test('ping stays v1 and review uses v2 with only an approved source PR and SHA', async () => {
  const f = fixture();
  const summary = await call(f.handler,'dot_git_subagent_run',{mode:'summary',wait:false});
  assert.deepEqual(summary.structuredContent, { provider:'dot-git-mcp', status:'submitted', pr:1, jobId:JOB, headSha:HEAD, commentId:19 });
  assert.equal(requestBody(f.calls.at(-1)), encodeComment('agy-dot-request/v1',{job_id:JOB,head_sha:HEAD,mode:'summary'}));

  const ui = await call(f.handler,'dot_git_subagent_run',{mode:'ui',sourcePr:7,sourceHeadSha:SOURCE_HEAD,wait:false});
  assert.deepEqual(ui.structuredContent, { provider:'dot-git-mcp', status:'submitted', pr:1, jobId:JOB, headSha:HEAD, commentId:19, sourcePr:7, sourceHeadSha:SOURCE_HEAD });
  assert.deepEqual(f.calls.at(-2), ['/repos/'+REPO+'/pulls/7']);
  assert.equal(requestBody(f.calls.at(-1)), encodeComment('agy-dot-request/v2',{
    job_id:JOB,head_sha:HEAD,mode:'ui',source_pr:7,source_head_sha:SOURCE_HEAD,
  }));
  const inferred = await call(f.handler,'dot_git_subagent_run',{mode:'tests',sourcePr:7,wait:false});
  assert.equal(inferred.structuredContent.sourceHeadSha,SOURCE_HEAD);
  assert.equal(requestBody(f.calls.at(-1)), encodeComment('agy-dot-request/v2',{
    job_id:JOB,head_sha:HEAD,mode:'tests',source_pr:7,source_head_sha:SOURCE_HEAD,
  }));
});

test('rejects prompt, shell, arbitrary destinations, malformed IDs and stale/foreign PRs before writing', async () => {
  const testArgs = { mode:'tests', sourcePr:7, sourceHeadSha:SOURCE_HEAD };
  const f = fixture();
  for (const args of [
    { ...testArgs, prompt:'free form' },
    { ...testArgs, command:'something' },
    { ...testArgs, repository:'other/project' },
    { ...testArgs, pr:2 },
    { ...testArgs, sourcePr:0 },
    { ...testArgs, sourcePr:'7' },
    { ...testArgs, sourceHeadSha:'HEAD' },
    { ...testArgs, mode:'all' },
    { ...testArgs, mode:'summary' },
    { ...testArgs, wait:'false' },
    { ...testArgs, timeoutMs:600001 },
  ]) {
    assert.equal((await call(f.handler,'dot_git_subagent_run',args)).isError,true);
  }
  assert.equal(f.calls.length,0);

  for (const sourcePr of [
    {...source, state:'closed'},
    {...source, user:{...owner,id:123}},
    {...source, head:{...source.head, sha:'c'.repeat(40)}},
    {...source, head:{...source.head, repo:{full_name:'foreign/fork'}}},
  ]) {
    const p = fixture({ sourcePr });
    assert.equal((await call(p.handler,'dot_git_subagent_run',testArgs)).isError,true);
    assert.ok(p.calls.every(args => args[0] !== '--method'));
  }
  for (const sourcePr of [
    {...source, state:'closed'},
    {...source, user:{...owner,id:123}},
    {...source, head:{...source.head, sha:''}},
    {...source, head:{...source.head, repo:{full_name:'foreign/fork'}}},
  ]) {
    const p = fixture({ sourcePr });
    assert.equal((await call(p.handler,'dot_git_subagent_run',{mode:'ui',sourcePr:7})).isError,true);
    assert.ok(p.calls.every(args => args[0] !== '--method'));
  }

  const otherMailbox = fixture({mailboxPr:{...mailbox,head:{...mailbox.head,ref:'different'}}});
  const available = await call(otherMailbox.handler,'dot_git_status');
  assert.equal(available.structuredContent.status,'unavailable');
  assert.equal(otherMailbox.calls.length,1);
});

test('return path keeps typed actions display-only and ignores wrong actor, job or head', async () => {
  const result = (login, actorId, job, sha, action) => ({
    id:23,user:{login,id:actorId},body:encodeComment('agy-dot-result/v1',{
      job_id:job,head_sha:sha,status:'done',summary:'Reviewed',['actions']:[action],
    }),
  });
  const expected = result(OWNER,owner.id,JOB,HEAD,{type:'offer_test',preset:'bridge-unit'});
  const f = fixture({comments:[
    result(OWNER,4,JOB,HEAD,{type:'show_summary'}),
    result('untrusted',owner.id,JOB,HEAD,{type:'show_summary'}),
    result(OWNER,owner.id,'other-job',HEAD,{type:'show_summary'}),
    result(OWNER,owner.id,JOB,'c'.repeat(40),{type:'show_summary'}),
    result(OWNER,owner.id,JOB,HEAD,{type:'run_command',command:'not allowed'}),
    expected,
  ]});
  const job = await call(f.handler,'dot_git_subagent_result',{jobId:JOB,headSha:HEAD});
  assert.deepEqual(job.structuredContent,{
    provider:'dot-git-mcp',jobId:JOB,commentId:23,status:'done',summary:'Reviewed',
    actions:[{tool:'ui.offer_test',arguments:{preset:'bridge-unit',label:'Node: Dot bridge unit tests'},requiresConfirmation:true}],
  });
  assert.deepEqual((await call(f.handler,'dot_git_subagent_result',{jobId:JOB,headSha:'9'.repeat(40)})).structuredContent,{provider:'dot-git-mcp',status:'stale',jobId:JOB});
});

test('wait defaults on and stages the 15/20/30/45-second polling intervals until done', async (t) => {
  const { dir, jobsStore } = storeFixture(t);
  const f = fixture({ jobsStore, comments:count => count >= 4 ? [reply()] : [] });
  const done = (await call(f.handler,'dot_git_subagent_run',{mode:'summary'})).structuredContent;
  assert.deepEqual(f.polls,[15_000,35_000,65_000,110_000]);
  assert.equal(f.calls.filter(a=>a[0]==='--method').length,1);
  assert.equal(done.status,'done');
  assert.equal(done.commentId,19);
  assert.equal(done.resultCommentId,23);
  const restarted = fixture({ jobsStore:createDotGitJobsStore(dir), settings:{enabled:false,dotGitEnabled:true} });
  const list = (await call(restarted.handler,'dot_git_list_jobs')).structuredContent;
  assert.equal(restarted.calls.length,0);
  assert.deepEqual(list.jobs,[{
    jobId:JOB,mode:'summary',mailboxHeadSha:HEAD,status:'done',createdAt:1_000_000,updatedAt:1_110_000,
    commentId:19,resultCommentId:23,summary:'Reviewed',actions:[{ tool:'ui.show_summary', arguments:{ text:'Reviewed' } }],
  }]);
});

test('timeout is pending, bounds API lookups, and does not retry a declined lookup', async (t) => {
  const { jobsStore } = storeFixture(t);
  const lookupTimeouts = [];
  const f = fixture({ jobsStore, extra:(args, { timeoutMs }, elapsed) => {
    if (elapsed !== 0) lookupTimeouts.push(timeoutMs);
  } });
  const pending = (await call(f.handler,'dot_git_subagent_run',{mode:'summary',timeoutMs:36_000})).structuredContent;
  assert.deepEqual(f.polls,[15_000,35_000]);
  assert.equal(f.time(),36_000);
  assert.deepEqual(lookupTimeouts,[20_000,20_000,20_000,1_000,1_000,1_000]);
  assert.equal(pending.status,'pending');
  assert.equal(pending.timedOut,true);
  assert.equal(pending.jobId,JOB);
  assert.equal(pending.headSha,HEAD);
  assert.equal(jobsStore.get(JOB).status,'pending');

  const failure = fixture({ comments:()=>{ throw Error('arbitrary stderr must not escape'); } });
  const result = await call(failure.handler,'dot_git_subagent_run',{mode:'summary'});
  assert.equal(result.structuredContent.status,'pending');
  assert.equal(result.structuredContent.pollError,true);
  assert.equal(result.content[0].text.includes('arbitrary stderr'),false);
  assert.deepEqual(failure.polls,[15_000]);
  assert.equal(failure.calls.filter(a=>a[0]==='--method').length,1);
});

test('stop quickly if either enable flag toggles during backoff, without API requests', async (t) => {
  const { jobsStore } = storeFixture(t);
  for (const key of ['enabled','dotGitEnabled']) {
    const settings = { enabled:true, dotGitEnabled:true };
    const f = fixture({ settings, jobsStore, delayUntil:time => {
      if (time >= 27_000) settings[key] = false;
    } });
    const stopped = (await call(f.handler,'dot_git_subagent_run',{mode:'summary'})).structuredContent;
    assert.deepEqual(f.polls,[15_000]);
    assert.equal(f.time(),27_000);
    assert.equal(stopped.status,'disabled');
    assert.equal(stopped.enabled,false);
    assert.equal(stopped.jobId,JOB);
    assert.equal(jobsStore.get(JOB).status,'disabled');
  }
});

test('blocked or stale is terminal; no further automatic API calls', async () => {
  const blocked = fixture({ comments:[reply({status:'blocked'})] });
  const answer = (await call(blocked.handler,'dot_git_subagent_run',{mode:'summary'})).structuredContent;
  assert.equal(answer.status,'blocked');
  assert.deepEqual(blocked.polls,[15_000]);
  // A commit pushed to the mailbox while waiting must not match this job's head.
  const mailboxPr = { ...mailbox, head:{ ...mailbox.head } };
  const stale = fixture({ mailboxPr, delayUntil:time=>{
    if (time >= 10_000) mailboxPr.head.sha = 'e'.repeat(40);
  } });
  assert.equal((await call(stale.handler,'dot_git_subagent_run',{mode:'summary'})).structuredContent.status,'stale');
  assert.deepEqual(stale.polls,[]);
  assert.equal(stale.calls.filter(a=>a[0]==='--method').length,1);
});

test('an uncertain POST is recorded once; restart can read its reply without re-posting', async (t) => {
  const { dir, jobsStore } = storeFixture(t);
  for (const apiPost of [
    ()=>{ throw Error('synthetic potentially sensitive GH stderr'); },
    ()=>({ id:19, user:{ login:'unexpected',id:2 } }),
  ]) {
    const f = fixture({ jobsStore, apiPost });
    const result = await call(f.handler,'dot_git_subagent_run',{mode:'summary'});
    assert.equal(result.structuredContent.status,'submit_unknown');
    assert.equal(result.structuredContent.jobId,JOB);
    assert.equal(result.structuredContent.headSha,HEAD);
    assert.equal(result.content[0].text.includes('GH stderr'),false);
    assert.equal(f.calls.filter(a=>a[0]==='--method').length,1);
    assert.deepEqual(f.polls,[]);
    assert.equal(jobsStore.get(JOB).status,'submit_unknown');
  }
  const after = fixture({ comments:[reply()], jobsStore:createDotGitJobsStore(dir) });
  const recovered = await call(after.handler,'dot_git_subagent_result',{jobId:JOB,headSha:HEAD});
  assert.equal(recovered.structuredContent.status,'done');
  assert.ok(after.calls.every(a=>a[0]!=='--method'));
  assert.equal(jobsStore.get(JOB).status,'done');
});

test('a pre-POST API or history error is not retried, and a local failure after POST still returns IDs', async () => {
  const authFailure = fixture({ extra:args=>{
    if (args[0] === '/user') throw Error('not authenticated');
  } });
  assert.equal((await call(authFailure.handler,'dot_git_subagent_run',{mode:'summary'})).isError,true);
  assert.deepEqual(authFailure.calls,[['/repos/'+MAILBOX+'/pulls/1'],['/user']]);

  const writesFailBefore = fixture({ jobsStore:{ put:()=>{ throw Error('history locked'); } } });
  assert.equal((await call(writesFailBefore.handler,'dot_git_subagent_run',{mode:'summary'})).isError,true);
  assert.ok(writesFailBefore.calls.every(a=>a[0]!=='--method'));

  const writesFailAfter = fixture({ jobsStore:{ put:job=>{ if(job.status !== 'submitting') throw Error('no space'); } } });
  const post = (await call(writesFailAfter.handler,'dot_git_subagent_run',{mode:'summary',wait:false})).structuredContent;
  assert.equal(post.historySaved,false);
  assert.equal(post.jobId,JOB);
  assert.equal(writesFailAfter.calls.filter(a=>a[0]==='--method').length,1);
});

test('context and 3000-character tasks forward safely without persisting evidence', async t => {
  const { jobsStore } = storeFixture(t);
  const f = fixture({ jobsStore });
  for (const context of ['', null, 'x'.repeat(6001), 'password=abc', 'Bearer abc']) {
    assert.equal((await call(f.handler, 'dot_git_subagent_run', { mode:'ui', sourcePr:7, context })).isError, true);
  }
  assert.equal(f.calls.length, 0);
  const result = await call(f.handler, 'dot_git_subagent_run', { mode:'ui', sourcePr:7, task:'x'.repeat(3000), context:' \x00DOM\n\tstyles ', wait:false });
  assert.equal(result.structuredContent.status, 'submitted');
  const body = requestBody(f.calls.at(-1));
  assert.ok(body.startsWith('agy-dot-request/v3'));
  assert.equal(JSON.parse(body.split('\n')[2]).context, 'DOM\n\tstyles');
  assert.equal(JSON.parse(body.split('\n')[2]).task.length, 3000);
  assert.equal(JSON.stringify(jobsStore.list()).includes('styles'), false);
  const tools = (await f.handler({ id:1, method:'tools/list' })).result.tools;
  const schema = tools.find(t => t.name === 'dot_git_subagent_run').inputSchema;
  assert.equal(schema.properties.task.maxLength, 3000);
  assert.equal(schema.properties.context.maxLength, 6000);
  assert.equal(schema.properties.timeoutMs.maximum, 600000);
});

test('default waits are 9 minutes for implement, 5 otherwise, with a 10-minute cap', async () => {
  for (const [mode, timeoutMs, expected] of [['implement', undefined, 540000], ['summary', undefined, 300000], ['implement', 600000, 600000]]) {
    const f = fixture({ settings:{ enabled:true, dotGitEnabled:true, dotGitAllowImplement:true } });
    const result = await call(f.handler, 'dot_git_subagent_run', { mode, ...(mode === 'implement' ? { task:'Fix layout' } : {}), ...(timeoutMs === undefined ? {} : { timeoutMs }) });
    assert.equal(result.structuredContent.status, 'pending');
    assert.equal(result.structuredContent.timedOut, true);
    assert.equal(f.time(), expected);
    assert.equal(f.calls.filter(a => a[0] === '--method').length, 1);
  }
});

test('capture UI validates arguments, respects enable flags and forwards secret guard without GitHub', async () => {
  const settings = { enabled:true, dotGitEnabled:false };
  const calls = [];
  const handler = createDotGitHandler({ settingsStore:{ get:()=>settings }, api:()=>{ throw Error('No GitHub'); }, captureUi:async options => {
    calls.push(options);
    return { ok:true, region:options.region, context:'DOM' };
  } });
  assert.equal((await call(handler, 'dot_git_capture_ui', {})).isError, true);
  assert.equal((await call(handler, 'dot_git_capture_ui', { region:'overview', extra:true })).isError, true);
  assert.equal((await call(handler, 'dot_git_capture_ui', { region:'overview' })).structuredContent.status, 'disabled');
  assert.equal(calls.length, 0);
  settings.dotGitEnabled = true;
  const result = (await call(handler, 'dot_git_capture_ui', { region:'overview' })).structuredContent;
  assert.equal(result.provider, 'dot-git-mcp');
  assert.equal(result.context, 'DOM');
  assert.equal(calls[0].region, 'overview');
  assert.equal(calls[0].hasSecretFn('password=abc'), true);
  settings.enabled = false;
  assert.equal((await call(handler, 'dot_git_capture_ui', { region:'overview' })).structuredContent.status, 'disabled');
  assert.equal(calls.length, 1);
});

test('uses installed-style MCP config and exercises the real disabled stdio entrypoint', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'agy-dot-git-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const cfg = JSON.parse(fs.readFileSync(new URL('../mcp_config.json',import.meta.url),'utf8'));
  assert.equal(cfg.mcpServers['dot-git-mcp'].command,'node');
  assert.deepEqual(cfg.mcpServers['dot-git-mcp'].args,['./scripts/dot-git-mcp.mjs']);
  assert.equal(cfg.mcpServers['dot-git-mcp'].timeoutSeconds,720);
  assert.equal(cfg.mcpServers['dot-git-mcp'].tools.dot_git_subagent_run.background,'always');
  const root = new URL('..',import.meta.url);
  const script = new URL(cfg.mcpServers['dot-git-mcp'].args[0], root);
  assert.equal(script.protocol,pathToFileURL(dir).protocol);
  const res = spawnSync(process.execPath,[cfg.mcpServers['dot-git-mcp'].args[0]],{
    cwd:root, env:{...process.env,AGY_LITE_DATA_DIR:dir},
    input:[
      { id:1,method:'initialize' },
      { id:2,method:'tools/list' },
      { id:3,method:'tools/call',params:{name:'dot_git_status',arguments:{}} },
      { id:4,method:'tools/call',params:{name:'dot_git_subagent_run',arguments:{mode:'summary'}} },
    ].map(JSON.stringify).join('\n')+'\n',
    timeout:5000,encoding:'utf8',
  });
  assert.equal(res.status,0,res.stderr || res.error?.message);
  const map = new Map(res.stdout.trim().split('\n').map(line => { const msg=JSON.parse(line); return [msg.id,msg.result]; }));
  assert.equal(map.get(1).serverInfo.name,'dot-git-mcp');
  assert.deepEqual(map.get(2).tools.map(t=>t.name),['dot_git_capture_ui','dot_git_status','dot_git_subagent_run','dot_git_subagent_result','dot_git_list_jobs']);
  assert.equal(map.get(3).structuredContent.status,'disabled');
  assert.equal(map.get(4).structuredContent.status,'disabled');
});

test('opt-in session descriptor survives history and requires an owner result with matching verified settings', async t => {
  const { jobsStore } = storeFixture(t);
  const prior = '3ac3194c-17b2-45dc-8b3f-f0b1f222f202';
  const session = { intent:'resume', previous_job_id:prior };
  const settingsStore = { get:()=>({enabled:true,dotGitEnabled:true}) };
  let payload, resultSession;
  const api = async a => {
    if (a[0] === '/user') return owner;
    if (a[0] === '/repos/' + MAILBOX + '/pulls/1') return mailbox;
    if (a[0] === '/repos/' + REPO) return { owner, default_branch:'main' };
    if (a[0].includes('/commits/')) return { sha:SOURCE_HEAD };
    if (a[0] === '--method') {
      payload = JSON.parse(requestBody(a).split('\n')[2]);
      return {id:19,user:owner};
    }
    if (a[0].includes('/issues/1/comments?')) return [{id:22,user:owner,body:encodeComment('agy-dot-result/v2',{
      job_id:JOB, head_sha:HEAD, status:'done', summary:'Checked', actions:[{type:'show_summary'}],
      ...(resultSession ? {session:resultSession} : {}),
    })}];
    throw Error('Unexpected API');
  };
  const handler = () => createDotGitHandler({settingsStore,jobsStore,api,makeId:()=>JOB});
  const submit = async session => call(handler(),'dot_git_subagent_run',{mode:'ask',task:'Review input validation',session,wait:false});
  const poll = async () => (await call(handler(),'dot_git_subagent_result',{jobId:JOB,headSha:HEAD})).structuredContent;
  assert.equal((await submit({intent:'resume'})).isError,true);
  assert.equal((await submit({intent:'new',workerId:'not-allowed'})).isError,true);
  assert.equal(payload,undefined);
  assert.equal((await submit(session)).structuredContent.status,'submitted');
  assert.deepEqual(payload.session,session);
  assert.deepEqual(jobsStore.get(JOB).session,session);
  assert.equal((await poll()).status,'pending');
  resultSession = {disposition:'started',model:'gpt-6.3-astra',effort:'xhigh',speed:'fast'};
  assert.equal((await poll()).status,'pending');
  resultSession = {...resultSession,disposition:'resumed'};
  assert.deepEqual((await poll()).sessionReceipt,resultSession);
  assert.deepEqual(jobsStore.get(JOB).sessionReceipt,resultSession);
});
