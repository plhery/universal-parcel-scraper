import type { ClassifiedStatus } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import type { Stage } from '../../generated/catalog.js';

const CODES: Record<string, ClassifiedStatus> = {
  '10601': { status: 'pending', stage: 'registered' },
  '10100': { status: 'in_transit', stage: 'accepted' },
  '20700': { status: 'in_transit', stage: 'in_transit' },
  '20800': { status: 'in_transit', stage: 'in_transit' },
  '21600': { status: 'in_transit', stage: 'in_transit' },
  '21700': { status: 'in_transit', stage: 'ready_for_pickup' },
  '2201': { status: 'in_transit', stage: 'in_transit' },
  '24300': { status: 'in_transit', stage: 'customs' },
  '27900': { status: 'in_transit', stage: 'in_transit' },
  '29200': { status: 'in_transit', stage: 'in_transit' },
  '29300': { status: 'in_transit', stage: 'in_transit' }, // Out of a sorting centre in the destination country.
  '24100': { status: 'in_transit', stage: 'in_transit' }, // Held at the outward office of exchange after customs returned it.
  '24400': { status: 'in_transit', stage: 'in_transit' }, // Abroad, held at the depot that delivers it, before its round.
  '29500': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  // Abroad, the item waiting for the recipient at a collection point.
  '29700': { status: 'in_transit', stage: 'ready_for_pickup' },
  // The branch's round failed; the reason follows in the scan's words.
  '31100': { status: 'exception', stage: 'failed_attempt' },
  '31200': { status: 'exception', stage: 'exception' },
  // Sent on to another branch at the recipient's request, between logistics centres.
  '31300': { status: 'in_transit', stage: 'in_transit' },
  // An unclaimed return, its term expired at the sender's branch too, moved to storage.
  '31400': { status: 'exception', stage: 'exception' },
  // Abroad, a round that found nobody in, with another one planned the same day.
  '35100': { status: 'exception', stage: 'failed_attempt' },
  // The round found nobody in: the delivering post holds the item and notifies the addressee.
  '35300': { status: 'exception', stage: 'failed_attempt' },
  // Abroad, the destination post sending an unclaimed item back: the return starts, as with 31200.
  '35500': { status: 'exception', stage: 'exception' },
  // The destination post receiving the container the item travels in, minutes before it accepts the item.
  '4001': { status: 'in_transit', stage: 'in_transit' },
  '4006': { status: 'in_transit', stage: 'in_transit' },
  '4014': { status: 'in_transit', stage: 'in_transit' },
  '4021': { status: 'in_transit', stage: 'in_transit' },
  '4024': { status: 'in_transit', stage: 'in_transit' },
  '4074': { status: 'in_transit', stage: 'in_transit' },
  // The container the item travels in processed at the destination's airport, minutes before its arrival there (4021).
  '4040': { status: 'in_transit', stage: 'in_transit' },
  '41000': { status: 'delivered', stage: 'delivered' },
  '48000': { status: 'delivered', stage: 'delivered' },
  '67300': { status: 'in_transit', stage: 'in_transit' },
  '70800': { status: 'in_transit', stage: 'in_transit' },
  '82700': { status: 'in_transit', stage: 'customs' },
  '82800': { status: 'in_transit', stage: 'in_transit' },
  '87500': { status: 'in_transit', stage: 'customs' },
  // The origin's export customs holding the item after it was presented to them, the day before they release it (89100).
  '88500': { status: 'in_transit', stage: 'customs' },
  '89000': { status: 'in_transit', stage: 'customs' },
  '89100': { status: 'in_transit', stage: 'in_transit' },
  '97700': { status: 'in_transit', stage: 'in_transit' },
  // UPU's events on an item from abroad, as Ukrposhta copies them: posted (EMA), at the origin's
  // outward office of exchange and leaving it (EMB, EMC), at Ukraine's inward office (EMD),
  // presented to customs and released (EDB, EDC), and leaving the inward office (EMF).
  '17100': { status: 'in_transit', stage: 'accepted' },
  '27200': { status: 'in_transit', stage: 'in_transit' },
  '77600': { status: 'in_transit', stage: 'in_transit' },
  '60700': { status: 'in_transit', stage: 'in_transit' },
  '80700': { status: 'in_transit', stage: 'customs' },
  '80800': { status: 'in_transit', stage: 'in_transit' },
  '90800': { status: 'in_transit', stage: 'in_transit' },
};

