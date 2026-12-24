/**
 * The generic wording classifier: multilingual language rules first, then the
 * broad keyword rules, each with a stable rule id. It is the fallback the sync
 * uses when a carrier has no explicit map for an event; carrier maps and
 * provider-declared stages always outrank it (ARCHITECTURE.md § Status model).
 *
 * Rule ids are persisted per event as `raw_data.stage_source` and grouped in
 * `tracking_status_observations`, so renaming one is a data change.
 */
import type { Stage } from '../../generated/catalog.js';
import { deliveryForecastRemainder, trackingLanguageStage } from './language.js';
import { comparable, ITS, SENT_BY, wordedReturnState } from './returnState.js';

// A German delivery booked, chosen, planned, being arranged, simplified, put off, delayed or stopped, which no round has
// started, one for a later day ("Zustellung am nächsten Werktag"), and a van still to be loaded.
const DELIVERY_ARRANGED = /verzöger|fehlgeleitet|zurückgestellt|erneute zustellung|avisiert|vorbereitet|wunsch|gebucht|gewählt|gewünscht|festgelegt|beauftragt|angefordert|vereinbart|\bplan(?:en|t|ung)\b|geplant|terminabstimmung|terminvereinbarung|vereinfacht|gestoppt|angehalten|(?:nächste|folgende)[nr]? (?:werk|arbeits|zustell)?tag\b|\bfolgetag|(?<!heute )\bmorgen\b/;
// The round itself, whatever else the scan says of it: "Die Sendung befindet sich in der Zustellung", "In Zustellung".
const GERMAN_ROUND = /(?:^|\b(?:ist|sind|befindet sich|befinden sich) (?:(?:bereits|schon|nun|jetzt|heute|aktuell|derzeit) )*)in (?:der )?zustellung\b/;

// A parcel deposited is delivered only where the recipient lives: in the mailbox or at the door. Carriers deposit
// parcels in bags, at post offices and with other posts on the way, and senders deposit them with the carrier, so
// any other deposit is left to the carrier's map. A notice or card deposited there is no parcel.
const DEPOSITED_AT_ADDRESS = /^(?!.*\b(?:notice|card|slip|advice|notification|avis)\b)(?!.*\bby (?:the )?(?:sender|shipper|seller|merchant)\b).*\bdeposited\b[^.;]*\b(?:mail ?box|letter ?box|front door|door ?step|door|porch|safe place)\b/;
// One deposited in a locker or a pickup station waits for the recipient there, unless the sender put it in.
const DEPOSITED_FOR_COLLECTION = /^(?!.*\bby (?:the )?(?:sender|shipper|seller|merchant)\b).*\bdeposited\b[^.;]*\b(?:(?:parcel )?lockers?|parcel ?box|(?:pick ?up )?parcel station|pick ?up (?:point|station)|packstation|citibox)\b/;

// A parcel returned is back with its sender only where the scan says no more or names who has it. Depots, stations and
// partners take a parcel back between two rounds ("Returned to hub", "Retourné au centre"), and "will be returned" is still to come.
const RETURNED = new RegExp([
  String.raw`^(?:(?:the|your|a|this|our) )?(?:(?:parcel|package|order|shipment|item) )?(?:(?:has|have) been |was )?(?:partially )?returned(?: successfully| finished| signed| received)?(?:$|[.!])`,
  String.raw`(?<!\b(?:not|never|to|be|being) )\breturned (?:(?:the|your) (?:parcel|package|shipment|item|order) )?(?:successfully )?(?:back )?to ${ITS}(?:${SENT_BY}|(?:customer|client|business|origin|source|fulfil+ment cent(?:er|re)|overseas return processing cent(?:er|re))\b)`,
  String.raw`\breturned (?:parcel|package|shipment|item|order) (?:has been |was )?(?:received|recieved)\b|\breceived the returned\b|^returnedtosender$|^rto returned$`,
  String.raw`^(?:(?:le |votre )?(?:colis|envoi) )?(?:a ete |est )?retournee?(?:$|[.!])|^retour (?:recu|valide|bij klant|vendeur)\b|(?<!\b(?:pas|sera|etre) )\bretour(?:nee?)? (?:au |(?:a|chez) (?:l'|l |le |la |votre |son |adresse de )*)(?:expediteur|vendeur)\b|^colis mis a disposition du vendeur\b`,
].join('|'));
// A return that says why or where it goes on, without who has the parcel: "Retour - Annahme verweigert", "Shipment returned - storage period exceeded".
const RETURNING = /^retour ?[:/]? |^(?:(?:parcel|package|shipment|item) )?returned (?:storage|unclaimed|undeliver)|^die retoure wurde\b.*\b(?:sortiert|weitertransport|vorbereitet)\b/;

