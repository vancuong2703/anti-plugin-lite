import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBridge, createHandler, DotGitSubmitUnknownError, encodeComment, parseResult } from '../scripts/dot-review-mcp.mjs';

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
