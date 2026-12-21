import { DateTime } from 'luxon';
import type { CarrierEvent } from '../../core/result/index.js';

/** Both sources answer in French; a reader's Spanish or Portuguese is put in afterwards. */
const COUNTDOWN = /^(\d{1,3}) jours? restants? pour retirer/i;

/**
 * The last day to collect a waiting parcel, from its scans newest first. The countdown is written
 * once, when the parcel arrives, and never brought up to date: it runs from that scan's own day in
 * Paris, the last day included. One sent on to another point gets a new countdown there, so only
 * the scans since its last movement count.
 */
export function pickupDeadline(events: readonly CarrierEvent[]): string | null {
  for (const { stage, description, time } of events) {
    if (stage && stage !== 'ready_for_pickup') return null;
    const days = COUNTDOWN.exec(description ?? '')?.[1];
    const written = days && time ? DateTime.fromISO(time, { setZone: true }) : null;
    if (written?.isValid) return written.setZone('Europe/Paris').plus({ days: Number(days) }).toISODate();
  }
  return null;
}
