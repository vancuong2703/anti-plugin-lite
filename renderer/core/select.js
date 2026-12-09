// Reusable Antigravity-style custom select dropdown (pill trigger + floating glass listbox).
import { el, svgEl } from './dom.js';

const CHEVRON_D = 'M480-345 240-585l56-56 184 184 184-184 56 56-240 240Z';
const CHECK_D = 'M382-240 154-468l57-57 171 171 367-367 57 57-424 424Z';

export const SELECT_POPUP_CLASS = 'agy-overlay surface-glass border rounded-lg bg-card text-foreground no-focus-ring flex flex-col shadow-md animate-slideIn origin-top-left overflow-hidden max-w-[400px] w-max min-w-[120px]';
export const SELECT_TRIGGER_CLASS = 'agy-select-trigger appearance-none px-2 py-1 bg-secondary text-secondary-foreground hover:text-foreground rounded-md border-none cursor-pointer flex items-center gap-1 justify-between min-w-[120px]';
export const SELECT_ITEM_CLASS = 'agy-overlay-item w-full text-left whitespace-nowrap transition-colors duration-150 select-none rounded-md flex items-center gap-1.5 px-2 py-1 text-compact outline-none no-focus-ring cursor-pointer text-secondary-foreground data-[selected]:text-foreground focus:bg-secondary focus:text-foreground';

function inside(root, target) {
  if (!root || !target) return false;
  if (typeof root.contains === 'function') return root.contains(target);
  for (let n = target; n; n = n.parentNode) if (n === root) return true;
  return false;
}

function chevronIcon() {
  return svgEl('svg', {
    xmlns: 'http://www.w3.org/2000/svg', width: '12', height: '12',
    viewBox: '0 -960 960 960', fill: 'currentColor', 'aria-hidden': 'true',
    class: 'w-3 h-3 shrink-0 opacity-70 ml-auto',
  }, svgEl('path', { d: CHEVRON_D }));
}

function checkIcon() {
  return svgEl('svg', {
    xmlns: 'http://www.w3.org/2000/svg', width: '18', height: '18',
    viewBox: '0 -960 960 960', fill: 'currentColor', 'aria-hidden': 'true',
    class: 'shrink-0',
  }, svgEl('path', { d: CHECK_D }));
}

