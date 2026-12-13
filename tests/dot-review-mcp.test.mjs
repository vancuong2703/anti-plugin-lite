import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBridge, createHandler, DotGitSubmitUnknownError, encodeComment, parseResult } from '../scripts/dot-review-mcp.mjs';

import { REQ_V3, RES_V2, ALL_MODES, refValid, hasSecret, sanitizeTask, sanitizeContext, MAX_CONTEXT_CHARS, sanitizePaths, MAILBOX } from '../scripts/dot-review-mcp.mjs';

test('Phase 2 guards task secrets, refs and relative paths', () => {
  assert.equal(ALL_MODES.length, 7);
  assert.equal(sanitizeTask(' \x00Inspect\ncode '), 'Inspect\ncode');
  for (const secret of ['-----BEGIN RSA PRIVATE KEY-----', 'ghp_abc', 'github_pat_abc', 'sk-abc', 'xoxb-abc', 'Bearer abcdef', 'Basic abcdef', 'password=abc', 'api_key: abc', 'access-token=abc']) {
    assert.equal(hasSecret(secret), true);
    assert.throws(() => sanitizeTask(secret), /secret/);
  }
  for (const bad of [null, '', ' ', 'x'.repeat(3001)]) assert.throws(() => sanitizeTask(bad));
  assert.equal(sanitizeTask('x'.repeat(3000)).length, 3000);
  assert.equal(refValid('feature/a-1.0'), true);
  for (const ref of ['', '../bad', 'a..b', '/main', 'main/', 'a//b', 'a b', 'a'.repeat(121)]) assert.equal(refValid(ref), false);
  assert.deepEqual(sanitizePaths(['lib/a.mjs','tests\\a.mjs']), ['lib/a.mjs','tests\\a.mjs']);
  assert.throws(() => sanitizePaths(['config/token=fixture']), /possible secret/);
  for (const paths of [[], null, Array(13).fill('ok'), ['../x'], ['a/../b'], ['a\\..\\b'], ['/x'], ['\\x'], ['C:x'], ['https://x'], ['x\n'], ['x'.repeat(201)]]) assert.throws(() => sanitizePaths(paths));
});

test('context is bounded, secret-blocking and upgrades legacy UI/tests requests to v3', async () => {
  assert.equal(MAX_CONTEXT_CHARS, 6000);
  assert.equal(sanitizeContext(' \x00DOM\n\tstyle '), 'DOM\n\tstyle');
  assert.equal(sanitizeContext('x'.repeat(6000)).length, 6000);
  for (const bad of [null, '', ' ', 'x'.repeat(6001), 'Bearer abc', 'api_key=abc']) {
    assert.throws(() => sanitizeContext(bad));
    const f = phase2Bridge();
    await assert.rejects(f.bridge('dot_submit', { pr:1, mode:'ui', sourcePr:7, context:bad }));
    assert.equal(f.calls.length, 0);
  }
  for (const mode of ['ui','tests','ask']) {
    const f = phase2Bridge();
    await f.bridge('dot_submit', { pr:1, mode, sourcePr:7, context:' \x00DOM\n\tstyle ', ...(mode === 'ask' ? { task:'x'.repeat(3000) } : {}) });
    const body = f.calls.at(-1).at(-1).slice(5);
    assert.ok(body.startsWith(REQ_V3));
    const payload = JSON.parse(body.split('\n')[2]);
    assert.equal(payload.context, 'DOM\n\tstyle');
    if (mode === 'ask') assert.equal(payload.task.length, 3000);
  }
});

