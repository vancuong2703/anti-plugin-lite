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

// summary: the retrieveUserQuotaSummary() result ({response: {groups: [...]}}).
export function pickQuotaBuckets(summary, modelLabel) {
  const groups = summary?.response?.groups;
  const out = { fiveHour: null, weekly: null };
  if (!Array.isArray(groups) || !groups.length) return out;
  const label = String(modelLabel ?? '').trim();
  let group = null;
  if (label) {
    const has = (name) => name && groups.find((g) => String(g?.description ?? '').includes(name));
    group = has(label) || has(baseName(label)) || null;
  }
  group ??= groups[0];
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

const fmt1 = (n) => String(Math.round(n * 10) / 10);

export function fmtReset(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${pad(d.getHours())}:${pad(d.getMinutes())} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
}

function quotaItem(kind, bucket) {
  const percent = Math.round(bucket.remaining * 100);
  let tooltip = `Còn ${percent}%`;
  const reset = bucket.resetAtIso ? fmtReset(bucket.resetAtIso) : '';
  if (reset) tooltip += ` · reset lúc ${reset}`;
  return { kind, percent, text: `${percent}%`, tooltip };
}

// quota: {fiveHour, weekly} | null; state: SessionState | null. Order is fixed.
export function barModel({ quota, state }) {
  const items = [];
  if (quota?.fiveHour) items.push(quotaItem('quota5h', quota.fiveHour));
  if (quota?.weekly) items.push(quotaItem('quotaWeek', quota.weekly));
  const ctx = state?.context;
  if (ctx && ctx.usedPercent != null && Number.isFinite(Number(ctx.usedPercent))) {
    const t = state.totals ?? {};
    const pct = fmt1(Number(ctx.usedPercent));
    items.push({
      kind: 'context',
      percent: Number(ctx.usedPercent),
      text: `${pct}%`,
      tooltip: `Ngữ cảnh ${pct}%${ctx.estimated ? ' (ước tính)' : ''} · Input ${fmtTokens(t.input)} · Output ${fmtTokens(t.output)} · Cache ${fmtTokens(t.cacheRead)}`,
    });
  }
  const tps = state?.latestTps;
  if (Number.isFinite(tps) && tps > 0) {
    items.push({ kind: 'speed', text: `${fmt1(tps)} tok/s`, tooltip: 'Tốc độ sinh gần nhất' });
  }
  return items;
}
