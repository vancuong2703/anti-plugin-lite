// Later feature tasks append their feature objects to this list.
import { createPanelFeature } from './panel.js';
import { compactFeature } from './compact.js';
import { outlineFeature } from './outline.js';
import { i18nViFeature } from './i18n-vi.js';
import { composerBarFeature } from './composer-bar.js';
import { sidebarQuotaFeature } from './sidebar-quota.js';
import { unreadBadgeFeature } from './unread-badge.js';
import { turnTimingFeature } from './turn-timing.js';
import { contextPopoverFeature } from './context-popover.js';
import { searchEnhancerFeature } from './search-enhancer.js';
import { exportMenuFeature } from './export-menu.js';
import { requestConfigFeature } from './request-config.js';
import { branchingFeature } from './branching.js';
import { messageEditFeature } from './message-edit.js';
import { fileMenuFeature } from './file-menu.js';
import { runningGroupFeature, completedGroupFeature } from './running-group.js';
import { externalModelFeature } from './external-model.js';
import { accountTrackerFeature } from './account-tracker.js';
import { moveConversationFeature } from './move-conversation.js';
import { importerFeature } from './importer.js';
import { quotaMeterFeature } from './quota-meter.js';
import { thinkingBarFeature } from './thinking-bar.js';
import { externalSubagentsSidebarFeature } from './external-subagents-sidebar.js';

export const FEATURES = [
  createPanelFeature(),
  compactFeature,
  outlineFeature,
  i18nViFeature,
  composerBarFeature,
  sidebarQuotaFeature,
  unreadBadgeFeature,
  turnTimingFeature,
  contextPopoverFeature,
  searchEnhancerFeature,
  exportMenuFeature,
  requestConfigFeature,
  branchingFeature,
  messageEditFeature,
  fileMenuFeature,
  runningGroupFeature,
  completedGroupFeature,
  externalModelFeature,
  accountTrackerFeature,
  moveConversationFeature,
  importerFeature,
  quotaMeterFeature,
  thinkingBarFeature,
  externalSubagentsSidebarFeature,
];
