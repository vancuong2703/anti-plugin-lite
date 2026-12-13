import { getLang, tr } from '../core/i18n.js';
import { formatTokens } from '../core/format.js';
import { listSubagents } from '../core/subagents.js';
import { currentConversationId } from '../core/conversation.js';
import { calcCacheHitRate } from './quota.js';

const ITEM_SEL = '[data-agy-lite-item="context"]';
const NATIVE_INDICATOR_SEL = '[data-testid="context-usage-indicator"]';
const POPOVER_CLASS = 'agy-overlay surface-glass bg-card text-foreground rounded-[10px] border border-border shadow-md outline-none no-focus-ring min-w-[260px] max-w-[320px] flex flex-col animate-slideIn p-2.5 gap-1.5';
const MAX_IDS = 64;
const RECENT_SUBAGENTS = 3;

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

function renderContextSection(cw, lang) {
  const box = node('div', 'flex flex-col gap-2 px-1 py-0.5 text-sm');
  box.append(node('div', 'font-medium text-muted-foreground', tr(lang, 'Cửa sổ ngữ cảnh', 'Context window')));
  const head = node('div', 'flex items-center justify-between gap-2 text-foreground tabular-nums');
  head.append(
    node('span', '', tr(lang, `${cw.percent}% đã dùng`, `${cw.percent}% used`)),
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
      legendRow('bg-foreground/70', tr(lang, 'Hướng dẫn và công cụ', 'Instructions and tools'), fmtCtxTokens(cw.instructionTokens)),
      legendRow('bg-foreground/40', tr(lang, 'Hội thoại', 'Conversation'), fmtCtxTokens(cw.conversationTokens)),
      legendRow('border border-foreground/30 bg-muted', tr(lang, 'Còn trống', 'Free'), fmtCtxTokens(cw.freeTokens)),
    );
  } else {
    list.append(
      legendRow('bg-foreground/60', tr(lang, 'Đã dùng', 'Used'), fmtCtxTokens(cw.usedTokens)),
      legendRow('border border-foreground/30 bg-muted', tr(lang, 'Còn trống', 'Free'), fmtCtxTokens(cw.freeTokens)),
    );
  }
  box.append(list);

  if (cw.compactedSinceLastCall) {
    box.append(node('div', 'text-xs text-muted-foreground', tr(lang, 'Đã nén ngữ cảnh sau phản hồi gần nhất; số liệu sẽ cập nhật sau lượt tiếp theo.', 'Context was compacted after the last response; figures will update after the next turn.')));
  }
  return box;
}

export function subagentSubtitle(st, lang = 'vi') {
  const pct = st?.context?.usedPercent;
  const ctxText = Number.isFinite(pct) ? `${Math.round(pct)}%` : '–';
  let s = `context ${ctxText} · ${tr(lang, 'tổng', 'total')} ${formatTokens(st?.tokens?.total)}`;
  const tps = Number.isFinite(st?.avgTps) && st.avgTps > 0
    ? st.avgTps
    : (Number.isFinite(st?.latestTps) && st.latestTps > 0 ? st.latestTps : null);
  if (tps != null) s += ` · ${tps} tok/s`;
  if (st?.costUsd != null && Number.isFinite(st.costUsd)) s += ` · ~$${st.costUsd.toFixed(2)}`;
  return s;
}

export function externalSubagentSubtitle(s, lang = 'vi') {
  const cw = Number(s?.contextWindow) || 0;
  const lastIn = Number(s?.lastInputTokens) || 0;
  const ctxText = cw > 0 && lastIn > 0 ? `${Math.min(100, Math.round(lastIn / cw * 100))}%` : '–';
  const total = s?.usage?.total ?? 0;
  let out = `context ${ctxText} · ${tr(lang, 'tổng', 'total')} ${formatTokens(total)}`;
  const cached = Number(s?.usage?.cacheRead) || 0;
  const inp = Number(s?.usage?.input) || 0;
  if (cached > 0 && inp > 0) out += ` · cache ${Math.min(100, Math.round((cached / inp) * 100))}%`;
  const tps = Number.isFinite(s?.avgTps) && s.avgTps > 0
    ? s.avgTps
    : (Number.isFinite(s?.latestTps) && s.latestTps > 0 ? s.latestTps : null);
  if (tps != null) out += ` · ${tps} tok/s`;
  if (s?.status === 'running') out += tr(lang, ' · đang chạy', ' · running');
  return out;
}

