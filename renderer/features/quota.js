// Pure helpers for the composer bar: quota bucket selection and the bar's view model.

const pad = (n) => String(n).padStart(2, '0');

function baseName(label) {
  return label.replace(/\s*\([^)]*\)\s*$/, '').trim();
}

function toBucket(b) {
  if (!b || b.remaining?.case !== 'remainingFraction') return null;
  const v = Number(b.remaining.value);
  if (!Number.isFinite(v)) return null;
  let resetAtIso = null;
  const secs = Number(b.resetTime?.seconds);
  if (b.resetTime && Number.isFinite(secs)) {
    resetAtIso = new Date(secs * 1000 + Math.floor((Number(b.resetTime.nanos) || 0) / 1e6)).toISOString();
  }
  return { remaining: Math.min(1, Math.max(0, v)), resetAtIso };
}

function findActiveGroup(groups, modelLabel) {
  const label = String(modelLabel ?? '').trim();
  let group = null;
  if (label) {
    const has = (name) => name && groups.find((g) => String(g?.description ?? '').includes(name));
    group = has(label) || has(baseName(label)) || null;
  }
  return group ?? groups[0] ?? null;
}

// summary: the retrieveUserQuotaSummary() result ({response: {groups: [...]}}).
export function pickQuotaBuckets(summary, modelLabel) {
  const groups = summary?.response?.groups;
  const out = { fiveHour: null, weekly: null };
  if (!Array.isArray(groups) || !groups.length) return out;
  const group = findActiveGroup(groups, modelLabel);
  for (const b of group?.buckets ?? []) {
    if (b?.window === '5h' && !out.fiveHour) out.fiveHour = toBucket(b);
    else if (b?.window === 'weekly' && !out.weekly) out.weekly = toBucket(b);
  }
  return out;
}

export function fmtTokens(n) {
  const v = Number(n) || 0;
  const f = (x) => String(Math.round(x * 10) / 10);
  if (v >= 1e6) return `${f(v / 1e6)}M`;
  if (v >= 1e3) return `${f(v / 1e3)}K`;
  return String(Math.round(v));
}

// Ring colour: the user colour normally, orange when <= 20% left, red when <= 10%.
export function quotaRingColor(remainingPercent, baseColor) {
  const p = Number(remainingPercent);
  if (remainingPercent == null || remainingPercent === '' || !Number.isFinite(p)) return baseColor;
  if (p <= 10) return '#ef4444';
  if (p <= 20) return '#f59e0b';
  return baseColor;
}

const fmt1 = (n) => String(Math.round(n * 10) / 10);

export function fmtReset(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${pad(d.getHours())}:${pad(d.getMinutes())} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
}

export function calcCacheHitRate(input, cacheRead) {
  const inp = Number(input) || 0;
  const cr = Number(cacheRead) || 0;
  if (!Number.isFinite(inp) || !Number.isFinite(cr) || cr <= 0) return null;
  const totalIn = Math.max(0, inp) + cr;
  if (totalIn <= 0) return null;
  const pct = Math.min(100, Math.max(0, (cr / totalIn) * 100));
  return Math.round(pct * 10) / 10;
}

export function fmtCompactCountdown(iso, nowMs = Date.now(), lang = 'vi') {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const diffMs = ms - nowMs;
  if (diffMs <= 0) return '';
  const totalMin = Math.max(1, Math.ceil(diffMs / 60000));
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (lang === 'en') {
    if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
    if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
    return `${mins}m`;
  }
  if (days > 0) return hours > 0 ? `${days}n ${hours}g` : `${days}n`;
  if (hours > 0) return mins > 0 ? `${hours}g ${mins}p` : `${hours}g`;
  return `${mins}p`;
}

export function fmtCountdown(iso, nowMs = Date.now(), lang = 'vi') {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const diffMs = ms - nowMs;
  if (diffMs <= 0) return '';
  const totalMin = Math.max(1, Math.ceil(diffMs / 60000));
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (lang === 'en') {
    if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
    if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
    return `${mins}m`;
  }
  if (days > 0) return hours > 0 ? `${days} ngày ${hours} giờ` : `${days} ngày`;
  if (hours > 0) return mins > 0 ? `${hours} giờ ${mins} phút` : `${hours} giờ`;
  return `${mins} phút`;
}

export function fmtPollInterval(seconds, lang = 'vi') {
  const s = Math.max(1, Math.round(Number(seconds) || 30));
  if (lang === 'en') return s >= 60 && s % 60 === 0 ? `${s / 60} min` : `${s} sec`;
  return s >= 60 && s % 60 === 0 ? `${s / 60} phút` : `${s} giây`;
}

export function extractQuotaGroups(summary) {
  const groups = summary?.response?.groups;
  if (!Array.isArray(groups) || !groups.length) return [];
  const out = [];
  for (const g of groups) {
    const raw = [];
    for (const b of g?.buckets ?? []) {
      if (!b || b.disabled === true) continue;
      const bk = toBucket(b);
      if (!bk) continue;
      const win = b.window === 'weekly' || (b.window !== '5h' && /weekly/i.test(b.bucketId ?? '')) ? 'weekly' : '5h';
      raw.push({
        window: win,
        bucketId: String(b.bucketId || `${g?.displayName || 'group'}-${win}`),
        remaining: bk.remaining,
        resetAtIso: bk.resetAtIso,
      });
    }
    const buckets = [...raw.filter((x) => x.window === '5h'), ...raw.filter((x) => x.window === 'weekly')];
    if (buckets.length) out.push({ name: g?.displayName || 'Quota', buckets });
  }
  return out;
}

