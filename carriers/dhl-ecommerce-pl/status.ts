/**
 * DHL eCommerce Poland status vocabulary.
 *
 * The portal sends a status code and the step of its four-point timeline.
 * `statuses.json` holds the codes whose meaning the page script or a live
 * answer establishes. Any other code takes the stage of its timeline step.
 */
import type { CarrierStatus } from '../../core/result/index.js';
import { dayHours, type DayHours } from '../../core/result/pickupHours.js';
import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { wording: string; stage?: Stage }

// The entries with a code are the API's statuses; the others are history scans.
const CODES = new Map<string, Entry>(statuses.entries.flatMap((entry) => 'code' in entry && entry.code
  ? [[entry.code, { wording: entry.wording, stage: entry.stage as Stage | undefined }] as const] : []));

// The timeline steps with the English labels the page gives them. `None` is a
// label that was created and not posted yet: it names no stage.
const TIMELINE: Record<string, Entry> = {
  None: { wording: 'Shipment preparation' },
  Sent: { wording: 'Posted', stage: 'registered' },
  Route: { wording: 'On its way', stage: 'in_transit' },
  Delivery: { wording: 'For delivery', stage: 'out_for_delivery' },
  Delivered: { wording: 'Delivered', stage: 'delivered' },
  ReturnToSender: { wording: 'Return to the Sender', stage: 'exception' },
  DeliveredToSender: { wording: 'Delivered to the Sender', stage: 'returned' },
  Resigned: { wording: 'The sender has requested the withdrawal of the shipment', stage: 'exception' },
  Error: { wording: 'Error', stage: 'exception' },
};

const STATUSES: Record<Stage, CarrierStatus> = {
  pending: 'pending', registered: 'pending', accepted: 'in_transit', in_transit: 'in_transit', customs: 'in_transit',
  ready_for_pickup: 'in_transit', out_for_delivery: 'out_for_delivery', delivered: 'delivered',
  failed_attempt: 'exception', returned: 'exception', exception: 'exception',
};

export interface DhlEcommercePlStatus { description: string; stage?: Stage }

// The sentence for a parcel a DHL BOX locker or DHL POP point holds, which stays on the timeline's "For delivery".
const WAITING = /^(?:Parcel is waiting to be collected|Przesyłka czeka na odbiór)\.?$/i;
// The sentence for a parcel on its way, which can come while the timeline still stands on "Posted".
const ON_ITS_WAY = /^(?:The shipment is on its way|Przesyłka jest już w drodze)\.?$/i;

/** `text` is the sentence the answer carries for the status, when it has one. */
export function dhlEcommercePlStatus(code: string, timelineStep: unknown, text = ''): DhlEcommercePlStatus {
  const known = CODES.get(code);
  const step = typeof timelineStep === 'string' && Object.hasOwn(TIMELINE, timelineStep) ? TIMELINE[timelineStep] : undefined;
  const stage = known?.stage ?? (WAITING.test(text) ? 'ready_for_pickup' : timelineStep === 'Sent' && ON_ITS_WAY.test(text) ? 'in_transit' : step?.stage);
  const words = code.replaceAll('_', ' ').toLowerCase();
  return { description: text || known?.wording || step?.wording || words.charAt(0).toUpperCase() + words.slice(1), ...(stage ? { stage } : {}) };
}

/**
 * A return DHL already calls returned while its receipt is still to come: on its way back, in the words and the
 * language the history page has for one.
 */
export function returnOnItsWay(language: 'en' | 'pl'): DhlEcommercePlStatus {
  return { description: language === 'pl' ? 'Przesyłka w trakcie zwrotu do Nadawcy' : 'Delivery in the way to the Sender',
    stage: TIMELINE.ReturnToSender!.stage };
}

export function statusForStage(stage: Stage): CarrierStatus {
  return STATUSES[stage];
}

