// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/native-ui.js
import { injectStyle } from '../core/dom.js';

const H = 'html[data-agy-lite-outline]';
const NAV = '[data-testid="conversation-navigator"]';
const HOST = '[data-testid="overview-panel-host"]';

export const CSS = `
${H} ${NAV}.invisible{visibility:visible!important}
${H} ${NAV}.invisible :is(ol,button,[role="button"]){pointer-events:auto!important}
${H} :is(${HOST},[data-testid="conversation-view"]):has(${NAV}.invisible){--conversation-nav-reserve:2rem}
${H} ${HOST}[style*="--overview-panel-reserve: 336px"],
${H} ${HOST}[style*="--overview-panel-reserve:336px"]{--conversation-nav-reserve:3.5rem}
`;

export const outlineFeature = {
  id: 'outline',
  settingKey: 'outline',
  requires: [],
  mount() {
    const root = document.documentElement;
    root.setAttribute('data-agy-lite-outline', '');
    const removeStyle = injectStyle('outline', CSS);
    return () => {
      root.removeAttribute('data-agy-lite-outline');
      removeStyle();
    };
  },
};
