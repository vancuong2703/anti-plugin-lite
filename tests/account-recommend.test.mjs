import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreAccountQuota, recommendAccountSwitch } from '../lib/account-recommend.mjs';

function makeAcc(email, { status = 'signed_out', recoveryState = 'ready', fullRemainingMs = 0, fullReadyAtIso = null, lastSeenAt = 1000, groups = [] } = {}) {
  return { email, status, recoveryState, isReady: recoveryState === 'ready', fullRemainingMs, fullReadyAtIso, lastSeenAt, groups };
}

test('scoreAccountQuota uses min(5h, weekly) bottleneck and handles active vs signed_out projectedPercent', () => {
  const active = makeAcc('a@gmail.com', {
    status: 'active',
    groups: [
      { name: 'Gemini', buckets: [{ window: '5h', lastPercent: 90 }, { window: 'weekly', lastPercent: 15 }] },
      { name: 'Claude', buckets: [{ window: '5h', lastPercent: 80 }, { window: 'weekly', lastPercent: 70 }] },
    ],
  });
  const mA = scoreAccountQuota(active);
  assert.equal(mA.hasQuotaData, true);
  assert.equal(mA.byGroup.gemini.usable, 15);
  assert.equal(mA.byGroup.claude.usable, 70);
  assert.equal(mA.minUsable, 15);
  assert.equal(mA.bottleneckGroup.groupKey, 'gemini');

  const signedOut = makeAcc('b@gmail.com', {
    status: 'signed_out',
    groups: [
      { name: 'Gemini', buckets: [{ window: '5h', lastPercent: 10, projectedPercent: 100 }, { window: 'weekly', lastPercent: 40, projectedPercent: 100 }] },
    ],
  });
  const mB = scoreAccountQuota(signedOut);
  assert.equal(mB.minUsable, 100);
  assert.equal(mB.score, 100);

  const empty = scoreAccountQuota(makeAcc('empty@gmail.com', { groups: [] }));
  assert.equal(empty.hasQuotaData, false);
  assert.equal(empty.score, null);
});

