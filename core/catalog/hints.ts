import { CARRIER_DEFINITIONS, carrierTimezone } from './definitions.js';
import { matchesDomain, trackingLinkRules } from './linkRules.js';
import { countryTimeZone } from '../time/zones.js';
import { GROUP_LOOKUP_BRANDS, NETWORK_BRANDS, carrierBrand } from './networks.js';
import type { CarrierId } from '../../generated/catalog.js';

export { carrierBrand };

/**
 * The key a carrier name is looked up by, as `CARRIER_NAME_ALIASES` and
 * `AMBIGUOUS_CARRIER_BRANDS` write it. Accents fold to their letter, so
 * "Turkiye" reads as the catalog's "Türkiye". Letters of every script and
 * digits; Latin letters outside a–z drop out. A name in another script keys on
 * its own letters, never on its Latin part alone.
 */
export function carrierNameKey(name: string): string {
  return name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^\p{L}0-9]/gu, '').replace(/(?![a-z])\p{Script=Latin}/gu, '');
}
const key = carrierNameKey;

/**
 * The name keys (`carrierNameKey`) of brands that name no one carrier
 * (`isAmbiguousBrandName`). These brands have several regional/service
 * adapters. Providers write plain "CTT" for both Portugal's post and CTT
 * Express. Plain "Cirro" covers GOFO's French, Italian and Dutch networks and
 * Cirro's own cross-border line, which hands parcels to national posts under
 * their numbers. "CIRRO E-Commerce" names both that line and the US company
 * GOFO bought, whose CR series GOFO tracks.
 */
export const AMBIGUOUS_CARRIER_BRANDS: readonly string[] = Object.freeze(['dhl', 'dpd', 'gls', 'hermes', 'gofo', 'post', 'ctt', 'cirro', 'cirroecommerce']);
/**
 * The carrier each name key (`carrierNameKey`) stands for besides the catalog's
 * names and other names, as `carrierIdFromName` reads them: providers' names
 * and La Poste's names for its partners abroad. An alias also gives the name
 * its carrier's clock, which moves the stored instants, and so the event ids,
 * of past scans under that name. Providers name Evri International in full or
 * by its GlobalEco tracker; plain "Evri" has Evri UK's scans, on London time.
 */
export const CARRIER_NAME_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  ups: 'ups', swisspost: 'swiss-post', laposte: 'la-poste', colissimo: 'la-poste',
  dhlecommerce: 'dhl-ecommerce', cainiao: 'aliexpress', postnl: 'spring-gds',
  asendiausa: 'asendia', asendiaunitedstates: 'asendia', finlandpost: 'posti', spainpost: 'correos-spain',
  portugalctt: 'ctt', portugalpostportugalctt: 'ctt', postennorgenorwaypost: 'bring-posten',
  italypost: 'poste-italiane', italysda: 'poste-italiane', deutschepostdhlpaket: 'dhl', austriapost: 'austrian-post',
  evri: 'evri-uk', chilepost: 'correos-chile', chilecorreos: 'correos-chile', correoschilecorreoschile: 'correos-chile',
  aramexauformerlyfastwayau: 'aramex-au',
  // La Poste's names for its delivery partners abroad, in French or as the postal union lists them.
  posteitalienne: 'poste-italiane', posteirlandaise: 'an-post', postegb: 'royal-mail',
  directiondespostesalgerie: 'algerie-poste', organismenationaldespostesegypt: 'egypt-post',
  baridalmaghribmaroc: 'barid-al-maghrib', societenationalelapostesenegal: 'la-poste-senegal',
  officenationaldesposteslapostetunisienne: 'la-poste-tunisienne',
  entreprisefederaleunitairedetatpostederussie: 'russian-post', entreprisedetatpostamoldovei: 'posta-moldovei',
  eurbelpochtabelarus: 'belpost', haypostcjsc: 'haypost', correooficialdelarepublicaargentinasa: 'correo-argentino',
  empresabrasileiradecorreiosetelegrafos: 'correios-br', empresacorreosdechile: 'correos-chile',
  jordanpostcompany: 'jordan-post', serpostsaperu: 'serpost', publicenterprisepostofserbia: 'posta-srbije',
  publicjointstockcompanyukrposhta: 'ukrposhta', southafricapostofficelimited: 'south-african-post-office',
  postur: 'posturinn', singaporepostlimited: 'singapore-post', malaysiapost: 'pos-malaysia',
  departmentofpostsindia: 'india-post', israelpostalcompanyltd: 'israel-post', turkishpttcorporation: 'ptt',
  cameronpostalservicescampost: 'campost', servicopostalmexicano: 'correos-de-mexico',
});
// The postal union's shared feed, which aggregators list among a parcel's carriers.
const FEED_NAMES = ['upu', 'universalpostalunion', 'globaltracktrace', 'globaltrackandtrace'];
// Each catalog name's key and the carriers it names, built once, when a name is
// first read: providers name a carrier on every scan they relay, and a page that
// reads no name skips the work.
let carriersByName: Map<string, Set<string>> | undefined;
let catalogNames: Set<string> | undefined;
function carriersNamed(): Map<string, Set<string>> {
  if (carriersByName) return carriersByName;
  const byName = new Map<string, Set<string>>();
  for (const [id, definition] of Object.entries(CARRIER_DEFINITIONS)) {
    if (id === 'unknown') continue;
    for (const name of [definition.displayName, ...(definition.aliases ?? [])]) {
      const named = byName.get(key(name)) ?? new Set<string>();
      byName.set(key(name), named.add(id));
    }
  }
  return carriersByName = byName;
}
const knownNames = () =>
  catalogNames ??= new Set([...carriersNamed().keys(), ...Object.keys(CARRIER_NAME_ALIASES), ...AMBIGUOUS_CARRIER_BRANDS]);

