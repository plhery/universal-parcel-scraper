/**
 * DHL wording → product stage.
 *
 * DHL's public `/int-verfolgen/data` payload carries no status code: the
 * shipment history is free text in the language the lookup asks for, English
 * or German, so this map is a wording classifier rather than a code table. The
 * German wording is not a translation of the English: DHL words some scans
 * apart, such as a parcel being prepared for the delivery vehicle, which in
 * English is processed in the delivery base. Rules are
 * ordered so that a negative, a forecast or a handoff wins before the broad
 * delivery words, and anything unrecognized keeps the caller's fallback
 * instead of inventing progress.
 */
import type { CarrierStatus } from '../../core/result/index.js';
import { trackingLanguageStage, type Stage } from '../../core/status/index.js';
import { nonterminalEnglishReturn } from '../../core/status/language.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The recipient's booked receiving option ("Für diese Sendung wurde ein Liefertag als
 * Empfangsoption vorgemerkt.", in English "The preferred day delivery on <date> was ordered by
 * Recipient.", and for a place "A preferred location was designated as a reception option for
 * this shipment."): a wish, not a movement. The parser leaves it out, as Hermes Germany's booked
 * delivery day; read as unmapped wording, it came as transit.
 */
export const BOOKED_OPTION = /\bals empfangsoption vorgemerkt\b|\bpreferred day delivery on \d{2}\.\d{2}\.\d{4} was ordered by\b|\bwas designated as a reception option\b/i;

/** The day the English booked option names, as an ISO date: DHL keeps the parcel until then. */
export function bookedDay(text: string): string | null {
  const match = /\bpreferred day delivery on (\d{2})\.(\d{2})\.(\d{4}) was ordered by\b/i.exec(text);
  return match ? namedDay(match[1], match[2], match[3]) : null;
}

/**
 * A redirect DHL refused ("Die Paketumleitung wurde aufgrund Produkt/Service-Kombination nicht
 * erlaubt storniert. Die Sendung wird an die Hausadresse zugestellt.", in English "The package
 * rerouting was canceled due to …. The shipment will be delivered to the home address."): a notice,
 * not a delivery attempt, so the parcel keeps the stage it had.
 */
export const REFUSED_REDIRECT = /\bpaketumleitung wurde\b[^.]*\bstorniert\b|\bpackage rerouting was cancell?ed\b/i;

/**
 * A Packstation as the parcel's address ("Sendung auf dem Weg zur Packstation."): DHL writes it
 * beside the loading onto the delivery vehicle, and also when a redirect sends the parcel to a
 * Packstation, which can take another day. It says where the parcel goes, not how far it got, so
 * it keeps the stage of the scan before it: read as transit, it undid an out-for-delivery scan.
 */
export const PACKSTATION_ADDRESS = /\bauf dem weg zur packstation\b/i;

/**
 * The recipient's order for the delivery ("Der Empfänger hat Änderungen in der Zustellung beauftragt", in 17TRACK's
 * English "The receipient required some changes to delivery"): a wish, not a movement. DHL logs it in Germany, beside
 * its announcement of the shipment, under the country of the address: its wall clock is Germany's whatever country it
 * names. Read on Dublin's clock, it came an hour after the announcement DHL logged in the same second.
 */
export const RECIPIENT_ORDER = /\bder empfänger hat änderungen in der zustellung beauftragt\b|\bthe rece?ipient required some changes to delivery\b/i;

/**
 * The recipient's redirect to another delivery address ("The recipient has selected a retail outlet as the new delivery
 * address."): a wish, not a movement. DHL logged it beside the sender's data, before any scan of the parcel; read as
 * transit, it put the parcel on its way before DHL had it.
 */
export const RECIPIENT_REDIRECT = /\bthe recipient has selected an? [^.]{1,40} as the new delivery address\b/i;

/**
 * The parcel's new address on DHL's record ("Neue Zustellanschrift: Packstation", in English "New delivery address
 * stated."), which DHL logs within minutes of the sender's announcement: a note on the record, not a movement. Read as
 * transit, it put a parcel on its way that DHL did not have yet.
 */
export const NEW_ADDRESS = /^neue zustellanschrift\b|^new delivery address stated\b/i;

/**
 * DHL's collection of a parcel, booked or missed: "Der Abholauftrag wurde zur Durchführung am nächsten Werktag an den
 * Zusteller übermittelt.", in English "Pick-up has been scheduled for the next working day …", and "Die Abholung war nicht
 * erfolgreich, da der Kunde nicht angetroffen wurde.". It precedes "Pick-up was successful.", so it is no progress beyond
 * it, nor a delivery attempt. DHL orders one too to take an uncollected parcel out of a Packstation, so it keeps the stage
 * of the scan before it.
 */
export const COLLECTION_ORDER = /\babholauftrag wurde\b[^.]* übermittelt\b|^pick-up has been scheduled\b|\bdie abholung war nicht erfolgreich\b/i;

/** DHL's word that it wrote to the recipient about the delivery ("The notification for delivery has been sent to the recipient"). */
export const NOTIFIED = /^the notification for delivery has been sent to the recipient\b/i;

/**
 * DHL Parcel Spain's warning, on a parcel it hands to DHL abroad, that the delivery may come a working day later ("The
 * expected delivery date might be postponed one working day"): a forecast, not a movement.
 */
export const DELAY_WARNING = /\bthe expected delivery date might be postponed\b/i;

/** The notices, each with what it is: none moves the parcel, so it keeps the stage of the scan before it. */
const NOTICES: readonly (readonly [RegExp, string])[] = [
  [REFUSED_REDIRECT, 'A redirect DHL refused, a notice and not a delivery attempt'],
  [PACKSTATION_ADDRESS, 'A Packstation as the delivery address, a notice and not a movement'],
  [RECIPIENT_ORDER, "The recipient's order for the delivery, a wish and not a movement"],
  [RECIPIENT_REDIRECT, "The recipient's redirect to another delivery address, a wish and not a movement"],
  [NEW_ADDRESS, "The parcel's new address, a note on the record and not a movement"],
  [COLLECTION_ORDER, "The order for DHL's collection of the parcel, or a collection it missed, not a movement"],
  [NOTIFIED, "DHL's message to the recipient about the delivery, not a movement"],
  [DELAY_WARNING, 'A warning that the delivery may come a working day later, a forecast and not a movement'],
];
const notice = (text: string) => NOTICES.find(([pattern]) => pattern.test(text))?.[1];

/** A notice that keeps the stage of the scan before it. */
export function keepsStage(text: string): boolean {
  return notice(text) !== undefined;
}

/**
 * A round that did not reach the parcel for DHL's own reasons ("Ihre Sendung konnte heute leider wegen unerwarteter
 * Umstände wie z.B. Krankheit, Unfall, Arbeitszeitüberschreitung nicht zugestellt werden. Ein neuer Zustellversuch
 * erfolgt am nächsten Werktag.", "… due to unexpected circumstances such as illness, accident, or overtime. A new
 * delivery attempt will be made on the next business day."): nobody came to the door, and a new round follows the next
 * working day.
 */
export function missedRound(text: string): boolean {
  return /\bwegen unerwarteter umstände\b|\bdue to unexpected circumstances\b/i.test(text);
}

/**
 * A delivery DHL puts off to the next working day: a round it missed for its own reasons, a parcel the Packstation did
 * not take ("Einstellung in Packstation nicht möglich. Erneute Zustellung am nächsten Werktag."), or one left for the
 * next round ("Die Sendung wurde zurückgestellt. Die Zustellung erfolgt vrs. am nächsten Werktag.", "The shipment has
 * been postponed and will probably be delivered on the next working day").
 */
export function putOffToNextDay(text: string): boolean {
  return missedRound(text)
    || /\beinstellung in packstation nicht möglich\b.*\bam nächsten werktag\b|\bsendung wurde zurückgestellt\b.*\bam nächsten werktag\b|\bshipment has been postponed\b.*\bon the next working day\b/is.test(text);
}

/**
 * The next round DHL announces for the next working day: a delivery it puts off, one after a failed attempt ("Your shipment
 * could not be delivered today. We will try again on the next working day.", its summary "Delivery not possible - new
 * delivery attempt the next working day.", "Zustellversuch am nächsten Werktag"), or one the recipient asked for ("Delivery
 * is scheduled for the next working day at the recipient's request.").
 */
export function nextDayRound(text: string): boolean {
  return putOffToNextDay(text)
    || /\bdelivery attempt (?:on )?the next (?:working|business) day\b|\btry again on the next (?:working|business) day\b|\bdelivery is scheduled for the next (?:working|business) day\b|\bzustellversuch\b[^.]*\bam nächsten werktag\b/i.test(text);
}

/** A parcel left uncollected past its storage period ("Lagerfrist überschritten"): DHL takes it back to the sender next. */
export function storageEnded(text: string): boolean {
  return /^lagerfrist überschritten\b|\bnot (?:been )?picked up\b[^.]*\bstorage period\b|\blagerfrist nicht\b[^.]*\babgeholt\b/i.test(text.trim());
}

/** The day in "DD.MM.YYYY", as an ISO date; null when it is none. */
function namedDay(day: string | undefined, month: string | undefined, year: string | undefined): string | null {
  const iso = `${year}-${month}-${day}`;
  const parsed = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().startsWith(iso) ? iso : null;
}

/**
 * The day a letter centre names for the delivery of a letter it processed: "Ihre Sendung wurde am <day> in unserem
 * Logistikzentrum Hamm bearbeitet und geht am <day> in die Zustellung.", in English "The item was processed on <day> at
 * our Logistics Center Halle and is expected to be delivered on <day>.".
 */
export function letterRoundDay(text: string): string | null {
  const match = /\bbearbeitet und geht am (\d{2})\.(\d{2})\.(\d{4}) in die zustellung\b|\bis expected to be delivered on (\d{2})\.(\d{2})\.(\d{4})\b/i.exec(text);
  return match ? namedDay(match[1] ?? match[4], match[2] ?? match[5], match[3] ?? match[6]) : null;
}

/**
 * The slot DHL agreed for a parcel two people carry ("Die Zustellung/Abholung der Sendung wurde für den Zeitraum
 * <day> 08:30 Uhr bis <day> 12:30 Uhr avisiert. (Art: Telefon)"), as German wall clocks. DHL's window field stays empty then.
 */
export function agreedSlot(text: string): { from: string; to: string } | null {
  const match = /\bfür den zeitraum (\d{2})\.(\d{2})\.(\d{4}) (\d{2}:\d{2}) uhr bis (\d{2})\.(\d{2})\.(\d{4}) (\d{2}:\d{2}) uhr avisiert\b/i.exec(text);
  const from = match && namedDay(match[1], match[2], match[3]);
  const to = match && namedDay(match[5], match[6], match[7]);
  return from && to ? { from: `${from}T${match[4]}:00`, to: `${to}T${match[8]}:00` } : null;
}

/**
 * DHL's summary of the next round, "Zustellversuch am nächsten Werktag", in English "Delivery attempt on the next
 * business day": it follows a failed attempt at the door and a round DHL did not complete for its own reasons alike, so
 * the newest scan says which.
 */
export function announcesRound(text: string): boolean {
  return /^(?:zustellversuch am|delivery attempt on)\b/i.test(text.trim())
    && !/\b(?:nicht|erfolglos|gescheitert|not|unsuccessful|failed)\b/i.test(text);
}

/**
 * DHL's pre-advice: the sender's electronic data ("Die Sendung wurde elektronisch angekündigt.",
 * "The instruction data … provided … electronically"). Listed after a scan that moved the parcel,
 * it is a notice, not movement, and the parser leaves it out.
 */
export function preAdvice(text: string): boolean {
  return /\belectronically\b|\belektronisch\b/i.test(text) && stageForText(text, '') === 'registered';
}

const MOVED = new Set(['accepted', 'in_transit', 'out_for_delivery', 'failed_attempt', 'ready_for_pickup', 'delivered', 'returned']);

/** Stages of the scans that carry the parcel back once its return started. */
const RETURN_TRIP: ReadonlySet<string> = new Set(['in_transit', 'customs']);

/**
 * The scans, newest first, that carry the parcel back after DHL's latest return start (`starts`): the
 * moves since it, while nothing else came after it. A round, a failed attempt or a delivery after the
 * return ends it, and the moves before that went to the recipient again, unless DHL flags the
 * shipment as sent back (`ruecksendung`): its round, a missed one and the wait at a branch are then the sender's.
 */
export function returnTrip<Scan extends { stage?: string }>(scans: readonly Scan[], starts: (scan: Scan) => boolean, sentBack = false): number {
  if (sentBack) return Math.max(0, scans.findIndex(starts));
  const moves = scans.findIndex((scan) => !RETURN_TRIP.has(scan.stage ?? ''));
  return moves > 0 && starts(scans[moves]!) ? moves : 0;
}

/** DHL's stop of a parcel in the country it was sent to: "The shipment cannot be delivered in the destination country/region." */
const STOPPED_ABROAD = /\bcannot be delivered in the destination country\b|\bkann nicht im zielland\b[^.]*\bzugestellt werden\b/i;
/** A scan at the parcel centre the parcel started from: "The shipment has arrived at the parcel center of origin". */
const ORIGIN_CENTRE = /\bparcel cent(?:er|re) of origin\b|\bstart-paketzentrum\b/i;

export const stoppedAbroad = (text: string): boolean => STOPPED_ABROAD.test(text);
export const atOriginCentre = (text: string): boolean => ORIGIN_CENTRE.test(text);

/** Whether the wording reads as a step that moved the parcel; unknown wording does not. */
export function movedParcel(text: string): boolean {
  return MOVED.has(stageForText(text, '')) || goesBack(text);
}

/**
 * The return starting or under way: "The shipment is returned to the sender" after a failed round,
 * the English of "wird … an den Absender zurückgesandt", "is returning to sender" and "is on its way back to the
 * sender" ("auf dem Weg zurück zum Absender"), or "auf dem Weg zum Absender" after DHL repacked a damaged parcel. The parcel
 * goes back from here, an exception until DHL delivers it to the sender, as the scans that carry it back are (`returnTrip`).
 */
const RETURN_UNDER_WAY = /\bis (?:being )?returned to (?:the )?sender\b|\bis returning to (?:the )?sender\b|\bis (?:now )?on (?:its|the) way (?:back )?to (?:the )?sender\b|\bauf dem weg (?:zurück )?zum absender\b|\bwird\b[^.]*\bzurück(?:gesandt|geschickt)\b/;

/** What a wording that starts or continues the way back reads as, before it is a stage. */
const GOES_BACK = 'goes_back';

/** Whether the wording says that DHL takes the parcel back to its sender. */
export function goesBack(text: string): boolean {
  return readWording(text, '') === GOES_BACK;
}

export function stageForText(text: string, fallback = 'in_transit'): string {
  const read = readWording(text, fallback);
  return read === GOES_BACK ? 'exception' : read;
}

function readWording(text: string, fallback: string): string {
  const value = text.toLowerCase().replace(/\b(\d{1,2})\.(?=\s*(?:januar|februar|märz|april|mai|juni|juli|august|september|oktober|november|dezember)\b)/g, '$1');
  if (/\b(?:wenn|falls)\b[^.!?]*\bnicht abgeholt\b/.test(value) && RETURN_UNDER_WAY.test(value)) return 'ready_for_pickup';
  if (RETURN_UNDER_WAY.test(value)) return GOES_BACK;
  // A return still to come, such as a parcel left uncollected past its storage period: the parcel
  // has not started back yet, so it is an exception, never its acceptance or the return itself.
  if (storageEnded(value)) return 'exception';
  if (nonterminalEnglishReturn(text) || /\bwill be (?:returned|sent back)\b|\bnot (?:been )?picked up\b|\bwird\b[^.]*\bzurück|auf dem weg zurück|\bnicht\b[^.]*\babgeholt\b/.test(value)) return 'exception';
  if (/returned to (?:the )?sender/.test(value)) return 'returned';
  // "Shipment returned - storage period exceeded.": the return after an uncollected parcel's storage period started.
  // "Die Sendung geht zurück zum Absender." starts one too.
  // One that was delivered ("Die Rücksendung wurde zugestellt") is back with its sender.
  if (/^shipment returned\b|zurück.*absender|rücksendung|retour/.test(value)) {
    return /\bzugestellt\b/.test(value) && !/\b(?:nicht|wird|werden|kann|konnte)\b/.test(value) ? 'returned' : GOES_BACK;
  }
  // A round DHL missed for its own reasons, a full Packstation or a parcel left for the next round (`putOffToNextDay`): a
  // delay, not an attempt at the door. So is a round whose access point did not take the parcel ("The shipment couldn't
  // be handed over to the access point"), which goes out again the next day.
  if (putOffToNextDay(value) || /\bcould(?: not|n'?t) be handed over to the access point\b/.test(value)) return 'in_transit';
  // An import DHL still holds after its own clearance ended and is about to hand to the recipient's customs office: "This
  // shipment will be handed over the local Customs Office. The consignee will be notified …". The handover follows.
  if (/\bwill be handed over (?:to )?the local customs office\b/.test(value)) return 'customs';
  // A parcel DHL stores because nobody by that name is known at the address, after the failed round: it waits for the sender.
  if (/^the recipient of the shipment is unknown\. the shipment will be stored\b/.test(value)) return 'exception';
  // A parcel sorted to the wrong place, which DHL readdresses and sends on: "The shipment was misrouted and could not be
  // delivered. The shipment will be readdressed and forwarded to the recipient." In German it only says the delivery may
  // be late ("wurde leider fehlgeleitet"). A delay on the way, not an attempt at the door. DHL heads such a history
  // "Delivery not possible - shipment forwarded to recipient.", with no round before it.
  if (/\bmisrouted\b|\bfehlgeleitet\b|^delivery not possible - shipment forwarded to (?:the )?recipient\b/.test(value)) return 'in_transit';
  // A parcel DHL sends on to the address the recipient now lives at, as their forwarding order asks: "The shipment is
  // forwarded to the recipient's latest address.", after the delivery base processed it. It moves on.
  if (/\bforwarded to the recipient's (?:latest|new|current) address\b/.test(value)) return 'in_transit';
  // An import its customs stopped, a quarter of an hour after the clearance began and in the minute of the origin post's
  // "Stop item import": "The shipment cannot be delivered in the destination country/region." No round went out, and the
  // parcel leaves the country again.
  if (stoppedAbroad(value)) return 'exception';
  // An import DHL stores until its recipient pays what customs asks: "Due to a surcharge, the shipment could not be
  // delivered and is being stored", which the destination post words as a customs fee. No round went out.
  if (/^due to a surcharge, the shipment could not be delivered\b/.test(value)) return 'customs';
  // "Delivery not possible" comes after the loading onto the delivery vehicle, before the parcel
  // waits at a retail outlet: a failed attempt, as the partner posts' copies of the scan read it.
  // So is a recipient the courier could not find at the address on the parcel, in German for a missing doorbell label or a move.
  // A letter's history leaves out the apostrophe: "The shipment couldnt be delivered and will be available for pickup at a
  // Deutsche Post branch.", after the round and before the branch has it.
  if (/not delivered|could(?: not|n'?t) be delivered|unable to deliver|delivery attempt|delivery (?:was )?not possible|recipient could not be found\b|\bempfänger konnte (?:unter der adresse auf der sendung )?nicht gefunden werden\b|\bnicht\b[^.]*\bzugestellt\b|zustellversuch|nicht angetroffen/.test(value)) return 'failed_attempt';
  // GENERATED equivalents of DHL's existing forecast behavior: a forecast retains
  // the structured progress fallback; it cannot establish delivery or pre-advice.
  // So is "Ready for pickup next business day", written after the failed round on the way to the retail outlet, and its
  // German "Vsl. am nächsten Werktag in Filiale abholbereit".
  if (/will be delivered|sera livr[ée]|wird\s+(?!zugestellt\b).+zugestellt|sar[àa] consegnat|\bready for (?:pick-?up|collection) (?:on )?(?:the )?next (?:business|working) day\b|\bam nächsten werktag\b[^.]*\babholbereit\b/.test(value)) return fallback;
  // Still at the delivery base, "processed in the delivery base" in English: not yet on the vehicle.
  if (/für die verladung ins zustellfahrzeug vorbereitet/.test(value)) return 'in_transit';
  // On the way to the outlet after "Weiterleitung an Filiale", not there yet: "In Kürze in Filiale abholbereit" and its
  // English "Available for pickup shortly". The outlet's own scan says when it is ready. So does the one after "Angekommen
  // und in Kürze abholbereit", in English "Arrived and ready for pickup soon".
  if (/\bin kürze\b[^.]*\babholbereit\b|\bavailable for (?:pick-?up|collection) shortly\b|\bready for (?:pick-?up|collection) (?:soon|shortly)\b/.test(value)) return 'in_transit';
  // A delivery DHL books at the parcel center for a business customer ("direkt ab Paketzentrum dem Geschäftskunden
  // zugestellt") is also worded "has been sent directly from the parcel center to the business customer" in English,
  // with DHL's delivered flag: the delivery, not a move.
  if (/\bsent directly from the parcel cent(?:er|re) to the business customer\b/.test(value)) return 'delivered';
  // "Pickup from Packstation / DeinFach locker", the English of "Abholung aus Packstation": the recipient took the parcel
  // out, its delivery, which the shared rules would read as a collection on the way.
  if (/^pickup from (?:the )?packstation\b/.test(value)) return 'delivered';
  // A letter's history dated by the day opens with the posting its sender announced to Deutsche Post: the sender's
  // data, before the post has the item.
  if (/\bposting of the item was announced\b|\beinlieferung\b(?:[^.]|\.\d)*\bangekündigt\b/.test(value)) return 'registered';
  const translated = trackingLanguageStage(text);
  if (translated) return translated;
  if (/ready for (?:pickup|collection)|ready to (?:collect|pick up)|awaiting collection|abholbereit|zur abholung bereit|liegt zur abholung\b[^.]*\bbereit/.test(value)) return 'ready_for_pickup';
  // "Abholung aus Packstation": the recipient took the parcel out of the Packstation, as DHL's delivered flag says.
  // A day-dated history words the delivery "Die Sendung wurde am <day> ausgeliefert.", and the round before it
  // "Die Sendung befindet sich in der Zustellung.".
  if (/has been delivered|was delivered|successfully delivered|^delivered\b|erfolgreich zugestellt|wurde.*zugestellt|^abholung aus (?:der )?packstation\b|\bwurde\b(?!(?:[^.]|\.\d)*\bnicht\b)(?:[^.]|\.\d)*\bausgeliefert\b/.test(value)) return 'delivered';
  if (/^being delivered[.!]?$|out for delivery|loaded (?:into|onto).*delivery vehicle|in das zustellfahrzeug geladen|in zustellung|befindet sich in der zustellung\b/.test(value)) return 'out_for_delivery';
  if (/customs clearance process\b[^.]*\bhas been completed\b/.test(value)) return 'in_transit';
  if (/customs|zoll/.test(value)) return 'customs';
  if (/electronically|elektronisch|label created|shipment information|instruction data/.test(value)) return 'registered';
  // A parcel its sender put out for DHL to collect ("Die Sendung wurde vom Absender zur Abholung durch DHL
  // bereitgestellt."): DHL has not come for it yet.
  if (/\bvom absender zur abholung durch dhl bereitgestellt\b/.test(value)) return 'registered';
  if (/will be transported to the destination country/.test(value)) return 'in_transit';
  // "Auslands-Sendung an DHL übergeben." sums up the scan that prepares the international shipment
  // for the destination country, which DHL's English summary calls the parcel center of origin: the
  // parcel moves on, as that scan does.
  if (/\bauslands-?sendung\b[^.]*\ban dhl übergeben\b/.test(value)) return 'in_transit';
  if (/pick-up was successful|accepted|handed (?:over|to)|has been posted by the sender|eingeliefert|übergeben|^die sendung wurde (?:von dhl )?abgeholt\b/.test(value)) return 'accepted';
  if (/processed|sorted|sorting|sortierung|bearbeitet|briefzentrum|paketzentrum|transit|transport|arrived|eingetroffen|departed/.test(value)) return 'in_transit';
  return fallback;
}

export function statusForStage(stage: string): CarrierStatus {
  if (stage === 'registered' || stage === 'pending') return 'pending';
  if (stage === 'delivered') return 'delivered';
  if (stage === 'out_for_delivery' || stage === 'ready_for_pickup') return 'out_for_delivery';
  if (stage === 'failed_attempt' || stage === 'returned' || stage === 'exception') return 'exception';
  return 'in_transit';
}

/**
 * What the map says about one scan: DHL's scans carry no code, so their wording stages them as
 * the adapter reads it. Wording the rules do not know stays open, and so does a forecast, which
 * keeps the progress before it.
 */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => keepsStage(wording) ? undefined : (stageForText(wording, '') || undefined) as Stage | undefined,
  gaps: [],
  gapNote: (_code, wording) => {
    if (BOOKED_OPTION.test(wording)) return 'The recipient\'s booked receiving option, left out of the history: a wish, not a movement.';
    const kept = notice(wording);
    return kept && `${kept}: the parcel keeps the stage it had.`;
  },
};
