import { formatTokens } from '../core/format.js';
import { listSubagents } from '../core/subagents.js';
import { currentConversationId } from '../core/conversation.js';

const ITEM_SEL = '[data-agy-lite-item="context"]';
const POPOVER_CLASS = 'agy-overlay surface-glass bg-card text-foreground rounded-[10px] border border-border shadow-md outline-none no-focus-ring min-w-[160px] scrollbar-none flex flex-col animate-slideIn p-1 gap-px';
const MAX_IDS = 64;

function node(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function row(label, value) {
  const r = node('div', 'flex items-center justify-between gap-4 px-2 py-1 text-sm');
  r.append(node('span', 'text-muted-foreground', label), node('span', '', value));
  return r;
}

export function subagentSubtitle(st) {
  const pct = st?.context?.usedPercent;
  const ctxText = Number.isFinite(pct) ? `${Math.round(pct)}%` : '–';
  let s = `context ${ctxText} · tổng ${formatTokens(st?.tokens?.total)}`;
  if (st?.costUsd != null && Number.isFinite(st.costUsd)) s += ` · ~$${st.costUsd.toFixed(2)}`;
  return s;
}

export const contextPopoverFeature = {
  id: 'context-popover',
  settingKey: 'tokenStats',
  extraSettingKeys: ['subagentInfo'],
  requires: ['store'],
  mount(ctx) {
    let pop = null;
    let anchorEl = null;
    let seq = 0;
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

    const note = (text) => node('div', 'px-2 py-1 text-sm text-muted-foreground', text);
    const heading = (text) => node('div', 'px-2 py-1 text-sm font-medium', text);

    async function load() {
      const my = ++seq;
      fill([heading('Token của hội thoại này'), note('Đang tải…')]);
      try {
        const id = currentConversationId(globalThis.location?.pathname);
        if (!id) throw new Error('Không có hội thoại đang mở');
        const state = await ctx.rpc.call('session.state', { id });
        let subs = null;
        let stats = {};
        if (withSubagents) {
          let state2 = null;
          try { state2 = ctx.caps?.store?.getState?.(); } catch { /* ignore */ }
          subs = listSubagents(state2, id).slice(0, MAX_IDS);
          if (subs.length) {
            const res = await ctx.rpc.call('subagents.stats', { ids: subs.map((s) => s.id) });
            stats = res?.items ?? {};
          }
        }
        if (my !== seq) return;
        const t = state?.totals ?? {};
        const out = [
          heading('Token của hội thoại này'),
          row('Đầu vào', formatTokens(t.input)),
          row('Đầu ra', formatTokens(t.output)),
          row('Cache', formatTokens(t.cacheRead)),
          row('Tổng', formatTokens(t.total)),
        ];
        if (subs) {
          out.push(heading('Subagent'));
          if (!subs.length) out.push(note('Không có subagent.'));
          for (const s of subs) {
            const st = stats[s.id];
            const item = node('div', 'flex flex-col px-2 py-1');
            item.append(
              node('span', 'text-sm', `${st?.shortModel || '?'} · ${s.title}`),
              node('span', 'text-sm text-muted-foreground', subagentSubtitle(st)),
            );
            out.push(item);
          }
        }
        fill(out);
      } catch (e) {
        if (my === seq) fill([heading('Token của hội thoại này'), note(`Lỗi: ${e?.message ?? e}`)]);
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
