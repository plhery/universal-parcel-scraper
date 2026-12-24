import { DateTime } from 'luxon';
import { isRecord } from '../../core/types.js';

/**
 * Yodel's former site, now InPost UK's: its GraphQL API sums up a parcel in one of Yodel's layouts without a postcode,
 * a token or a browser, with the day it should arrive by. Its scans need the delivery postcode.
 */
export const INPOST_UK_SUMMARY = 'https://manage.inpost.co.uk/graphql';

/** The request for one number: the echoed identifier and the expected day, and nothing about its recipient. */
export const inpostUkSummaryBody = (trackingNumber: string): string => JSON.stringify({
  query: 'query parcel($upiCode: String!) { parcel(upiCode: $upiCode) { upiCode edd } }',
  variables: { upiCode: trackingNumber },
});

const AWAITED: ReadonlySet<string> = new Set(['registered', 'accepted', 'in_transit', 'out_for_delivery', 'failed_attempt']);

/** Whether a day of arrival still says something at this stage. */
export const awaitsInpostDelivery = (stage: unknown): boolean => typeof stage === 'string' && AWAITED.has(stage);

/**
 * The day in the summary, which the page words "Arriving by Wednesday 30th December", as a UK calendar day. The summary
 * echoes JJD numbers with one J less; one for another number, or without a day, gives none.
 */
export function parseInpostUkExpectedDay(payload: unknown, trackingNumber: string): string | undefined {
  const parcel = isRecord(payload) && isRecord(payload.data) ? payload.data.parcel : undefined;
  if (!isRecord(parcel) || typeof parcel.edd !== 'string') return undefined;
  if (parcel.upiCode !== trackingNumber && parcel.upiCode !== trackingNumber.replace(/^JJD/, 'JD')) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})$/.test(parcel.edd)) return undefined;
  return DateTime.fromISO(parcel.edd, { setZone: true }).setZone('Europe/London').toISODate() ?? undefined;
}