// Postal lookup candidates, not proof of which operator delivers a shipment.
// Only operators whose dedicated adapter looks up mail from abroad by its S10
// number are useful here: India Post's takes only numbers of its own. Poste
// Italiane's tracker follows some mail from abroad under the sending post's
// number and does not know the rest. Pos Malaysia's tracker answers any S10
// number, but it leaves the scans of mail from abroad undated, so it is not the
// hand-off for mail to Malaysia. Poczta Polska dates scans at its
// delivery office, and other inward scans when they name a Polish office; those
// relayed from the origin keep its wall clock. Ukrposhta dates its scans in
// Ukraine. Its status API misses some mail from abroad, and its portal then
// needs a browser session, so a hand-off lookup there can hold a browser for
// the rest of its budget: forty-five seconds by default, a minute at most.
// Barid Al-Maghrib dates scans to the day: its clocks lack AM or PM. Algérie
// Poste's tracker, EMS Champion Post Algérie's, was seen answering for EMS
// and parcels from abroad, not for registered mail, so it is asked about
// those only. Posta Kenya dates only scans it places
// in Kenya by name. Correo Uruguayo's clocks name no zone, and those relayed
// from abroad keep the sender's. Posta dates only scans at a Faroese place.
// Correos de El Salvador's clocks name no zone either, nor do Correos de
// Cuba's, whose tracker finds an item only in the current year and the one
// before, nor do 4-72's, which follows mail from abroad under the sending post's
// number. Correios Brazil names each row's zone. An Post shows only its own
// scans of mail from abroad, on
// Irish time; bpost dates the scans that name Belgium. Hrvatska pošta, Latvijas
// Pasts, Slovenská pošta and Lietuvos paštas date a scan abroad on its
// country's clock when that country keeps one zone, and their own on theirs.
// Česká pošta dates its rows to the day, and ELTA's clocks name no zone.
// PostNord's and Bring's carry offsets. Chunghwa Post follows mail from abroad
// under the sending post's number for six months and dates its own scans on
// Taiwan time; its notes say the posts of the United States, Canada, Australia,
// Denmark, South Africa, the Netherlands, Italy, the United Kingdom, Bahrain,
// Yemen, Romania, Brazil and France no longer give online tracking of
// registered letters. Pošta Srbije, Pošta
// Slovenije, Cyprus Post, MaltaPost, POST Luxembourg and Magyar Posta follow mail
// from abroad under the sending post's number; Magyar Posta's lookup opens a
// browser. Omniva's tracker carries the scans in Estonia of mail from abroad,
// on UTC clocks. Kyrgyz Post and Pakistan Post follow mail from abroad under the
// sending post's number and relay that post's scans on its clocks beside their
// own; no clock names a zone. Serpost shows only its own scans of such mail,
// and Pos Indonesia its scans once it handles the item, on clocks in three zones
// that name none. NZ Post follows mail from abroad under the sending post's
// number; its own scans carry UTC instants, and it relays the origin post's on
// Auckland's reading, which its adapter gives back. Israel Post's tracker says
// it follows EMS and ECO POST items sent from abroad, and dates scans to the
// day. Poșta Moldovei follows mail from abroad under the sending post's number,
// relays that post's scans beside its own, and keeps each office's wall clock;
// its lookup opens a browser. China Post's app holds the items other posts send to China
// under their own numbers, from its first scan on, and has no information on the rest; it
// answers with its newest scans, on Beijing time. La Poste is also the post of France's overseas
// departments and collectivities and of Monaco, and USPS that of the United States'
// territories: a parcel to one of them carries its own country code. The host
// also checks adapter availability and required inputs before making a request.
const NATIONAL_POSTS: ReadonlyMap<string, CarrierId> = new Map([
  ['AM', 'haypost'], ['AR', 'correo-argentino'], ['AT', 'austrian-post'], ['AU', 'australia-post'], ['BD', 'bangladesh-post'],
  ['BE', 'bpost'], ['BG', 'bulgarian-posts'], ['BR', 'correios-br'], ['BY', 'belpost'], ['CA', 'canada-post'],
  ['CH', 'swiss-post'], ['CN', 'china-post'], ['CO', '4-72'], ['CU', 'correos-cuba'], ['CY', 'cyprus-post'], ['CZ', 'ceska-posta'], ['DE', 'dhl'], ['DK', 'postnord'], ['DZ', 'algerie-poste'],
  ['EE', 'omniva'], ['EG', 'egypt-post'], ['ES', 'correos-spain'], ['FI', 'posti'], ['FO', 'posta-faroe'], ['FR', 'la-poste'],
  ['GB', 'royal-mail'], ['GR', 'elta'], ['HR', 'hrvatska-posta'], ['HU', 'magyar-posta'], ['ID', 'pos-indonesia'], ['IE', 'an-post'], ['IL', 'israel-post'], ['IS', 'posturinn'],
  ['IT', 'poste-italiane'], ['JO', 'jordan-post'], ['JP', 'japan-post'], ['KE', 'posta-kenya'], ['KG', 'kyrgyz-post'], ['LT', 'lietuvos-pastas'],
  ['LU', 'post-luxembourg'], ['LV', 'latvijas-pasts'], ['MA', 'barid-al-maghrib'], ['MD', 'posta-moldovei'], ['MK', 'posta-north-macedonia'], ['MT', 'maltapost'],
  ['NL', 'spring-gds'],
  ['NO', 'bring-posten'], ['NZ', 'nz-post'], ['PE', 'serpost'], ['PH', 'phlpost'], ['PK', 'pakistan-post'], ['PL', 'poczta-polska'], ['PT', 'ctt'], ['QA', 'qatar-post'], ['RO', 'posta-romana'], ['RS', 'posta-srbije'],
  ['SA', 'saudi-post'], ['SE', 'postnord'], ['SI', 'posta-slovenije'], ['SK', 'slovenska-posta'], ['SV', 'correos-el-salvador'], ['TW', 'chunghwa-post'], ['UA', 'ukrposhta'],
  ...(['GP', 'MQ', 'GF', 'RE', 'YT', 'PM', 'BL', 'MF', 'MC'] as const).map((place) => [place, 'la-poste'] as const),
  ...(['PR', 'VI', 'GU', 'AS', 'MP'] as const).map((place) => [place, 'usps'] as const),
  ['US', 'usps'], ['UY', 'correo-uruguayo'], ['UZ', 'uzbekistan-post'], ['ZA', 'south-african-post-office'],
]);
let englishCountries: Intl.DisplayNames | undefined;
const englishName = (code: string) => (englishCountries ??= new Intl.DisplayNames(['en'], { type: 'region' })).of(code);
// Deprecated codes carry their successor's name, so fold them into it ("FX" is France).
const currentRegion = (code: string) => new Intl.Locale(`und-${code}`).region ?? code;
// Every region's English name, plus the common short forms, by name key; built on first use.
let countryCodes: ReadonlyMap<string, string> | undefined;
const countryNameCodes = () => countryCodes ??= new Map([
  ...Array.from({ length: 26 * 26 }, (_, index) =>
    String.fromCharCode(65 + Math.floor(index / 26), 65 + (index % 26)))
    .map((code) => [key(englishName(code) ?? ''), currentRegion(code)] as const)
    .filter(([name, code]) => name !== '' && name !== code.toLowerCase()),
  ['uk', 'GB'], ['usa', 'US'],
]);

