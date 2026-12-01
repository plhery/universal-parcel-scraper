import type { Stage } from '../../core/status/index.js';

/**
 * Hong Hai Chain's own map, by a row's kind code and `normalizeStatusWording` wording. No Hong Hai Chain record has
 * been seen, so it holds no wording: the shared Hualei reader then stages a row by the shared wording
 * rules, and leaves a row they do not read without a stage.
 */
export function hongHaiChainStage(): Stage | undefined {
  return undefined;
}
