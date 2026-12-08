// Later feature tasks append their feature objects to this list.
import { createPanelFeature } from './panel.js';
import { compactFeature } from './compact.js';
import { outlineFeature } from './outline.js';
import { i18nViFeature } from './i18n-vi.js';
import { composerBarFeature } from './composer-bar.js';
import { unreadBadgeFeature } from './unread-badge.js';
import { turnTimingFeature } from './turn-timing.js';
import { contextPopoverFeature } from './context-popover.js';
import { searchEnhancerFeature } from './search-enhancer.js';
import { exportMenuFeature } from './export-menu.js';

export const FEATURES = [
  createPanelFeature(),
  compactFeature,
  outlineFeature,
  i18nViFeature,
  composerBarFeature,
  unreadBadgeFeature,
  turnTimingFeature,
  contextPopoverFeature,
  searchEnhancerFeature,
  exportMenuFeature,
];
