import type { Stage } from '../../core/status/index.js';

/**
 * Seashells Tong's own map, by a row's kind code and `normalizeStatusWording` wording. No Seashells Tong record has
 * been seen, so it holds no wording: the shared Hualei reader then stages a row by the shared wording
 * rules, and leaves a row they do not read without a stage.
 */
export function haibeitongStage(): Stage | undefined {
  return undefined;
}
