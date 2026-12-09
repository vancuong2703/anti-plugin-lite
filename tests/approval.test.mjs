import test from 'node:test';
import assert from 'node:assert/strict';
import { createApprovalBroker, NO_INAPP, normalizeApprovalRequest } from '../lib/approval.mjs';

const noInApp = async () => { throw Object.assign(new Error(NO_INAPP), { code: NO_INAPP }); };
const req = (extra = {}) => ({ kind: 'path', title: 'Mở file ngoài workspace?', message: 'File nằm ngoài workspace.', detail: 'C:\\x\\y.txt', choices: ['once', 'deny'], ...extra });

test('in-app answers are returned as-is when they are one of the offered choices', async () => {
  const seen = [];
  const b = createApprovalBroker({ showInApp: async (r) => { seen.push(r); return 'once'; }, nativeConfirm: async () => { throw new Error('must not be called'); } });
  assert.equal(await b.request(req()), 'once');
  assert.deepEqual(seen[0].choices, ['once', 'deny']);
  assert.equal(seen[0].title, 'Mở file ngoài workspace?');
  assert.equal(seen[0].detail, 'C:\\x\\y.txt');
  const three = createApprovalBroker({ showInApp: async () => 'always' });
  assert.equal(await three.request(req({ kind: 'a', choices: ['once', 'always', 'deny'] })), 'always');
});

test('an in-app answer outside the offered choices is a deny', async () => {
  const b = createApprovalBroker({ showInApp: async () => 'always' });
  assert.equal(await b.request(req({ kind: 'k1' })), 'deny', 'always was not offered');
  const c = createApprovalBroker({ showInApp: async () => 'yes' });
  assert.equal(await c.request(req({ kind: 'k2' })), 'deny');
  const d = createApprovalBroker({ showInApp: async () => true });
  assert.equal(await d.request(req({ kind: 'k3' })), 'deny');
});

test('invalid choices fall back to once/deny', async () => {
  const seen = [];
  const b = createApprovalBroker({ showInApp: async (r) => { seen.push(r.choices); return 'deny'; }, cooldownMs: 0 });
  await b.request(req({ choices: ['always'] }));
  await b.request(req({ choices: 'once' }));
  await b.request(req({ choices: ['deny', 'once', 'always'] }));
  await b.request(req({ choices: undefined }));
  assert.deepEqual(seen, [['once', 'deny'], ['once', 'deny'], ['once', 'deny'], ['once', 'deny']]);
});

test('NO_INAPP falls back to the native dialog: Yes is once, everything else is deny', async () => {
  const prompts = [];
  let answer = true;
  const b = createApprovalBroker({ showInApp: noInApp, nativeConfirm: async (o) => { prompts.push(o); return answer; }, cooldownMs: 0 });
  assert.equal(await b.request(req({ choices: ['once', 'always', 'deny'] })), 'once', 'native has no "always"');
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].title, 'Agy Lite');
  assert.equal(prompts[0].kind, 'path');
  assert.match(prompts[0].message, /Mở file ngoài workspace\?/);
  assert.match(prompts[0].message, /C:\\x\\y\.txt/);
  assert.match(prompts[0].message, /File nằm ngoài workspace\./);
  answer = false;
  assert.equal(await b.request(req()), 'deny');
  answer = 'Yes';
  assert.equal(await b.request(req()), 'deny', 'only strict true counts');
  const thrower = createApprovalBroker({ showInApp: noInApp, nativeConfirm: async () => { throw new Error('x'); } });
  assert.equal(await thrower.request(req()), 'deny');
  const none = createApprovalBroker({ showInApp: noInApp });
  assert.equal(await none.request(req()), 'deny', 'no native fallback configured');
  const noShow = createApprovalBroker({ nativeConfirm: async () => true });
  assert.equal(await noShow.request(req()), 'once', 'no in-app at all: native');
  const codeOnly = createApprovalBroker({ showInApp: async () => { throw Object.assign(new Error('whatever'), { code: NO_INAPP }); }, nativeConfirm: async () => true });
  assert.equal(await codeOnly.request(req()), 'once');
});

test('other in-app failures deny without a second (native) prompt', async () => {
  let natives = 0;
  const b = createApprovalBroker({ showInApp: async () => { throw new Error('CDP_CLOSED'); }, nativeConfirm: async () => { natives++; return true; } });
  assert.equal(await b.request(req()), 'deny');
  assert.equal(natives, 0);
});