// The history page's scan wording, in English or Polish, with the stage each names.
const SCAN_STAGES: readonly [RegExp, Stage][] = [
  [/^(?:Delivered to customer\.|Przesyłka doręczona do Odbiorcy\.)$/i, 'delivered'],
  [/^(?:With delivery courier|Przesyłka przekazana kurierowi do doręczenia)\.?(?: (?:Expected delivery hours|Przewidywane godziny doręczenia): \d{1,2}:\d{2}-\d{1,2}:\d{2}\.)?$/i, 'out_for_delivery'],
  [/^(?:The shipment is in transit to the delivery depot\.|Przesyłka w transporcie do oddziału doręczającego\.)$/i, 'in_transit'],
  [/^(?:The shipment has arrives at sorting center\.|Przesyłka została przyjęta w centrum sortowania\.)$/i, 'in_transit'],
  [/^(?:The shipment is processed at depot of origin country\.|Przesyłka jest obsługiwana w oddziale nadającym\.)$/i, 'in_transit'],
  [/^(?:The shipment has been dropped off at depot by the sender\.|Przesyłka została nadana przez nadawcę w oddziale DHL\.)$/i, 'accepted'],
  // Posted and waiting for the courier to collect it from the sender, before DHL's terminal has it.
  [/^Shipment sent in DHL is waiting for courier pick-up\.?$/i, 'registered'],
  [/^Collected\.?$/i, 'accepted'],
  // Left by the sender at a DHL ServicePoint, then collected there by DHL's courier.
  [/^Shipment sent from DHL ServicePoint is waiting to be collected by DHL courier\.?$/i, 'accepted'],
  [/^Shipment picked up by DHL courier from DHL ServicePoint\.?$/i, 'in_transit'],
  [/^Received at terminal\.?$/i, 'in_transit'],
  // Left by the sender at a DHL POP point, where the courier collects it: DHL has the parcel.
  [/^Przesyłka nadana w Punkcie DHL POP oczekuje na odbiór przez kuriera DHL\.?$/i, 'accepted'],
  // Sorting on the way, at a hub and again at the delivery depot, which the page words two ways in English.
  [/^(?:The shipment is handled in Sorting Center|The shipment is processed at sorting center|Przesyłka jest obsługiwana w Centrum Sortowania)\.?$/i, 'in_transit'],
  [/^(?:The shipment has reached DHL terminal\.|Przesyłka dotarła do oddziału nadawczego DHL Parcel ?\.)$/i, 'accepted'],
  // A terminal that gives the planned delivery day is reached on the way, with the sorting centre's scan. Its town can be blank.
  [/^(?:The shipment has reached DHL terminal(?: in [^.]{0,80})?\. Planned date of delivery to|Przesyłka dotarła do oddziału nadawczego DHL Parcel(?: [^.]{0,80})?\. Przewidywana data doręczenia do): \d{1,2}-\d{1,2}-\d{4}\.$/i, 'in_transit'],
  // A terminal named on the way, after the first one, or with its name left blank and no full stop.
  [/^(?:The shipment has reached DHL Terminal(?: (?!in )[^.]{0,80})?|Przesyłka dotarła do oddziału DHL eCommerce(?: [^.]{0,80})?)\.?$/i, 'in_transit'],
  // The delivery depot, with the day the courier will take the parcel and, for today, the hours.
  [/^(?:The shipment has reached DHL Terminal(?: [^.]{1,80})?\. Delivery to the Recipient is expected (?:today|on the next working day)\.(?: Delivery hours: from \d{1,2}:\d{2} to \d{1,2}:\d{2}\.)?|Przesyłka dotarła do (?:oddziału DHL eCommerce|Terminala DHL Parcel)(?: [^.]{1,80})?\. (?:Doręczenie do Odbiorcy planowane jest w kolejnym dniu roboczym|W dniu dzisiejszym zostanie przekazana Kurierowi DHL Parcel do doręczenia)\.(?: Planowane godziny doręczenia: od \d{1,2}:\d{2} do \d{1,2}:\d{2}\.)?)$/i, 'in_transit'],
  // The first terminal, named without a delivery day, which DHL can add later; for a parcel sent abroad, then the way out.
  [/^(?:The shipment has reached DHL terminal in [^.]{0,80}|Przesyłka dotarła do oddziału nadawczego DHL Parcel [^.]{1,80})\.$/i, 'accepted'],
  [/^The shipment left the origin country\.?$/i, 'in_transit'],
  // A parcel leaving the gateway, on its way out or coming back after a failed delivery abroad.
  [/^The shipment has left the gateway in origin country\.$/i, 'in_transit'],
  [/^The shipment has arrived at gateway in destination country\.$/i, 'in_transit'],
  [/^(?:The shipment has arrived at delivery depot|Przesyłka przyjęta w oddziale doręczającym)\.$/i, 'in_transit'],
  // A notice of the delivery day to the recipient, which moves nothing.
  [/^The recipient was informed about the date of delivery\.$/i, 'pending'],
  // The recipient's instruction to leave the parcel in a safe place, which moves nothing either.
  [/^(?:According to consignee request the parcel will be delivered to the safe place|Odbiorca złożył dyspozycję dot\. doręczenia przesyłki do bezpiecznego miejsca doręczenia)\.$/i, 'pending'],
  // The recipient's choice of another place or time for the delivery, made while the courier has the parcel, which moves
  // nothing; the page then says the parcel waits for the next delivery round, back in the depot.
  [/^Zgodnie z decyzją Odbiorcy przesyłka będzie oczekiwała na odbiór w ustalonym miejscu\/czasie\.?$/i, 'pending'],
  [/^Przesyłka oczekuje na kolejny cykl doręczenia\.?$/i, 'in_transit'],
  // The recipient's instruction to send the parcel to a DHL POP point or locker instead, before it gets there.
  [/^According to consignee request the shipment will be waiting for collection at DHL POP \/ DHL POP BOX\.$/i, 'pending'],
  [/^Recipient['’]s decision: shipment to be picked up in person in DHL ServicePoint\.?$/i, 'pending'],
  [/^(?:The shipment (?:has been|was) delivered to the recipient|Przesyłka została doręczona do odbiorcy)\.$/i, 'delivered'],
  // The courier found nobody: a DHL POP point or locker nearby will hold the parcel.
  [/^(?:DHL Courier did not reach the Recipient at the indicated delivery address\. The shipment will be waiting for collection in DHL POP in the nearest area|Kurier DHL nie zastał Odbiorcy pod wskazanym adresem doręczenia\. Przesyłka będzie oczekiwać na odbiór w Punkcie DHL POP \/ Automacie DHL POP BOX w najbliższej okolicy)\.$/i, 'failed_attempt'],
  // Or the courier tries again the next working day.
  [/^DHL Courier did not reach the Recipient at the indicated delivery address\. Next delivery attempt will take place in the next working day\.$/i, 'failed_attempt'],
  // The recipient refused the parcel, or left it uncollected, and it goes back: a return under way, then its end.
  [/^(?:The Recipient has refused to accept the shipment and it will be returned to the Sender|Odbiorca odmówił przyjęcia przesyłki i zostanie ona zwrócona do Nadawcy)\.?$/i, 'exception'],
  [/^(?:Shipment returned do sender\. Time for receipt has passed|Zwrot przesyłki do nadawcy - minął termin odbioru)\.?$/i, 'exception'],
  [/^(?:Delivery in the way to the Sender|Przesyłka w trakcie zwrotu do Nadawcy)\.?$/i, 'exception'],
  [/^(?:The shipment was returned to the Sender|Przesyłka została zwrócona do nadawcy)\.$/i, 'returned'],
  // The destination's notice that a wrong address stopped the delivery: the parcel goes back to its sender.
  [/^The shipment couldn['’]t be delivered because of bad\/incorrect address and will be returned to the sender\.$/i, 'exception'],
  // On the way from the delivery depot to the DHL BOX locker or DHL POP point that will hold the parcel.
  [/^(?:Delivery in the way to the DHL Point|Przesyłka w drodze do Punktu DHL POP)\.?$/i, 'in_transit'],
  // The DHL BOX locker or DHL POP point holding the parcel for its recipient, with its address and hours.
  [/^(?:Shipment is waiting in|Przesyłka oczekuje na odbiór w) .{1,300}$/i, 'ready_for_pickup'],
  [WAITING, 'ready_for_pickup'],
  [ON_ITS_WAY, 'in_transit'],
  // The sender's hand-in at a locker, before the courier's collection.
  [/^Shipment sent in DHL ParcelStation is waiting for courier pick-up\.?$/i, 'accepted'],
  // Its recipient collected the parcel from that locker or point.
  [/^(?:Shipment collected from DHL (?:Parcelstation|Parcelshop|POP|Point|BOX)\b|Przesyłka została odebrana z (?:Punktu|Automatu) DHL (?:POP|BOX)\b).{0,120}$/i, 'delivered'],
];

// The sentence after a delivery that names who took the parcel.
const RECEIVED_BY = /\s*(?:The (?:shipment|parcel) (?:was )?received by|Przesyłka odebrana przez)\b\s*([\s\S]*)$/i;

// The thanks a collection can close with, after the name.
const THANKS = /\s*(?:Thank you|Dziękujemy)\s*!?\s*$/i;

/** One scan's words without the sentence that names who took the parcel, and that name. A number in its place names nobody. */
export function dhlPolandReceiver(description: string): { words: string; signer: string } {
  const named = RECEIVED_BY.exec(description);
  if (!named) return { words: description, signer: '' };
  const signer = named[1]!.replace(THANKS, '').replace(/[\s.:]+$/, '').replace(/^[\s.:]+/, '');
  return { words: description.slice(0, named.index).trim(), signer: /\p{L}/u.test(signer) ? signer : '' };
}

// Where the parcel waits, "name:address", with the opening hours after it.
const WAITS_AT = /^(?:Shipment is waiting in|Przesyłka oczekuje na odbiór w) (.+?)(?:\s+(?:Opening hours|Godziny otwarcia):(.*))?$/i;
// The days of those hours from Monday on, as "Mon.08:00 - 20:00" and "Piąt.08:00 - 20:00" name them.
const WEEKDAYS: readonly (readonly string[])[] = [['mon', 'pon'], ['tue', 'wt'], ['wed', 'śr'], ['thu', 'czw'], ['fri', 'piąt', 'pt'], ['sat', 'sob'],
  ['sun', 'niedz', 'nd']];

// The sentence can write the house number against the postcode: "Przykładowa 100-001 Miasto" is number 1.
const GLUED_POSTCODE = /(\d[a-z]?)(\d{2}-\d{3} )/i;

/** The DHL BOX locker or DHL POP point a waiting scan names, its address on a line of its own, or '' for another scan. */
export function dhlPolandPoint(description: string): string {
  const [name = '', ...address] = (WAITS_AT.exec(description)?.[1] ?? '').split(':');
  return [name, address.join(':').replace(GLUED_POSTCODE, '$1 $2')].map((line) => line.trim()).filter(Boolean).join('\n');
}

/**
 * The week of the locker or point a waiting scan names, from Monday on: "Mon.08:00 - 20:00 Tue.08:00 - 20:00 …". A day it
 * leaves out, tells twice or words otherwise is null.
 */
export function dhlPolandWeek(description: string): (DayHours | null)[] {
  const days = (WAITS_AT.exec(description)?.[2] ?? '').split(/\s+(?=\p{L}+\.)/u)
    .map((told) => /^\s*(\p{L}+)\.\s*(\d.*?)[\s.]*$/u.exec(told)).filter((told) => told !== null);
  return WEEKDAYS.map((names) => {
    const told = days.filter(([, name]) => names.includes(name!.toLowerCase()));
    return told.length === 1 ? dayHours(told[0]![2]!.split(/\s*[,;]\s*|(?<=\d)\s+(?=\d)/).map((range) => {
      const [from, until, more] = range.split(/\s*-\s*/);
      return [from, more === undefined ? until : null];
    })) : null;
  });
}

/** Which of the map's scans a wording is, in English or Polish: one number for a scan in either language. */
export function dhlPolandScanKind(description: string): number | undefined {
  const { words } = dhlPolandReceiver(description);
  const index = SCAN_STAGES.findIndex(([pattern]) => pattern.test(words));
  return index < 0 ? undefined : index;
}

/** The stage of one history scan's wording. Who took the parcel does not change it. */
export function dhlPolandScanStage(description: string): Stage | undefined {
  const kind = dhlPolandScanKind(description);
  return kind === undefined ? undefined : SCAN_STAGES[kind]![1];
}

/**
 * What the map says about one scan: the history page's wording, as the browser step reads it.
 * The API's current status is a summary, not a scan, so its wording stays open, but for a redirect.
 */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => dhlPolandScanStage(wording),
  gaps: ['parcel redirected', 'parcel has been redirected'].map((wording) => ({ wording,
    note: "The instruction to send the parcel to another address or point, which moves nothing: the parcel keeps the stage it had." })),
};
