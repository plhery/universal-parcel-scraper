import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { matchesDroppedLocation, matchesLocationEnrichment, matchesRereadLocation } from '../../core/catalog/locationIdentity.js';
import { isChronopostSender } from '../../carriers/chronopost/identity.js';
import { chinaPostEnglish, chinaPostLabelPlace } from '../../carriers/china-post/status.js';
import { paackScan } from '../../carriers/paack/status.js';
import { withoutYtoContacts, ytoRelayedWording } from '../../carriers/yto/wording.js';
import { withoutCarrierNote } from '../../carriers/aliexpress/status.js';
import { withoutChineseMobiles } from '../../core/result/phone.js';
import { scanTemplate } from '../../core/status/templates.js';
import { countryCode } from '../../core/time/index.js';
import { chronopostOfficeLabel } from '../seventeentrack/chronopost.js';
import { isRestated } from './restated.js';
import { officeAhead, place, trailingPlace, withoutEcho, withoutOwnPlace } from './result.js';

const normalized = (value: string) => value.replace(/\s+/g, ' ').trim().toLocaleLowerCase('en-US');

/**
 * A China Post label stored in Chinese before 17TRACK's copy showed its
 * English: the English of the stored label, at the location stored or as
 * the provider now reads it, or at the name the label gave in 【】 where that
 * reads as none, with provider codes that agree.
 */
function matchesChinaPostEnglish(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const english = chinaPostEnglish(stored.description);
  const location = normalized(incoming.location);
  const named = place(stored.location) ? '' : place(chinaPostLabelPlace(stored.description) ?? '');
  return english !== undefined && normalized(english) === normalized(incoming.description)
    && (location === normalized(stored.location) || location === normalized(place(stored.location)) || (named !== '' && location === normalized(named)))
    && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode);
}

/**
 * A scan stored without a location, its place in brackets after the wording,
 * before 17TRACK's copy took that place for the location: the same wording
 * at that place, with provider codes that agree.
 */
function matchesTrailingPlace(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const trailing = stored.location.trim() ? undefined : trailingPlace(stored.description);
  return trailing !== undefined && normalized(trailing.wording) === normalized(incoming.description)
    && normalized(trailing.place) === normalized(incoming.location)
    && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode);
}

/**
 * A scan stored with its location repeated after its wording, before Ship24's or another provider's copy
 * left it out there (`withoutOwnPlace`): the same wording at the same location.
 */
function matchesOwnPlace(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const wording = withoutOwnPlace(stored.description, stored.location);
  return wording !== stored.description && normalized(wording) === normalized(incoming.description)
    && normalized(incoming.location) === normalized(stored.location)
    && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode);
}

/**
 * A YTO scan stored without the courier's name and phone, before 17TRACK's copy
 * kept them, or with YTO's hotline, before the copy left it out: the wording of
 * the one without what the other lacks, at the same location, with provider codes
 * that agree.
 */
function matchesYtoContacts(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const said = normalized(incoming.description);
  const held = normalized(stored.description);
  return held !== '' && said !== held && (normalized(ytoRelayedWording(stored.description)) === said || normalized(withoutYtoContacts(incoming.description)) === held)
    && normalized(incoming.location) === normalized(stored.location)
    && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode);
}

/**
 * A Cainiao step stored with the carrier's note after its wording, before the providers' copies left the
 * note out: the stored step without it, at the same location, with provider codes that agree.
 */
function matchesCarrierNote(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const wording = withoutCarrierNote(stored.description);
  return wording !== stored.description && normalized(wording) === normalized(incoming.description)
    && normalized(incoming.location) === normalized(stored.location)
    && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode);
}

/**
 * A Chronopost scan stored as 17TRACK writes it, its office and label as the location or ahead of
 * the description, before 17TRACK's copy kept the label at the office (`chronopostOfficeLabel`):
 * the same label at the same office, with provider codes that agree.
 */
function matchesChronopostOffice(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const read = chronopostOfficeLabel(stored.location.trim(), stored.description.trim());
  return read !== null && normalized(read.description) === normalized(incoming.description)
    && normalized(read.location) === normalized(incoming.location)
    && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode);
}

/**
 * An Israel Post line stored with its office, or the empty place it leaves, ahead of its step, or a Cainiao step stored
 * with its town there, before the providers' copies took it out (`officeAhead`): the same step at the location stored, or at that office where none was,
 * with provider codes that agree.
 */
function matchesOfficeAhead(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const ahead = officeAhead(stored.description.trim());
  const location = normalized(incoming.location);
  return ahead !== undefined && normalized(ahead.step) === normalized(incoming.description)
    && (location === normalized(stored.location) || (!stored.location.trim() && ahead.office !== '' && location === normalized(ahead.office)))
    && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode);
}

/**
 * A delivery stored as a bare "Delivered", before the providers kept the
 * carrier's own wording and a place naming a door or a signatory: a delivery
 * in any words, at the location stored or where none was, with provider codes
 * that agree.
 */
function matchesBareDelivery(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  return incoming.stage === 'delivered' && stored.stage === 'delivered' && normalized(stored.description) === 'delivered'
    && (!stored.location.trim() || normalized(incoming.location) === normalized(stored.location))
    && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode);
}

/**
 * A row stored with itself in brackets after it, whatever the echo's capitals ("飞机进港(飞机进港)",
 * "Released by Customs(Released by customs)"), before the providers' copies read it once (`withoutEcho`):
 * the first copy, at the location stored, with provider codes that agree.
 */
