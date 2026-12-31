import type { Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
const STAGES: Readonly<Record<string, Stage>> = {
  // 110, 172 and 210 are worded "Em transferencia" like 50 and 90. 110 is J&T's problem scan (问题件扫描): its page line
  // states the problem (PROBLEM_LINES). 172 is J&T's return scan, which sends the parcel back to its sender. 210 is
  // the intake of a parcel handed in at a J&T point (寄件入库扫描), hours before the courier collects it there, 10.
  // 608, worded the same, is J&T's pre-clearance scan (清关前) of a parcel from abroad:
  // its line tells which step (CUSTOMS_LINES).
  '10': 'accepted', '50': 'in_transit', '90': 'in_transit', '92': 'in_transit', '110': 'exception', '172': 'exception', '210': 'accepted',
  '608': 'customs',
  // The load collected from the airline in Brazil, before 680.
  '612': 'in_transit',
  // "Em transferencia": the parcel transferred between centres.
  '630': 'in_transit', '680': 'in_transit',
  '94': 'out_for_delivery', '100': 'delivered',
};
/** The return scan. The scans after it are the way back; those with a page line say so themselves (`isJAndTBrReturnLeg`). */
export const JT_BR_RETURN_CODE = '172';
export const jAndTBrStage = (code: string): Stage | undefined => STAGES[code];
const WORDINGS: ReadonlyMap<string, Stage> = new Map([
  ['retirou a encomenda', 'accepted'], ['Chegada da encomenda expressa', 'in_transit'],
  ['Saída da encomenda expressa', 'in_transit'], ['enviando a encomenda', 'out_for_delivery'],
].map(([wording, stage]) => [normalizeStatusWording(wording!), stage as Stage]));
/**
 * The lines of the pre-clearance scans, 608, which say more than their code: the destination's pre-alert, sent before
 * the flight, is transit; the clearance and its tax review are customs, until the release a later scan reports. The
 * inspection (610, whose code the pre-alert can have too) and the tax authority's hold (620) are customs as well, and
 * customs marking the parcel for its way back (650) is a problem.
 */
const CUSTOMS_LINES: ReadonlyMap<string, Stage> = new Map([
  ['Pacote pre alertado para o destino', 'in_transit'], ['Iniciado o processo de desembaraço aduaneiro', 'customs'],
  ['Revisão de tributo concluída - Remessa liberado', 'customs'], ['Remessa esta sendo inspecionada pela aduana', 'customs'],
  ['Remessa retida pela Receita Federal', 'customs'], ['Marcado para devolucao a origem', 'exception'],
].map(([line, stage]) => [normalizeStatusWording(line!), stage as Stage]));
/** Why customs inspects the parcel, 674, its reason's number and words after it: "Motivo da inspeção:(000) Descrição insuficiente/incompleta". */
const INSPECTION_REASON = /^motivo da inspe[çc][ãa]o ?:/;
/**
 * The lines of the problem scans, 110, which say which problem J&T flagged: a failed delivery is a failed attempt, while a
 * failed collection from the sender, a problem in transfer and one on the way back keep the code's exception.
 */
const PROBLEM_LINES: ReadonlyMap<string, Stage> = new Map([
  ['Falha na entrega', 'failed_attempt'], ['Falha na coleta', 'exception'], ['Pedidos problemáticos na transferência', 'exception'],
  ['Retorno-Pedidos problemáticos na transferência', 'exception'], ['Retorno-Pedidos problemáticos de devolução', 'exception'],
].map(([line, stage]) => [normalizeStatusWording(line!), stage as Stage]));
/** Up to the first full stop that ends a sentence: one inside brackets, as in "[AG. EXEMPLO]", abbreviates an agency. */
function firstSentence(text: string): string {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '[') depth++;
    else if (char === ']') depth = Math.max(0, depth - 1);
    else if (char === '.' && depth === 0 && (i + 1 === text.length || /\s/.test(text[i + 1]!))) return text.slice(0, i);
  }
  return text;
}
/**
 * What a page line says of its scan: its first sentence, without the city, centres and agency in brackets, the courier's
 * masked name ("A****1") or the contact note that can follow.
 */
const pageWording = (text: string): string => normalizeStatusWording(firstSentence(text)
  .replace(/\[[^\]]*\]/g, ' ').replace(/[^\s[\]]*\*{2,}[^\s[\]]*/g, ' '));
/** The stage a page line states whatever its scan's code says, or undefined when the code decides. */
export const jAndTBrLineStage = (text: string): Stage | undefined => CUSTOMS_LINES.get(pageWording(text)) ?? PROBLEM_LINES.get(pageWording(text))
  ?? (INSPECTION_REASON.test(pageWording(text)) ? 'customs' : undefined);
/**
 * J&T opens the page line of every scan on the way back to the sender with "Retorno-": "Retorno-[DC A] Saída da
 * encomenda expressa [DC A] enviada para [DC B]", after "Retorno-[A] [B] O pacote devolvido foi verificado …" (172).
 */
export const isJAndTBrReturnLeg = (text: string): boolean => /^retorno\s*-/i.test(text.trim());
const FAILED_COLLECTION = normalizeStatusWording('Falha na coleta');
/** The problem scan's line for a collection from the sender that failed. */
export const isJAndTBrFailedCollection = (text: string): boolean => pageWording(text) === FAILED_COLLECTION;

/**
 * The tracking page's line words a scan around its centres, in brackets: "[CD A] Seu entregador retirou a encomenda",
 * "Saída da encomenda expressa [CD A] enviada para [CD B]". Without the brackets it opens or ends with J&T's words.
 */
function wordingStage(wording: string): Stage | undefined {
  const text = pageWording(wording).replace(/^retorno\s*-\s*/, '');
  for (const [words, stage] of WORDINGS) if (text === words || text.startsWith(`${words} `) || text.endsWith(` ${words}`)) return stage;
  return undefined;
}
export const statusMap: CarrierStatusMap = { stage: (code, wording) => {
  const stage = jAndTBrLineStage(wording) ?? (code === null ? undefined : jAndTBrStage(code)) ?? wordingStage(wording);
  return stage && isJAndTBrReturnLeg(wording) ? returnLegStage(stage) : stage;
}, gaps: [{ code: '130', note: "J&T closed the parcel's file (完结件): the list does not say how the parcel ended." }],
returnTrip: "After J&T's return scan, 172, the parcel goes back to its sender: the later scans are that way, and a delivery is the sender's.",
startsReturn: (code, wording) => code === JT_BR_RETURN_CODE || isJAndTBrReturnLeg(wording) };
