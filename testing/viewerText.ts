import type { CarrierResult } from '../core/result/index.js';

/** The fields only a parcel's owner reads: Peek's `src/server/privateDetails.ts` keeps them from anyone the parcel is shared with. */
const OWNER_FIELDS = ['signed_by', 'receiver_name', 'receiver_address', 'pickup_code', 'courier_name', 'courier_phone', 'delivery_note'] as const;

/** A whole name in two characters, as many are in Chinese, Japanese and Korean. */
const SHORT_NAME = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{2}$/u;

/**
 * What someone a parcel is shared with can read of a result, as one text: without the owner's fields, the words of a
 * delivery, the reason for a wait and any other scan that holds one of those fields' values. A recipient detail an adapter reads must not be in it.
 */
export function viewerText(result: CarrierResult): string {
  // Of an address the last line is the town, which a scan made there may name.
  const lines = (key: (typeof OWNER_FIELDS)[number]) => result[key]?.split('\n').slice(0, key === 'receiver_address' && result[key]?.includes('\n') ? -1 : undefined) ?? [];
  const values = OWNER_FIELDS.flatMap((key) => lines(key).map((value) => value.trim().toLowerCase())
    .filter((value) => value.length >= 3 || (key !== 'receiver_address' && SHORT_NAME.test(value))));
  const named = (text?: string | null) => !!text && values.some((value) => text.toLowerCase().includes(value));
  const events = (result.events ?? []).filter(({ stage, description }) => stage === 'delivered' || !named(description)).map((event) => ({
    ...event,
    // The words kept beside a scan's own are never on a shared page.
    ...(named(event.original_description) && { original_description: null }),
    ...(event.stage === 'delivered' && { description: 'Delivered', original_description: null }),
    ...(named(event.location) && { location: null, point: undefined }),
  }));
  const status = result.current_stage === 'delivered' || named(result.last_status_text) ? null : result.last_status_text;
  return JSON.stringify({ ...result, ...Object.fromEntries(OWNER_FIELDS.map((key) => [key, null])), waiting_reason: null, last_status_text: status, events });
}