test('v2 result findings and Draft PR are strictly validated; v1 remains exact', () => {
  const finding = { severity:'warning', file:'lib/a.mjs', line:1, message:'Review this' };
  const draft = { repo, number:9, branch:'dot/fix', head_sha:sha, draft:true };
  const value = { ...output, findings:[finding], pr:draft, actions:[{ type:'offer_test', preset:'npm-test' }] };
  const parse = (x, context = { ...job, mode:'implement', sourceRepo:repo }) =>
    parseResult({ ...result(), body:encodeComment(RES_V2, x) }, context, actors);
  const parsed = parse(value);
  assert.deepEqual(parsed.findings, [finding]);
  assert.deepEqual(parsed.resultPr, { repo, number:9, branch:'dot/fix', headSha:sha, draft:true, url:'https://github.com/' + repo + '/pull/9' });
  assert.equal(parsed.actions[0].requiresConfirmation, true);
  assert.equal(parse(value, job), null);
  assert.equal(parse(value, { ...job, mode:'code-review', sourceRepo:repo }), null);
  assert.equal(parse(value, { ...job, mode:'implement', sourceRepo:owner + '/Other' }), null);
  assert.equal(parse(value, { ...job, mode:'implement', sourceRepo:repo.toUpperCase() }).resultPr.repo, repo);
  assert.equal(parseResult(result(value), job, actors), null);
  for (const bad of [
    { ...value, extra:true }, { ...value, findings:null }, { ...value, findings:Array(26).fill(finding) },
    ...[{ file:'../x' }, { severity:'critical' }, { line:0 }, { line:1000001 }, { message:'' }, { message:'x'.repeat(401) }, { extra:true }].map(x => ({ ...value, findings:[{ ...finding, ...x }] })),
    ...[{ repo:MAILBOX }, { repo:'foreign/repo' }, { repo:repo + ',other' }, { number:0 }, { branch:'MAIN' }, { branch:'master' }, { draft:false }, { head_sha:'HEAD' }, { url:'https://evil.invalid' }].map(x => ({ ...value, pr:{ ...draft, ...x } })),
  ]) assert.equal(parse(bad), null);
  assert.equal(parseResult({ ...result(), body:encodeComment(RES_V2, { ...value, summary:'x'.repeat(14000) }) }, job, actors), null);
  assert.deepEqual(parse({ ...output, findings:[] }).findings, []);
});

function phase2Bridge(options = {}) {
  const actor = { login:owner, id:187089000 };
  const calls = [];
  const target = options.target || repo;
  const privateRepo = { full_name:MAILBOX, private:true };
  const api = async a => {
    calls.push(a);
    if (a[0] === '/repos/' + MAILBOX + '/pulls/1') return { ...pr, number:1, user:actor, head:{ sha, repo:privateRepo, ref:'mailbox/inbox' }, base:{ repo:privateRepo, ref:'main' } };
    if (a[0] === '/user') return actor;
    if (a[0] === '--method') return { id:44, user:actor };
    if (options.sourceResponse) return options.sourceResponse(a);
    if (a[0] === '/repos/' + target) return { owner:actor, default_branch:'main' };
    if (a[0].includes('/commits/')) return { sha };
    if (a[0].endsWith('/pulls/7')) return { ...pr, number:7, user:actor, head:{ sha, repo:{ full_name:target } }, base:{ repo:{ full_name:target } } };
    throw Error('Unexpected API');
  };
  return { calls, bridge:createBridge({ api, repository:MAILBOX, allowedPr:1, mailboxReviews:true, makeId:()=>id, allowedRepos:[target], ...options }) };
}

test('v3 resolves default branches, refs and PRs, pins SHA and emits read-only/draft delivery', async () => {
  for (const mode of ['code-review','security','ask','implement','ui','tests']) {
    const target = owner + '/Other';
    const f = phase2Bridge({ target, allowImplement:true, allowedRepos:[target.toUpperCase(), target] });
    const args = { pr:1, mode, sourceRepo:target.toLowerCase(), task:'Inspect this', paths:['lib/a.mjs'],
      ...(['ui','tests'].includes(mode) ? { sourcePr:7 } : {}) };
    const answer = await f.bridge('dot_submit', args);
    const body = f.calls.at(-1).at(-1).slice(5);
    assert.ok(body.startsWith(REQ_V3));
    const payload = JSON.parse(body.split('\n')[2]);
    assert.equal(payload.source_repo, target);
    assert.equal(payload.source_head_sha, sha);
    assert.equal(payload.allow_main_push, false);
    assert.equal(payload.delivery, mode === 'implement' ? 'draft_pr' : 'read_only');
    assert.equal(answer.sourceRepo, target);
    assert.equal(answer.sourceHeadSha, sha);
    assert.equal(answer.sourcePr ?? answer.sourceRef, ['ui','tests'].includes(mode) ? 7 : 'main');
  }
  const f = phase2Bridge();
  const r = await f.bridge('dot_submit', { pr:1, mode:'security', sourceRef:'feature/a', sourceHeadSha:sha });
  assert.equal(r.sourceRef, 'feature/a');
  assert.ok(f.calls.some(a => a[0].endsWith('/commits/feature%2Fa')));
});

