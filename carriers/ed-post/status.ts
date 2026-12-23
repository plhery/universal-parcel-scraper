import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

export const ENTRIES: readonly { readonly code?: string; readonly wording: string; readonly stage: string | null }[] = statuses.entries;
const WORDINGS = statusWordings(ENTRIES);

// The booked flight's departure names its day: "Estimated flight departure time (ETD: 11：23)". The day becomes an ellipsis.
const ETD = /^(estimated flight departure time \(etd\s*[:：]\s*)[^)]*\)$/;

const key = (wording: string): string => wording.replace(ETD, '$1…)');

// J&T Express Brazil's scans the tracker copies on the line into Brazil, each naming its city, branch, courier or
// signee in its own words: the courier's name comes glued to the words around it ("J&T courierA****sDelivering，").
const JT_BRAZIL: readonly (readonly [RegExp, Stage])[] = [
  [/^(?:【[^【】]{1,80}】){1,2}your j&t courier.{0,80}?picked up\s*[。.]/, 'in_transit'],
  [/^【[^【】]{1,80}】(?:departed【[^【】]{1,80}】shipped for【[^【】]{1,80}】|arrival【[^【】]{1,80}】)$/, 'in_transit'],
  [/^(?:【[^【】]{1,80}】){1,2}j&t courier.{0,80}?delivering\s*[，,]/, 'out_for_delivery'],
  [/^【[^【】]{1,80}】rec+eived\s*[！!]\s*rec+eived by\s*【[^【】]{0,80}】/, 'delivered'],
];

/**
 * The stage ED POST's map gives a row, by its `normalizeStatusWording` wording, or J&T Express Brazil's copied scan
 * by its words around the names. A row's kind code decides nothing.
 */
export function edPostStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.stage(key(wording)) ?? JT_BRAZIL.find(([pattern]) => pattern.test(wording))?.[1];
}

/** The English the adapter shows for a row the forwarder words only in Chinese. */
export function edPostEnglish(_code: string | null, wording: string): string | undefined {
  return WORDINGS.english(wording);
}

/**
 * Whether a row, by its `normalizeStatusWording` wording, is one the map lists without a stage: the booked flight's
 * departure, or the recipient's choice of a neighbour DHL may leave the parcel with. Neither moves the parcel, so it
 * keeps the stage of the scan before it.
 */
export const isEdPostNotice = (wording: string): boolean => WORDINGS.unstaged(key(wording));

const NOTICE_NOTE = 'A forecast or a delivery preference, not a movement: the parcel keeps the stage of the scan before it.';

export const statusMap: CarrierStatusMap = { stage: edPostStage, gaps: [],
  gapNote: (_code, wording) => (isEdPostNotice(wording) ? NOTICE_NOTE : undefined) };

// DHL's sentences the tracker copies on the line into Germany, on DHL's wall clock, and those from Germany before
// the parcel leaves for another destination country.
const DHL_SENTENCE = /^(?:the (?:international )?shipment\b|the instruction data for this shipment\b|a preferred neighbour was designated\b)/i;
const DHL_GERMAN_ROW = /^the instruction data\b|\b(?:of origin|export parcel center|transported to the destination country)\b/i;
// GOFO's label row the tracker copies on the line into the Netherlands, on GOFO's wall clock.
const GOFO_ROW = /^shipment not yet received or processed$/i;

/** Whether a row is one the tracker copies from DHL, on DHL's wall clock. */
export const isEdPostDhlRow = (wording: string): boolean => DHL_SENTENCE.test(wording.trim());
/** Whether a DHL row is one from Germany, before the parcel leaves for the destination country. */
export const isEdPostDhlGermanRow = (wording: string): boolean => DHL_GERMAN_ROW.test(wording);
// The status the tracker glues to the end of a row it copies from the delivery carrier: DHL's "…to DHLtransit", J&T
// Express Brazil's "【…】Arrival【…】transit" and "Package present in Braziltransit". None of the forwarder's own
// wordings ends so.
const GLUED_STATUS = /(?<=\S)transit$/i;

/** A row's wording without the status the tracker glues to the rows it copies from the delivery carrier. */
export const withoutGluedStatus = (content: string): string => content.replace(GLUED_STATUS, '');

// J&T Express Brazil's rows on the way into Brazil, as its own tracker and the lines it serves word them. The tracker
// can write a lost letter as a question mark.
const JT_BRAZIL_IMPORT = /^(?:pacote pre alertado para o destino|iniciado o processo de desembara.o aduaneiro|revis.o de tributo conclu.da - remessa liberad[ao]|package present in brazil|a remessa foi desembara.ada pela aduana)$/;

/** Whether a row is one the tracker copies from J&T Express Brazil. */
export function isEdPostBrazilRow(content: string): boolean {
  const wording = normalizeStatusWording(withoutGluedStatus(content));
  return JT_BRAZIL_IMPORT.test(wording) || JT_BRAZIL.some(([pattern]) => pattern.test(wording));
}

// J&T Express Brazil's rows start with their city: "【Guarulhos】Arrival【SP GRU】".
const JT_BRAZIL_CITY = /^\s*【([^【】]+)】/;
// The letters GBK loses in a city's name, in the two words most of those names have: "S?o Jo?o de Meriti", which the
// shared cleaning writes "S o Jo o de Meriti" in the row's words.
const CITY_LETTERS: readonly (readonly [RegExp, string])[] = [[/\bS[? ]o\b/g, 'São'], [/\bJo[? ]o\b/g, 'João']];

/** The city a J&T Express Brazil row starts with, or nothing when its name still lacks a letter. */
export function jtBrazilCity(content: string): string {
  const named = isEdPostBrazilRow(content) ? JT_BRAZIL_CITY.exec(content)?.[1] ?? '' : '';
  const city = CITY_LETTERS.reduce((name, [lost, word]) => name.replace(lost, word), named);
  return city.includes('?') ? '' : city;
}

/** Whether a row is one the tracker copies from the delivery carrier, on that carrier's wall clock. */
export const isEdPostCopiedRow = (wording: string): boolean => isEdPostDhlRow(wording) || GOFO_ROW.test(wording.trim());