// Readable subagent name: annotations.title -> summary -> "Subagent N"; never a full id.
export function subagentDisplayName(state, id, index = 0) {
  const e = state?.trajectorySummaries?.summaries?.[id];
  const t = String(e?.annotations?.title || '').trim() || String(e?.summary || '').trim();
  if (t) return t;
  if (e || id == null) return `Subagent ${index + 1}`;
  return String(id).slice(0, 8);
}

function parseTimestampMs(v) {
  if (!v) return 0;
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : 0;
  if (typeof v === 'string') {
    const ms = Date.parse(v);
    return Number.isFinite(ms) && ms > 0 ? ms : 0;
  }
  if (typeof v === 'object' && v.seconds != null) {
    const sec = Number(v.seconds);
    const nan = Number(v.nanos) || 0;
    if (Number.isFinite(sec) && sec > 0) return sec * 1000 + Math.floor(nan / 1e6);
  }
  return 0;
}

export function summaryTimestampMs(entry) {
  if (!entry || typeof entry !== 'object') return 0;
  const meta = entry.trajectoryMetadata || {};
  let best = 0;
  for (const c of [
    entry.lastModifiedTime,
    entry.updatedAt,
    meta.lastModifiedTime,
    meta.updatedAt,
    meta.createdAt,
    entry.createdTime,
    entry.createdAt,
  ]) {
    const ms = parseTimestampMs(c);
    if (ms > best) best = ms;
  }
  return best;
}

