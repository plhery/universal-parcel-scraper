/**
 * Which carriers recognition asks about an ambiguous number.
 *
 * What it is: the ranked candidates whose adapter can cheaply say whether it
 * knows a number. The detect route and routing ask them; the Add sheets name
 * them while the answer is on its way.
 * What it is not: no provider I/O. Asking the carriers is the server's job
 * (`src/server/carrierRecognition.ts`).
 */
import { CARRIER_RECOGNITION_RANKS } from '../../generated/recognition.js';
import type { CarrierId } from '../../generated/catalog.js';
import { CHECKSUMS } from '../detection/checksums.js';
import { detectCarrierMatch } from '../detection/detect.js';
import { normalizeTrackingNumber } from '../detection/normalize.js';
import { repairedWaybills } from '../detection/letterRepairs.js';
import { isBankAccountNumber } from '../detection/bankAccount.js';
import { isPhoneNumber } from '../detection/phone.js';
import { plainNumber } from '../detection/plainText.js';
import { restsOnCheckDigit, ruleFits } from '../detection/rules.js';
import { CARRIER_DEFINITIONS, carrierAdapter, isAutomaticCarrier, requiredRequirements } from './definitions.js';
import { carrierBrand, GROUP_LOOKUP_BRANDS, SHARED_NUMBER_BRANDS } from './networks.js';
import { followsPartnerShape } from './origins.js';
import type { CarrierInputField } from './types.js';

/** Carriers asked at once. */
export const MAX_RECOGNITIONS = 5;

export interface RecognitionCandidate {
  carrier: string;
  /** The first input the carrier needs before it can track, if any. */
  needsInput: CarrierInputField | null;
  /** A preferred detection rule backs it with number evidence, or the network of its brand the number comes from. */
  preferred: boolean;
  /**
   * When its preference rests on a check digit alone, its rule taking any run
   * of digits of its length: the other candidates whose own check digit passes.
   */
  checkDigitPeers?: string[];
  /**
   * The caller's country hint is the carrier's home country, or one it also
   * serves. Absent without a hint or a match.
   */
  countryMatch?: 'home' | 'served';
  /**
   * The carrier's numbers are runs other carriers print elsewhere, and the country hint
   * names no country it serves, or there is none: one reason a candidate is `lastResort`.
   */
  outsideCountry?: true;
  /**
   * Ask it only once every other candidate has missed the number, never beside them: it is
   * `outsideCountry`, or only `lastResort` rules offer it the number. These candidates come last.
   */
  lastResort?: true;
  /**
   * It numbers its own parcels but also follows some from the sender under this number, which their
   * delivery carrier issues. `followsPartnerNumbers` names the carriers that do so for any number.
   */
  origin?: true;
  /**
   * No carrier takes the number as typed, and its adapter asks about this waybill instead, one letter
   * slip away (`repairedWaybills`). `of` counts the waybills the number may stand for: only one its
   * own tracker alone knows is an answer.
   */
  repaired?: { number: string; of: number };
}

export interface RecognitionOptions {
  hint?: string;
  skip?: (carrier: string) => boolean;
  phase?: 'http' | 'browser';
  /**
   * A caller's country orders the queries, and settles between one brand's
   * networks that all know the number. It never confirms a carrier.
   */
  countryHint?: string | null;
  /** Caller-owned aggregate scores; larger finite, nonnegative values run first. */
  priorities?: Readonly<Record<string, number>>;
  /**
   * Over HTTP, also offer the forwarders of waybills one letter slip away from a number no rule takes
   * (`RecognitionCandidate.repaired`). A guess to ask, not to name to a reader. Default false.
   */
  repairs?: boolean;
}

/** A coarse whole-number shape, with no identifier characters retained. */
export function recognitionNumberShape(number: string): string | undefined {
  const normalized = normalizeTrackingNumber(number);
  if (!/^[A-Z0-9]{4,40}$/.test(normalized)) return undefined;
  return normalized.match(/[A-Z]+|[0-9]+/g)!
    .map((run) => `${/^[0-9]/.test(run) ? 'D' : 'A'}${run.length}`).join('');
}

