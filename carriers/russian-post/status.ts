import { statusWordings } from '../../core/status/english.js';
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The place of a scan: a city the feed gives as a number alone, such as a sorting centre's "63", names none. */
export const russianPostCity = (city: string): string => (/\p{L}/u.test(city) ? city : '');

/** A location stored with such a city, read again without it: "63, Russia" is "Russia". */
export const russianPostPlace = (location: string): string => location.replace(/^[^\p{L},]*\d[^\p{L},]*,\s*(?=\S)/u, '');

const CODES: ReadonlyMap<string, Stage> = new Map([
  ['28.0', 'registered'],
  ['8.0', 'in_transit'], ['8.1', 'in_transit'], ['8.2', 'ready_for_pickup'], ['8.3', 'in_transit'],
  ['8.4', 'in_transit'], ['8.18', 'out_for_delivery'], ['8.20', 'in_transit'], ['4.5', 'exception'],
  // Processing under an attribute the operation list does not name, which the page labels "Sorting" as it does 8.0:
  // written before the item's acceptance (1.1), so read with it rather than as transit the acceptance would undo.
  ['8.83', 'accepted'],
  // International exchange, by the operation list of the open-source lapaygroup/RussianPost client: the
  // exchange office where customs clears the item, transit, arrival in Russia, import and export, customs,
  // and the hand-over to the carrier abroad and the destination's post. Import without an attribute (9.0) is
  // the destination's office of exchange receiving an item Russian Post sent abroad.
  ['8.5', 'customs'], ['8.6', 'in_transit'], ['8.7', 'in_transit'], ['8.8', 'in_transit'], ['8.13', 'in_transit'],
  ['9.0', 'in_transit'], ['9.1', 'in_transit'], ['9.2', 'in_transit'], ['10.0', 'in_transit'], ['11.0', 'customs'], ['14.0', 'customs'],
  ['14.1', 'in_transit'],
  ['33.1', 'in_transit'], ['33.2', 'in_transit'], ['33.3', 'in_transit'],
  // The carrier's legs abroad after the release from Russia: on the way (31.14 and 31.24, "Transportation") and the
  // arrival in the destination country (31.21), before the hand-over to its post.
  ['31.14', 'in_transit'], ['31.21', 'in_transit'], ['31.24', 'in_transit'],
  // An attempt the addressee wasn't there for ("Нет адресата"); other attributes of type 12 range from a delay the
  // addressee asked for to a loss, so only this one is listed.
  ['12.10', 'failed_attempt'],
  // Hybrid mail, a letter sent in digital form and printed at a hybrid mail centre (ЦГП): forwarded to the centre
  // (8.17), received there (8.30) and leaving it (8.31).
  ['8.17', 'in_transit'], ['8.30', 'in_transit'], ['8.31', 'in_transit'],
  // A hand-over to the sender, at the counter, through a parcel locker, by the postman or by courier, ends a return.
  ['2.2', 'returned'], ['2.4', 'returned'], ['2.7', 'returned'], ['2.9', 'returned'],
]);
// 2.0 is the hand-over with no attribute, worded "Delivered"; 2.1 is the one to the addressee.
const DELIVERY = new Set(['2.0', '2.1', '2.6', '2.25', '2.32']);
// The office allowing the hand-over ("Вручение разрешено"), which the English feed leaves in Russian: not a movement,
// so it keeps the stage of the scan before it, and the item's arrival for collection or its round follows.
const NEUTRAL = new Set(['8.52']);

/** Whether an operation is no movement and keeps the stage of the scan before it. */
export const russianPostKeepsStage = (code: string): boolean => NEUTRAL.has(code);

/**
 * An operation of type 1 is the acceptance ("Прием"), whatever its attribute: single, batch, simplified
 * prepaid (1.8) or on a forwarder's order, by the lapaygroup/RussianPost operation list. One of type 24,
 * "Продление срока выпуска таможней", is customs holding the item longer, in Russia or abroad ("Retained
 * by customs in China"), whatever its attribute.
 */
const codeStage = (code: string): Stage | undefined =>
  code.startsWith('3.') ? 'exception' : code.startsWith('1.') ? 'accepted' : code.startsWith('24.') ? 'customs' : CODES.get(code);

/** A return operation starts the return leg; a later delivery completes that leg. */
export function russianPostStage(code: string, wording: string, returnLeg = false): ClassifiedWording | null {
  if (DELIVERY.has(code)) return { stage: returnLeg ? 'returned' : 'delivered', source: 'carrier_map' };
  if (NEUTRAL.has(code)) return null;
  const stage = codeStage(code);
  if (stage) return { stage, source: 'carrier_map' };
  const staged = classifyWording(wording, 'in_transit');
  return staged.source === 'none' ? null : staged;
}

export const statusMap: CarrierStatusMap = {
  stage: code => codeStage(code ?? ''),
  gaps: [...[...DELIVERY].map(code => ({ code, note: 'Delivery completes the forward or return leg; the adapter reads it with the preceding return operation.' })),
    ...[...NEUTRAL].map(code => ({ code, note: 'The office allowing the hand-over, not a movement: it keeps the stage of the scan before it.' }))],
};

// The English feed gives some acceptance attributes' labels in Russian. Their entries give the English shown instead.
const WORDINGS = statusWordings(statuses.entries);

/** The English shown for a label the English feed gives in Russian, or undefined. */
export const russianPostEnglish = (wording: string): string | undefined => WORDINGS.english(normalizeStatusWording(wording));
