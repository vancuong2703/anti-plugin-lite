import { formatTokens } from '../core/format.js';
import { listSubagents } from '../core/subagents.js';
import { currentConversationId } from '../core/conversation.js';

const ITEM_SEL = '[data-agy-lite-item="context"]';
const NATIVE_INDICATOR_SEL = '[data-testid="context-usage-indicator"]';
const POPOVER_CLASS = 'agy-overlay surface-glass bg-card text-foreground rounded-[10px] border border-border shadow-md outline-none no-focus-ring min-w-[260px] max-w-[320px] scrollbar-none flex flex-col animate-slideIn p-2.5 gap-1.5';
const MAX_IDS = 64;

function node(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function row(label, value) {
  const r = node('div', 'flex items-center justify-between gap-4 px-1 py-0.5 text-sm tabular-nums');
  r.append(node('span', 'text-muted-foreground', label), node('span', '', value));
  return r;
}

function legendRow(swatchCls, label, value) {
  const r = node('div', 'flex items-center justify-between gap-2 text-sm tabular-nums');
  const left = node('span', 'flex items-center gap-2 min-w-0');
  left.append(node('span', `h-2 w-2 rounded-full shrink-0 ${swatchCls}`), node('span', 'text-foreground truncate', label));
  r.append(left, node('span', 'text-foreground shrink-0', value));
  return r;
}

export function fmtCtxTokens(n) {
  if (n == null || !Number.isFinite(Number(n))) return '–';
  const v = Math.max(0, Number(n));
  if (v < 1e3) return String(Math.round(v));
  if (v < 1e6) return `${(v / 1e3).toFixed(1).replace(/\.0$/, '')}K`;
  return `${(v / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
}

export function readNativeContextUsage(doc = globalThis.document) {
  try {
    const btn = doc?.querySelector?.(NATIVE_INDICATOR_SEL);
    if (!btn) return null;
    const key = Object.keys(btn).find((k) => k.startsWith('__reactFiber$'));
    if (!key) return null;
    for (let f = btn[key], d = 0; f && d < 25; f = f.return, d++) {
      for (let s = f.memoizedState, j = 0; s && j < 16; s = s.next, j++) {
        const v = s.memoizedState;
        if (!v || typeof v.getState !== 'function') continue;
        let st = null;
        try { st = v.getState(); } catch { st = null; }
        const u = st?.contextWindowUsage;
        if (!u) continue;
        const usedTokens = Number(u.estimatedTokensUsed);
        const maxTokens = Number(u.maxContextTokens);
        if (!Number.isFinite(usedTokens) || !Number.isFinite(maxTokens) || usedTokens <= 0 || maxTokens <= 0) continue;
        const groups = Array.isArray(u.tokenGroups) ? u.tokenGroups : [];
        const convRaw = groups
          .filter((g) => g && (g.type === 7 || g.name === 'Chat Messages'))
          .reduce((sum, g) => sum + (Number(g.numTokens) || 0), 0);
        const conversationTokens = Math.min(Math.max(0, convRaw), usedTokens);
        const instructionTokens = Math.max(0, usedTokens - conversationTokens);
        const freeTokens = Math.max(0, maxTokens - usedTokens);
        const usedFraction = Math.min(1, usedTokens / maxTokens);
        return {
          usedTokens,
          maxTokens,
          usedFraction,
          percent: Math.round(usedFraction * 100),
          instructionTokens,
          conversationTokens,
          freeTokens,
          compactedSinceLastCall: Boolean(u.estimatedAfterCompaction),
        };
      }
    }
  } catch { /* ignore */ }
  return null;
}

function fallbackContextUsage(state) {
  const c = state?.context;
  if (!c) return null;
  const maxTokens = Number(c.maxTokens);
  const usedTokens = Number(c.usedTokens);
  if (!Number.isFinite(maxTokens) || maxTokens <= 0 || !Number.isFinite(usedTokens) || usedTokens < 0) return null;
  const usedFraction = Math.min(1, usedTokens / maxTokens);
  const percent = Number.isFinite(Number(c.usedPercent)) ? Math.round(Number(c.usedPercent)) : Math.round(usedFraction * 100);
  return {
    usedTokens,
    maxTokens,
    usedFraction,
    percent,
    instructionTokens: null,
    conversationTokens: null,
    freeTokens: Math.max(0, maxTokens - usedTokens),
    compactedSinceLastCall: false,
  };
}

function renderContextSection(cw) {
  const box = node('div', 'flex flex-col gap-2 px-1 py-0.5 text-sm');
  box.append(node('div', 'font-medium text-muted-foreground', 'Cửa sổ ngữ cảnh'));
  const head = node('div', 'flex items-center justify-between gap-2 text-foreground tabular-nums');
  head.append(
    node('span', '', `${cw.percent}% đã dùng`),
    node('span', 'text-muted-foreground', `${fmtCtxTokens(cw.usedTokens)} / ${fmtCtxTokens(cw.maxTokens)} token`),
  );
  box.append(head);

  const bar = node('div', 'flex h-1.5 w-full overflow-hidden rounded-full bg-muted');
  if (cw.instructionTokens != null && cw.conversationTokens != null) {
    const instPct = Math.min(100, (cw.instructionTokens / cw.maxTokens) * 100);
    const convPct = Math.min(100 - instPct, (cw.conversationTokens / cw.maxTokens) * 100);
    const s1 = node('div', 'h-full bg-foreground/70');
    if (s1.style) s1.style.width = `${instPct}%`;
    const s2 = node('div', 'h-full bg-foreground/40');
    if (s2.style) s2.style.width = `${convPct}%`;
    bar.append(s1, s2);
  } else {
    const s1 = node('div', 'h-full bg-foreground/60');
    if (s1.style) s1.style.width = `${Math.min(100, cw.usedFraction * 100)}%`;
    bar.append(s1);
  }
  box.append(bar);

  const list = node('div', 'flex flex-col gap-1');
  if (cw.instructionTokens != null && cw.conversationTokens != null) {
    list.append(
      legendRow('bg-foreground/70', 'Hướng dẫn và công cụ', fmtCtxTokens(cw.instructionTokens)),
      legendRow('bg-foreground/40', 'Hội thoại', fmtCtxTokens(cw.conversationTokens)),
      legendRow('border border-foreground/30 bg-muted', 'Còn trống', fmtCtxTokens(cw.freeTokens)),
    );
  } else {
    list.append(
      legendRow('bg-foreground/60', 'Đã dùng', fmtCtxTokens(cw.usedTokens)),
      legendRow('border border-foreground/30 bg-muted', 'Còn trống', fmtCtxTokens(cw.freeTokens)),
    );
  }
  box.append(list);

  if (cw.compactedSinceLastCall) {
    box.append(node('div', 'text-xs text-muted-foreground', 'Đã nén ngữ cảnh sau phản hồi gần nhất; số liệu sẽ cập nhật sau lượt tiếp theo.'));
  }
  return box;
}

export function subagentSubtitle(st) {
  const pct = st?.context?.usedPercent;
  const ctxText = Number.isFinite(pct) ? `${Math.round(pct)}%` : '–';
  let s = `context ${ctxText} · tổng ${formatTokens(st?.tokens?.total)}`;
  if (st?.costUsd != null && Number.isFinite(st.costUsd)) s += ` · ~$${st.costUsd.toFixed(2)}`;
  return s;
}

// Readable subagent name: annotations.title -> summary -> "Subagent N"; never a full id.
export function subagentDisplayName(state, id, index = 0) {
  const e = state?.trajectorySummaries?.summaries?.[id];
  const t = String(e?.annotations?.title || '').trim() || String(e?.summary || '').trim();
  if (t) return t;
  if (e || id == null) return `Subagent ${index + 1}`;
  return String(id).slice(0, 8);
}

export const contextPopoverFeature = {
  id: 'context-popover',
  settingKey: 'composerBar',
  extraSettingKeys: ['tokenStats', 'subagentInfo'],
  requires: [],
  mount(ctx) {
    let pop = null;
    let anchorEl = null;
    let seq = 0;
    const withTokenStats = Boolean(ctx.settings?.tokenStats);
    const withSubagents = Boolean(ctx.settings?.subagentInfo);

    function close() {
      seq++;
      pop?.remove();
      pop = null;
      anchorEl = null;
    }

    function position() {
      const r = anchorEl?.getBoundingClientRect?.();
      if (!pop || !r) return;
      pop.style.position = 'fixed';
      pop.style.zIndex = '2147483000';
      pop.style.left = `${Math.max(8, Math.round(r.left))}px`;
      pop.style.bottom = `${Math.round((globalThis.innerHeight ?? 0) - r.top + 6)}px`;
    }

    function fill(children) {
      if (!pop) return;
      pop.textContent = '';
      pop.append(...children);
      position();
    }

    const note = (text) => node('div', 'px-1 py-0.5 text-sm text-muted-foreground', text);
    const heading = (text) => node('div', 'px-1 py-0.5 text-sm font-medium', text);
    const divider = () => node('div', 'border-t border-border my-1');

    async function load() {
      const my = ++seq;
      const nativeCw = readNativeContextUsage(document);
      if (!withTokenStats && !withSubagents && nativeCw) {
        fill([renderContextSection(nativeCw)]);
        return;
      }
      const initial = nativeCw
        ? [renderContextSection(nativeCw), divider(), note('Đang tải…')]
        : [heading('Token của hội thoại này'), note('Đang tải…')];
      fill(initial);
      try {
        const id = currentConversationId(globalThis.location?.pathname);
        if (!id) throw new Error('Không có hội thoại đang mở');
        let state = null;
        let stateErr = null;
        if (withTokenStats || !nativeCw) {
          try { state = await ctx.rpc.call('session.state', { id }); } catch (e) { stateErr = e; }
        }
        let subs = null;
        let stats = {};
        let subsErr = null;
        let state2 = null;
        if (withSubagents) {
          try { state2 = ctx.caps?.store?.getState?.(); } catch { /* ignore */ }
          subs = listSubagents(state2, id).slice(0, MAX_IDS);
          if (subs.length) {
            try {
              const res = await ctx.rpc.call('subagents.stats', { ids: subs.map((s) => s.id) });
              stats = res?.items ?? {};
            } catch (e) { subsErr = e; }
          }
        }
        if (my !== seq) return;
        if (stateErr && subsErr) throw stateErr;
        if (my !== seq) return;
        const cw = nativeCw ?? fallbackContextUsage(state);
        const out = [];
        if (cw) out.push(renderContextSection(cw));

        const extra = [];
        if (withTokenStats && stateErr) {
          extra.push(heading('Token của hội thoại này'), note(`Lỗi: ${stateErr?.message ?? stateErr}`));
        } else if (withTokenStats) {
          const t = state?.totals ?? {};
          extra.push(
            heading('Token của hội thoại này'),
            row('Đầu vào', formatTokens(t.input)),
            row('Đầu ra', formatTokens(t.output)),
            row('Cache', formatTokens(t.cacheRead)),
            row('Tổng', formatTokens(t.total)),
          );
        }
        if (subs) {
          extra.push(heading('Subagent'));
          if (!subs.length) extra.push(note('Không có subagent.'));
          if (subsErr) extra.push(note(`Lỗi: ${subsErr?.message ?? subsErr}`));
          for (const [si, s] of subs.entries()) {
            const st = stats[s.id];
            const item = node('div', 'flex flex-col px-1 py-0.5');
            item.append(
              node('span', 'text-sm', `${st?.shortModel || '?'} · ${subagentDisplayName(state2, s.id, si)}`),
              node('span', 'text-sm text-muted-foreground', subagentSubtitle(st)),
            );
            extra.push(item);
          }
        }
        if (out.length && extra.length) out.push(divider());
        out.push(...extra);
        if (!out.length) out.push(note('Chưa có dữ liệu ngữ cảnh.'));
        fill(out);
      } catch (e) {
        if (my !== seq) return;
        if (nativeCw) fill([renderContextSection(nativeCw), divider(), note(`Lỗi: ${e?.message ?? e}`)]);
        else fill([heading('Token của hội thoại này'), note(`Lỗi: ${e?.message ?? e}`)]);
      }
    }

    function open(target) {
      pop = node('div', POPOVER_CLASS);
      pop.setAttribute('data-agy-lite-popover', 'context');
      anchorEl = target;
      document.body.append(pop);
      load();
    }

    function onClick(ev) {
      const t = ev.target;
      const item = t?.closest?.(ITEM_SEL) ?? null;
      if (item) {
        if (pop) close(); else open(item);
      } else if (pop && !(pop.contains?.(t))) {
        close();
      }
    }
    function onKey(ev) {
      if (ev.key === 'Escape' && pop) close();
    }

    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey, true);

    return () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKey, true);
      close();
    };
  },
};
