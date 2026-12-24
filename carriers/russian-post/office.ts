import type { CarrierResult } from '../../core/result/index.js';
import { lastMovement } from '../../core/result/pickup.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';

/** The read behind the website's page of one post office, asked by the office's postcode. */
export const RUSSIAN_POST_OFFICE_ENDPOINT = 'https://www.pochta.ru/suggestions/v2/postoffices.get-office-with-historic-load';

export function russianPostOfficeUrl(postcode: string, now: Date): string {
  // The page sends the reader's clock, without which the read refuses to answer. It picks the busy hours shown.
  return `${RUSSIAN_POST_OFFICE_ENDPOINT}?${new URLSearchParams({ postalCode: postcode, localDateTime: now.toISOString().slice(0, 19) })}`;
}

export interface RussianPostOffice { postcode: string; city: string }

/** The office an item waits at, or was collected from, by the postcode and town of the scan that put it there. */
export function waitingOffice(result: CarrierResult): RussianPostOffice | null {
  const events = result.events ?? [];
  const collected = result.current_stage === 'delivered' && lastMovement(events) === 'ready_for_pickup';
  if (result.current_stage !== 'ready_for_pickup' && !collected) return null;
  const [, city, postcode] = /^(.+), (\d{6})(?:, |$)/.exec(events.find((event) => event.stage === 'ready_for_pickup')?.location ?? '') ?? [];
  return city && postcode ? { postcode, city } : null;
}

/** The office as its page heads it, then its street, postcode and town. An unknown postcode is answered with an empty object. */
export function russianPostOfficeAddress(payload: unknown, { postcode, city }: RussianPostOffice): string | null {
  const office = isRecord(payload) && isRecord(payload.office) ? payload.office : null;
  const street = clean(office?.addressSource, 160);
  return office?.postalCode === postcode && street ? `Почтовое отделение № ${postcode}\n${street}\n${postcode} ${city}` : null;
}