test('text is cleaned of control and bidi characters and capped', () => {
  const r = normalizeApprovalRequest({ kind: 'x'.repeat(400), title: 'a\u202Eb\u0000c', message: 'line1\nline2\u2066', detail: 'd'.repeat(5000), choices: ['once', 'deny'], lang: 'fr' });
  assert.equal(r.kind.length, 300);
  assert.ok(!/[\u202A-\u202E\u2066-\u2069\u0000]/.test(r.title + r.message));
  assert.match(r.message, /line1\nline2/);
  assert.ok(r.detail.length <= 2000);
  assert.ok(r.title.length <= 200);
  assert.equal(r.lang, 'vi');
  assert.equal(normalizeApprovalRequest({ lang: 'en' }).lang, 'en');
  assert.equal(normalizeApprovalRequest({}).kind, 'default');
  assert.equal(normalizeApprovalRequest({ title: { toString: () => 'x' } }).title, '', 'non-strings are dropped');
});

// Anti-spam, run once against each path.
const paths = {
  'in-app': (answerFn, count) => ({ showInApp: async (r) => { count.n++; return answerFn(r); }, nativeConfirm: async () => { throw new Error('unused'); } }),
  native: (answerFn, count) => ({ showInApp: noInApp, nativeConfirm: async (o) => { count.n++; return (await answerFn(o)) === 'once'; } }),
};

for (const [name, mk] of Object.entries(paths)) {
  test(`anti-spam (${name}): one prompt at a time; up to 3 more wait in FIFO order, beyond that deny`, async () => {
    const releases = [];
    const order = [];
    const count = { n: 0 };
    const b = createApprovalBroker(mk((r) => { order.push(r.kind); return new Promise((res) => { releases.push(res); }); }, count));
    const tick = () => new Promise((r) => setTimeout(r, 5));
    const first = b.request(req({ kind: 'a' }));
    await tick();
    const queued = [b.request(req({ kind: 'b' })), b.request(req({ kind: 'c' })), b.request(req({ kind: 'd' }))];
    assert.equal(await b.request(req({ kind: 'e' })), 'deny', 'fourth waiting request is refused');
    assert.equal(count.n, 1, 'still only one prompt on screen');
    releases[0]('once');
    assert.equal(await first, 'once');
    await tick();
    assert.equal(count.n, 2);
    releases[1]('deny');
    assert.equal(await queued[0], 'deny');
    await tick();
    releases[2]('once');
    assert.equal(await queued[1], 'once');
    await tick();
    releases[3]('once');
    assert.equal(await queued[2], 'once');
    assert.deepEqual(order, ['a', 'b', 'c', 'd'], 'FIFO');
  });

  test(`anti-spam (${name}): a queued request re-checks the cooldown when its turn comes`, async () => {
    let release;
    const count = { n: 0 };
    const b = createApprovalBroker(mk(() => new Promise((res) => { release = res; }), count));
    const first = b.request(req({ kind: 'permission' }));
    await new Promise((r) => setTimeout(r, 5));
    const second = b.request(req({ kind: 'permission' }));
    release('deny');
    assert.equal(await first, 'deny');
    assert.equal(await second, 'deny', 'refused by the cooldown the first answer started');
    assert.equal(count.n, 1);
  });

  test(`anti-spam (${name}): after a deny the same kind is refused for 60 s; other kinds still ask`, async () => {
    let t = 1_000_000;
    let answer = 'deny';
    const count = { n: 0 };
    const b = createApprovalBroker({ ...mk(() => answer, count), now: () => t });
    assert.equal(await b.request(req({ kind: 'permission' })), 'deny');
    assert.equal(count.n, 1);
    answer = 'once';
    assert.equal(await b.request(req({ kind: 'permission' })), 'deny', 'cooldown: refused without a prompt');
    assert.equal(count.n, 1);
    assert.equal(await b.request(req({ kind: 'provider:https://x.example' })), 'once');
    assert.equal(count.n, 2);
    t += 59_000;
    assert.equal(await b.request(req({ kind: 'permission' })), 'deny');
    assert.equal(count.n, 2);
    t += 2_000;
    assert.equal(await b.request(req({ kind: 'permission' })), 'once');
    assert.equal(count.n, 3);
  });

  test(`anti-spam (${name}): at most 5 prompts in any rolling 10 minutes`, async () => {
    let t = 5_000_000;
    const count = { n: 0 };
    const b = createApprovalBroker({ ...mk(() => 'once', count), now: () => t });
    for (let i = 0; i < 5; i++) { assert.equal(await b.request(req({ kind: `k${i}` })), 'once'); t += 60_000; }
    assert.equal(await b.request(req({ kind: 'k9' })), 'deny');
    assert.equal(count.n, 5);
    t += 301_000;
    assert.equal(await b.request(req({ kind: 'k9' })), 'once');
    assert.equal(count.n, 6);
    assert.equal(await b.request(req({ kind: 'k10' })), 'deny');
  });
}