// A collection by the recipient, at a pickup point, is no collection from the sender.
const NO_RECIPIENT = String.raw`(?!.*\b(?:(?:collection|pick ?up|access|service|relay) point|parcel ?shop|post office|locker|recipient|consignee|addressee|customer|(?:did not|didn't) (?:collect|pick))\b)`;
// What failed is not the round: a collection from the sender, a return, a check, a payment or a call to the recipient.
const FAILED_OTHERWISE = new RegExp([
  String.raw`(?<!\bself )\b(?:pick ?up|collection|drop ?off|return|rto|payment|tracking|check|inspection|qc)(?: (?!deliver)\w+){0,3} (?:has |was )?(?:failed|unsuccessful)\b${NO_RECIPIENT}`,
  String.raw`\b(?:failed|unsuccessful) (?:(?:shipment|airline|security) )?(?:pick ?up|collection|inspection|contact)\b${NO_RECIPIENT}|^pickupfailed$`,
  String.raw`\bfailed to (?:place|push|confirm|schedule delivery)\b|\bcreating the shipment failed\b|\bdelivery appointment confirmation\b`,
].join('|'));

/** How much of a scan's words is read: no carrier's scan is longer, and the rules' time grows faster than a page's text pasted into one. */
const WORDS_READ = 2_000;

export interface ClassifiedWording {
  stage: Stage;
  /**
   * How the stage was decided: `wording:<rule>` names the rule that matched,
   * `none` means no rule matched and the caller's fallback was used.
   */
  source: string;
}

/**
 * The wording classifier. Rule ids are stable: they are persisted per event as
 * `raw_data.stage_source` and grouped in `tracking_status_observations`.
 */