export function quotaGroupsModel(summary, modelLabel, nowMs = Date.now(), lang = 'vi') {
  const groups = summary?.response?.groups;
  if (!Array.isArray(groups) || !groups.length) return [];
  const activeGroup = findActiveGroup(groups, modelLabel);
  const out = [];
  for (const g of groups) {
    const raw = [];
    for (const b of g?.buckets ?? []) {
      if (!b || b.disabled === true) continue;
      const bk = toBucket(b);
      if (!bk) continue;
      const win = b.window === 'weekly' || (b.window !== '5h' && /weekly/i.test(b.bucketId ?? '')) ? 'weekly' : '5h';
      raw.push({
        window: win,
        label: lang === 'en' ? (win === 'weekly' ? 'Weekly' : '5h') : (win === 'weekly' ? 'Tuần' : '5 giờ'),
        percent: Math.round(bk.remaining * 100),
        resetAtIso: bk.resetAtIso,
        countdown: bk.resetAtIso ? fmtCountdown(bk.resetAtIso, nowMs, lang) : '',
        resetClock: bk.resetAtIso ? fmtReset(bk.resetAtIso) : '',
      });
    }
    const buckets = [...raw.filter((x) => x.window === '5h'), ...raw.filter((x) => x.window === 'weekly')];
    if (!buckets.length) continue;
    out.push({ name: g?.displayName || (lang === 'en' ? 'Quota' : 'Hạn mức'), active: g === activeGroup, buckets });
  }
  return out;
}

function sidebarQuotaItem(kind, label, bucket, lang, nowMs) {
  const percent = Math.round(bucket.remaining * 100);
  const countdown = bucket.resetAtIso ? fmtCompactCountdown(bucket.resetAtIso, nowMs, lang) : '';
  const resetClock = bucket.resetAtIso ? fmtReset(bucket.resetAtIso) : '';
  const fullLabel = lang === 'en' ? 'Full' : 'Đầy';
  const subtext = percent >= 100 ? fullLabel : (countdown || resetClock || '');
  let tooltip = lang === 'en' ? `${label} · Remaining ${percent}%` : `${label} · Còn ${percent}%`;
  if (countdown && resetClock) tooltip += lang === 'en' ? ` · ${countdown} left (${resetClock})` : ` · còn ${countdown} (${resetClock})`;
  else if (resetClock) tooltip += lang === 'en' ? ` · resets at ${resetClock}` : ` · reset lúc ${resetClock}`;
  else if (percent >= 100) tooltip += ` · ${fullLabel}`;
  return { kind, label, percent, countdown, resetClock, subtext, tooltip };
}

export function sidebarQuotaModel({ quota, lang = 'vi', nowMs = Date.now() } = {}) {
  const items = [];
  if (quota?.fiveHour) items.push(sidebarQuotaItem('quota5h', '5H', quota.fiveHour, lang, nowMs));
  if (quota?.weekly) items.push(sidebarQuotaItem('quotaWeek', 'WEEK', quota.weekly, lang, nowMs));
  return items;
}

// state: SessionState | null. Order is fixed: context, optional cacheHit, speed.
export function barModel({ state, lang = 'vi', showCacheHit = true } = {}) {
  const items = [];
  const t = state?.totals ?? {};
  const hitPct = calcCacheHitRate(t.input, t.cacheRead);
  const ctx = state?.context;
  if (ctx && ctx.usedPercent != null && Number.isFinite(Number(ctx.usedPercent))) {
    const pct = fmt1(Number(ctx.usedPercent));
    const hitSuffix = hitPct !== null ? ` (${hitPct}% hit)` : '';
    const tooltip = lang === 'en'
      ? `Context ${pct}%${ctx.estimated ? ' (est.)' : ''} · Input ${fmtTokens(t.input)} · Output ${fmtTokens(t.output)} · Cache ${fmtTokens(t.cacheRead)}${hitSuffix}`
      : `Ngữ cảnh ${pct}%${ctx.estimated ? ' (ước tính)' : ''} · Input ${fmtTokens(t.input)} · Output ${fmtTokens(t.output)} · Cache ${fmtTokens(t.cacheRead)}${hitSuffix}`;
    items.push({
      kind: 'context',
      percent: Number(ctx.usedPercent),
      text: `${pct}%`,
      tooltip,
    });
  }
  if (showCacheHit && hitPct !== null) {
    const totalIn = (Number(t.input) || 0) + (Number(t.cacheRead) || 0);
    items.push({
      kind: 'cacheHit',
      percent: hitPct,
      text: `${Math.round(hitPct)}% cache`,
      tooltip: lang === 'en'
        ? `Cache hit rate: ${hitPct}% (${fmtTokens(t.cacheRead)} cached / ${fmtTokens(totalIn)} total input)`
        : `Tỉ lệ Cache hit: ${hitPct}% (${fmtTokens(t.cacheRead)} cache / ${fmtTokens(totalIn)} tổng đầu vào)`,
    });
  }
  const tps = state?.latestTps;
  if (Number.isFinite(tps) && tps > 0) {
    items.push({
      kind: 'speed',
      text: `${fmt1(tps)} tok/s`,
      tooltip: lang === 'en' ? 'Latest generation speed' : 'Tốc độ sinh gần nhất',
    });
  }
  return items;
}