/** Accept ISO codes or exact English country names supplied by a provider. */
export function nationalPostCandidate(country: unknown): CarrierId | undefined {
  if (typeof country !== 'string') return undefined;
  const value = country.trim().toUpperCase();
  const direct = NATIONAL_POSTS.get(value);
  if (direct) return direct;
  return [...NATIONAL_POSTS].find(([code]) => englishName(code)?.toUpperCase() === value)?.[1];
}

function catalogCarrier(normalized: string): string | undefined {
  if (AMBIGUOUS_CARRIER_BRANDS.includes(normalized)) return undefined;
  if (Object.hasOwn(CARRIER_NAME_ALIASES, normalized)) return CARRIER_NAME_ALIASES[normalized];
  const matches = carriersNamed().get(normalized);
  return matches?.size === 1 ? [...matches][0] : undefined;
}

// A letter of a script other than Latin: Japanese, Korean, Chinese, Cyrillic, Arabic, Thai…
const OTHER_SCRIPT = /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u;

/**
 * "Seino (西濃運輸)", "로젠택배 (Logen)": 17TRACK writes many carriers' names in Latin letters and in their own
 * script, one of them in brackets. The carrier both halves name, when they name the same one. One half alone can
 * be another company's short name, as "TSL" beside "天胜国际", so a half the catalog knows does not suffice.
 */
