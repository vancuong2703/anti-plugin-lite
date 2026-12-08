// Later feature tasks append their feature objects to this list.
import { createPanelFeature } from './panel.js';
import { compactFeature } from './compact.js';
import { outlineFeature } from './outline.js';

export const FEATURES = [createPanelFeature(), compactFeature, outlineFeature];
