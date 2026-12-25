/**
 * English for scans a carrier words only in another language. An entry of the
 * carrier's `statuses.json` can give its wording an `english` the adapter shows
 * instead. The map still stages a scan by the carrier's wording, and answers
 * the English too; a scan shown in English takes over the row stored in the
 * carrier's wording.
 */
import type { SameInstantIdentityPolicy, SameInstantScan } from '../catalog/eventIdentity.js';
import type { Stage } from '../../generated/catalog.js';
import { normalizeStatusWording } from './statusMap.js';

/** A `statuses.json` entry, as far as its wording, stage and English go. */
export interface WordedStatus {
  readonly wording: string;
  /** Null for a wording the map lists on purpose without a stage. */
  readonly stage: string | null;
  readonly english?: string | null;
}

export interface StatusWordings {
  /** The stage of a wording in `normalizeStatusWording` form: the carrier's own, an entry's English, or its English half. */
  readonly stage: (wording: string) => Stage | undefined;
  /** The English an entry gives a wording in `normalizeStatusWording` form. */
  readonly english: (wording: string) => string | undefined;
  /** Whether an entry lists the wording, or its English, without a stage. */
  readonly unstaged: (wording: string) => boolean;
}

// A row in Chinese then in English, after a space, a slash, a comma or another stop, or in brackets: "航班落地，拆板中 Flight
// landing, dismantling board in progress", "航班已起飞（The flight has taken off）", in 【】 only a sentence with its full stop, as
// those name places; or in English then in Chinese, after a slash or in brackets: "Flight dispatched（航班已飞）".
const CHINESE_FIRST = /^[^a-z]*\p{Script=Han}[^a-z]*?(?:\s*[/,，;；。！]\s*|\s*)(?:(?<![【（(［[“"]\s*|\d)([a-z][^\p{Script=Han}]*)|[（(]\s*([a-z][^\p{Script=Han}]*?)\s*[）)]?|【([a-z][^\p{Script=Han}【】]*\.)】)$/iu;
const ENGLISH_FIRST = /^([a-z][^\p{Script=Han}/]*?)\s*(?:\/\s*[^a-z]*\p{Script=Han}[^a-z]*|[(（][^a-z]*\p{Script=Han}[^a-z]*[)）])$/iu;
// The companies the Chinese names, ahead of the English: "货物已交UPS/USPS,The goods have been delivered to UPS/USPS".
const NAMED_COMPANIES = /^[A-Z]{2,}[\w/]*[,，](?=[A-Z][a-z]+ )/;
// The airport's code that ends the Chinese half, "续飞 SYD Second leg has departed, continuing to SYD": the English names it again.
const CODE_BEFORE = /^([A-Z]{3}) (?=[A-Z][a-z].*\b\1\b)/;
const THREE_WORDS = /^[a-z]+(?:[^a-z]+[a-z]+){2}/i;
const TWO_WORDS = /^[a-z]+[^a-z]+[a-z]+/i;
// A town and its country after a Chinese row: "深圳集散中心 已收货, Sample Town, CN".
const PLACE_END = /, ?[a-z]{2}$/i;
const latinStops = (half: string): string => half.replace(/\s*，\s*/g, ', ').replace(/\s*：\s*/g, ': ').replace(/\s*（/g, ' (').replace(/）/g, ')');

/**
 * The English half of a row a line words in Chinese and in English, with Latin stops for its Chinese ones; undefined for
 * any other. After Chinese it has three words at least, or two in brackets, so a Chinese row naming a company ("货件信息已发送给
 * FedEx") stays whole.
 */
export function englishHalf(wording: string): string | undefined {
  const trimmed = wording.trim();
  const after = CHINESE_FIRST.exec(trimmed);
  const half = (after?.[1] ?? after?.[2] ?? after?.[3] ?? ENGLISH_FIRST.exec(trimmed)?.[1])?.trim()
    .replace(CODE_BEFORE, '').replace(NAMED_COMPANIES, '');
  if (!half || !(after && !after[2] ? THREE_WORDS : TWO_WORDS).test(half) || PLACE_END.test(half)) return undefined;
  // A bracket the Chinese opened, "已装柜(船名航次：EXAMPLE SHIP 014E)", is no translation; one of two the English opened and the
  // row closes once, "预计配载航班（Estimated flight departure time (ETD:May 3)", is its own.
  const open = half.split(/[（(]/).length - half.split(/[）)]/).length;
  return open < 0 ? undefined : latinStops(half) + (open > 0 && /[）)]$/.test(trimmed) ? ')' : '');
}

/** The entries in both languages again, each under its English half with its stage, for a map to answer the half its adapter shows. */
export const englishHalves = (entries: readonly WordedStatus[]): WordedStatus[] => entries.flatMap(({ wording, stage }) => {
  const half = englishHalf(wording);
  return half ? [{ wording: half, stage }] : [];
});

// One full stop at the end, not the last of an ellipsis.
const CLOSING_STOP = /(?<!\.)\.$/;

export function statusWordings(entries: readonly WordedStatus[]): StatusWordings {
  const stages = new Map<string, Stage | null>();
  const english = new Map<string, string>();
  for (const entry of entries) {
    stages.set(normalizeStatusWording(entry.wording), entry.stage as Stage | null);
    if (!entry.english) continue;
    english.set(normalizeStatusWording(entry.wording), entry.english);
    stages.set(normalizeStatusWording(entry.english), entry.stage as Stage | null);
  }
  // Results show the English half of a row in both languages: an entry's own words come before the half of another.
  for (const { wording, stage } of englishHalves(entries)) {
    const half = normalizeStatusWording(wording);
    if (!stages.has(half)) stages.set(half, stage as Stage | null);
  }
  // A tracker can write the same sentence with its closing full stop or without it, one row after the other: an entry
  // for either reads both. The English shown keeps to the wording as it was listed.
  const listed = (wording: string): Stage | null | undefined => {
    const own = stages.get(wording);
    if (own !== undefined) return own;
    return CLOSING_STOP.test(wording) ? stages.get(wording.replace(CLOSING_STOP, '')) : stages.get(`${wording}.`);
  };
  return { stage: (wording) => listed(wording) ?? undefined, english: (wording) => english.get(wording),
    unstaged: (wording) => listed(wording) === null };
}

/**
 * One scan in either wording: the English shows the other's wording translated,
 * at the same trimmed location, with provider codes that agree when both carry one.
 */
export function translatedScanPolicy(
  carrier: string,
  english: (wording: string) => string | undefined,
): SameInstantIdentityPolicy {
  const translated = (from: SameInstantScan, to: SameInstantScan) => {
    const shown = english(normalizeStatusWording(from.description));
    return shown !== undefined && normalizeStatusWording(shown) === normalizeStatusWording(to.description);
  };
  const matches = (incoming: SameInstantScan, stored: SameInstantScan) =>
    (translated(stored, incoming) || translated(incoming, stored))
    && incoming.location.trim() === stored.location.trim()
    && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode);
  return { sourceCarrierId: carrier, storedSources: [carrier], requireProviderCode: false, matchEachScan: true, matches };
}
