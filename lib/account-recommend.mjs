// Pure isomorphic quota-based account switch recommendation engine (zero Node built-ins; safe for browser bundle).

const CONTROL_RE = /[\x00-\x1f\x7f]/;

export function normalizeGroupKey(name) {
  if (typeof name !== 'string') return 'quota';
  const s = name.trim().replace(CONTROL_RE, '').slice(0, 80).toLowerCase();
  if (!s) return 'quota';
  if (/gemini/.test(s)) return 'gemini';
  if (/claude|gpt|anthropic|openai/.test(s)) return 'claude';
  return s;
}

function clampPct(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.round(Math.min(100, Math.max(0, n)));
}

function effectiveBucketPercent(bucket, signedOut) {
  if (!bucket || typeof bucket !== 'object') return null;
  if (signedOut) {
    if (Number.isFinite(Number(bucket.projectedPercent))) return clampPct(bucket.projectedPercent);
    if (Number.isFinite(Number(bucket.lastPercent))) return clampPct(bucket.lastPercent);
  } else if (Number.isFinite(Number(bucket.lastPercent))) {
    return clampPct(bucket.lastPercent);
  }
  if (Number.isFinite(Number(bucket.remaining))) return clampPct(Number(bucket.remaining) * 100);
  return null;
}

export function scoreAccountQuota(account) {
  const groups = Array.isArray(account?.groups) ? account.groups : [];
  const signedOut = account?.status !== 'active';
  const byGroup = {};

  for (const g of groups) {
    if (!g || typeof g !== 'object') continue;
    const gKey = normalizeGroupKey(g.name || g.displayName || 'Quota');
    const gName = typeof g.name === 'string' && g.name.trim() ? g.name.trim() : gKey;
    const buckets = Array.isArray(g.buckets) ? g.buckets : [];

    let pct5h = null;
    let pctWeekly = null;
    for (const b of buckets) {
      const pct = effectiveBucketPercent(b, signedOut);
      if (pct == null) continue;
      const win = b.window === 'weekly' || (b.window !== '5h' && /weekly/i.test(String(b.bucketId ?? '')))
        ? 'weekly' : '5h';
      if (win === 'weekly') {
        pctWeekly = pctWeekly == null ? pct : Math.min(pctWeekly, pct);
      } else {
        pct5h = pct5h == null ? pct : Math.min(pct5h, pct);
      }
    }

    const finite = [pct5h, pctWeekly].filter((x) => Number.isFinite(x));
    if (!finite.length) continue;

    if (byGroup[gKey]) {
      const prev = byGroup[gKey];
      pct5h = prev.pct5h == null ? pct5h : (pct5h == null ? prev.pct5h : Math.min(prev.pct5h, pct5h));
      pctWeekly = prev.pctWeekly == null ? pctWeekly : (pctWeekly == null ? prev.pctWeekly : Math.min(prev.pctWeekly, pctWeekly));
    }

    const mergedFinite = [pct5h, pctWeekly].filter((x) => Number.isFinite(x));
    const usable = Math.min(...mergedFinite);
    const p5 = pct5h ?? usable;
    const pW = pctWeekly ?? usable;
    const score = Math.round(usable * 0.65 + p5 * 0.20 + pW * 0.15);

    byGroup[gKey] = {
      groupKey: gKey,
      name: byGroup[gKey]?.name || gName,
      pct5h,
      pctWeekly,
      usable,
      score,
    };
  }

  const list = Object.values(byGroup);
  if (!list.length) {
    return {
      hasQuotaData: false,
      score: null,
      minUsable: null,
      avgUsable: null,
      pct5hMin: null,
      pctWeeklyMin: null,
      bottleneckGroup: null,
      byGroup: {},
    };
  }

  const minUsable = Math.min(...list.map((x) => x.usable));
  const avgUsable = Math.round(list.reduce((s, x) => s + x.usable, 0) / list.length);
  const f5 = list.map((x) => x.pct5h).filter((x) => Number.isFinite(x));
  const fW = list.map((x) => x.pctWeekly).filter((x) => Number.isFinite(x));
  const pct5hMin = f5.length ? Math.min(...f5) : null;
  const pctWeeklyMin = fW.length ? Math.min(...fW) : null;
  const score = Math.round(minUsable * 0.6 + avgUsable * 0.4);

  const bottleneckGroup = [...list].sort((a, b) => {
    if (a.usable !== b.usable) return a.usable - b.usable;
    const a5 = a.pct5h ?? 101;
    const b5 = b.pct5h ?? 101;
    if (a5 !== b5) return a5 - b5;
    const aW = a.pctWeekly ?? 101;
    const bW = b.pctWeekly ?? 101;
    return aW - bW;
  })[0];

  return {
    hasQuotaData: true,
    score,
    minUsable,
    avgUsable,
    pct5hMin,
    pctWeeklyMin,
    bottleneckGroup,
    byGroup,
  };
}

const RECOVERY_RANK = { ready: 0, recovering: 1, unknown: 2 };

