// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/subagents.mjs
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { parseSession } from './session.mjs';
import { estimateCostUsd } from './pricing.mjs';

const GENERIC_GEMINI_TIERS = new Set(['flash', 'pro', 'ultra', 'nano', 'lite', 'mini', 'exp', 'thinking']);

export function shortModel(label = '') {
  const raw = String(label || '').trim();
  if (!raw) return '';
  const stripped = raw.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
  if (/orchestrator/i.test(stripped)) return stripped.replace(/^gemini[-\s]*pro[-\s]*/i, '').trim() || 'Orchestrator';
  const gemini = stripped.match(/gemini[\s-]*(\d+(?:\.\d+)?)[\s-]+([a-z0-9]+)(?:[\s-]+([a-z0-9]+))?/i);
  if (gemini) {
    const lower = gemini[2].toLowerCase();
    const cap = lower.charAt(0).toUpperCase() + lower.slice(1);
    if (!GENERIC_GEMINI_TIERS.has(lower)) return `${gemini[1]} ${cap}`;
    const extra = gemini[3] && !/^(low|medium|high|xhigh|max|minimal|thinking|preview|exp)$/i.test(gemini[3])
      ? ` ${gemini[3].charAt(0).toUpperCase() + gemini[3].slice(1).toLowerCase()}` : '';
    return `${gemini[1]} ${cap}${extra}`;
  }
  const claude = stripped.match(/claude[\s-]+(opus|sonnet|haiku)(?:[\s-]+(\d+)(?:[.\s-](\d+))?)?/i);
  if (claude) {
    const family = claude[1].charAt(0).toUpperCase() + claude[1].slice(1).toLowerCase();
    return claude[2] ? `${family} ${claude[2]}${claude[3] ? `.${claude[3]}` : ''}` : family;
  }
  if (/^gpt[-\s]/i.test(stripped)) {
    return stripped.replace(/^gpt[-\s]+oss[-\s]+/i, 'GPT-OSS ').replace(/^gpt[-\s]+/i, 'GPT-').toUpperCase();
  }
  return stripped.length > 18 ? stripped.slice(0, 18) : stripped;
}

export function summarizeSubagents(appData, ids) {
  const items = {};
  for (const id of Array.isArray(ids) ? ids : []) {
    let parsed = null;
    try { parsed = parseSession(appData, id); } catch { parsed = null; }
    if (!parsed) continue;
    const { totals, context, model, latestTps, avgTps, turns } = parsed;
    let updatedAtMs = 0;
    for (const t of Array.isArray(turns) ? turns : []) {
      const ms = t?.completedAtIso ? Date.parse(t.completedAtIso) : NaN;
      if (Number.isFinite(ms) && ms > updatedAtMs) updatedAtMs = ms;
    }
    for (const p of [
      join(appData, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl'),
      join(appData, 'conversations', `${id}.db`),
    ]) {
      try {
        const st = statSync(p);
        if (st.isFile() && Number.isFinite(st.mtimeMs) && st.mtimeMs > updatedAtMs) updatedAtMs = st.mtimeMs;
      } catch { /* ignore */ }
    }
    items[id] = {
      model: model || null,
      shortModel: shortModel(model || ''),
      tokens: { input: totals.input, output: totals.output, cacheRead: totals.cacheRead, total: totals.total },
      context: context ? { usedTokens: context.usedTokens, maxTokens: context.maxTokens, usedPercent: context.usedPercent } : null,
      costUsd: estimateCostUsd({ model, input: totals.input, output: totals.output, cacheRead: totals.cacheRead }),
      latestTps: latestTps ?? null,
      avgTps: avgTps ?? null,
      updatedAtMs: updatedAtMs > 0 ? updatedAtMs : null,
    };
  }
  return { items };
}
