import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/** Categories of the native tracking history, not the summary's default StatusCode. */
const CATEGORIES: Readonly<Record<string, Stage>> = {
  // The sender's details for the parcel, received before the post has it.
  '1': 'registered',
  '3': 'in_transit',
  '4': 'ready_for_pickup',
  '5': 'delivered',
  '6': 'exception',
  '23': 'accepted',
  // At a sorting centre the row names, which says it will sort the parcel now and send it on to the recipient.
  '45': 'in_transit',
};

export function israelPostStage(code: string): Stage | undefined {
  return Object.hasOwn(CATEGORIES, code) ? CATEGORIES[code] : undefined;
}

export const statusMap: CarrierStatusMap = {
  stage: code => code ? israelPostStage(code) : undefined,
  gaps: [],
};