function sameInBothScripts(name: string): string | undefined {
  const pair = /^([^()]+?)\s*\(([^()]+)\)$/u.exec(name.trim());
  if (!pair) return undefined;
  const [, first = '', second = ''] = pair;
  const latin = (half: string) => /\p{Script=Latin}/u.test(half) && !OTHER_SCRIPT.test(half);
  if (!(latin(first) && OTHER_SCRIPT.test(second)) && !(OTHER_SCRIPT.test(first) && latin(second))) return undefined;
  const carrier = catalogCarrier(key(first));
  return carrier && carrier === catalogCarrier(key(second)) ? carrier : undefined;
}

/** "Chronopost France", "Royal Mail (UK)": the name before a trailing country, and its ISO code. */
function countryQualified(name: string): { base: string; country: string } | undefined {
  const words = name.replace(/[()]/g, ' ').trim().split(/\s+/);
  for (let size = Math.min(3, words.length - 1); size > 0; size--) {
    const tail = words.slice(-size).join(' ');
    const country = countryNameCodes().get(key(tail))
      ?? (/^[A-Z]{2}$/.test(tail) && englishName(tail) !== tail ? currentRegion(tail) : undefined);
    if (country) return { base: words.slice(0, -size).join(' '), country };
  }
  return undefined;
}

/**
 * A brand's one network in a country ("GLS (FR)"). None when a network of the
 * brand works worldwide, as DHL Express does, or several share the country.
 */
function brandNetwork(brand: string, country: string): string | undefined {
  const ids = brandCarrierIds(brand);
  if (ids.some((id) => GROUP_LOOKUP_BRANDS.includes(carrierBrand(id) ?? ''))) return undefined;
  const networks = ids.map((id) => [id, CARRIER_DEFINITIONS[id as CarrierId].countries ?? []] as const);
  if (networks.some(([, countries]) => !countries.length)) return undefined;
  const local = networks.filter(([, countries]) => countries.includes(country));
  return local.length === 1 ? local[0]![0] : undefined;
}

