import { load, type CheerioAPI } from '../../core/transport/html.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { unieuroStage } from './status.js';

export const PROVIDER = 'unieuro';
// A page is about 20 kB, a few kilobytes more for each line of the order.
export const UNIEURO_MAX_BYTES = 512 * 1024;
/** The notice the tracker gives a number it holds no order under. */
export const NOT_FOUND_NOTICE = 'Nessun ordine trovato';

// An order's eight digits, or one line of it: the order's digits and the line's one.
const NUMBER = /^(\d{8})(\d)?$/;
const CHALLENGE = /<title>\s*(?:Just a moment|Attention Required|Access Denied)|cf-chl-|cf-turnstile|g-recaptcha|hcaptcha|errors\.edgesuite\.net/i;
const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
// "martedì 24 gennaio 2023 - 15:45": a step's wall clock in Italy, after its weekday. A delivery can have its day alone.
const CLOCK = /^\p{L}+ (\d{1,2}) (\p{L}+) (\d{4})(?: - ([01]?\d|2[0-3]):([0-5]\d))?$/u;
// "Consegnato · martedì 24 gennaio 2023 - 15:45": the step's wording, then its clock.
const STEP = /^(.+?)\s*·\s*(.+)$/;
const MAX_LINES = 50;
const MAX_STEPS = 100;

/** An Unieuro order number, or the number of one of its lines. */
export function normalizeUnieuroNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Unieuro tracks an order by its number of 8 digits, or one of its lines by 9');
  return number;
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };

function clockOf(text: string): string | undefined {
  const parts = CLOCK.exec(text);
  const month = parts ? MONTHS.indexOf(parts[2]!.toLocaleLowerCase('it')) + 1 : 0;
  const day = parts && month ? calendarDay(Number(parts[3]), month, Number(parts[1])) : null;
  return day && parts![4] ? `${day}T${parts![4].padStart(2, '0')}:${parts![5]}:00` : day ?? undefined;
}

/** The steps of one line's timeline, newest first. */
function stepsOf($: CheerioAPI, pane: ReturnType<CheerioAPI>): (CarrierEvent & { local_time: string })[] {
  const titles = pane.find('.track-timeline-block .track-title').toArray();
  if (titles.length > MAX_STEPS) return invalid('Unieuro returned too many steps');
  return titles.map((title) => {
    const step = STEP.exec(clean($(title).text(), 200));
    const local = step ? clockOf(step[2]!) : undefined;
    if (!step || !local) return invalid('Unieuro returned an unreadable step');
    const description = step[1]!;
    const staged = unieuroStage(description);
    return { local_time: local, description, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
  }).sort((a, b) => {
    // The timeline lists the newest step first, which places a step dated by its day alone among that day's others.
    const days = b.local_time.slice(0, 10).localeCompare(a.local_time.slice(0, 10));
    return days || (a.local_time.length > 10 && b.local_time.length > 10 ? b.local_time.localeCompare(a.local_time) : 0);
  });
}

/**
 * The tracker's page for an order: a tab for each of its lines, named by the product's code, and
 * for each line its current status and its timeline, newest first, on Italy's wall clock. A line's
 * number is the order's eight digits and one more; an order number reads its first line. The page
 * names the product, which stays behind, and neither the customer nor the courier.
 */
export function parseUnieuroPage(html: string, raw: string): CarrierResult {
  const number = normalizeUnieuroNumber(raw);
  if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Unieuro answered with a browser check');
  const $ = load(html);
  $('script, style, noscript, svg').remove();
  if (clean($('body').text(), 100_000).includes(NOT_FOUND_NOTICE)) throw new NotFoundError(PROVIDER, 'Unieuro has no order under this number');
  if ($('#t').length !== 1 || $('.tab-content').length !== 1) return invalid('Unieuro returned a page without its order');
  const panes = $('.tab-content > .tab-pane').toArray();
  if (panes.length > MAX_LINES) return invalid('Unieuro returned too many order lines');
  const order = number.slice(0, 8);
  const lines = panes.map((pane) => ({ pane: $(pane), id: $(pane).attr('id') ?? '' }));
  if (lines.some((line) => !line.id.startsWith(order) || !NUMBER.test(line.id))) {
    throw new IndeterminateError(PROVIDER, 'Unieuro answered for another order');
  }
  // An order the tracker knows with no line yet: no notice, and no tab.
  if (lines.length === 0) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  lines.sort((a, b) => a.id.localeCompare(b.id));
  const line = number.length === 8 ? lines[0] : lines.find((candidate) => candidate.id === number);
  if (!line) throw new NotFoundError(PROVIDER, 'Unieuro has no such line in this order');

  const events = stepsOf($, line.pane);
  if (events.length === 0) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  const label = clean(line.pane.find('.track-status .status').first().text(), 120);
  const labelled = label ? unieuroStage(label) : null;
  const newest = events[0]!;
  const current = labelled ?? (newest.stage ? { stage: newest.stage as Stage, source: newest.stage_source! } : null);
  return {
    status: current ? languageStageStatus(current.stage) : 'unknown',
    ...(current ? { current_stage: current.stage, current_stage_source: current.source } : {}),
    last_status_text: label || newest.description!,
    last_update: null,
    last_update_local: newest.local_time,
    expected_delivery: null,
    events,
  };
}
