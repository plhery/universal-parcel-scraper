/**
 * The status map of a firm on ControlBox's tracking form, apart from the reader so the catalog's status maps load it
 * in the browser. The form's rows carry a wording the firm's staff pick and no code.
 */
import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

export interface ControlboxStatusEntry {
  readonly wording: string;
  readonly stage: string;
}

/** A firm's status map from its `statuses.json`: each recorded wording, in any case and spacing, with its stage. */
export function controlboxStatusMap(entries: readonly ControlboxStatusEntry[]): CarrierStatusMap {
  const mapped = new Map(entries.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));
  return {
    stage: (code, wording) => (code ? undefined : mapped.get(normalizeStatusWording(wording))),
    gaps: [],
  };
}
