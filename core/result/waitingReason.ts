import type { CarrierResult } from './index.js';

/** The stages a carrier's reason for a wait stands in. */
const WAITING = new Set(['exception', 'customs', 'failed_attempt']);

/** The reason a parcel waits, `text`, beside a stage it waits in. */
export function waitingReason(stage: string | null | undefined, text: string | null | undefined): Pick<CarrierResult, 'waiting_reason'> {
  return text?.trim() && WAITING.has(stage ?? '') ? { waiting_reason: text } : {};
}
