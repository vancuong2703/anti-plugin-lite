// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/native-ui.js (WORKED_RE, findWorkedCollapsible)
const WORKED_RE = /^(?:Worked for\b|用时(?:\s|$)|用時(?:\s|$)|Durée\s*:|作業時間(?:\s|$)|작업 시간(?:\s|$)|Bearbeitungszeit(?:\s|$)|Trabalhou por(?:\s|$)|Tempo de trabalho(?:\s|$)|Tiempo de trabajo(?:\s|$)|Время работы(?:\s|$)|Đã xử lý(?:\s|$)|Çalışma\s*:|ทำงานไป(?:\s|$))/;
const STEP_SEL = '[data-testid="user-input-step"]';
const COLLAPSIBLE_SEL = '[data-testid="worked-for-collapsible"]';
const LABEL_ATTR = 'data-agy-lite-turn-timing';
const TOGGLE_ATTR = 'data-agy-lite-turn-toggle';

export function formatDuration(ms) {
  const rounded = Math.round(Number(ms));
  if (!Number.isFinite(rounded) || rounded < 1000) return '<1s';
  const total = Math.round(rounded / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function timingLabel(turn) {
  if (!turn || turn.status !== 'complete' || turn.durationMs == null) return null;
  return `⏱ ${formatDuration(turn.durationMs)}`;
}

const pad = (n) => String(n).padStart(2, '0');

export function completionTooltip(iso) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return null;
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
}

// Walks user steps and worked-for collapsibles in document order; group k belongs to turn k.
// A turn may own several collapsibles: only the LAST one is returned (the final "Worked for" of the turn).
function collapsiblesByTurn(doc) {
  const groups = [];
  for (const el of doc.querySelectorAll(`${STEP_SEL},${COLLAPSIBLE_SEL}`)) {
    if (el.getAttribute?.('data-testid') === 'user-input-step') groups.push(null);
    else if (groups.length) groups[groups.length - 1] = el;
  }
  return groups;
}

function findLabel(trigger) {
  return [...(trigger.querySelectorAll?.('span') || [])]
    .find((el) => el.hasAttribute?.(LABEL_ATTR) || WORKED_RE.test(String(el.textContent || '').trim())) || null;
}

export const turnTimingFeature = {
  id: 'turn-timing',
  settingKey: 'turnTiming',
  extraSettingKeys: ['toolToggle'],
  requires: [],
  mount(ctx) {
    const records = new Map(); // label -> { text, trigger, title, hadTitle, onClick }
    let state = null;

    function restore(label, rec) {
      if (label.textContent !== rec.text) label.textContent = rec.text;
      label.removeAttribute?.(LABEL_ATTR);
      if (rec.onClick) label.removeEventListener?.('click', rec.onClick);
      label.removeAttribute?.(TOGGLE_ATTR);
      if (label.style) label.style.cursor = rec.cursor ?? '';
      if (rec.hadTitle) rec.trigger.setAttribute?.('title', rec.title);
      else rec.trigger.removeAttribute?.('title');
      rec.onClick = null;
    }

    function setToggle(label, rec, on) {
      if (on && !rec.onClick) {
        const trigger = rec.trigger;
        rec.onClick = () => { if (!trigger.contains?.(label)) trigger.click?.(); };
        label.addEventListener?.('click', rec.onClick);
        label.setAttribute?.(TOGGLE_ATTR, '');
        if (label.style) { rec.cursor = label.style.cursor; label.style.cursor = 'pointer'; }
      } else if (!on && rec.onClick) {
        label.removeEventListener?.('click', rec.onClick);
        label.removeAttribute?.(TOGGLE_ATTR);
        if (label.style) label.style.cursor = rec.cursor ?? '';
        rec.onClick = null;
      }
    }

    function apply() {
      if (!state || !Array.isArray(state.turns)) return;
      const toggle = Boolean(ctx.settings?.toolToggle);
      const targets = [];
      const groups = collapsiblesByTurn(document);
      // Align from the END: the newest DOM turn is the newest session turn. A shorter session
      // (tail-only parse, skipped interrupted prompts) leaves the oldest DOM turns unlabelled.
      const offset = state.turns.length - groups.length;
      groups.forEach((trigger, i) => {
        if (!trigger) return;
        const label = findLabel(trigger);
        const turn = i + offset >= 0 ? state.turns[i + offset] : null;
        const text = label ? timingLabel(turn) : null;
        if (text != null) targets.push({ trigger, label, turn, text });
      });
      // Clean stale records FIRST (turn gained a later collapsible, React replaced the node, turn running again),
      // so a surviving trigger gets its true original title back before new records capture it.
      const seen = new Set(targets.map((t) => t.label));
      for (const [label, rec] of [...records]) {
        if (seen.has(label)) continue;
        restore(label, rec);
        records.delete(label);
      }
      for (const { trigger, label, turn, text } of targets) {
        let rec = records.get(label);
        if (!rec) {
          const title = trigger.getAttribute?.('title');
          rec = { text: label.textContent, trigger, title: title ?? '', hadTitle: title != null, onClick: null, cursor: '' };
          records.set(label, rec);
        }
        if (label.textContent !== text) label.textContent = text;
        if (label.getAttribute?.(LABEL_ATTR) == null) label.setAttribute?.(LABEL_ATTR, '');
        const tip = completionTooltip(turn.completedAtIso);
        if (tip && trigger.getAttribute?.('title') !== tip) trigger.setAttribute?.('title', tip);
        setToggle(label, rec, toggle);
      }
    }

    const unsubSession = ctx.session?.subscribe?.((s) => { state = s; apply(); });
    const unsubTick = ctx.ticker?.subscribe?.(apply);
    apply();

    return () => {
      try { unsubSession?.(); } catch { /* ignore */ }
      try { unsubTick?.(); } catch { /* ignore */ }
      for (const [label, rec] of records) restore(label, rec);
      records.clear();
    };
  },
};