/** Whether the rule that offered a carrier for this number passed a check digit, and backs it with nothing more. */
function checkDigit(carrier: string, normalized: string, printed: string): 'passes' | 'backs' | undefined {
  const rule = CARRIER_DEFINITIONS[carrier as CarrierId]?.detectionRules.find((candidate) =>
    ruleFits(candidate, normalized, printed)
    && (!candidate.checksum || CHECKSUMS[candidate.checksum](normalized)));
  if (rule?.checksum === undefined) return undefined;
  return rule.preferred && restsOnCheckDigit(rule) ? 'backs' : 'passes';
}

interface RecognitionTables {
  browserRanks: Readonly<Record<string, number | undefined>>;
  patterns: ReadonlyMap<string, RegExp>;
  browserPatterns: ReadonlyMap<string, RegExp>;
}
// The browser phase's ranks and both phases' number patterns, compiled when recognition first runs.
let recognitionTables: RecognitionTables | undefined;
const tables = (): RecognitionTables => recognitionTables ??= {
  browserRanks: Object.fromEntries(
    Object.entries(CARRIER_DEFINITIONS).map(([id, definition]) => [id, definition.tracking.browserRecognitionRank])),
  patterns: new Map(Object.entries(CARRIER_DEFINITIONS)
    .flatMap(([id, { tracking }]) => tracking.recognitionPattern === undefined ? [] : [[id, new RegExp(tracking.recognitionPattern)] as const])),
  browserPatterns: new Map(Object.entries(CARRIER_DEFINITIONS)
    .flatMap(([id, { tracking }]) => tracking.browserRecognitionPattern === undefined ? []
      : [[id, new RegExp(tracking.browserRecognitionPattern)] as const])),
};

/** The carriers of the waybills the number may stand for, most popular first. */
function repairedCandidates(number: string, skip?: (carrier: string) => boolean): RecognitionCandidate[] {
  const read = repairedWaybills(number);
  return read.filter(({ carrier }) => !skip?.(carrier))
    .sort((left, right) => (CARRIER_RECOGNITION_RANKS[right.carrier] ?? 0) - (CARRIER_RECOGNITION_RANKS[left.carrier] ?? 0))
    .map(({ carrier, number: whole }) => ({ carrier, needsInput: requiredRequirements(carrier, whole)[0]?.field ?? null,
      preferred: false, repaired: { number: whole, of: read.length } }));
}

/**
 * The low-confidence candidates worth asking, best first: the carrier a
 * universal provider named, then the ones number evidence backs, then the
 * country hint, caller-owned priorities, a passing check digit and the
 * catalog's popularity rank. These hints only order existing candidates. HTTP is the default; `phase: 'browser'` selects
 * the separate opt-in browser catalog. A high-confidence dedicated carrier needs no recognition; the
 * unknown postal carrier still needs a direct carrier to confirm it, and so does a carrier
 * without a tracker of its own beside one whose preferred rule fits the number. A carrier whose catalog
 * entry names the numbers its HTTP recognition answers is asked only about those.
 */