function matchesEcho(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const description = stored.description.trim();
  const first = withoutEcho(description);
  return first !== description && normalized(first) === normalized(incoming.description)
    && normalized(incoming.location) === normalized(stored.location)
    && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode);
}

/**
 * A failed step stored in Paack's own label ("Customer absent"), before the providers' copies took the wording Paack's
 * adapter gives that label: the label's wording, at the location stored, with provider codes that agree.
 */
function matchesPaackLabel(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const wording = paackScan(stored.description)?.wording;
  return wording !== undefined && normalized(wording) === normalized(incoming.description)
    && normalized(incoming.location) === normalized(stored.location)
    && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode);
}

// The legs MailAmericas's page heads its scans with, as a provider writes them before the scan's own line.
const MAILAMERICAS_LEG = /^(?:order created|origin warehouse|hub transit warehouse|in transit to destination country|arrived at destination country|destination customs|delivery (?:branch|office))\. (?=\S)/i;

/**
 * A MailAmericas scan stored from Cainiao's copy of it, without its leg ("Flight"), before the provider listed MailAmericas's
 * own row ("In transit to destination country. Flight"): the same line after the leg, at the location stored or where none was.
 */
function matchesMailamericasLeg(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const line = incoming.description.trim().replace(MAILAMERICAS_LEG, '');
  return line !== incoming.description.trim() && normalized(line) === normalized(stored.description)
    && (!stored.location.trim() || normalized(incoming.location) === normalized(stored.location))
    && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode);
}

const withoutStop = (value: string) => normalized(value).replace(/[\s.!。]+$/u, '');

/**
 * A scan a provider tells in another language than it was stored in, or with a stop its sentence was stored without:
 * one can answer a DHL parcel in German one day and in English the next, its place "Frankreich", "France" or "FR".
 * Two languages are one scan when both wordings stand for one scan template, or for one step of a feed the providers
 * give in one wording since (`withOneWording`). The stage and the place agree, a
 * country's code being its name's; a stored country can go where the retold scan names none.
 */
function matchesRetold(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  if (['', 'unknown'].includes(incoming.stage) || incoming.stage !== stored.stage
    || (incoming.providerCode && stored.providerCode && incoming.providerCode !== stored.providerCode)) return false;
  const country = countryCode(stored.location);
  if (stored.location.trim() && normalized(incoming.location) !== normalized(stored.location)
    && (country === null || (incoming.location.trim() !== '' && countryCode(incoming.location) !== country))) return false;
  const words = withoutStop(incoming.description);
  // A row in the same words at the same place is the scan itself, not a copy of it.
  if (words !== '' && words === withoutStop(stored.description)) {
    return normalized(incoming.description) !== normalized(stored.description) || normalized(incoming.location) !== normalized(stored.location);
  }
  if (isRestated(stored.description, incoming.description)) return true;
  const told = scanTemplate('unknown', { description: incoming.description });
  const held = told && scanTemplate('unknown', { description: stored.description });
  return held !== undefined && held.id === told!.id && held.language !== told!.language;
}

const matchesCopy = (incoming: SameInstantScan, stored: SameInstantScan): boolean => matchesLocationEnrichment(incoming, stored)
  || matchesRereadLocation(incoming, stored, place) || matchesDroppedLocation(incoming, stored, (label) => isChronopostSender(stored.description, label))
  || matchesChinaPostEnglish(incoming, stored)
  || matchesTrailingPlace(incoming, stored) || matchesOwnPlace(incoming, stored) || matchesYtoContacts(incoming, stored) || matchesCarrierNote(incoming, stored)
  || matchesBareDelivery(incoming, stored) || matchesChronopostOffice(incoming, stored) || matchesOfficeAhead(incoming, stored)
  || matchesEcho(incoming, stored) || matchesPaackLabel(incoming, stored) || matchesMailamericasLeg(incoming, stored)
  || matchesRetold(incoming, stored);

/**
 * A scan stored without the courier's mobile number its words give, which the providers' copies once left out
 * (`withoutChineseMobiles`): the incoming scan without it, read as any other copy is.
 */
function matchesWithoutMobiles(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const description = withoutChineseMobiles(incoming.description);
  if (description === incoming.description) return false;
  const read = { ...incoming, description };
  return (normalized(description) === normalized(stored.description) && normalized(incoming.location) === normalized(stored.location)
    && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode))
    || matchesCopy(read, stored);
}

// A copy may add a place, or drop a label it was once stored with that names
// no place (Posti's "abroad", a feed's system user) or the words before a
// depot's town, show a China Post label in English, take the place from after
// its wording or drop the location it repeated there, give the courier's mobile
// number a row was stored without, or leave out a YTO courier's contact, a Cainiao carrier's note or
// the office ahead of an Israel Post line or a Cainiao step, or read once a row stored with
// itself in brackets after it, or give a Paack label the wording of Paack's adapter, or head a MailAmericas scan with its leg,
// or tell the scan in another language or with a stop at its end.
// A delivery stored as a bare "Delivered" takes the carrier's own words.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'unknown', storedSources: ['unknown'], requireProviderCode: false,
  matchEachScan: true,
  matches: (incoming, stored) => matchesCopy(incoming, stored) || matchesWithoutMobiles(incoming, stored),
};
