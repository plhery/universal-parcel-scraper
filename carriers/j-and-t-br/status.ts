import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
const STAGES: Readonly<Record<string, Stage>> = {
  // 110, 172 and 210 are worded "Em transferencia" like 50 and 90. 110 is J&T's problem scan (问题件扫描): its page line
  // states the problem (PROBLEM_LINES). 172 came after a 50; 210 came hours to a day before the collection
  // scan, 10, so J&T did not have the parcel yet: a record of the shipment, as transit once a scan moved it. 608, worded
  // the same, is J&T's pre-clearance scan (清关前) of a parcel from abroad: its line tells which step (CUSTOMS_LINES).
  '10': 'accepted', '50': 'in_transit', '90': 'in_transit', '92': 'in_transit', '110': 'exception', '172': 'in_transit', '210': 'registered',
  '608': 'customs',
  // "Em transferencia": the parcel transferred between centres.
  '630': 'in_transit', '680': 'in_transit',
  '94': 'out_for_delivery', '100': 'delivered',
};
export const jAndTBrStage = (code: string): Stage | undefined => STAGES[code];
const WORDINGS: ReadonlyMap<string, Stage> = new Map([
  ['retirou a encomenda', 'accepted'], ['Chegada da encomenda expressa', 'in_transit'],
  ['Saída da encomenda expressa', 'in_transit'], ['enviando a encomenda', 'out_for_delivery'],
].map(([wording, stage]) => [normalizeStatusWording(wording!), stage as Stage]));
/**
 * The tracking page's lines the parser keeps, without their bracketed city, centres and agency. Any other line, which
 * could name a recipient or a signer, gives way to J&T's status.
 */
/**
 * The lines of the pre-clearance scans, 608, which say more than their code: the destination's pre-alert, sent before
 * the flight, is transit; the clearance and its tax review are customs, until the release a later scan reports.
 */
const CUSTOMS_LINES: ReadonlyMap<string, Stage> = new Map([
  ['Pacote pre alertado para o destino', 'in_transit'], ['Iniciado o processo de desembaraço aduaneiro', 'customs'],
  ['Revisão de tributo concluída - Remessa liberado', 'customs'],
].map(([line, stage]) => [normalizeStatusWording(line!), stage as Stage]));
/**
 * The lines of the problem scans, 110, which say which problem J&T flagged: a failed delivery is a failed attempt, while a
 * failed collection from the sender, a problem in transfer and one on the way back keep the code's exception.
 */
const PROBLEM_LINES: ReadonlyMap<string, Stage> = new Map([
  ['Falha na entrega', 'failed_attempt'], ['Falha na coleta', 'exception'], ['Pedidos problemáticos na transferência', 'exception'],
  ['Retorno-Pedidos problemáticos na transferência', 'exception'], ['Retorno-Pedidos problemáticos de devolução', 'exception'],
].map(([line, stage]) => [normalizeStatusWording(line!), stage as Stage]));
const pageWording = (text: string): string => normalizeStatusWording(text.replace(/\[[^\]]*\]/g, ' '));
/** The stage a page line states whatever its scan's code says, or undefined when the code decides. */
export const jAndTBrLineStage = (text: string): Stage | undefined => CUSTOMS_LINES.get(pageWording(text)) ?? PROBLEM_LINES.get(pageWording(text));
const FAILED_COLLECTION = normalizeStatusWording('Falha na coleta');
/** The problem scan's line for a collection from the sender that failed. */
export const isJAndTBrFailedCollection = (text: string): boolean => pageWording(text) === FAILED_COLLECTION;
const PAGE_LINES = new Set([...['Seu entregador retirou a encomenda', 'Chegada da encomenda expressa', 'Saída da encomenda expressa',
  'Saída da encomenda expressa enviada para', 'O entregador está enviando a encomenda'].map(normalizeStatusWording),
...CUSTOMS_LINES.keys(), ...PROBLEM_LINES.keys()]);
export const isJAndTBrPageLine = (text: string): boolean => PAGE_LINES.has(pageWording(text));
/**
 * The tracking page's line words a scan around its centres, in brackets: "[CD A] Seu entregador retirou a encomenda",
 * "Saída da encomenda expressa [CD A] enviada para [CD B]". Without the brackets it opens or ends with J&T's words.
 */
function wordingStage(wording: string): Stage | undefined {
  const text = normalizeStatusWording(wording.replace(/\[[^\]]*\]/g, ' '));
  for (const [words, stage] of WORDINGS) if (text === words || text.startsWith(`${words} `) || text.endsWith(` ${words}`)) return stage;
  return undefined;
}
export const statusMap: CarrierStatusMap = { stage: (code, wording) =>
  jAndTBrLineStage(wording) ?? (code === null ? undefined : jAndTBrStage(code)) ?? wordingStage(wording), gaps: [] };
