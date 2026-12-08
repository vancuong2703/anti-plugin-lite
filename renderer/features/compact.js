// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/native-ui.js
import { injectStyle } from '../core/dom.js';

const H = 'html[data-agy-lite-compact]';
const AR = '[data-testid="agent-response"]';
const MD = `${AR} [data-markdown-root]`;
const TB = '[data-testid="cascade-system-message-toolbar"]';
const UI = '[data-testid="user-input-step"]';

export const CSS = `
${H} ${AR}{line-height:1.4}
${H} ${AR} :is([data-markdown-root],p,li,pre,code,button,.text-base){line-height:1.4}
${H} ${AR} :is(.text-sm,.text-compact){line-height:1.4}
${H} ${AR} :is([data-testid="worked-for-collapsible"],[data-testid="agy-completion-tools-toggle"],[data-testid="tool-group-collapsible"],div.group.min-h-8){min-height:24px;padding-block:2px}
${H} ${AR} ${TB}{gap:4px}
${H} ${TB}{line-height:1.4;gap:4px}
${H} ${TB} :is([data-markdown-root],p,pre,code,button,.text-base){line-height:1.4}
${H} ${TB} :is(p,ul,ol){margin-block:.35em}
${H} ${UI},${H} ${UI} .text-base{line-height:1.4}
${H} ${MD}{line-height:1.4;gap:0}
${H} ${MD} :is(p,ul,ol,blockquote){margin-block:0}
${H} ${MD} > :not(style) + :not(style){margin-block-start:8px}
${H} ${MD} :is(h1,h2,h3,h4,h5,h6){line-height:1.4}
${H} ${MD} li{margin-block:2px}
${H} ${MD} :is(li,blockquote) > :not(style) + :not(style){margin-block-start:6px}
@layer theme {
  ${H} ${MD} :is(h1,h2,h3,h4,h5,h6){margin-block:12px 0!important}
  ${H} ${MD} blockquote > :first-child{margin-block-start:0!important}
  ${H} ${MD} hr{margin-block:12px!important}
  ${H} ${MD} hr + :not(style){margin-block-start:0!important}
  ${H} ${MD} > :first-child,${H} ${MD} > style + :not(style){margin-block-start:0!important}
  ${H} ${MD} > :last-child{margin-block-end:0!important}
}
${H} ${UI}{padding-top:.75rem}
${H} [data-agy-powertools-root="completion"]{margin-block:.125rem}
`;

export const compactFeature = {
  id: 'compact',
  settingKey: 'compact',
  requires: [],
  mount() {
    const root = document.documentElement;
    root.setAttribute('data-agy-lite-compact', '');
    const removeStyle = injectStyle('compact', CSS);
    return () => {
      root.removeAttribute('data-agy-lite-compact');
      removeStyle();
    };
  },
};