test('recommendAccountSwitch handles high, medium, healthy, sign_in, multi-group preferGroup, and all_low_wait_reset', () => {
  const activeLow = makeAcc('cur@gmail.com', {
    status: 'active',
    groups: [{ name: 'Claude', buckets: [{ window: '5h', lastPercent: 10 }, { window: 'weekly', lastPercent: 60 }] }],
  });
  const readyFull = makeAcc('full@gmail.com', {
    recoveryState: 'ready',
    groups: [{ name: 'Claude', buckets: [{ window: '5h', projectedPercent: 100 }, { window: 'weekly', projectedPercent: 100 }] }],
  });
  const recHigh = makeAccountRec(activeLow, [readyFull]);
  assert.equal(recHigh.shouldSwitch, true);
  assert.equal(recHigh.urgency, 'high');
  assert.equal(recHigh.recommended.email, 'full@gmail.com');
  assert.equal(recHigh.gainPercent, 90);

  // Medium urgency: active at 35%, candidate at 100%
  const activeMed = makeAcc('cur@gmail.com', {
    status: 'active',
    groups: [{ name: 'Claude', buckets: [{ window: '5h', lastPercent: 35 }, { window: 'weekly', lastPercent: 80 }] }],
  });
  const recMed = makeAccountRec(activeMed, [readyFull]);
  assert.equal(recMed.shouldSwitch, true);
  assert.equal(recMed.urgency, 'medium');
  assert.equal(recMed.gainPercent, 65);

  // Active healthy (85%): shouldSwitch false, bestAlternative still populated
  const activeHealthy = makeAcc('cur@gmail.com', {
    status: 'active',
    groups: [{ name: 'Claude', buckets: [{ window: '5h', lastPercent: 85 }, { window: 'weekly', lastPercent: 90 }] }],
  });
  const recHealthy = makeAccountRec(activeHealthy, [readyFull]);
  assert.equal(recHealthy.shouldSwitch, false);
  assert.equal(recHealthy.urgency, 'low');
  assert.equal(recHealthy.bestAlternative.email, 'full@gmail.com');

  // Ranking prefers 85% recovering over 15% recovering even if 15% resets sooner
  const recovHigh = makeAcc('high85@gmail.com', {
    recoveryState: 'recovering',
    fullRemainingMs: 10 * 3600_000,
    groups: [{ name: 'Claude', buckets: [{ window: '5h', projectedPercent: 85 }, { window: 'weekly', projectedPercent: 85 }] }],
  });
  const recovLowSoon = makeAcc('low15@gmail.com', {
    recoveryState: 'recovering',
    fullRemainingMs: 600_000,
    groups: [{ name: 'Claude', buckets: [{ window: '5h', projectedPercent: 15 }, { window: 'weekly', projectedPercent: 15 }] }],
  });
  const recRank = makeAccountRec(activeLow, [recovLowSoon, recovHigh]);
  assert.equal(recRank.recommended.email, 'high85@gmail.com');
  assert.equal(recRank.candidates[0].email, 'high85@gmail.com');

  // preferGroup picks account with higher Claude quota when Gemini is 100% on both
  const claudeBest = makeAcc('claude@gmail.com', {
    recoveryState: 'ready',
    groups: [
      { name: 'Gemini', buckets: [{ window: '5h', projectedPercent: 100 }] },
      { name: 'Claude', buckets: [{ window: '5h', projectedPercent: 95 }] },
    ],
  });
  const geminiOnly = makeAcc('gemini@gmail.com', {
    recoveryState: 'recovering',
    groups: [
      { name: 'Gemini', buckets: [{ window: '5h', projectedPercent: 100 }] },
      { name: 'Claude', buckets: [{ window: '5h', projectedPercent: 20 }] },
    ],
  });
  const recPref = recommendAccountSwitch({ active: activeLow, history: [geminiOnly, claudeBest] }, { preferGroup: 'Claude Opus' });
  assert.equal(recPref.focusGroup, 'claude');
  assert.equal(recPref.recommended.email, 'claude@gmail.com');

  // All low -> all_low_wait_reset with soonestRecovery
  const soonIso = '2026-12-12T23:30:00.000Z';
  const lowA = makeAcc('later@gmail.com', {
    recoveryState: 'recovering',
    fullRemainingMs: 7200_000,
    fullReadyAtIso: '2026-12-13T01:00:00.000Z',
    groups: [{ name: 'Claude', buckets: [{ window: '5h', projectedPercent: 10 }] }],
  });
  const lowB = makeAcc('soon@gmail.com', {
    recoveryState: 'recovering',
    fullRemainingMs: 1800_000,
    fullReadyAtIso: soonIso,
    groups: [{ name: 'Claude', buckets: [{ window: '5h', projectedPercent: 5 }] }],
  });
  const recWait = makeAccountRec(activeLow, [lowA, lowB]);
  assert.equal(recWait.shouldSwitch, false);
  assert.equal(recWait.reasonCode, 'all_low_wait_reset');
  assert.equal(recWait.soonestRecovery.email, 'soon@gmail.com');
  assert.equal(recWait.soonestRecovery.fullReadyAtIso, soonIso);

  // No active account -> sign_in urgency
  const recSignIn = makeAccountRec(null, [readyFull]);
  assert.equal(recSignIn.shouldSwitch, true);
  assert.equal(recSignIn.urgency, 'sign_in');
  assert.equal(recSignIn.recommended.email, 'full@gmail.com');
});

test('targeted recommendations exclude unrelated groups but untargeted sign-in retains fallback', () => {
  const group = (name, percent) => ({ name, buckets: [{ window: '5h', lastPercent: percent }] });
  const active = makeAcc('active@example.com', { status: 'active', groups: [group('Claude', 0)] });
  const unrelated = makeAcc('gemini@example.com', {
    recoveryState: 'recovering', fullRemainingMs: 1000, groups: [group('Gemini', 100)],
  });
  const matching = makeAcc('claude@example.com', { groups: [group('Claude', 80)] });
  for (const options of [{}, { preferGroup: 'Claude Opus' }]) {
    const rec = recommendAccountSwitch({ active, history: [unrelated, matching] }, options);
    assert.equal(rec.recommended.email, matching.email);
    assert.deepEqual(rec.candidates.map((c) => c.email), [matching.email]);
    const missing = recommendAccountSwitch({ active, history: [unrelated] }, options);
    assert.equal(missing.shouldSwitch, false);
    assert.equal(missing.bestAlternative, null);
    assert.equal(missing.soonestRecovery, null);
  }
  const missingPreferred = recommendAccountSwitch({ history: [unrelated] }, { preferGroup: 'Claude' });
  assert.equal(missingPreferred.focusGroup, 'claude');
  assert.deepEqual(missingPreferred.candidates, []);
  assert.equal(missingPreferred.recommended, null);
  assert.equal(recommendAccountSwitch({ history: [unrelated] }).recommended.email, unrelated.email);
});

function makeAccountRec(active, history) {
  return recommendAccountSwitch({ active, history });
}
