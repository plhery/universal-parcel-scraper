/**
 * Pasted-input parsing.
 *
 * What it is: turns whatever a user pastes — a bare number, a carrier link, or
 * a whole shipping message — into a tracking number plus a carrier, using the
 * catalog link rules and then the detection engine.
 * What it is not: it never fetches the pasted URL and performs no provider I/O;
 * every decision comes from the string and the catalog.
 */
import type { CarrierId } from '../../generated/catalog.js';
import { CARRIER_DEFINITIONS } from '../catalog/definitions.js';
import { matchesDomain, trackingLinkRules, type TrackingLinkRule } from '../catalog/linkRules.js';
import { DELIVERY_POSTCODE, deliveryPostcodeText } from '../catalog/postcode.js';
import { ALTERNATIVE_WORDS, JOINING_WORDS, candidateScan, carriersNamedAfter, isCompactDate, isDateToken, isDayBeforeNumber, keywordNumberMatchInText, numberBesideName, numberOfNamed, postalNumberBeforeWord, recognizedNumberInScan, withoutLabelledDates, type CandidateScan } from './candidates.js';
import { pathCarriedAddress } from './carriedAddress.js';
import { detectCarrierMatch } from './detect.js';
import { normalizeTrackingNumber } from './normalize.js';
import { besideDash, dashReadings, holdsDashApart, holdsLongDash, plainText, withoutMarksInNumbers } from './plainText.js';
import { ruleFits } from './rules.js';
import { isHostName, validTrackingNumber } from './valid.js';
import type { TrackingInputMatch } from './types.js';