export function createSelectController({ getContainer = () => document.body } = {}) {
  let popup = null;
  let activeKey = null;
  let activeTrigger = null;
  let outsideListener = null;

  function close() {
    if (!popup) return false;
    popup.remove?.();
    popup = null;
    activeTrigger?.setAttribute?.('aria-expanded', 'false');
    activeTrigger = null;
    activeKey = null;
    if (outsideListener) {
      document.removeEventListener?.('pointerdown', outsideListener, true);
      document.removeEventListener?.('click', outsideListener, true);
      outsideListener = null;
    }
    return true;
  }

  function positionPopup(trigger, pop) {
    const r = trigger?.getBoundingClientRect?.() ?? {};
    const bottom = Number(r.bottom) || 0;
    const topY = Number(r.top) || 0;
    const rightX = Number(r.right) || 0;
    const vw = Number(globalThis.innerWidth) || 0;
    const vh = Number(globalThis.innerHeight) || 0;
    if (!pop.style) return;
    pop.style.position = 'fixed';
    pop.style.zIndex = '6000';
    pop.style.right = `${Math.max(8, Math.round(vw - rightX))}px`;
    const estH = Number(pop.offsetHeight) || 260;
    if (vh > 0 && bottom + 4 + estH > vh && topY > 200) {
      pop.style.bottom = `${Math.round(vh - topY + 4)}px`;
    } else {
      pop.style.top = `${Math.round(bottom + 4)}px`;
    }
  }

  function open({ key, value, options, trigger, onSelect }) {
    close();
    const container = getContainer();
    if (!container) return;

    const opts = options ?? [];
    const scrollable = opts.length > 7;
    const listAttrs = scrollable
      ? { class: 'p-1 overflow-y-auto flex-1 flex flex-col overscroll-y-none w-full min-h-0 gap-px max-h-60', 'data-native-scrollbar': '' }
      : { class: 'p-1 flex flex-col gap-px w-full' };
    const list = el('div', listAttrs);

    let highlighted = null;
    let selectedEntry = null;
    const applyHighlight = (entry, isHi) => {
      if (!entry) return;
      if (isHi) {
        entry.node.setAttribute('class', `${SELECT_ITEM_CLASS} bg-secondary text-foreground`);
        entry.node.setAttribute('data-highlighted', '');
      } else {
        entry.node.setAttribute('class', `${SELECT_ITEM_CLASS} ${entry.selected ? 'text-foreground' : 'text-secondary-foreground'}`);
        entry.node.removeAttribute?.('data-highlighted');
      }
    };
    const setHighlight = (entry) => {
      if (highlighted === entry) return;
      if (highlighted) applyHighlight(highlighted, false);
      highlighted = entry;
      if (highlighted) applyHighlight(highlighted, true);
    };

    for (const opt of opts) {
      const [val, label, desc] = opt;
      const selected = val === value;
      const entry = { node: null, selected };
      const item = el('div', {
        role: 'option',
        'data-agy-lite-option': String(val),
        'aria-selected': selected ? 'true' : 'false',
        'data-selected': selected ? '' : null,
        class: `${SELECT_ITEM_CLASS} ${selected ? 'text-foreground' : 'text-secondary-foreground'}`,
        onmouseenter: () => setHighlight(entry),
        onclick: (ev) => {
          ev?.stopPropagation?.();
          close();
          onSelect?.(val);
        },
      },
      el('div', { class: 'flex-grow flex flex-col min-w-0 text-left' },
        el('span', { class: 'truncate' }, label),
        desc ? el('span', { class: 'text-sm text-muted-foreground whitespace-normal break-words leading-tight py-0.5' }, desc) : null),
      selected ? checkIcon() : null);
      entry.node = item;
      if (selected && !selectedEntry) selectedEntry = entry;
      list.append(item);
    }
    if (selectedEntry) setHighlight(selectedEntry);

    popup = el('div', {
      role: 'listbox',
      'data-agy-lite-select-popup': key,
      class: SELECT_POPUP_CLASS,
    }, list);
    activeKey = key;
    activeTrigger = trigger;
    trigger.setAttribute('aria-expanded', 'true');
    container.append(popup);
    positionPopup(trigger, popup);

    outsideListener = (ev) => {
      if (!popup) return;
      if (inside(popup, ev?.target) || inside(activeTrigger, ev?.target)) return;
      close();
    };
    document.addEventListener?.('pointerdown', outsideListener, true);
    document.addEventListener?.('click', outsideListener, true);
  }

  function renderTrigger({ key, value, options = [], disabled = false, labelId, descId, onSelect }) {
    const current = options.find((o) => o[0] === value) ?? options[0];
    const currentLabel = current ? current[1] : String(value ?? '');
    const btn = el('button', {
      type: 'button',
      role: 'combobox',
      'aria-haspopup': 'listbox',
      'aria-expanded': 'false',
      'data-agy-lite-setting': key,
      'aria-labelledby': labelId,
      'aria-describedby': descId,
      disabled,
      class: `${SELECT_TRIGGER_CLASS}${disabled ? ' opacity-50 cursor-not-allowed pointer-events-none' : ''}`,
      onclick: (ev) => {
        ev?.stopPropagation?.();
        if (disabled) return;
        if (popup && activeKey === key) close();
        else open({ key, value, options, trigger: btn, onSelect });
      },
    },
    el('span', { class: 'truncate' }, currentLabel),
    chevronIcon());
    return btn;
  }

  return {
    renderTrigger,
    close,
    isOpen: () => popup !== null,
  };
}