test('v3 rejects invalid sources, secrets and implement without consent before POST', async () => {
  for (const args of [
    { mode:'implement', task:'Fix' }, { mode:'ask' }, { mode:'ask', task:'secret=abc' },
    { mode:'security', sourceRepo:'foreign/repo' }, { mode:'security', sourceRepo:MAILBOX },
    { mode:'ui', task:'Inspect' }, { mode:'security', sourcePr:7, sourceRef:'main' },
    { mode:'security', sourcePr:0 }, { mode:'security', sourceRef:'../main' },
    { mode:'security', sourceHeadSha:'HEAD' }, { mode:'security', paths:['../bad'] },
    { mode:'security', command:'exec' }, { mode:'ui', sourceRepo:12 },
  ]) {
    const f = phase2Bridge();
    await assert.rejects(f.bridge('dot_submit', { pr:1, ...args }));
    assert.equal(f.calls.length, 0);
  }
  for (const response of [
    () => ({ owner:{ login:'foreign', id:187089000 }, default_branch:'main' }),
    () => ({ owner:{ login:owner, id:1 }, default_branch:'main' }),
    a => a[0].includes('/commits/') ? { sha:'HEAD' } : { owner:{ login:owner, id:187089000 }, default_branch:'main' },
  ]) {
    const f = phase2Bridge({ sourceResponse:response });
    await assert.rejects(f.bridge('dot_submit', { pr:1, mode:'security' }));
    assert.ok(f.calls.every(a => a[0] !== '--method'));
  }
  const f = phase2Bridge();
  await assert.rejects(f.bridge('dot_submit', { pr:1, mode:'security', sourceHeadSha:'c'.repeat(40) }), /match/);
  assert.ok(f.calls.every(a => a[0] !== '--method'));
});

const owner = 'vancuong2703';
const repo = owner+'/anti-plugin-lite';
const sha = 'a'.repeat(40);
const id = 'b9b45a31-c9f4-4536-ab8f-2054a33e249f';
const job = {pr:3, jobId:id, headSha:sha};
const pr = {number:3, state:'open', draft:true, title:'[dot-review] Sandbox', user:{login:owner},
  head:{sha, repo:{full_name:repo}},base:{repo:{full_name:repo}}};
const output = {job_id:id, head_sha:sha, status:'done', summary:'Review complete', actions:[{type:'show_summary'},{type:'offer_test',preset:'bridge-unit'}]};
const result = (value=output, login='trusted-bot[bot]') => ({id:81,user:{login},body:encodeComment('agy-dot-result/v1',value)});
const actors = new Set(['trusted-bot[bot]']);

test('maps approved result shapes to display-only actions and nothing executable', () => {
  const x = parseResult(result(),job,actors);
  assert.deepEqual(x.actions,[{tool:'ui.show_summary',arguments:{text:'Review complete'}},{
    tool:'ui.offer_test',arguments:{preset:'bridge-unit',label:'Node: Dot bridge unit tests'},requiresConfirmation:true,
  }]);
  const bad = [
    { ...output, head_sha:'c'.repeat(40) },
    { ...output, job_id:'other' },
    { ...output, actions:[{type:'offer_test',preset:'unknown'}] },
    { ...output, actions:[{type:'offer_test',preset:'bridge-unit',cwd:'/elsewhere'}] },
    { ...output, actions:[{type:'run_command'}] },
    { ...output, actions:[{type:'show_summary',url:'https://example.invalid'}] },
  ];
  for (const x of bad) assert.equal(parseResult(result(x),job,actors),null);
  assert.equal(parseResult(result(output,'someone-else'),job,actors),null);
});