export function recognitionCandidates(
  number: string,
  options: RecognitionOptions = {},
): RecognitionCandidate[] {
  // A mobile number of the caller's country is no carrier's to confirm, nor is a bank account.
  if (isPhoneNumber(number, options.countryHint) || isBankAccountNumber(number)) return [];
  const detected = detectCarrierMatch(number);
  if (detected.carrier === 'unknown' && detected.candidates.length === 0) {
    return options.repairs && options.phase !== 'browser' ? repairedCandidates(number, options.skip) : [];
  }
  const unknownPostalCarrier = detected.carrier === 'intl-post';
  // A carrier that only universal providers track, or that shows its parcels only
  // on its own site, names its own numbers, but a carrier carrying some of them
  // under that number can still know one: DHLink, on four of Juxi Express's lines,
  // and GOFO France, of Hipobuy's parcels.
  const untrackedIssuer = detected.confidence === 'high' && !unknownPostalCarrier
    && ['universal', null].includes(carrierAdapter(detected.carrier));
  if (detected.confidence !== 'low' && !unknownPostalCarrier && !untrackedIssuer) return [];
  // The high-confidence S10 fallback hides low-confidence carrier rules from
  // detection. Recover those candidates without assigning the issuer's
  // postal carrier as the deliverer: each candidate must confirm this number.
  // intl-post already checked the S10 checksum, so only S10 or shape-only rules
  // can contribute here. Beside an untracked issuer, only a preferred rule
  // that names the layout without a check digit does: a carrier that carries
  // such parcels, not one whose check a number passes by chance (Magyar
  // Posta's domestic parcels beside Pargo's PAR numbers).
  const normalized = normalizeTrackingNumber(number);
  const printed = plainNumber(number).trim().toUpperCase();
  const hiddenMatches = unknownPostalCarrier || untrackedIssuer ? Object.entries(CARRIER_DEFINITIONS)
    .flatMap(([carrier, definition]) => {
      if (carrier === detected.carrier) return [];
      const rule = definition.detectionRules.find((candidate) => candidate.confidence === 'low'
        && (unknownPostalCarrier ? !candidate.checksum || candidate.checksum === 's10'
          : candidate.preferred === true && !candidate.checksum)
        && ruleFits(candidate, normalized, printed));
      return rule ? [{ carrier, preferred: rule.preferred === true }] : [];
    }) : [];
  const recovered = unknownPostalCarrier || untrackedIssuer;
  const candidates: readonly string[] = recovered ? hiddenMatches.map(({ carrier }) => carrier) : detected.candidates;
  const preferred: readonly string[] = recovered
    ? hiddenMatches.filter((match) => match.preferred).map(({ carrier }) => carrier) : detected.preferred;
  const { browserRanks, patterns: httpPatterns, browserPatterns } = tables();
  const ranks = options.phase === 'browser' ? browserRanks : CARRIER_RECOGNITION_RANKS;
  const patterns = options.phase === 'browser' ? browserPatterns : httpPatterns;
  // A carrier the number points to but that cannot be asked about it keeps its
  // brand's other networks out when they share one lookup: DPD's guest API also
  // answers for DPD France's own parcels, which only DPD France's trace page
  // reads, and would file one under DPD Switzerland. So does one asked about a
  // layout it issues itself (the numbers its browser lookup is worth), which reads
  // that lookup for its brand: DPD France reads which unit sent the parcel.
  const groupLookup = (carrier: string) => GROUP_LOOKUP_BRANDS.includes(carrierBrand(carrier) ?? '');
  const leading = new Set(preferred.filter((carrier) => groupLookup(carrier) && ranks[carrier] !== undefined
    && patterns.get(carrier)?.test(normalized) !== false && browserPatterns.get(carrier)?.test(normalized) === true));
  const shadowed = new Set(preferred
    .filter((carrier) => ranks[carrier] === undefined || leading.has(carrier)
      || (groupLookup(carrier) && patterns.get(carrier)?.test(normalized) === false))
    .map((carrier) => carrierBrand(carrier)).filter(Boolean));
  const country = options.countryHint?.trim().toUpperCase();
  const countryScore = (carrier: string) => {
    if (!country || !/^[A-Z]{2}$/.test(country)) return 0;
    const countries = CARRIER_DEFINITIONS[carrier as CarrierId]?.countries ?? [];
    return countries[0] === country ? 2 : countries.includes(country) ? 1 : 0;
  };
  const priorityScore = (carrier: string) => {
    const priority = options.priorities?.[carrier];
    return typeof priority === 'number' && Number.isFinite(priority) && priority >= 0 ? priority : 0;
  };
  // A carrier whose recognition answers fewer numbers than its rules offer is
  // only suggested for the rest: Saia's reply cannot bind a twelfth digit.
  // A carrier whose numbers are bare runs of digits that carriers elsewhere print too is
  // asked about such a run outside its own countries, or without a country hint, only once the
  // others have missed it (`outsideCountry`): Coordinadora's eleven digits are GLS's abroad.
  // Paquetexpress's guías, letters and digits, are asked whatever the country.
  // A rule can keep its carrier to its countries too: SHEIN prints its package number on
  // parcels Paack and Ecoscooting deliver in Spain and on parcels carriers elsewhere deliver.
  // A rule too weak to ask its carrier beside the others makes it a last resort wherever the
  // lookup comes from: TNT France's sixteen digits from 17 or 18 sit among Vinted Go's.
  // A rule can keep its carrier to lookups from its countries, or to a provider naming it, altogether:
  // myDPD knows the parcels other DPD depots send to Austria, but challenges asks about other lookups'
  // numbers, and a national carrier's bare run of digits from elsewhere is another carrier's.
  const bareRun = /^\d+$/.test(normalized);
  const offeredOnlyBy = (carrier: string, flag: 'servedCountriesOnly' | 'servedCountryLookupsOnly' | 'lastResort') => {
    const fitting = (CARRIER_DEFINITIONS[carrier as CarrierId]?.detectionRules ?? [])
      .filter((rule) => ruleFits(rule, normalized, printed));
    return fitting.length > 0 && fitting.every((rule) => rule[flag] === true);
  };
  const outside = (carrier: string) => {
    if (countryScore(carrier) > 0) return false;
    if (CARRIER_DEFINITIONS[carrier as CarrierId]?.tracking.recognitionServedCountriesOnly && bareRun) return true;
    return Boolean(country && /^[A-Z]{2}$/.test(country) && offeredOnlyBy(carrier, 'servedCountriesOnly'));
  };
  // A browser lookup is costly: a carrier names the numbers worth one (DPD France its own layouts, not every run of digits).
  const answers = (carrier: string) => patterns.get(carrier)?.test(normalized) ?? true;
  const asked = candidates.filter((carrier) => ranks[carrier] !== undefined && isAutomaticCarrier(carrier)
    && carrierAdapter(carrier) !== 'universal' && answers(carrier) && (leading.has(carrier) || !shadowed.has(carrierBrand(carrier)))
    && (countryScore(carrier) > 0 || carrier === options.hint || !offeredOnlyBy(carrier, 'servedCountryLookupsOnly')) && !options.skip?.(carrier));
  const outsiders = new Set(asked.filter(outside));
  const lastResort = new Set(asked.filter((carrier) => outsiders.has(carrier) || offeredOnlyBy(carrier, 'lastResort')));
  const checks = new Map(asked.map((carrier) => [carrier, checkDigit(carrier, normalized, printed)]));
  // A check digit other candidates' numbers pass too tells them apart from the rest, not from each other.
  const peers = (carrier: string) => checks.get(carrier) === 'backs'
    ? asked.filter((other) => other !== carrier && checks.get(other)) : [];
  // A rule can prefer the network a parcel comes from while the caller's own knows it too.
  const preferredBrands = new Set(preferred.map(carrierBrand).filter((brand) => brand && SHARED_NUMBER_BRANDS.includes(brand)));
  const backed = (carrier: string) => preferred.includes(carrier)
    || (bareRun && countryScore(carrier) === 2 && preferredBrands.has(carrierBrand(carrier)));
  const score = (carrier: string) => [
    lastResort.has(carrier) ? 0 : 1,
    carrier === options.hint ? 1 : 0,
    backed(carrier) ? 1 : 0,
    countryScore(carrier),
    priorityScore(carrier),
    checks.get(carrier) ? 1 : 0,
    ranks[carrier] ?? 0,
  ];
  return asked
    .map((carrier) => ({ carrier, score: score(carrier) }))
    // Array#sort is stable: equal scores keep the catalog order.
    .sort((left, right) => {
      for (let index = 0; index < left.score.length; index++) {
        const difference = right.score[index]! - left.score[index]!;
        if (difference) return difference;
      }
      return 0;
    })
    .map(({ carrier, score: [, , , match] }): RecognitionCandidate => {
      const shared = peers(carrier);
      return {
        carrier,
        needsInput: requiredRequirements(carrier, number)[0]?.field ?? null,
        preferred: backed(carrier),
        ...(shared.length ? { checkDigitPeers: shared } : {}),
        ...(match ? { countryMatch: match === 2 ? 'home' : 'served' } : {}),
        ...(outsiders.has(carrier) ? { outsideCountry: true as const } : {}),
        ...(lastResort.has(carrier) ? { lastResort: true as const } : {}),
        ...(followsPartnerShape(carrier, normalized) ? { origin: true as const } : {}),
      };
    }).filter((candidate) => options.phase !== 'browser' || !candidate.needsInput);
}

/**
 * The carriers the detect route asks first about a number, best first; empty when none can
 * answer. Last resorts never are: they come once everything else has missed.
 */
export function recognitionAskedCarriers(number: string, options: RecognitionOptions = {}): string[] {
  return recognitionCandidates(number, options).filter((candidate) => !candidate.lastResort)
    .slice(0, MAX_RECOGNITIONS).map(({ carrier }) => carrier);
}
