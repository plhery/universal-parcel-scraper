/**
 * The end of a missed delivery or a problem that no scan of a move tells: the recipient or the carrier's customer
 * service corrected the address, or answered the carrier's question.
 */
import { languageStageStatus } from '../status/index.js';
import type { CarrierEvent, CarrierResult } from './index.js';
import { clocks } from './registration.js';

// SpeedX, GOFO, UPS and Allegro One write the same as a move of its own, in transit. These carriers and lines leave it
// without one: SpeedX's relayed by JS Express, WanbExpress, AliExpress, Express One, Blue Express, Sending and GLS Spain.
const ANSWERED = new RegExp([
  String.raw`^(?:(?:delivery|your shipment|consignee's) )?address (?:(?:is|was|has been) )?(?:corrected|updated)\b`,
  String.raw`^direccion (?:de destino )?(?:corregida|actualizada)\b`,
  String.raw`^solucionada por usuario\.?$`, String.raw`^facilitada solucion por el cliente\b`,
].join('|'));

const words = (event: CarrierEvent): string => (event.description ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '')
  .toLowerCase().replace(/\s+/g, ' ').trim();
/** A scan with a stage of its own; a notice has none, or the one of the scan before it. */
const staged = (event: CarrierEvent): boolean => Boolean(event.stage) && event.stage !== 'pending' && event.stage_source !== 'none';
const isProblem = (event: CarrierEvent): boolean => (event.stage === 'failed_attempt' || event.stage === 'exception') && !event.return_state;

/**
 * An answer whose missed delivery or problem a later notice answered reads the parcel as on its way from that notice
 * on, not as the problem its scan before left: the carrier sends it out again. A return under way stays one, and so
 * does a problem scanned at the notice's own instant.
 */
export function readAnsweredProblems(result: CarrierResult): CarrierResult {
  const listed = result.events ?? [];
  if (!listed.some((event) => !staged(event) && ANSWERED.test(words(event)))) return result;
  const at = clocks(listed);
  const events = [...listed];
  let problem: { stage: CarrierEvent['stage']; at: number } | null = null;
  let answer: CarrierEvent | null = null;
  // Oldest first; scans of one instant in the reverse of the list's order, newest first.
  const order = listed.map((_, index) => index).filter((index) => at[index] !== null).sort((a, b) => at[a]! - at[b]! || b - a);
  for (const index of order) {
    const event = listed[index]!;
    if (staged(event)) {
      problem = isProblem(event) ? { stage: event.stage, at: at[index]! } : null;
      answer = null;
    } else if (problem && (answer ? event.stage === problem.stage : at[index]! > problem.at && ANSWERED.test(words(event)))) {
      const moved: CarrierEvent = { ...event, stage: 'in_transit', stage_source: answer ? 'none' : 'wording:language' };
      events[index] = moved;
      answer ??= moved;
    }
  }
  if (events.every((event, index) => event === listed[index])) return result;
  return { ...result, events,
    ...(problem && answer && result.current_stage === problem.stage ? { status: languageStageStatus('in_transit'), current_stage: 'in_transit',
      current_stage_source: 'wording:language', last_status_text: answer.description! } : {}) };
}
