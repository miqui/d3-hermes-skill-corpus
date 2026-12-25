// Scores every pair of skills off the main thread, so a large corpus does not delay the first paint.
import type { SkillRecord } from '../types';
import { findOverlaps } from './skillRelations.mjs';

self.onmessage = (event: MessageEvent<SkillRecord[]>) => {
  self.postMessage(findOverlaps(event.data));
};
