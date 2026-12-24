/**
 * GLS status classification, shared by the Swiss and German folders.
 *
 * The GROUP recipient service labels the progress bar and most history rows
 * with a stable status code (`INTRANSIT`, `DELIVEREDPS`, …). Codes are the
 * authority. Rows that carry no code fall back to wording rules, which are
 * ordered so that negatives and explicit non-events are decided before the
 * broad words they contain, and only then consult the package's shared
 * multilingual classifier.
 */
import { languageStageStatus, trackingLanguageStage, type ClassifiedStatus } from '../../core/status/index.js';
import { deliveryForecastRemainder } from '../../core/status/language.js';
import { normalizeStatusWording, statusGapNote, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { glsEnglish } from './language.js';

export type { ClassifiedStatus };

export const GLS_STATUSES = new Map<string, ClassifiedStatus>([
  ['PREADVICE', { status: 'pending', stage: 'registered' }],
  // A collection order whose driver could not take the parcel from its sender, as a sender away on holiday: GLS never
  // had it, so nothing went back to the sender, and the collection may be booked again.
  ['NOTPICKEDUP', { status: 'exception', stage: 'exception' }],
  ['PLANNEDPICKUP', { status: 'pending', stage: 'registered' }],
  ['INPICKUP', { status: 'in_transit', stage: 'accepted' }],
  ['INTRANSIT', { status: 'in_transit', stage: 'in_transit' }],
  ['INWAREHOUSE', { status: 'in_transit', stage: 'in_transit' }],
  ['INDELIVERY', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['DELIVERED', { status: 'delivered', stage: 'delivered' }],
  // ParcelShop/locker arrival — arrived, not recipient-delivered.
  ['DELIVEREDPS', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  ['NOTDELIVERED', { status: 'exception', stage: 'failed_attempt' }],
  // On its way back to the sender.
  ['RETURNED', { status: 'exception', stage: 'exception' }],
  // A parcel GLS called off, as a collection order for which the driver found nothing: it will not be delivered,
  // and nothing went back to its sender.
  ['CANCELED', { status: 'exception', stage: 'exception' }],
  ['CANCELLED', { status: 'exception', stage: 'exception' }],
  ['FINAL', { status: 'exception', stage: 'returned' }],
  ['NORECORD', { status: 'unknown', stage: 'pending' }],
]);

/** A provider status code, upper-cased, or '' when the value is not one. */
export function statusCode(value: unknown): string {
  const code = (typeof value === 'string' || typeof value === 'number'
    ? String(value).replace(/\s+/g, ' ').trim().slice(0, 32)
    : '').toLocaleUpperCase('en-US');
  return /^[A-Z][A-Z0-9_]{1,31}$/.test(code) ? code : '';
}

/** The shipment status for a raw GLS status code; unknown codes stay `unknown`. */
export function glsSwitzerlandStatus(value: unknown): ClassifiedStatus['status'] {
  return GLS_STATUSES.get(statusCode(value))?.status ?? 'unknown';
}

/**
 * GLS's ParcelShop arrival, which the scans before it read: after a scan of GLS's own the parcel
 * waits there for its recipient; before any, the sender has dropped it off for GLS to collect.
 */
export const PARCELSHOP_SCAN = /^(?:the )?parcel has reached the parcel ?shop[.!]?$/i;

/**
 * A parcel kept at the parcel centre because it "cannot be delivered", as for address details or papers it lacks: no
 * round went out, and it waits. An absent recipient's is a round's, as are those kept once they "could not be delivered".
 */
export const HELD = /^(?:the )?parcel is stored in the parcel cent(?:er|re)\. it cannot (?:be )?delivered\b(?!.*\babsent\b)/i;
/** The parcel centre's daily row for a parcel it keeps. */
export const STORED = /^(?:the )?parcel is stored in the parcel cent(?:er|re)\.?$/i;

/**
 * GLS's note on the vehicle that made a drop, beside the row of that drop, a ParcelShop's among them ("The parcel has
 * been delivered at the Parcelshop"): no movement of its own, so the parcel keeps the stage of the scan before it.
 */
const VEHICLE_NOTE = /^(?:your|the) parcel was delivered with an electric vehicle[.!]?$/i;
const VEHICLE_NOTE_GAP = "GLS's note on the vehicle that made a drop, beside the row of that drop: not a movement, so the parcel keeps the stage it had.";

/**
 * GLS's email to the recipient about a delivery or pickup attempt, logged beside the row of that attempt ("The parcel
 * could not be delivered as the consignee was absent."): no movement of its own, so the parcel keeps the stage of the
 * scan before it.
 */
const ATTEMPT_MAIL = /^(?:the )?consignee was informed by (?:e-?)?mail about the delivery\/pickup attempt[.!]?$/i;
const ATTEMPT_MAIL_GAP = "GLS's email to the recipient about a delivery or pickup attempt, beside the row of that attempt: not a movement, so the parcel keeps the stage it had.";

// GLS's own paperwork about a parcel, in its published list: a delivery option saved, an evening or same-day delivery
// ordered or not offered at the address, a claim opened or settled. None moves the parcel, nor does the signature GLS
// records in the minute before the delivery's own row.
const PAPERWORK = /^(?:a signature was obtained for the parcel\b|the changed delivery option has been saved\b|the order for (?:the )?(?:same day|evening) delivery\b|(?:same day|evening) delivery is not possible for the indicated zip code\b|a claim\b.{0,40}\bhas been opened for this parcel\b|the claim has been settled\b)/i;
const PAPERWORK_GAP = 'A delivery option, a claim or a signature GLS recorded: not a movement, so the parcel keeps the stage it had.';

/** Why a sentence that moves nothing has no stage of its own; undefined for any other sentence. */
export function noticeNote(wording: string): string | undefined {
  const value = wording.trim();
  if (VEHICLE_NOTE.test(value)) return VEHICLE_NOTE_GAP;
  if (ATTEMPT_MAIL.test(value)) return ATTEMPT_MAIL_GAP;
  return PAPERWORK.test(value) ? PAPERWORK_GAP : undefined;
}

/** The row that sends a parcel back ("The parcel has been returned to sender."): the rows after it carry it to its sender. */
export const SENT_BACK = /\breturn(?:ed)?\W+to\W+(?:the\W+)?sender\b/i;

// GLS calls its parcel lockers a parcel station or a parcel box too; a post office keeps the parcel as a ParcelShop does.
const LOCKER_DROP = /^(?:the )?parcel has been delivered (?:in|into|to|at) (?:the (?:gls )?parcel ?(?:locker|station|box)|a post office(?! box))\b[^.!]{0,80}[.!]?$/i;
// A parcel the parcel centre keeps for its recipient to come and take.
const CENTRE_PICKUP = /^(?:the )?parcel is stored in the (?:gls |final )?parcel cent(?:er|re)(?: to be picked up by the consignee|\. the consignee has agreed to collect the goods himself)\b/i;
// A parcel kept at the last parcel centre after its round, in sentences that say otherwise that it was not delivered.
const NOT_POSSIBLE = /^(?:the )?parcel is stored in the final parcel cent(?:er|re)(?:\. delivery and exchange were not possible| as delivery in the parcel ?shop was not possible| as it was too big)\b/i;
// A partner that takes the delivery over has the parcel, not its recipient.
const PARTNER_HANDOVER = /^(?:the )?parcel has been forwarded to a gls partner for delivery\b/i;
// A collection that did not happen, or was called off: GLS never had the parcel.
export const COLLECTION_FAILED = /^(?:the )?(?:parcel (?:could not be|has not been) picked up\b|(?:parcel )?pickup (?:attempt )?failed\b|pickup request (?:has been|was) cancell?ed\b)/i;
// A parcel that will not arrive: disposed of, its sender's or customs' choice, or taken out of GLS's records.
const WITHDRAWN = /^(?:the )?parcel (?:was disposed\b|data have been deleted from the gls it system\b)/i;
// A parcel whose locker could not be booked is sent on to a ParcelShop: it has not reached the shop.
const LOCKER_REDIRECTION = /^failed locker booking: redirection to (?:the )?parcel ?shop[.!]?$/i;
// GLS's express service: its start centre, hubs and destination centre carry the parcel on, and its delivery vehicle is
// the round, whose sentence names the agreed time without forecasting a day.
const EXPRESS_TRANSIT = /^(?:the )?express parcel has (?:reached|left) the (?:start center|hub|destination center)[.!]?$/i;
const EXPRESS_ROUND = /^(?:the )?express parcel is in the delivery vehicle\b[^.!]{0,80}[.!]?$/i;
const PICKUP_ORDER = /^(?:the )?(?:parcel label for the pickup has been produced|driver has received the order to pick up the parcel\b.*)[.!]?$/i;

/** Classify a history row that carries no status code, from its wording alone. */
export function classifyDescription(description: string): ClassifiedStatus {
  if ([HELD, COLLECTION_FAILED, WITHDRAWN].some((rule) => rule.test(description.trim()))) return { status: 'exception', stage: 'exception' };
  // GLS knows of the parcel but does not have it yet: no acceptance. The sender has it ready for
  // GLS to collect, or has not handed it over.
  if (/^(?:the )?parcel (?:has not been handed over to gls|was provided by the sender for collection by gls)[.!]?$/i.test(description.trim())) {
    return { status: 'pending', stage: 'registered' };
  }
  // A collection order: GLS prints its label and books a driver before it has the parcel.
  if (PICKUP_ORDER.test(description.trim())) return { status: 'pending', stage: 'registered' };
  // INDELIVERY's wording: the parcel is on today's round, not a forecast.
  if (/^(?:the )?parcel is expected to be delivered during the day[.!]?$/i.test(description.trim())) {
    return { status: 'out_for_delivery', stage: 'out_for_delivery' };
  }
  // A drop into a parcel locker, where the parcel waits for its recipient: GLS's heading reads it as its ParcelShop
  // arrival, not as the delivery the wording's first words say.
  if (LOCKER_DROP.test(description.trim()) || CENTRE_PICKUP.test(description.trim())) return { status: 'out_for_delivery', stage: 'ready_for_pickup' };
  if (NOT_POSSIBLE.test(description.trim())) return { status: 'exception', stage: 'failed_attempt' };
  if (PARTNER_HANDOVER.test(description.trim())) return { status: 'in_transit', stage: 'in_transit' };
  if (LOCKER_REDIRECTION.test(description.trim()) || EXPRESS_TRANSIT.test(description.trim())) return { status: 'in_transit', stage: 'in_transit' };
  if (EXPRESS_ROUND.test(description.trim())) return { status: 'out_for_delivery', stage: 'out_for_delivery' };
  if (SENT_BACK.test(description)) return { status: 'exception', stage: 'exception' };
  const translated = trackingLanguageStage(description);
  if (translated) return { status: languageStageStatus(translated), stage: translated };
  // A delivery notice ("will be delivered tomorrow") is no movement either.
  if (deliveryForecastRemainder(description) !== undefined) return { status: 'unknown', stage: 'in_transit' };
  const value = description
    .toLocaleLowerCase('en-US')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (/(cancel(?:led|ed)|delivery (?:failed|impossible)|not delivered)/.test(value)) {
    return { status: 'exception', stage: 'failed_attempt' };
  }
  // The ParcelShop handing the parcel to its recipient: a delivery, whose progress bar reads DELIVERED,
  // though the wording names the shop.
  if (/(delivered|handed to (?:the )?recipient|collected by (?:the )?recipient|^handing over (?:the )?parcel to (?:the )?recipient\b)/.test(value)) {
    return { status: 'delivered', stage: 'delivered' };
  }
  if (/(ready for (?:pickup|collection)|parcel ?shop|locker)/.test(value)) {
    return { status: 'out_for_delivery', stage: 'ready_for_pickup' };
  }
  if (/(out for delivery|in delivery|delivery vehicle)/.test(value)) {
    return { status: 'out_for_delivery', stage: 'out_for_delivery' };
  }
  if (/(data (?:was )?entered|preadvice|announced|label created)/.test(value)) {
    return { status: 'pending', stage: 'registered' };
  }
  // The shipper's handover ("handed over by the shipper to GLS") is the same acceptance.
  if (/^(?:the )?parcel (?:was|has been) handed over (?:by the (?:shipper|sender) )?to gls$/.test(value)) {
    return { status: 'in_transit', stage: 'accepted' };
  }
  if (/^(?:the )?parcel (?:was|has been) released by customs$/.test(value)) {
    return { status: 'in_transit', stage: 'in_transit' };
  }
  if (/(transit|parcel cent(?:er|re)|depot|left the gls|reached gls|customs)/.test(value)) {
    return { status: 'in_transit', stage: value.includes('customs') ? 'customs' : 'in_transit' };
  }
  return { status: 'unknown', stage: 'in_transit' };
}

/** The map's reading of the service's English sentences. */
const englishMap: CarrierStatusMap = {
  stage: (_code, wording) => {
    if (PARCELSHOP_SCAN.test(wording.trim()) || noticeNote(wording)) return undefined;
    const classified = classifyDescription(wording);
    return classified.status === 'unknown' ? undefined : classified.stage;
  },
  gaps: [],
  gapNote: (_code, wording) => noticeNote(wording),
};

/**
 * What the map says of a sentence in a reader's language: what it says of the English ones the
 * sentence words, when it says the same of each (`glsEnglish`).
 */
function agreed<T>(wording: string, read: (english: string) => T): T | undefined {
  const answers = glsEnglish(wording).map((english) => read(normalizeStatusWording(english)));
  return answers.length && answers.every((answer) => answer === answers[0]) ? answers[0] : undefined;
}

/**
 * What the map says about one scan. A history row keeps its event number as its code, not the
 * status code that staged it, so the wording stages it as a row without a status. Wording the
 * rules do not know stays open, and so do a delivery notice and the ParcelShop arrival, which
 * the scans before it read. A notice, as the vehicle note or a claim, keeps the stage of the
 * scan before it. A sentence in the reader's language reads as its English.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (glsEnglish(wording).length
    ? agreed(wording, (english) => englishMap.stage(code, english))
    : englishMap.stage(code, wording)),
  gaps: [],
  gapNote: (code, wording) => (glsEnglish(wording).length
    ? agreed(wording, (english) => statusGapNote(englishMap, code, english))
    : englishMap.gapNote!(code, wording)),
};