// An arrival (21700) at the courier delivery centre, from where a courier brings the parcel to its address: nobody
// collects it there.
const COURIER_CENTRE = /\bto the courier delivery cent(?:er|re)\b/i;

// Customs' question about an item's value, which Ukrposhta files under the release's code (80800): the item waits at
// customs until it is answered.
const AT_CUSTOMS = /^located at customs\b/i;

export function ukrposhtaStatus(code: string, wording = ''): ClassifiedStatus | undefined {
  if (code === '80800' && AT_CUSTOMS.test(wording)) return { status: 'in_transit', stage: 'customs' };
  if (code === '21700' && COURIER_CENTRE.test(wording)) return { status: 'in_transit', stage: 'in_transit' };
  return Object.hasOwn(CODES, code) ? CODES[code] : undefined;
}

// Ukrposhta's own Ukrainian wording, as universal providers relay it without the code, staged as
// the code the tracker gives the same scan: accepted (10100), at and leaving a logistics centre
// or a branch (20700, 20800), at the international terminal (21600), prepared for customs (82700)
// and released from it (82800), and processed there for the destination country (70800). On an
// item from abroad, its copy of the origin post's posting, beside UPU's "Posting/Collection" at
// the same minute, is the acceptance (17100), and its arrival at a sorting depot after a logistics
// centre is a leg in transit.
// Compared without case or marks, since universal rules strip them ("й" and "ї" lose theirs).
const wordingKey = (wording: string) => wording.trim().normalize('NFD').replace(/\p{Diacritic}/gu, '')
  .replace(/\s+/gu, ' ').replace(/[.!]$/u, '').toLowerCase();
const WORDINGS = new Map<string, Stage>(([
  ['прийнято', 'accepted'],
  ['відправлення прийняте', 'accepted'],
  ['прибуло до логістичного центру', 'in_transit'],
  ['виїхало з логістичного центру', 'in_transit'],
  ['виїхало з відділення', 'in_transit'],
  ['прибуло до сортувального депо', 'in_transit'],
  ['прибуло до міжнародного терміналу', 'in_transit'],
  ['підготовлено для проведення митного контролю', 'customs'],
  ['випущено з митного контролю для подальшої доставки', 'in_transit'],
  ['оброблено на міжнародному терміналі та прямує до країни призначення', 'in_transit'],
] as const).map(([wording, stage]) => [wordingKey(wording), stage]));

/** The stage of one of Ukrposhta's scans in its Ukrainian wording, or undefined for other wording. */
export function ukrposhtaWordingStage(wording: string): Stage | undefined {
  return WORDINGS.get(wordingKey(wording));
}

// "Returned to Sender" is the decision to start the journey back. The
// separate "Return: Delivered to Sender" scan confirms its completion.
export function ukrposhtaReturnCue(label: string): boolean {
  return /^Return: /i.test(label) || /^Returned to Sender(?:\s|\()/i.test(label) || /^Повернення[.:]/i.test(label);
}

/**
 * What the map says about one scan: its code, as the parser reads it, and one whose own wording
 * is on the way back, such as "Return: Delivered to Sender", as that leg's. The stored scan
 * keeps neither the reason code that makes a scan an exception (65 and 66) nor the earlier scan
 * that started a return leg, so a delivery in that leg worded as a delivery reads as delivered.
 * A code the table does not know stays open for the app's review; both sources give every scan a
 * code, and a scan without one is read by its Ukrainian wording.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    const stage = code === null ? ukrposhtaWordingStage(wording) : ukrposhtaStatus(code, wording)?.stage;
    return stage && ukrposhtaReturnCue(wording) ? returnLegStage(stage) : stage;
  },
  gaps: [],
};