test('submit binds the job to the approved draft PR head; result ignores untrusted comments', async () => {
  const calls = [];
  const api = async a => {
    calls.push(a);
    if (a[0].endsWith('/pulls/3')) return pr;
    if (a[0] === '/user') return {login:owner};
    if (a[0] === '--method') return {id:44,user:{login:owner}};
    return [result(output,'stranger'),result()];
  };
  const bridge=createBridge({api,allowedPr:3,resultActor:'trusted-bot[bot]',makeId:()=>id});
  assert.deepEqual(await bridge('dot_submit',{pr:3,mode:'ui'}),{status:'submitted',...job,commentId:44});
  assert.equal(calls[2].at(-1),'body='+encodeComment('agy-dot-request/v1',{job_id:id,head_sha:sha,mode:'ui'}));
  assert.equal((await bridge('dot_result',job)).commentId,81);
  const count=calls.length;
  await assert.rejects(bridge('dot_submit',{pr:4,mode:'ui'}),/Only the configured PR/);
  await assert.rejects(bridge('dot_submit',{pr:3,mode:'ui',prompt:'anything'}),/allowed mode/);
  assert.equal(calls.length,count);
});

test('head changes produce stale and closed/fork PRs are rejected before any write', async () => {
  const head={...pr.head,sha:'c'.repeat(40)};
  const bridge=createBridge({allowedPr:3,api:async()=>({...pr,head})});
  assert.deepEqual(await bridge('dot_result',job), {status:'stale',jobId:id});
  for(const incoming of [{...pr,state:'closed'},{...pr,head:{...head,repo:{full_name:'someone/fork'}}}]){
    const rejectBridge=createBridge({allowedPr:3,api:async a=>{
      assert.ok(a[0].endsWith('/pulls/3'));
      return incoming;
    }});
    await assert.rejects(rejectBridge('dot_submit',{pr:3,mode:'tests'}),/open draft/);
  }
});

test('MCP lists both calls and returns structured content', async () => {
  const call=createHandler(async()=>({status:'pending'}));
  const { result:{tools} }=await call({id:1,method:'tools/list'});
  assert.deepEqual(tools.map(t=>t.name),['dot_submit','dot_result']);
  const res=await call({id:2,method:'tools/call',params:{name:'dot_result',arguments:job}});
  assert.deepEqual(res.result.structuredContent,{status:'pending'});
});

test('private mailbox accepts a ping but not PR file review or an arbitrary repo', async () => {
  const mailbox = 'vancuong2703/dot-gpt-mailbox';
  const bridge = createBridge({ repository:mailbox, allowedPr:3, makeId:()=>id, api: async a=>{
    if (a[0]==='/user') return {login:owner};
    if (a[0]==='/repos/'+mailbox+'/pulls/3') return {...pr,head:{sha,repo:{full_name:mailbox,private:true}},base:{repo:{full_name:mailbox,private:true}}};
    assert.equal(a[2],'/repos/'+mailbox+'/issues/3/comments');
    return {id:42,user:{login:owner}};
  }});
  await assert.rejects(bridge('dot_submit',{pr:3,mode:'tests'}),/only accepts summary/);
  assert.equal((await bridge('dot_submit',{pr:3,mode:'summary'})).commentId,42);
  assert.throws(()=>createBridge({repository:'someone/unknown',allowedPr:3}),/approved dot-mailbox/);
  const publicBridge = createBridge({repository:mailbox,allowedPr:3,api:async()=>({...pr,head:{sha,repo:{full_name:mailbox,private:false}},base:{repo:{full_name:mailbox,private:false}}})});
  await assert.rejects(publicBridge('dot_submit',{pr:3,mode:'summary'}),/must stay private/);
});

