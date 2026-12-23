import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { matchesDroppedLocation } from '../../core/catalog/locationIdentity.js';
import { translatedScanPolicy } from '../../core/status/english.js';
import { jsExpressShownEnglish } from './status.js';

/** Who took a parcel iMile delivered, in 【】 after its delivery: ", Receiver Type:【Family】". Rows are staged without it. */
export const IMILE_RECEIVER = /\s*[,，;；]?\s*\bReceiver Type\s*[:：]?\s*【[^】]*】/gi;
/** Who took a delivered parcel, as a courier's delivery line can name them. Rows are staged without it. */
export const RECEIVER = /\s*[,;:.\-–]?\s*\b(?:(?:signed|received|collected|accepted)(?:\s+for)?\s+by|signed|signatory|signature)\b.*$/i;

/** A row's wording without the clause naming who took the parcel, as it is staged. */
export function withoutReceiver(wording: string): string {
  const cut = wording.replace(IMILE_RECEIVER, '');
  return (/^delivered\b/i.test(cut) ? cut.replace(RECEIVER, '') : cut).replace(/[\s,，;；:：-]+$/, '').trim();
}

/** Whether a row's wording names who took the parcel. */
function namesReceiver(wording: string): boolean {
  return wording.replace(IMILE_RECEIVER, '') !== wording || (/^delivered\b/i.test(wording) && RECEIVER.test(wording));
}
/** What the tracker prints for a partner's place it holds as a list. The parser drops it. */
export const LIST_PLACE = 'Array';

const normalized = (value: string) => value.replace(/\s+/g, ' ').trim().toLocaleLowerCase('en-US');
const sameWording = (incoming: string, stored: string) => Boolean(normalized(incoming)) && normalized(incoming) === normalized(stored);

// Rows stored in the carrier's or China Post's Chinese before the adapter showed
// their English are taken over by the English row at the same instant and place.
const translated = translatedScanPolicy('js-express', jsExpressShownEnglish);

export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  ...translated,
  // A row stored with a label that names no place, without a letter as the parser reads it, is
  // taken over by the row without it. So is one stored at the tracker's "Array", whatever stage
  // the map has given its wording since, a delivery stored without the clause naming who took it
  // or with it, and China Post's scan from the feed that keeps minutes, less than a minute from
  // the other's. So is one stored under another code: the tracker can list a row under a code of
  // its own first ("InTransit_Departure") and under the line's ("OIT") later.
  matches: (incoming, stored) => translated.matches!(incoming, stored)
    || matchesDroppedLocation(incoming, stored, (location) => !/\p{L}/u.test(location))
    || listPlace(incoming, stored) || receiverCut(incoming, stored) || officeCoded(incoming, stored) || recoded(incoming, stored),
  matchWithinMinute: true,
};

// China Post's domestic scans, as the tracker relays them, come from two feeds: one dates them to the
// minute and places them in the town ("郑州市"), the other to the second, with the office's code after
// the town ("郑州市 45004400"). The first can word an arrival for the customer, the parcel a 快件 and the
// centre's slogan after it, where the other has 邮件 and the centre alone. Both show China Post's English,
// and a row stored in Chinese from one is taken over by the other's English; two rows in Chinese still need
// the same office.
const OFFICE_CODE = /^(\S.*?)\s+\d{6,10}$/;
const POST_SCAN = /^(?:快件|邮件)(到达|离开)(【[^】]{1,80}】)/;
const postScan = (wording: string) => POST_SCAN.exec(normalized(wording))?.slice(1).join('');
const shown = (wording: string) => jsExpressShownEnglish(wording) ?? wording;
const chinese = (wording: string) => /\p{Script=Han}/u.test(wording);

function officeCoded(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const [place, saved] = [incoming.location.trim(), stored.location.trim()];
  const [coded, savedCoded] = [OFFICE_CODE.exec(place), OFFICE_CODE.exec(saved)];
  if (!coded === !savedCoded || (coded?.[1] ?? place) !== (savedCoded?.[1] ?? saved)) return false;
  const scan = postScan(incoming.description);
  return (sameWording(incoming.description, stored.description) || (scan !== undefined && scan === postScan(stored.description))
    || (!(chinese(incoming.description) && chinese(stored.description)) && sameWording(shown(incoming.description), shown(stored.description))))
    && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode);
}

function recoded(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  return Boolean(incoming.providerCode && stored.providerCode) && incoming.providerCode !== stored.providerCode
    && incoming.stage === stored.stage && sameWording(incoming.description, stored.description)
    && normalized(incoming.location) === normalized(stored.location);
}

function listPlace(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  return stored.location.trim() === LIST_PLACE && !incoming.location.trim() && sameWording(incoming.description, stored.description);
}

function receiverCut(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  return (namesReceiver(incoming.description) || namesReceiver(stored.description))
    && normalized(incoming.location) === normalized(stored.location) && incoming.stage === stored.stage
    && sameWording(withoutReceiver(incoming.description), withoutReceiver(stored.description));
}