export function recommendAccountSwitch(
  { active = null, history = [] } = {},
  { preferGroup = '', lowThreshold = 20, mediumThreshold = 50, minGain = 20 } = {},
) {
  const activeMetrics = active ? scoreAccountQuota(active) : null;
  const histArr = Array.isArray(history) ? history : [];
  const histMetrics = histArr.map((acc) => ({ acc, metrics: scoreAccountQuota(acc) }));

  const prefRaw = typeof preferGroup === 'string' ? preferGroup.trim() : '';
  const prefKey = prefRaw ? normalizeGroupKey(prefRaw) : '';
  const focusGroup = prefKey || activeMetrics?.bottleneckGroup?.groupKey || '';

  const candidates = histMetrics
    .filter(({ metrics }) => !focusGroup || Boolean(metrics.byGroup[focusGroup]))
    .map(({ acc, metrics }) => {
    const focusEntry = (focusGroup && metrics.byGroup[focusGroup]) || metrics.bottleneckGroup || null;
    const targetUsable = focusEntry ? focusEntry.usable : metrics.minUsable;
    const target5h = focusEntry?.pct5h ?? metrics.pct5hMin;
    const targetWeekly = focusEntry?.pctWeekly ?? metrics.pctWeeklyMin;
    const recoveryState = acc.recoveryState || 'unknown';
    return {
      email: acc.email,
      name: acc.name || '',
      planName: acc.planName || '',
      recoveryState,
      isReady: Boolean(acc.isReady || recoveryState === 'ready'),
      fullReadyAtIso: acc.fullReadyAtIso || null,
      fullRemainingMs: Number.isFinite(Number(acc.fullRemainingMs)) ? Number(acc.fullRemainingMs) : 0,
      lastSeenAt: Number.isFinite(Number(acc.lastSeenAt)) ? Number(acc.lastSeenAt) : 0,
      targetUsable,
      target5h,
      targetWeekly,
      targetGroupName: focusEntry?.name || '',
      score: metrics.score,
      hasQuotaData: metrics.hasQuotaData,
      byGroup: metrics.byGroup,
    };
  }).sort((a, b) => {
    if (a.hasQuotaData !== b.hasQuotaData) return a.hasQuotaData ? -1 : 1;
    const au = a.targetUsable ?? -1;
    const bu = b.targetUsable ?? -1;
    if (au !== bu) return bu - au;
    const as = a.score ?? -1;
    const bs = b.score ?? -1;
    if (as !== bs) return bs - as;
    const ar = RECOVERY_RANK[a.recoveryState] ?? 2;
    const br = RECOVERY_RANK[b.recoveryState] ?? 2;
    if (ar !== br) return ar - br;
    if (a.fullRemainingMs !== b.fullRemainingMs) return a.fullRemainingMs - b.fullRemainingMs;
    return b.lastSeenAt - a.lastSeenAt;
  });

  const best = candidates.find((c) => c.hasQuotaData && (c.targetUsable ?? 0) > 0) || null;
  const activeFocus = (focusGroup && activeMetrics?.byGroup?.[focusGroup]) || activeMetrics?.bottleneckGroup || null;
  const activeUsable = activeFocus ? activeFocus.usable : (activeMetrics?.minUsable ?? null);
  const activeGroupName = activeFocus?.name || '';

  if (!active) {
    if (best) {
      return {
        shouldSwitch: true,
        urgency: 'sign_in',
        reasonCode: 'no_active_account',
        focusGroup,
        activeUsable: null,
        activeGroupName: '',
        recommended: best,
        bestAlternative: best,
        gainPercent: null,
        soonestRecovery: null,
        candidates,
      };
    }
    return {
      shouldSwitch: false,
      urgency: 'none',
      reasonCode: 'no_candidates',
      focusGroup,
      activeUsable: null,
      activeGroupName: '',
      recommended: null,
      bestAlternative: null,
      gainPercent: null,
      soonestRecovery: null,
      candidates,
    };
  }

  if (activeUsable != null && activeUsable <= lowThreshold) {
    if (best && best.targetUsable >= activeUsable + 15 && best.targetUsable >= 25) {
      return {
        shouldSwitch: true,
        urgency: 'high',
        reasonCode: activeUsable <= 5 ? 'active_exhausted' : 'active_low',
        focusGroup,
        activeUsable,
        activeGroupName,
        recommended: best,
        bestAlternative: best,
        gainPercent: best.targetUsable - activeUsable,
        soonestRecovery: null,
        candidates,
      };
    }
    const recovering = candidates
      .filter((c) => c.recoveryState === 'recovering' && Number.isFinite(c.fullRemainingMs) && c.fullRemainingMs > 0)
      .sort((a, b) => a.fullRemainingMs - b.fullRemainingMs);
    const soonest = recovering[0] || null;
    return {
      shouldSwitch: false,
      urgency: 'none',
      reasonCode: histArr.length ? 'all_low_wait_reset' : 'no_candidates',
      focusGroup,
      activeUsable,
      activeGroupName,
      recommended: null,
      bestAlternative: best,
      gainPercent: best ? best.targetUsable - activeUsable : null,
      soonestRecovery: soonest
        ? { email: soonest.email, fullReadyAtIso: soonest.fullReadyAtIso, fullRemainingMs: soonest.fullRemainingMs }
        : null,
      candidates,
    };
  }

  if (activeUsable != null && activeUsable <= mediumThreshold && best && (best.targetUsable - activeUsable) >= minGain) {
    return {
      shouldSwitch: true,
      urgency: 'medium',
      reasonCode: 'better_account_available',
      focusGroup,
      activeUsable,
      activeGroupName,
      recommended: best,
      bestAlternative: best,
      gainPercent: best.targetUsable - activeUsable,
      soonestRecovery: null,
      candidates,
    };
  }

  return {
    shouldSwitch: false,
    urgency: 'low',
    reasonCode: activeUsable == null ? 'active_unknown' : 'active_healthy',
    focusGroup,
    activeUsable,
    activeGroupName,
    recommended: null,
    bestAlternative: best,
    gainPercent: (best && activeUsable != null) ? (best.targetUsable - activeUsable) : null,
    soonestRecovery: null,
    candidates,
  };
}