export function classifyWording(description: string, fallback: Stage = 'in_transit'): ClassifiedWording {
  const text = description.slice(0, WORDS_READ);
  const matched = (stage: Stage, rule: string): ClassifiedWording => (
    { stage, source: `wording:${rule}` }
  );
  const translated = trackingLanguageStage(text);
  if (translated) return matched(translated, 'language');
  // A delivery still to come is no movement; only the rest of the text counts.
  // A non-breaking hyphen (U+2011) or Unicode's own (U+2010) reads as an ASCII one.
  const value = (deliveryForecastRemainder(text) ?? text).toLocaleLowerCase('en-US').replaceAll('_', ' ').replace(/[\u2010\u2011]/g, '-')
    .trim().split(/\s+/).join(' ');
  if (value.includes('to be delivered')) return matched('in_transit', 'to_be_delivered');
  if (value === 'reported') return matched('registered', 'reported');
  if (['will shortly be handed over', 'shipment information received', 'electronic shipment information']
    .some((term) => value.includes(term))) return matched('registered', 'pre_advice');
  const plain = comparable(value);
  if (RETURNED.test(plain)) return matched('returned', 'returned');
  if (RETURNING.test(plain) || wordedReturnState(value) === 'under_way') return matched('exception', 'returning');
  // A notice the carrier failed to send says nothing about the parcel.
  if (/\b(?:reminder|notification|notice|e ?mail|sms|text message|message)s?\b(?: \w+){0,4}? (?:failed|unsuccessful|not sent|could not be sent|undeliverable|bounced)\b|\bfailed to (?:send|notify)\b/.test(value)) {
    return { stage: fallback, source: 'none' };
  }
  if (!FAILED_OTHERWISE.test(plain) && ['not delivered', 'could not be delivered', 'unable to deliver', 'delivery attempt',
    'failed', 'unsuccessful', 'missed delivery', 'nicht zugestellt',
    'zustellung nicht möglich', 'non livré', 'livraison impossible',
    'échec de livraison', 'mancata consegna'].some((term) => value.includes(term))) {
    return matched('failed_attempt', 'failed_attempt');
  }
  // Carrier-reported problems that are not a missed attempt and not a return.
  if (['damaged', 'endommagé', 'avarie', 'avarié', 'beschädigt', 'danneggiato', 'dañado', 'danificado', 'uszkodzon']
    .some((term) => value.includes(term))) return matched('exception', 'exception_damaged');
  if (['lost in transit', 'package lost', 'parcel lost', 'colis perdu', 'envoi perdu', 'égaré',
    'verloren', 'smarrito', 'extraviado', 'zagubiona'].some((term) => value.includes(term))) {
    return matched('exception', 'exception_lost');
  }
  if (['refused', 'rejected by recipient', 'refusé par le destinataire', 'colis refusé',
    'annahme verweigert', 'rifiutato', 'rechazado', 'recusado', 'odmowa przyjęcia']
    .some((term) => value.includes(term))) return matched('exception', 'exception_refused');
  if (['incorrect address', 'incomplete address', 'insufficient address', 'address unknown',
    'addressee cannot be located', 'adresse incorrecte', 'adresse incomplète', 'adresse falsch',
    'empfänger unbekannt', 'indirizzo errato', 'dirección incorrecta', 'endereço incorreto',
    'nieprawidłowy adres'].some((term) => value.includes(term))) {
    return matched('exception', 'exception_address');
  }
  if (['held by customs', 'customs issue', 'customs problem', 'retenu en douane', 'fermo in dogana',
    'retenido en aduana', 'retido na alfândega'].some((term) => value.includes(term))) {
    return matched('exception', 'exception_customs_problem');
  }
  // "en souffrance" and "in giacenza" are deliberately absent: in postal
  // wording they usually mean a parcel waiting for collection, not a problem.
  if (['action required', 'awaiting instructions', 'shipment held', 'on hold',
    'en attente d\'instructions', 'zurückgehalten', 'retenido', 'retida']
    .some((term) => value.includes(term))) return matched('exception', 'exception_held');
  if (['incident', 'anomalie', 'anomaly', 'delivery exception', 'shipment exception', 'carrier exception',
    'incidencia', 'irregularität'].some((term) => value.includes(term))) {
    return matched('exception', 'exception_incident');
  }
  if (['ready for pickup', 'ready for pick-up', 'ready for pick up', 'ready for collection', 'abholbereit',
    'deposited in the mypost24 machine'].some((term) => value.includes(term))
    || DEPOSITED_FOR_COLLECTION.test(value)) return matched('ready_for_pickup', 'ready_for_pickup');
  if (['delivered', 'zugestellt', 'confirmation of receipt'].some((term) => value.includes(term))
    || DEPOSITED_AT_ADDRESS.test(value)) {
    return matched('delivered', 'delivered');
  }
  // "In delivery", but not a delivery terminal or depot the parcel is sorted in, nor a delivery booked, chosen,
  // planned, put off or stopped ("Ein WunschTag für die Zustellung wurde gebucht", "Delay in delivery").
  if (!/\bscheduled out for delivery\b/.test(value) && ['out for delivery', 'out for doorstep delivery', 'loading into delivery vehicle', 'loaded into delivery vehicle']
    .some((term) => value.includes(term))
    || (value.includes('zustellung') && (GERMAN_ROUND.test(value) || !DELIVERY_ARRANGED.test(text.toLocaleLowerCase('de'))))
    || /(?<!\b(?:not|delays?|delayed) )\bin delivery\b(?! (?:terminal|depot|cent(?:er|re)|office|facility|hub|station|base|branch|site|area|point)s?\b)/.test(value)) {
    return matched('out_for_delivery', 'out_for_delivery');
  }
  if (['was released by customs', 'has been released by customs', 'has been released by a government agency']
    .some((term) => value.includes(term))) return matched('in_transit', 'customs_released');
  if (['customs', 'custom clearance', 'zoll', 'pending release from a government agency']
    .some((term) => value.includes(term))) return matched('customs', 'customs');
  if (!/\bnot received at\b/.test(plain) && ['accepted', 'received at', 'handed over', 'handed to dpd', 'parcel handed', 'posted']
    .some((term) => value.includes(term))) return matched('accepted', 'accepted');
  if (['announced', 'registered', 'label created', 'created a label', 'information received', 'elektronisch angekündigt']
    .some((term) => value.includes(term))) return matched('registered', 'registered');
  if (['transit', 'sorted', 'sorting', 'departed', 'arrived', 'transport', 'delivery centre', 'depot',
    'on the way', 'import scan', 'delivery will be delayed']
    .some((term) => value.includes(term))) return matched('in_transit', 'in_transit');
  return { stage: fallback, source: 'none' };
}

/** The stage alone, for callers that do not record provenance. */
export function wordingStage(text: string, fallback: Stage = 'in_transit'): Stage {
  return classifyWording(text, fallback).stage;
}