export const contextPopoverFeature = {
  id: 'context-popover',
  settingKey: 'composerBar',
  extraSettingKeys: ['tokenStats', 'subagentInfo'],
  liveSettingKeys: ['language'],
  requires: [],
  mount(ctx) {
    let pop = null;
    let anchorEl = null;
    let resizeTarget = null;
    let seq = 0;
    let expandedNative = false;
    let expandedExternal = false;
    let loadedData = null;
    const handledClicks = new WeakSet();
    let lang = getLang(ctx.settings);
    ctx.onSettings?.((next) => {
      lang = getLang(next);
      if (loadedData) renderLoaded();
    });
    const tx = (vi, en) => tr(lang, vi, en);
    const errorText = (err) => `${tx('Lỗi', 'Error')}: ${err?.message ?? err}`;
    const withTokenStats = Boolean(ctx.settings?.tokenStats);
    const withSubagents = Boolean(ctx.settings?.subagentInfo);

    function close() {
      seq++;
      anchorEl?.setAttribute('aria-expanded', 'false');
      anchorEl?.removeAttribute?.('aria-controls');
      resizeTarget?.removeEventListener?.('resize', position);
      resizeTarget = null;
      loadedData = null;
      expandedNative = false;
      expandedExternal = false;
      pop?.remove();
      pop = null;
      anchorEl = null;
    }

    function position() {
      const r = anchorEl?.getBoundingClientRect?.();
      if (!pop || !r) return;
      const vh = Number(globalThis.innerHeight) || 0;
      const vw = Number(globalThis.innerWidth) || 0;
      const popW = Number(pop.offsetWidth) || Number(pop.getBoundingClientRect?.()?.width) || 320;
      let left = Math.max(8, Math.round(r.left));
      if (vw > 0) left = Math.min(left, Math.max(8, vw - popW - 8));
      const bottom = Math.max(8, Math.round(vh - r.top + 6));
      const maxH = Math.max(160, Math.round(r.top - 14));
      pop.style.position = 'fixed';
      pop.style.zIndex = '2147483000';
      pop.style.left = `${left}px`;
      pop.style.bottom = `${bottom}px`;
      pop.style.maxHeight = `${maxH}px`;
      pop.style.overflowY = 'auto';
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

    function handleToggle(kind, ev) {
      if (!pop || !loadedData) return false;
      if (ev && typeof ev === 'object') {
        if (handledClicks.has(ev)) return true;
        handledClicks.add(ev);
      }
      ev?.stopPropagation?.();
      if (kind === 'subagents') expandedNative = !expandedNative;
      else if (kind === 'external-subagents') expandedExternal = !expandedExternal;
      const hadFocus = pop.contains?.(document.activeElement);
      renderLoaded();
      if (hadFocus) pop.querySelector?.(`[data-agy-lite-toggle="${kind}"]`)?.focus?.({ preventScroll: true });
      return true;
    }

    function makeToggleButton(toggleKind, label) {
      const btn = node('button', 'w-full text-left px-1.5 py-1 mt-0.5 rounded-md border-none bg-transparent text-xs text-muted-foreground hover:text-foreground hover:bg-secondary/60 transition-colors cursor-pointer', label);
      btn.type = 'button';
      btn.setAttribute('type', 'button');
      btn.setAttribute('data-agy-lite-toggle', toggleKind);
      btn.setAttribute('aria-expanded', String(toggleKind === 'subagents' ? expandedNative : expandedExternal));
      btn.addEventListener?.('click', (ev) => {
        handleToggle(toggleKind, ev);
      });
      return btn;
    }

    function renderCollapsibleSection({ title, items, emptyText, error, toggleKind, expanded, renderItem }) {
      const nodes = [];
      const total = items.length;
      if (total <= RECENT_SUBAGENTS) {
        nodes.push(heading(title));
        if (!total && emptyText) nodes.push(note(emptyText));
        if (error) nodes.push(note(errorText(error)));
        for (const item of items) nodes.push(renderItem(item));
        return nodes;
      }

      const h = node('div', 'flex items-center justify-between gap-2 px-1 py-0.5 text-sm font-medium');
      h.append(
        node('span', '', title),
        node('span', 'text-xs font-normal text-muted-foreground tabular-nums', expanded ? String(total) : `${RECENT_SUBAGENTS}/${total}`),
      );
      nodes.push(h);
      if (error) nodes.push(note(errorText(error)));

      if (!expanded) {
        for (const item of items.slice(0, RECENT_SUBAGENTS)) nodes.push(renderItem(item));
        const rest = total - RECENT_SUBAGENTS;
        const label = toggleKind === 'subagents'
          ? tx(`Xem thêm ${rest} subagent (tổng ${total}) ▾`, `Show ${rest} more (${total} total) ▾`)
          : tx(`Xem thêm ${rest} subagent ngoài (tổng ${total}) ▾`, `Show ${rest} more external subagents (${total} total) ▾`);
        nodes.push(makeToggleButton(toggleKind, label));
      } else {
        const box = node('div', 'flex flex-col gap-0.5 rounded-md border border-border/60 bg-muted/20 p-1 mt-0.5');
        box.setAttribute('data-agy-lite-scroll-box', toggleKind);
        if (box.style) {
          box.style.maxHeight = '220px';
          box.style.overflowY = 'auto';
          box.style.overscrollBehavior = 'contain';
        }
        for (const item of items) box.append(renderItem(item));
        nodes.push(box);
        nodes.push(makeToggleButton(toggleKind, tx('Thu gọn (hiện 3 gần nhất) ▴', 'Collapse (show latest 3) ▴')));
      }
      return nodes;
    }

    function renderLoaded() {
      if (!pop || !loadedData) return;
      const { cw, state, stateErr, subs, stats, subsErr, state2, extSessions } = loadedData;
      const out = [];
      if (cw) out.push(renderContextSection(cw, lang));

      const extra = [];
      if (withTokenStats && stateErr) {
        extra.push(heading(tx('Token của hội thoại này', 'Conversation tokens')), note(errorText(stateErr)));
      } else if (withTokenStats) {
        const t = state?.totals ?? {};
        const hitPct = calcCacheHitRate(t.input, t.cacheRead);
        const cacheVal = hitPct !== null ? `${formatTokens(t.cacheRead)} (${hitPct}% hit)` : formatTokens(t.cacheRead);
        extra.push(
          heading(tx('Token của hội thoại này', 'Conversation tokens')),
          row(tx('Đầu vào', 'Input'), formatTokens(t.input)),
          row(tx('Đầu ra', 'Output'), formatTokens(t.output)),
          row('Cache', cacheVal),
          row(tx('Tổng', 'Total'), formatTokens(t.total)),
        );
      }
      if (subs) {
        extra.push(...renderCollapsibleSection({
          title: 'Subagent',
          items: subs,
          emptyText: tx('Không có subagent.', 'No subagents.'),
          error: subsErr,
          toggleKind: 'subagents',
          expanded: expandedNative,
          renderItem: (s) => {
            const st = stats[s.id];
            const item = node('div', 'flex flex-col px-1 py-0.5');
            item.append(
              node('span', 'text-sm', `${st?.shortModel || '?'} · ${subagentDisplayName(state2, s.id, s.ordinal)}`),
              node('span', 'text-sm text-muted-foreground', subagentSubtitle(st, lang)),
            );
            return item;
          },
        }));
        if (extSessions.length) {
          extra.push(divider(), ...renderCollapsibleSection({
            title: tx('Subagent ngoài (API)', 'External subagents (API)'),
            items: extSessions,
            emptyText: '',
            error: null,
            toggleKind: 'external-subagents',
            expanded: expandedExternal,
            renderItem: (es) => {
              const item = node('div', 'flex flex-col px-1 py-0.5');
              const title = `${es.model || '?'} · ${es.role || es.providerName || 'External'}`;
              item.append(
                node('span', 'text-sm truncate', title),
                node('span', 'text-sm text-muted-foreground', externalSubagentSubtitle(es, lang)),
              );
              return item;
            },
          }));
        }
      }
      if (out.length && extra.length) out.push(divider());
      out.push(...extra);
      if (!out.length) out.push(note(tx('Chưa có dữ liệu ngữ cảnh.', 'No context data available.')));
      fill(out);
    }

    async function load() {
      const my = ++seq;
      const nativeCw = readNativeContextUsage(document);
      if (!withTokenStats && !withSubagents && nativeCw) {
        fill([renderContextSection(nativeCw, lang)]);
        return;
      }
      const initial = nativeCw
        ? [renderContextSection(nativeCw, lang), divider(), note(tx('Đang tải…', 'Loading…'))]
        : [heading(tx('Token của hội thoại này', 'Conversation tokens')), note(tx('Đang tải…', 'Loading…'))];
      fill(initial);
      try {
        const id = currentConversationId(globalThis.location?.pathname);
        if (!id) throw new Error(tx('Không có hội thoại đang mở', 'No conversation is open'));
        let state = null;
        let stateErr = null;
        if (withTokenStats || !nativeCw) {
          try { state = await ctx.rpc.call('session.state', { id }); } catch (e) { stateErr = e; }
        }
        let subs = null;
        let stats = {};
        let subsErr = null;
        let state2 = null;
        let extSessions = [];
        if (withSubagents) {
          try { state2 = ctx.caps?.store?.getState?.(); } catch { /* ignore */ }
          subs = listSubagents(state2, id).slice(0, MAX_IDS).map((s, ordinal) => ({ ...s, ordinal }));
          if (subs.length) {
            try {
              const res = await ctx.rpc.call('subagents.stats', { ids: subs.map((s) => s.id) });
              stats = res?.items ?? {};
            } catch (e) { subsErr = e; }
            const summaries = state2?.trajectorySummaries?.summaries || {};
            subs.sort((a, b) => {
              const ta = Math.max(summaryTimestampMs(summaries[a.id]), Number(stats[a.id]?.updatedAtMs) || 0);
              const tb = Math.max(summaryTimestampMs(summaries[b.id]), Number(stats[b.id]?.updatedAtMs) || 0);
              return tb !== ta ? tb - ta : a.ordinal - b.ordinal;
            });
          }
          if (ctx.settings?.externalModels === true) {
            try {
              const extRes = await ctx.rpc.call('external.sessions', {
                conversationId: id,
                subagentIds: subs.map((s) => s.id),
              });
              if (Array.isArray(extRes?.sessions)) {
                extSessions = extRes.sessions
                  .map((s, i) => ({ s, i }))
                  .sort((a, b) => {
                    const ta = Number(a.s?.updatedAt || a.s?.startedAt) || 0;
                    const tb = Number(b.s?.updatedAt || b.s?.startedAt) || 0;
                    return tb !== ta ? tb - ta : a.i - b.i;
                  })
                  .map((x) => x.s);
              }
            } catch { /* ignore external subagent fetch failure */ }
          }
        }
        if (my !== seq) return;
        if (stateErr && subsErr) throw stateErr;
        if (my !== seq) return;
        const cw = nativeCw ?? fallbackContextUsage(state);
        loadedData = { cw, state, stateErr, subs, stats, subsErr, state2, extSessions };
        renderLoaded();
      } catch (e) {
        if (my !== seq) return;
        if (nativeCw) fill([renderContextSection(nativeCw, lang), divider(), note(errorText(e))]);
        else fill([heading(tx('Token của hội thoại này', 'Conversation tokens')), note(errorText(e))]);
      }
    }

    function open(target, fromKeyboard) {
      expandedNative = false;
      expandedExternal = false;
      loadedData = null;
      pop = node('div', POPOVER_CLASS);
      pop.setAttribute('data-agy-lite-popover', 'context');
      pop.setAttribute('id', 'agy-lite-context-details');
      pop.setAttribute('role', 'region');
      pop.setAttribute('aria-label', tx('Chi tiết ngữ cảnh', 'Context details'));
      pop.setAttribute('tabindex', '-1');
      anchorEl = target;
      anchorEl.setAttribute('aria-expanded', 'true');
      anchorEl.setAttribute('aria-controls', 'agy-lite-context-details');
      resizeTarget = globalThis.window ?? globalThis;
      resizeTarget?.addEventListener?.('resize', position);
      document.body.append(pop);
      load();
      if (fromKeyboard) pop.focus?.({ preventScroll: true });
    }

    function findToggleKind(t) {
      for (let e = t; e && e !== pop; e = e.parentNode || e.parentElement || e.parent) {
        const kind = e.getAttribute?.('data-agy-lite-toggle');
        if (kind === 'subagents' || kind === 'external-subagents') return kind;
      }
      return null;
    }

    function onClick(ev) {
      const t = ev.target;
      const item = t?.closest?.(ITEM_SEL) ?? null;
      if (item) {
        if (pop && anchorEl === item) close();
        else {
          if (pop) close();
          open(item, ev.detail === 0);
        }
        return;
      }
      if (!pop) return;
      if (!pop.contains?.(t)) {
        close();
        return;
      }
      const toggleKind = findToggleKind(t);
      if (toggleKind) handleToggle(toggleKind, ev);
    }
    function onKey(ev) {
      if (ev.key !== 'Escape' || !pop) return;
      const target = anchorEl;
      const restore = pop.contains?.(document.activeElement);
      close();
      if (restore) target?.focus?.({ preventScroll: true });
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