function trimPastedUrl(raw: string): string {
  return raw.replace(/^[\s<'"(\x5b]+/, '').replace(/[\s>'")\],;.!?]+$/, '');
}

/** Each link rule's position in `trackingLinkRules`, under every domain it names. */
let linkRulesByDomain: Map<string, number[]> | undefined;

/**
 * The link rules naming the host or a domain it belongs to, in catalog order:
 * the rules `matchesDomain` accepts, found by the host's own suffixes rather
 * than by testing every domain of the catalog.
 */
export function linkRulesForHost(host: string): TrackingLinkRule[] {
  if (!linkRulesByDomain) {
    linkRulesByDomain = new Map();
    for (const [index, rule] of trackingLinkRules().entries()) {
      for (const domain of new Set(rule.domains)) {
        const indexes = linkRulesByDomain.get(domain);
        if (indexes) indexes.push(index);
        else linkRulesByDomain.set(domain, [index]);
      }
    }
  }
  const found = new Set(linkRulesByDomain.get(host));
  for (let dot = host.indexOf('.'); dot >= 0; dot = host.indexOf('.', dot + 1)) {
    for (const index of linkRulesByDomain.get(host.slice(dot + 1)) ?? []) found.add(index);
  }
  const rules = trackingLinkRules();
  return [...found].sort((left, right) => left - right).map((index) => rules[index]!);
}

/**
 * The most distinct links one paste reads, in the order written. An email
 * prints a few dozen; the rest of a longer list is still read as text.
 */
const MOST_PASTED_URLS = 200;

/**
 * Links printed without their scheme, as text messages and labels give them
 * ("spx.com.br/track?…"), read as https links, but only on a host a tracking
 * link rule names: any other dotted word with a slash stays text.
 */
function bareTrackingLinks(input: string): string[] {
  return (input.match(/(?<![\w@./:%-])(?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s<>"']*/gi) ?? [])
    .map((link) => `https://${link}`)
    .filter((link) => {
      try {
        const host = new URL(trimPastedUrl(link)).hostname.toLowerCase();
        return linkRulesForHost(host).length > 0;
      } catch {
        return false;
      }
    });
}

/**
 * The first number a link's value holds. A list joins its codes with commas, bars or spaces
 * (`formattedParcelCodes=<code>%20<code>` on Swiss Post's links). Groups a number prints apart
 * stay one number: a space parts only codes that are each a whole number of eight characters or more.
 */
function cleanLinkTrackingNumber(raw: string, carrier: CarrierId): string {
  const first = raw.split(/[,|]/, 1)[0]!.trim();
  const parts = first.split(/\s+/);
  if (carrier === 'swiss-post' && parts.length > 1) {
    const joined = first.replace(/[\s.]/g, '').toUpperCase();
    if (CARRIER_DEFINITIONS[carrier].detectionRules.some(rule => ruleFits(rule, joined, first))) return first;
  }
  // A Steadfast text message's private code stands for the number in capitals without its hyphens and
  // underscores; the link it came from keeps the code.
  if (carrier === 'steadfast' && /^[A-Za-z0-9_-]{20,64}$/.test(first) && !/^SFR\d{6}ST[0-9A-F]{9}$/i.test(first)) {
    return first.replace(/[-_]/g, '').toUpperCase();
  }
  return parts.length > 1 && parts.every((part) => normalizeTrackingNumber(part).length >= 8 && validTrackingNumber(part)) ? parts[0]! : first;
}

/** The first value the query gives one of the names, whatever their case. */
export function queryParam(url: URL, names: readonly string[]): string | undefined {
  const wanted = new Set(names.map((name) => name.toLowerCase()));
  for (const [name, value] of url.searchParams) {
    if (wanted.has(name.toLowerCase()) && value.trim()) return value;
  }
  return undefined;
}

// An id of letters alone that a link marked `lettersOnlyIds` names.
const LETTERS_ONLY_ID = /^[A-Za-z]{6,40}$/;

export function numberFromRule(url: URL, rule: TrackingLinkRule): string | undefined {
  const fromQuery = rule.params ? queryParam(url, rule.params) : undefined;
  const fromBareQuery = rule.query?.exec(decodeURIComponent(url.search.slice(1)))?.[1];
  const fromPath = rule.path?.exec(url.pathname)?.[1];
  const fromFragment = rule.fragment?.exec(decodeURIComponent(url.hash.slice(1)))?.[1];
  const candidate = cleanLinkTrackingNumber(fromQuery ?? fromBareQuery ?? fromPath ?? fromFragment ?? '', rule.carrier);
  // A link that vouches for an id of letters alone reads one no carrier's rule claims.
  return validTrackingNumber(candidate) || (rule.lettersOnlyIds && LETTERS_ONLY_ID.test(candidate)) ? candidate : undefined;
}

/** The delivery postcode a link holds where its rule says, in capitals; none for a value that is no postcode. */
export function postcodeFromRule(url: URL, rule: TrackingLinkRule): string | undefined {
  let value = rule.postcodeParams ? queryParam(url, rule.postcodeParams) : undefined;
  if (value === undefined) {
    const inPath = rule.postcodePath?.exec(url.pathname)?.[1];
    try {
      value = inPath && decodeURIComponent(inPath);
    } catch {
      return undefined;
    }
  }
  const postcode = deliveryPostcodeText(value ?? '');
  return DELIVERY_POSTCODE.test(postcode) ? postcode : undefined;
}

/** The rule's link covers the host of the carrier's own tracking page. */
function coversTrackingPage(rule: TrackingLinkRule, carrier: CarrierId): boolean {
  const template = CARRIER_DEFINITIONS[carrier].trackingUrlTemplate;
  if (!template) return false;
  const host = new URL(template).hostname;
  return rule.domains.some((domain) => matchesDomain(host, domain));
}

/** A number and what detection makes of it; one read out of a text leaves the `standalone` rules out. */
function trackingMatch(
  trackingNumber: string,
  source: TrackingInputMatch['source'],
): TrackingInputMatch {
  return { trackingNumber, source, ...detectCarrierMatch(trackingNumber, { inText: source === 'text' }) };
}

// "1234567899 or 9987654321" holds two numbers.
const ALTERNATIVE = new RegExp(`^(?:${ALTERNATIVE_WORDS})$`, 'i');
// A word naming the code after it, alone or after another word ("Pickup code",
// "Tracking-Code").
// German and Dutch join theirs into one word: Abholcode, Sendungsnummer. French,
// Spanish, Italian and Portuguese name what the number tracks after a preposition
// ("N° de suivi", "número de seguimiento", "numero di tracciamento"), Polish
// after the word ("numer przesyłki"), and the tracking word can stand alone
// ("Suivi"), as can a courier's word for its waybill ("AWB", "Guía"). An
// abbreviated "No." can follow the label ("AWB No."). "N°", "Waybill" and
// "Tracking" can touch their digits; no carrier's number starts with those words.
const TRACKED = 'suivi|seguimiento|rastreo|tracciamento|rastreio|rastreamento|tracking|waybill|awb|guía|guia';
const LABEL = new RegExp('^(?:\\p{L}+(?:\\s+|-))?(?:(?:\\p{L}*(?:code|nummer)|number|numer|numero|número|numéro|nr|n\\.?[°º]|kod|codice|codigo|código)'
  + `(?:\\s+(?:(?:de|du|del|di|do|da)\\s+(?:${TRACKED}|colis|envío|envio|spedizione)|przesyłki|paczki))?|${TRACKED})`
  + '(?:\\s+(?:no|nr)\\.)?(?:[.:#\\s]+|(?<=[°º]|waybill|tracking))(?=\\d)', 'iu');
const GLUED_TRACKING_WORD = new RegExp(`^(?:${TRACKED})[.:#_-]*(?=\\p{L})`, 'iu');
// The same word after the number, as a shop's "Tracking" link beside it copies: "YWE…Tracking".
const TRAILING_TRACKING_WORD = new RegExp(`[.:#_-]*(?:${TRACKED})$`, 'iu');
// What a page's copy button says, before or after it is pressed, selected with the number beside it: "01234567890128Copied!".
const COPIED = /(?<=\d\s?[A-Z]{0,3}|\d[A-Z-]{0,15}\s)\s*(?:cop(?:y|ied|ier|ié|iar|iado|ia|iato)|kopier(?:en|t)|kopi(?:ëren|uj)|gekopieerd|skopiowano|复制|複製|コピー)!?$/iu;
// Underscores at a word's edge, a mail app's mark of a link's words: "_1ZDEMO202600000001[https://…]". Inside a word, one
// is the number's own.
const EDGE_MARKS = /(?<=^|[\s([{"'*:])_+(?=[\p{L}\d])|(?<=[\p{L}\d])_+(?=$|[\s()[\]{}"'*,;:])/gu;
// A bank account behind its label: "IBAN BE68 5390 0754 7034".
const LABELLED_ACCOUNT = /^iban[\s:.]*[A-Z]{2}\d{2}(?=[A-Z\d\s])/i;
// A label of another number: an order's, a customer's, an invoice's, a phone's or a voucher's.
const OTHER_NUMBER = /order|bestell|auftrag|commande|pedido|ordine|zam[oó]wieni|kunden|customer|client|rechnung|invoice|factur|telefon|phone|gutschein|voucher|coupon|rabatt|promo/iu;
// A word among the groups of an entry. The letters a number prints apart are
// fewer, "RR 123 456 789 FR", and GLS's lettered Track IDs stand alone.
const WORD = /(?:^|\s)\p{L}{5,}(?=\s|$)/u;
const holdsWord = (entry: string) => /\s/.test(entry) && WORD.test(entry);

// A postal number printed in groups, which its country's two capitals close: "RR 123 456 785 FR".
const POSTAL_GROUPS = /^[A-Z]{2}\s?(?:\d\s?){8}\d\s[A-Z]{2}(?!\S)/;
// Two words or more, or one in small letters.
const WORDS = /^\s+(?:\S+\s+\S|\p{Ll}{3,}$)/u;
// Words that start what is said of a number, whatever shape they make with it.
const SAID_OF_NUMBER = new RegExp(`^\\s+(?:${JOINING_WORDS}|and|on|is|has|was|for|to|in|at|now|und|ist|für|et|est|y|es|i|jest)(?!\\S)`);

/**
 * An entry's number and the words typed after it: "384756102938 from DHL", "… on its way", "… and more". Groups of
 * letters alone can close a number, as Royal Mail's "32-000 000 0000-000 ABC DEF" does, so words are no part of it only
 * when they name a carrier after a word that joins the two, or are in small letters where the number has none. Those
 * that fit a carrier's shape with the number, and are not said of one, stay.
 */
function numberAndWords(entry: string): { number: string; words: string; carriers: CarrierId[] } {
  const lastDigit = entry.search(/\d\D*$/);
  const end = POSTAL_GROUPS.exec(entry)?.[0].length ?? lastDigit + /^\S*/.exec(entry.slice(Math.max(lastDigit, 0)))![0].length;
  const [number, words] = [entry.slice(0, end), entry.slice(end)];
  if (lastDigit >= 0 && WORDS.test(words) && validTrackingNumber(number)) {
    const carriers = carriersNamedAfter(words);
    if (carriers.length || (/\p{Ll}/u.test(words) && !/\p{Ll}/u.test(number)
      && (SAID_OF_NUMBER.test(words) || detectCarrierMatch(entry).confidence === 'none'))) return { number, words, carriers };
  }
  return { number: entry, words: '', carriers: [] };
}

/**
 * The numbers of an entry that white space parts, when it holds several or a date or a phone's number beside one;
 * undefined when it can be one number in groups. Those are short: two of ten characters or more are two numbers. Two of
 * eight, or one of ten beside other digits, are parted only where no carrier's shape fits them together. A day printed
 * with no separator is a date before one of ten characters or more ("20261112 1234567899"), and after it by the same
 * rule: SEUR's twenty-one digits end with one.
 */
function numbersApart(entry: string): string[] | undefined {
  const groups = entry.split(/\s+/).filter((group) => /\d/.test(group));
  if (groups.length < 2) return undefined;
  const { confidence } = detectCarrierMatch(entry);
  if (confidence === 'high') return undefined;
  const isLong = (group: string) => /^[A-Z0-9]{10,}$/i.test(group);
  const isDay = (group: string, index: number) => isCompactDate(group) && (confidence === 'none'
    ? groups.some((other) => isLong(other) && detectCarrierMatch(other).confidence !== 'none')
    : isLong(groups[index + 1] ?? '') && isDayBeforeNumber(group, groups[index + 1]!));
  const undated = groups.filter((group, index) => !isDateToken(group) && !isDay(group, index));
  if (undated.length && undated.length < groups.length) return numbersApart(undated.join(' ')) ?? [undated.join(' ')];
  const whole = groups.filter((group) => normalizeTrackingNumber(group).length >= 8 && validTrackingNumber(group));
  const long = whole.filter(isLong);
  if (long.length > 1 || (whole.length > 1 && confidence === 'none')) return whole;
  return long.length && confidence === 'none' && detectCarrierMatch(long[0]!).confidence !== 'none' ? long : undefined;
}

// What stands around a number copied out of a sentence, a list or a table: quotes, a bullet, a comma. A number sign is an
// order's, so it goes from a number of eight characters or more alone.
const EDGE_PUNCTUATION = /^(?:["'“”„‟‘’«»‹›•·*,;:]|#(?=\s*(?:[A-Z\d][\s.-]?){8})|\s)+|(?:["'“”„‟‘’«»‹›•·*,;:!?]|\s)+$/giu;
/** A longer text is a message, whose marks are its sentences'; one without a digit is a word ("Copied!"). */
const LONGEST_ENTRY = 200;
const BRACKETS: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}', '<': '>' };

/** An entry without the punctuation around it, a pair of brackets around the whole of it included: "(1234567891)". */
function withoutEdgePunctuation(entry: string): string {
  if (entry.length > LONGEST_ENTRY || !/\d/.test(entry)) return entry;
  const bare = entry.replace(EDGE_PUNCTUATION, '');
  const inner = bare.slice(1, -1);
  return BRACKETS[bare[0]!] === bare.at(-1) && !/[()[\]{}<>]/.test(inner) ? withoutEdgePunctuation(inner) : bare;
}

/**
 * The number a short entry holds whole, groups a label prints apart included,
 * as in "1Z 999 AA1 01 2345 6784". A word offering a second number leaves it
 * unread, and a label word before the digits is no part of it, unless a
 * carrier confidently claims the two together. Nor is any other word: "Suivi
 * colis 12345678" holds no number whole, and short words after the number are
 * left out, "384756102938 from DHL" naming DHL where the number's shape fits.
 * A label of an order's or a phone's number names no tracking number, and a
 * date after a label is no number, nor is a bank account. Two numbers beside
 * each other are none, and a date or a phone's number beside one is no part of it.
 */
function numberEnteredWhole(entered: string): TrackingInputMatch | undefined {
  // A carrier has to know the number without its punctuation: "(75 cm)," stays what it was.
  const bare = withoutEdgePunctuation(entered);
  const input = bare !== entered && detectCarrierMatch(bare).confidence === 'none' ? entered : bare;
  if (input.includes('://') || isHostName(input) || LABELLED_ACCOUNT.test(input)) return undefined;
  const alternatives = input.split(/\s+/).reduce<string[]>((groups, word) => {
    if (ALTERNATIVE.test(word)) groups.push('');
    else groups[groups.length - 1] += word;
    return groups;
  }, ['']);
  if (alternatives.filter((group) => /\d/.test(group)).length > 1) return undefined;
  const { number, words, carriers } = numberAndWords(input);
  const claimed = !words && detectCarrierMatch(input).confidence === 'high';
  const label = LABEL.exec(input);
  if (label && !claimed && !OTHER_NUMBER.test(label[0])) {
    const entry = input.slice(label[0].length);
    const labelled = numberAndWords(entry);
    if (isDateToken(labelled.number.replace(/\s+/g, '.'))) return undefined;
    const apart = numbersApart(labelled.number);
    if (apart) return apart.length === 1 ? trackingMatch(apart[0]!, 'text') : undefined;
    if (validTrackingNumber(labelled.number) && !holdsWord(entry) && !isHostName(labelled.number)) {
      return numberBesideName(entry) ?? numberOfNamed(labelled.number, labelled.carriers) ?? trackingMatch(labelled.number, 'text');
    }
  }
  // A tracking word pasted onto a number a carrier confidently claims, before or after it, its space lost: "SuiviJRT…MM".
  const glued = claimed ? null : GLUED_TRACKING_WORD.exec(input);
  if (glued) {
    const number = input.slice(glued[0].length);
    if (validTrackingNumber(number) && detectCarrierMatch(number).confidence === 'high') return trackingMatch(number, 'text');
  }
  const trailing = claimed ? null : TRAILING_TRACKING_WORD.exec(input);
  if (trailing?.index) {
    const number = input.slice(0, trailing.index);
    if (validTrackingNumber(number) && detectCarrierMatch(number).confidence === 'high') return trackingMatch(number, 'text');
  }
  // A carrier's name vouches for the number before it, whatever the words' length.
  const entry = carriers.length ? number : input;
  if (!validTrackingNumber(entry) || (!claimed && holdsWord(entry))) return undefined;
  const apart = numbersApart(entry);
  if (apart) return apart.length === 1 ? trackingMatch(apart[0]!, 'text') : undefined;
  return numberOfNamed(number, carriers) ?? trackingMatch(number, words ? 'text' : 'number');
}

/**
 * Pull a tracking number and carrier out of a number, carrier URL, or pasted
 * shipping message. Number shape disambiguates links shared by multiple brands,
 * a link to the host of another carrier's tracking page names that carrier for
 * a number only it issues, a link marked `ownNumbersOnly` names its carrier
 * only for that carrier's own numbers, and a link no carrier owns names none.
 * A long dash parts a number from what follows it, unless a carrier knows only the two together, or knows them better.
 */
export function parseTrackingInput(raw: string): TrackingInputMatch {
  const read = readDashes(plainText(raw));
  const joined = read.confidence === 'high' ? undefined : withoutMarksInNumbers(raw);
  if (joined === undefined) return read;
  const whole = readDashes(plainText(joined));
  return whole.confidence === 'high' || !read.trackingNumber ? whole : read;
}

/** A dash that doesn't stand beside the number is another thing's: hours, days, a price, a phone's number. */
function readDashes(text: string): TrackingInputMatch {
  const readings = dashReadings(text);
  if (!readings) return readPlainText(text, holdsDashApart(text));
  const standing = readPlainText(text, true);
  const apart = standing.trackingNumber !== '' && !besideDash(text, standing.trackingNumber);
  if (apart && standing.confidence === 'high') return standing;
  const dashed = readBothWays(readings);
  const another = dashed.confidence === 'high' && !normalizeTrackingNumber(dashed.trackingNumber).includes(normalizeTrackingNumber(standing.trackingNumber));
  return apart && !another ? standing : dashed;
}

function readBothWays({ parted: apart, joined: together }: { parted: string; joined: string }): TrackingInputMatch {
  const parted = readPlainText(apart);
  const holdsDash = parted.trackingNumber.includes('\n');
  if (parted.confidence === 'high' && !holdsDash) return parted;
  const joined = readPlainText(together);
  return !parted.trackingNumber || holdsDash || joined.confidence === 'high' || (joined.confidence === 'low' && parted.confidence === 'none') ? joined : parted;
}

/** With `dashesApart`, an entry is no number whole that holds a long dash. */
function readPlainText(plain: string, dashesApart = false): TrackingInputMatch {
  const input = plain.trim().replace(COPIED, '');
  if (!input) {
    return {
      trackingNumber: '',
      carrier: 'unknown',
      confidence: 'none',
      candidates: [],
      preferred: [],
      source: 'none',
    };
  }

  // A link met again reads as it did the first time, and a candidate met again was no carrier's.
  const pastedUrls = [...new Set([...input.match(/https?:\/\/[^\s<>"']+/gi) ?? [], ...bareTrackingLinks(input)])].slice(0, MOST_PASTED_URLS);
  const scan = candidateScan();
  for (const pastedUrl of pastedUrls) {
    const match = linkMatch(trimPastedUrl(pastedUrl), scan);
    if (match) return match;
  }

  // The mail app's marks, and a day its label says is a date, are no part of the text.
  const text = withoutLabelledDates(input.replace(EDGE_MARKS, ' ')).trim();
  // A link was read decoded above. Read raw, a percent escape would run into what follows it,
  // "%3D201234567" into "3D201234567", so escapes are set apart, in a link and in prose alike.
  const recognized = recognizedNumberInScan(text.replace(/%[0-9A-F]{2}/gi, ' '), scan);
  if (recognized) {
    return trackingMatch(recognized, text === recognized ? 'number' : 'text');
  }

  // A carrier's name typed beside a number no carrier claims names its carrier: "01234567890128DPD".
  const named = numberBesideName(text);
  if (named) return named;

  // An entry that holds its number whole keeps the groups it prints apart: "Sendungsnummer 0034 0434 …".
  const whole = numberEnteredWhole(text);
  if (whole && !(dashesApart && holdsLongDash(whole.trackingNumber))) return whole;

  const labelled = keywordNumberMatchInText(text);
  if (labelled) return labelled;

  const item = postalNumberBeforeWord(text);
  if (item) return trackingMatch(item, 'text');

  return {
    trackingNumber: '',
    carrier: 'unknown',
    confidence: 'none',
    candidates: [],
    preferred: [],
    source: 'none',
  };
}

/** How deep carried addresses are read: a redirect's own, and one that address carries in turn. */
const MOST_CARRIED_HOPS = 2;

/** Query names that hold a parcel's number whatever else the link carries. A mailing tool's own id stands after `tracking_id`. */
const NUMBER_PARAM = /^(?:tno|track(?:ing)?[_-]?(?:no|nr|num|numbers?|codes?))$/i;

/**
 * The number one link names, by its host's link rules or else by the candidates it holds. A link that carries the
 * address it leads to in a query value, as a click redirect does (`/gp/r.html?…&U=<address>&H=<hash>`), or in its
 * path, as Amazon SES' do, is read through that address: its other values are the redirect's own hashes and ids, which no carrier issued, unless a
 * query name says one is the parcel's number, as on parcelLab's `/vote-mail/up?courier=…&tno=<number>&redirect=<shop page>`.
 */
function linkMatch(trackingUrl: string, scan: CandidateScan, hops = 0): TrackingInputMatch | undefined {
  try {
    const url = new URL(trackingUrl);
    const hostRules = linkRulesForHost(url.hostname.toLowerCase());
    const rules = hostRules.filter((candidate) => !candidate.pathPattern || candidate.pathPattern.test(url.pathname));
    // The longer matching domain comes first, then a rule bound to a path on it.
    const specificity = (rule: TrackingLinkRule) => Math.max(...rule.domains.filter((domain) => matchesDomain(url.hostname.toLowerCase(), domain)).map((domain) => domain.length));
    rules.sort((a, b) => specificity(b) - specificity(a) || Number(Boolean(b.pathPattern)) - Number(Boolean(a.pathPattern)));
    for (const firstRule of rules) {
      const trackingNumber = numberFromRule(url, firstRule);
      if (trackingNumber) {
        // A link no carrier owns, an aggregator's or the DPD group site's for a country no
        // network here serves, leaves its number to the number's own detection.
        if (firstRule.carrier === 'unknown') return trackingMatch(trackingNumber, 'link');
        const detected = detectCarrierMatch(trackingNumber);
        // Only a rule that reads this link can name its carrier: GETOnline's page is SkyNet's under one member id
        // and DPEX's under another.
        const suggestedRules = rules.filter((candidate) => detected.candidates.includes(candidate.carrier)
          && numberFromRule(url, candidate) !== undefined);
        const suggestedCarriers = new Set(suggestedRules.map((candidate) => candidate.carrier));
        // A group-wide link leaves a shared number to detection, as when its number prefers
        // another network with links of its own on this host. When that network is the only
        // one of the number's carriers with links here, and has one for this page, the link names it.
        const hostCarriers = new Set(hostRules.filter((candidate) => detected.candidates.includes(candidate.carrier)).map((candidate) => candidate.carrier));
        const named = suggestedCarriers.size === 1 && hostCarriers.size === 1;
        if (firstRule.detectFromNumber && (detected.confidence === 'high'
          || (detected.confidence === 'low' && (suggestedCarriers.size > 1 || (!named && detected.preferred.some((carrier) =>
            carrier !== firstRule.carrier && hostRules.some((candidate) => candidate.carrier === carrier))))))) {
          return { trackingNumber, ...detected, source: 'link' };
        }
        const rule = detected.confidence === 'high'
          ? rules.find((candidate) => candidate.carrier === detected.carrier) ?? firstRule
          : suggestedCarriers.size === 1 ? suggestedRules[0]! : firstRule;
        if (rule.ownNumbersOnly && !detected.candidates.includes(rule.carrier)) {
          return { trackingNumber, ...detected, source: 'link' };
        }
        // A host that is also the number's carrier's tracking page, as Royal Mail's is Parcelforce's, names that carrier.
        const carrier = detected.confidence === 'high' && coversTrackingPage(rule, detected.carrier)
          ? detected.carrier
          : rule.carrier;
        const postcode = carrier === rule.carrier ? postcodeFromRule(url, rule) : undefined;
        return {
          trackingNumber,
          carrier,
          confidence: 'high',
          candidates: [carrier],
          preferred: [],
          trackingUrl: rule.keepsCapabilityUrl || (rule.capabilityParams && queryParam(url, rule.capabilityParams) !== undefined)
            ? trackingUrl : undefined,
          ...(postcode ? { postcode } : {}),
          source: 'link',
        };
      }
    }

    const isAddress = (value: string) => /^https?:\/\/\S+$/i.test(value);
    const carried = [...url.searchParams.values(), pathCarriedAddress(url) ?? ''].filter(isAddress);
    if (carried.length === 0) {
      const trackingNumber = recognizedNumberInScan(decodeURIComponent(url.href), scan, { link: true });
      return trackingNumber ? trackingMatch(trackingNumber, 'link') : undefined;
    }
    for (const address of hops < MOST_CARRIED_HOPS ? carried : []) {
      const match = linkMatch(trimPastedUrl(address), scan, hops + 1);
      if (match) return match;
    }
    for (const [name, value] of url.searchParams) {
      const named = NUMBER_PARAM.test(name) ? recognizedNumberInScan(value, scan, { link: true }) : undefined;
      if (named) return trackingMatch(named, 'link');
    }
    // The redirect's own values are set aside, so the paste read as text skips them too; its path is still read.
    for (const value of url.searchParams.values()) {
      if (!isAddress(value)) recognizedNumberInScan(value, scan, { link: true, setAside: true });
    }
    const trackingNumber = recognizedNumberInScan(decodeURIComponent(`${url.origin}${url.pathname}${url.hash}`), scan, { link: true });
    return trackingNumber ? trackingMatch(trackingNumber, 'link') : undefined;
  } catch {
    // Keep looking: pasted prose can contain a truncated or malformed URL.
    return undefined;
  }
}