/** "DPD (FR)": a brand with several networks named with a country, and that country's ISO code. */
export function brandNameCountry(name: string): { brand: string; country: string } | undefined {
  const qualified = countryQualified(name);
  return qualified && brandCarrierIds(qualified.base).length ? { brand: qualified.base, country: qualified.country } : undefined;
}

/** A name is only a lookup hint; the destination adapter still has to verify the parcel. */
export function carrierIdFromName(name: string): string | undefined {
  const exact = catalogCarrier(key(name)) ?? sameInBothScripts(name);
  if (exact) return exact;
  // The carrier's own country names the same carrier; another country can be a
  // different company under the brand, and a multi-zone country cannot tell. A
  // brand with several networks names its network there. A carrier whose scans
  // are instants keeps no clock of its country, so its home country decides.
  const qualified = countryQualified(name);
  const carrier = qualified && (catalogCarrier(key(qualified.base)) ?? brandNetwork(qualified.base, qualified.country));
  const zone = qualified && countryTimeZone(qualified.country);
  const definition = carrier ? CARRIER_DEFINITIONS[carrier as CarrierId] : undefined;
  return carrier && zone && (definition?.timezone === zone || definition?.countries?.[0] === qualified.country)
    ? carrier : undefined;
}

/**
 * Whether a reported carrier name is already in the catalog: a carrier or alias,
 * another network of a brand that has several ("DHL Express", "GLS Italy"), one
 * of those followed by a country, or a carrier named in two scripts ("Seino
 * (西濃運輸)"). A name it does not know is a carrier new to us or a feed
 * (`isCarrierFeedName`).
 */
export function isKnownCarrierName(name: string): boolean {
  const qualified = countryQualified(name);
  return [key(name), ...(qualified ? [key(qualified.base)] : [])].some((candidate) =>
    knownNames().has(candidate) || NETWORK_BRANDS.some((brand) => candidate.startsWith(brand)))
    || sameInBothScripts(name) !== undefined;
}

/**
 * Whether a reported name is a bare brand the catalog cannot pin to one carrier
 * ("CTT", "Cirro", "GLS"): it names one of several networks, or a carrier
 * outside the catalog, and only the number can tell which.
 */
export function isAmbiguousBrandName(name: string): boolean {
  return AMBIGUOUS_CARRIER_BRANDS.includes(key(name));
}

/**
 * Whether a reported name is the postal union's shared feed ("UPU", "Universal
 * Postal Union", "Global Track & Trace"). The feed relays every postal operator's scans and names no
 * carrier: it has no catalog id and is not a known carrier name, so a reply
 * that names only the feed says nothing about whose parcel it is.
 */
export function isCarrierFeedName(name: string): boolean {
  return FEED_NAMES.includes(key(name));
}

/**
 * The single clock of the country after a known carrier or brand network
 * ("DPD UK", "GLS Italy", "DHL Parcel Netherlands"), for scans that carry no
 * zone of their own. A zone only, never a carrier. Null for a country with
 * several zones and for names new to the catalog, whose last word need not be
 * a place. The name can be a branch rather than where the scan happened
 * ("Cainiao (China)"), so a scan's own location comes first.
 */
export function carrierNameCountryZone(name: string): string | null {
  const qualified = countryQualified(name);
  return qualified && isKnownCarrierName(name) ? countryTimeZone(qualified.country) : null;
}

/**
 * The catalog networks of a brand named bare or as a group ("DPD", "DPD
 * Group", "GLS", "Hermes"): every carrier whose id is the brand or starts with
 * it and a dash. Empty for other names. The name alone cannot say which
 * network it means; only the tracking number can narrow it.
 */
export function brandCarrierIds(name: string): string[] {
  const normalized = key(name);
  const brand = NETWORK_BRANDS.find((candidate) => normalized === candidate || normalized === `${candidate}group`);
  if (!brand) return [];
  return Object.keys(CARRIER_DEFINITIONS).filter((id) => carrierBrand(id) === brand);
}

