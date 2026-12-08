import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { searchTranscripts } from '../lib/search.mjs';

const root = mkdtempSync(join(tmpdir(), 'agy-search-'));
test.after(() => rmSync(root, { recursive: true, force: true }));

function makeConv(appData, id, steps, mtimeSec) {
  const dir = join(appData, 'brain', id, '.system_generated', 'logs');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'transcript.jsonl');
  writeFileSync(file, steps.map(s => JSON.stringify(s)).join('\n') + '\n');
  if (mtimeSec) utimesSync(file, mtimeSec, mtimeSec);
}
const user = (i, text) => ({ type: 'USER_INPUT', step_index: i, content: `<USER_REQUEST>${text}</USER_REQUEST>` });
const planner = (i, content, tool_calls) => ({ type: 'PLANNER_RESPONSE', step_index: i, content, tool_calls });
const generic = (i, content) => ({ type: 'GENERIC', step_index: i, content });

function fixture(name) {
  const appData = join(root, name);
  mkdirSync(join(appData, 'brain'), { recursive: true });
  return appData;
}

test('finds each kind', async () => {
  const appData = fixture('kinds');
  makeConv(appData, 'c1', [user(0, 'please find zebrafish here'), planner(1, 'the zebrafish answer')]);
  makeConv(appData, 'c2', [planner(2, 'see:\n```js\nconst zebrafish = 1;\n```\n')]);
  makeConv(appData, 'c3', [
    planner(3, '', [{ name: 'run_command', args: { CommandLine: 'echo zebrafish-cmd' } }]),
    generic(4, 'Command output:\nzebrafish-out'),
  ]);
  const r = await searchTranscripts('zebrafish', { appData, maxResults: 50 });
  const kinds = r.results.map(x => x.kind).sort();
  assert.deepEqual(kinds, ['code', 'command', 'output', 'prompt', 'response']);
  assert.equal(r.query, 'zebrafish');
  assert.equal(r.scope, 'all');
  assert.equal(r.scannedConversations, 3);
});

test('scope code returns only code|command|output; text excludes them', async () => {
  const appData = fixture('scope');
  makeConv(appData, 'a', [user(0, 'zebrafish prompt'), planner(1, 'zebrafish reply')]);
  makeConv(appData, 'b', [
    planner(2, 'x\n```\nzebrafish code\n```'),
    planner(3, '', [{ name: 'run_command', args: { CommandLine: 'zebrafish cmd' } }]),
    generic(4, 'Command output: zebrafish out'),
  ]);
  const code = await searchTranscripts('zebrafish', { appData, scope: 'code' });
  assert.ok(code.results.length >= 3);
  for (const r of code.results) assert.ok(['code', 'command', 'output'].includes(r.kind));
  const text = await searchTranscripts('zebrafish', { appData, scope: 'text' });
  for (const r of text.results) assert.ok(['prompt', 'response'].includes(r.kind));
  assert.deepEqual(text.results.map(r => r.kind).sort(), ['prompt', 'response', 'response']);
});

test('accented query, special chars, short query', async () => {
  const appData = fixture('misc');
  makeConv(appData, 'c1', [user(0, 'mọi thứ đều ổn rồi'), planner(1, 'quote a"b\\c here')]);
  const a = await searchTranscripts('ổn', { appData });
  assert.equal(a.results.length, 1);
  assert.equal(a.results[0].snippet.substr(a.results[0].matchIndex, a.results[0].matchLength), 'ổn');
  const b = await searchTranscripts('a"b\\c', { appData });
  assert.equal(b.results.length, 1);
  assert.equal(b.results[0].kind, 'response');
  assert.equal(b.results[0].snippet.substr(b.results[0].matchIndex, b.results[0].matchLength), 'a"b\\c');
  const c = await searchTranscripts('a', { appData });
  assert.deepEqual(c.results, []);
});

test('excludeIds, turnNumber, ordering, maxResults', async () => {
  const appData = fixture('order');
  makeConv(appData, 'old', [user(0, 'hello'), planner(1, 'needle old')], 1000);
  makeConv(appData, 'mid', [user(0, 'one'), planner(1, 'x'), user(2, 'two'), planner(3, 'needle mid')], 2000);
  makeConv(appData, 'new', [user(0, 'a'), planner(1, 'needle new')], 3000);
  const r = await searchTranscripts('needle', { appData });
  assert.deepEqual(r.results.map(x => x.conversationId), ['new', 'mid', 'old']);
  const mid = r.results.find(x => x.conversationId === 'mid');
  assert.equal(mid.turnNumber, 2);
  assert.equal(mid.stepIndexStart, 2);
  assert.equal(mid.stepIndex, 3);
  assert.equal(mid.fallbackTitle, 'one');
  assert.equal(r.results.find(x => x.conversationId === 'old').turnNumber, 1);
  const ex = await searchTranscripts('needle', { appData, excludeIds: ['new'] });
  assert.deepEqual(ex.results.map(x => x.conversationId), ['mid', 'old']);
  const lim = await searchTranscripts('needle', { appData, maxResults: 2 });
  assert.equal(lim.results.length, 2);
  assert.equal(lim.truncated, true);
});

test('missing brain dir returns empty', async () => {
  const r = await searchTranscripts('needle', { appData: join(root, 'nope') });
  assert.deepEqual(r.results, []);
});

test('large file: only the tail is scanned, turn number comes from the prefix', async () => {
  const appData = fixture('big');
  const pad = i => planner(i, 'p'.repeat(300));
  makeConv(appData, 'big', [
    user(0, 'first midneedle'), pad(1), user(2, 'second'), pad(3), pad(4), planner(5, 'midneedle again ' + 'q'.repeat(200)),
    pad(6), pad(7), user(8, 'third'), planner(9, 'tailneedle here'),
  ]);
  const opts = { appData, maxFileBytes: 1500, tailBytes: 600 };
  const tail = await searchTranscripts('tailneedle', opts);
  assert.equal(tail.results.length, 1);
  assert.equal(tail.results[0].turnNumber, 3);
  assert.equal(tail.results[0].stepIndexStart, 8);
  assert.equal(tail.results[0].stepIndex, 9);
  const mid = await searchTranscripts('midneedle', opts);
  assert.deepEqual(mid.results, []);
});