test('anti-spam: an in-app error starts the cooldown like a deny', async () => {
  let t = 10;
  let n = 0;
  const b = createApprovalBroker({ showInApp: async () => { n++; throw new Error('boom'); }, now: () => t });
  assert.equal(await b.request(req({ kind: 'cwd' })), 'deny');
  assert.equal(await b.request(req({ kind: 'cwd' })), 'deny');
  assert.equal(n, 1);
});

test('anti-spam: the NO_INAPP probe and its native fallback count as a single prompt', async () => {
  let t = 0;
  let natives = 0;
  const b = createApprovalBroker({ showInApp: noInApp, nativeConfirm: async () => { natives++; return true; }, now: () => t });
  for (let i = 0; i < 5; i++) assert.equal(await b.request(req({ kind: `n${i}` })), 'once');
  assert.equal(natives, 5);
  assert.equal(await b.request(req({ kind: 'n9' })), 'deny');
  assert.equal(natives, 5);
});

test('cooldown applies only to permission, provider:*, path and cwd', async () => {
  let t = 1_000;
  let n = 0;
  const b = createApprovalBroker({ showInApp: async () => { n++; return 'deny'; }, now: () => t });
  for (const kind of ['permission', 'provider:https://x.example', 'path', 'cwd']) {
    assert.equal(await b.request(req({ kind })), 'deny');
    assert.equal(await b.request(req({ kind })), 'deny');
  }
  assert.equal(n, 4, 'second request of each cooled-down kind never prompted');
  t += 3_600_000;
  const c = createApprovalBroker({ showInApp: async () => { n++; return 'deny'; }, now: () => t });
  n = 0;
  assert.equal(await c.request(req({ kind: 'other' })), 'deny');
  assert.equal(await c.request(req({ kind: 'other' })), 'deny');
  assert.equal(n, 2, 'other kinds have no cooldown');
});

test('action:* kinds skip the cooldown and the 5-per-10-min cap, with their own cap of 30', async () => {
  let t = 0;
  let n = 0;
  let answer = 'deny';
  const b = createApprovalBroker({ showInApp: async () => { n++; return answer; }, now: () => t });
  const kind = 'action:C:\ws:exec';
  assert.equal(await b.request(req({ kind })), 'deny');
  answer = 'once';
  assert.equal(await b.request(req({ kind })), 'once', 'no cooldown after a deny');
  for (let i = 2; i < 30; i++) assert.equal(await b.request(req({ kind: i % 2 ? kind : 'action:C:\ws:write' })), 'once');
  assert.equal(n, 30);
  assert.equal(await b.request(req({ kind })), 'deny', 'own cap of 30 per 10 minutes');
  assert.equal(n, 30);
  // The general cap is untouched by action prompts.
  for (let i = 0; i < 5; i++) assert.equal(await b.request(req({ kind: `k${i}` })), 'once');
  assert.equal(await b.request(req({ kind: 'k9' })), 'deny');
  t += 600_001;
  assert.equal(await b.request(req({ kind })), 'once', 'window rolls over');
});

test('N3: queued non-action requests share the 120 s budget and expire instead of flashing past timeout', async () => {
  let t = 10_000;
  const seen = [];
  const releases = [];
  const b = createApprovalBroker({
    now: () => t,
    maxQueueWaitMs: 120_000,
    minDisplayMs: 10_000,
    showInApp: (r) => { seen.push(r); return new Promise((res) => releases.push(res)); },
  });
  const tick = () => new Promise((r) => setTimeout(r, 5));
  const p1 = b.request(req({ kind: 'k1' }));
  await tick();
  const p2 = b.request(req({ kind: 'k2' }));
  const p3 = b.request(req({ kind: 'k3' }));
  // First prompt takes 40 s -> second gets remaining 80 s timeoutMs
  t += 40_000;
  releases[0]('once');
  assert.equal(await p1, 'once');
  await tick();
  assert.equal(seen.length, 2);
  assert.equal(seen[1].timeoutMs, 80_000);
  // Second takes another 75 s (total wait for p3 = 115 s -> remaining 5 s < 10 s minDisplayMs -> denied without prompt)
  t += 75_000;
  releases[1]('once');
  assert.equal(await p2, 'once');
  assert.equal(await p3, 'deny');
  assert.equal(seen.length, 2, 'p3 denied without showing a stale card');
});