/**
 * The catalog zones of a brand's networks (`brandCarrierIds`). The name cannot
 * say which network scanned, so use them only when they all read the scan's
 * clock as one instant (`sharedClockZone`). Empty for other names, and when
 * any network has no local clock (DHL, whose eCommerce network is UTC). The
 * set follows the catalog: a new network of a brand on another clock turns the
 * brand's zone off, which moves the stored instants, and so the event ids, of
 * that brand's past scans.
 */
export function brandTimeZones(name: string): string[] {
  const zones = brandCarrierIds(name).map((id) => carrierTimezone(id));
  return zones.includes('UTC') ? [] : [...new Set(zones)];
}

/**
 * Known portal hosts only. This identifies a lookup hint; it never follows the
 * URL. With `byPath`, a rule limited to some paths of its host covers only
 * those paths, and one there that reads the link's number from its query names
 * the carrier: FedEx's worldwide tracking link holds FedEx Poland's thirteen digits.
 */
function carriersFromUrl(raw: string, byPath: boolean): string[] {
  let url: URL;
  let query: string;
  try { url = new URL(raw); query = decodeURIComponent(url.search.slice(1)); } catch { return []; }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return [];
  // Arrival notices also use the Swiss Post homepage instead of its tracking subdomain.
  if (['post.ch', 'www.post.ch'].includes(url.hostname)) return ['swiss-post'];
  // A link no carrier owns names no partner by its path.
  const rules = trackingLinkRules().filter((rule) => rule.domains.some((domain) => matchesDomain(url.hostname, domain))
    && (!byPath || ((!rule.pathPattern || rule.pathPattern.test(url.pathname)) && rule.carrier !== 'unknown')));
  if (!byPath) return [...new Set(rules.map((rule) => rule.carrier))];
  // A rule that reads its number from the query covers a link without one only when no other rule does.
  const reading = rules.filter((rule) => rule.query?.test(query));
  const others = rules.filter((rule) => !rule.query);
  const covering = reading.length ? reading : others.length ? others : rules;
  return [...new Set(covering.map((rule) => rule.carrier))];
}

/**
 * Reconcile a structured partner name and optional official link, without
 * country guesses. A named partner stands unless its link is on another
 * carrier's host: partners often give a home page, not a tracking path. Only a
 * link without a name uses the path to choose among the carriers of its host.
 */
export function carrierIdFromPartner(name: string, url = ''): string | undefined {
  const named = carrierIdFromName(name);
  if (named) {
    const hosted = carriersFromUrl(url, false);
    return !hosted.length || hosted.includes(named) ? named : undefined;
  }
  const linked = carriersFromUrl(url, true);
  return linked.length === 1 ? linked[0] : undefined;
}

/**
 * The carriers whose portals are on a partner site's host, whatever its path: a
 * partner's home page names its carrier or its brand's networks, and only the
 * number can choose among them. A site written without its scheme
 * ("www.dhl.de") is read as an https one.
 */
export function carrierIdsFromPartnerSite(site: string): string[] {
  const raw = site.trim();
  if (!raw) return [];
  return carriersFromUrl(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`, false);
}

/** Retain ambiguity so weaker hints cannot override conflicting partner links. */
export function carrierIdsFromPartnerLinks(descriptions: (string | null | undefined)[], origin: string): string[] {
  const candidates = new Set(descriptions.flatMap((description) =>
    [...String(description ?? '').matchAll(/https?:\/\/[^\s<>"')]+/gi)]
      .flatMap(([url]) => carriersFromUrl(url, true)).filter((carrier) => carrier !== origin),
  ));
  return [...candidates];
}

/** An unambiguous partner link in carrier wording may propose one confirmation lookup. */
export function carrierIdFromPartnerLinks(descriptions: (string | null | undefined)[], origin: string): string | undefined {
  const candidates = carrierIdsFromPartnerLinks(descriptions, origin);
  return candidates.length === 1 ? candidates[0] : undefined;
}
