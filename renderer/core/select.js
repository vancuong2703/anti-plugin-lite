// Reusable Antigravity-style custom select dropdown (pill trigger + floating glass listbox).
import { el, svgEl } from './dom.js';

const CHEVRON_D = 'M480-345 240-585l56-56 184 184 184-184 56 56-240 240Z';
const CHECK_D = 'M382-240 154-468l57-57 171 171 367-367 57 57-424 424Z';

export const SELECT_POPUP_CLASS = 'agy-overlay surface-glass border border-border rounded-xl bg-card text-foreground no-focus-ring flex flex-col shadow-md animate-slideIn overflow-hidden';
export const SELECT_TRIGGER_CLASS = 'agy-select-trigger appearance-none px-3 py-1 bg-secondary text-secondary-foreground hover:text-foreground rounded-full border-none cursor-pointer flex items-center gap-2 justify-between min-w-[140px] text-sm transition-colors outline-none no-focus-ring';
export const SELECT_ITEM_CLASS = 'agy-overlay-item w-full text-left transition-colors duration-150 select-none rounded-lg flex items-center gap-3 px-2.5 py-1.5 outline-none no-focus-ring cursor-pointer hover:bg-secondary data-[highlighted]:bg-secondary';

function inside(root, target) {
  if (!root || !target) return false;
  if (typeof root.contains === 'function') return root.contains(target);
  for (let n = target; n; n = n.parentNode) if (n === root) return true;
  return false;
}

function chevronIcon() {
  return svgEl('svg', {
    xmlns: 'http://www.w3.org/2000/svg', width: '14', height: '14',
    viewBox: '0 -960 960 960', fill: 'currentColor', 'aria-hidden': 'true',
    class: 'w-3.5 h-3.5 shrink-0 opacity-70 ml-auto',
  }, svgEl('path', { d: CHEVRON_D }));
}

function checkIcon() {
  return svgEl('svg', {
    xmlns: 'http://www.w3.org/2000/svg', width: '16', height: '16',
    viewBox: '0 -960 960 960', fill: 'currentColor', 'aria-hidden': 'true',
    class: 'shrink-0 text-foreground',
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
    if (vh > 0 && bottom + 4 + 240 > vh && topY > 200) {
      pop.style.bottom = `${Math.round(vh - topY + 4)}px`;
    } else {
      pop.style.top = `${Math.round(bottom + 4)}px`;
    }
  }

  function open({ key, value, options, trigger, onSelect }) {
    close();
    const container = getContainer();
    if (!container) return;

    const list = el('div', { class: 'p-1.5 flex flex-col gap-0.5 max-h-60 overflow-y-auto scrollbar-none min-w-[200px] max-w-[320px]' });
    for (const opt of options ?? []) {
      const [val, label, desc] = opt;
      const selected = val === value;
      const item = el('div', {
        role: 'option',
        'data-agy-lite-option': String(val),
        'aria-selected': selected ? 'true' : 'false',
        'data-selected': selected ? '' : null,
        class: `${SELECT_ITEM_CLASS} ${selected ? 'text-foreground' : 'text-secondary-foreground hover:text-foreground'}`,
        onmouseenter: () => item.setAttribute('data-highlighted', ''),
        onmouseleave: () => item.removeAttribute?.('data-highlighted'),
        onclick: (ev) => {
          ev?.stopPropagation?.();
          close();
          onSelect?.(val);
        },
      },
      el('div', { class: 'flex-grow flex flex-col min-w-0 text-left' },
        el('span', { class: 'truncate text-sm' }, label),
        desc ? el('span', { class: 'text-xs text-muted-foreground whitespace-normal break-words leading-tight pt-0.5' }, desc) : null),
      selected ? checkIcon() : null);
      list.append(item);
    }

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