test('dot_result paginates beyond 100 comments, falls back to previous page, and handles overflow race', async () => {
  const older = { ...result({ ...output, summary:'Older' }), id:201 };
  const newer = { ...result({ ...output, summary:'Newer' }), id:205 };

  // 1) p.comments === 205: queries page=3 first and scans newest-first
  const calls1 = [];
  const bridge1 = createBridge({
    allowedPr:3, resultActor:'trusted-bot[bot]',
    api: async a => {
      calls1.push(a[0]);
      if (a[0].endsWith('/pulls/3')) return { ...pr, comments:205 };
      if (a[0].endsWith('/issues/3/comments?per_page=100&page=3')) return [older, newer];
      throw Error('Unexpected call: ' + a[0]);
    },
  });
  const r1 = await bridge1('dot_result', job);
  assert.equal(r1.commentId, 205);
  assert.equal(r1.summary, 'Newer');
  assert.deepEqual(calls1.slice(1), ['/repos/' + repo + '/issues/3/comments?per_page=100&page=3']);

  // 2) Boundary fallback: page=3 has no match, falls back to page=2
  const calls2 = [];
  const bridge2 = createBridge({
    allowedPr:3, resultActor:'trusted-bot[bot]',
    api: async a => {
      calls2.push(a[0]);
      if (a[0].endsWith('/pulls/3')) return { ...pr, comments:205 };
      if (a[0].endsWith('/issues/3/comments?per_page=100&page=3')) return [];
      if (a[0].endsWith('/issues/3/comments?per_page=100&page=2')) return [older];
      throw Error('Unexpected call: ' + a[0]);
    },
  });
  const r2 = await bridge2('dot_result', job);
  assert.equal(r2.commentId, 201);
  assert.deepEqual(calls2.slice(1), [
    '/repos/' + repo + '/issues/3/comments?per_page=100&page=3',
    '/repos/' + repo + '/issues/3/comments?per_page=100&page=2',
  ]);

  // 3) Overflow race: p.comments === 100 and page=1 returns 100 comments -> checks page=2
  const calls3 = [];
  const fullPage = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, user:{ login:'stranger' }, body:'noise' }));
  const bridge3 = createBridge({
    allowedPr:3, resultActor:'trusted-bot[bot]',
    api: async a => {
      calls3.push(a[0]);
      if (a[0].endsWith('/pulls/3')) return { ...pr, comments:100 };
      if (a[0].endsWith('/issues/3/comments?per_page=100&page=1')) return fullPage;
      if (a[0].endsWith('/issues/3/comments?per_page=100&page=2')) return [newer];
      throw Error('Unexpected call: ' + a[0]);
    },
  });
  const r3 = await bridge3('dot_result', job);
  assert.equal(r3.commentId, 205);
  assert.deepEqual(calls3.slice(1), [
    '/repos/' + repo + '/issues/3/comments?per_page=100&page=1',
    '/repos/' + repo + '/issues/3/comments?per_page=100&page=2',
  ]);
});

test('review metadata is available immediately before the only POST even if the response is lost', async () => {
  const mailbox = 'vancuong2703/dot-gpt-mailbox';
  const actor = { login:owner,id:187089000 };
  const sourceHeadSha = 'b'.repeat(40);
  const calls = [];
  const bridge = createBridge({
    repository:mailbox, allowedPr:1, mailboxReviews:true, makeId:()=>id,
    onSubmitting: meta => { calls.push(meta); },
    api: async a => {
      if (a[0] === '/repos/'+mailbox+'/pulls/1') {
        const privateRepo = { full_name:mailbox,private:true };
        return { ...pr,number:1,user:actor,head:{ sha,repo:privateRepo,ref:'mailbox/inbox' },base:{ repo:privateRepo,ref:'main' } };
      }
      if (a[0] === '/user') return actor;
      if (a[0] === '/repos/'+repo+'/pulls/21') return { ...pr, number:21, user:actor, head:{ ...pr.head,sha:sourceHeadSha } };
      calls.push(a);
      throw Error('POST response unavailable');
    },
  });
  await assert.rejects(bridge('dot_submit',{pr:1,mode:'ui',sourcePr:21}), err=>{
    assert.ok(err instanceof DotGitSubmitUnknownError);
    assert.deepEqual(err.job,{pr:1,jobId:id,headSha:sha,sourcePr:21,sourceHeadSha});
    return true;
  });
  assert.deepEqual(calls,[
    {pr:1,jobId:id,headSha:sha,sourcePr:21,sourceHeadSha},
    ['--method','POST','/repos/'+mailbox+'/issues/1/comments','-f','body='+encodeComment('agy-dot-request/v2',{
      job_id:id,head_sha:sha,mode:'ui',source_pr:21,source_head_sha:sourceHeadSha,
    })],
  ]);
});
