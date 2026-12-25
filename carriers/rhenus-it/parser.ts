import { load } from '../../core/transport/html.js';
import { ChallengeError, IndeterminateError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { isDayAhead, windowEstimate, type WindowEstimate } from '../../core/result/window.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { calendarDay, zonedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { PROVIDER } from './number.js';
import { statusMap } from './status.js';

export { normalizeNumber, PROVIDER } from './number.js';

// "(Data Prevista: 09/02/2026 10-14)": the day and the hours of the appointment booked with the recipient.
const APPOINTMENT = /\(Data Prevista: (\d{2})\/(\d{2})\/(\d{4})(?: (\d{1,2})-(\d{1,2}))?\)/;
// The appointment stands until the delivery fails or ends.
const SPENT: ReadonlySet<Stage> = new Set<Stage>(['failed_attempt', 'exception', 'ready_for_pickup', 'delivered', 'returned']);

function appointment(text: string, events: readonly CarrierEvent[], stage: Stage | undefined): WindowEstimate {
  const [, date, month, year, from, to] = APPOINTMENT.exec(text) ?? [];
  const day = year ? calendarDay(Number(year), Number(month), Number(date)) : null;
  if (!day || (stage && SPENT.has(stage)) || !isDayAhead(day, events, ({ local_time }) => local_time)) return { expected_delivery: null };
  return from && to ? windowEstimate(`${day} ${from.padStart(2, '0')}:00`, `${day} ${to.padStart(2, '0')}:00`) : { expected_delivery: day };
}

export function parseTracking(body: string, number: string): CarrierResult {
  if (/_cf_chl_opt|<title>\s*(?:Just a moment|Access denied|Request rejected)/i.test(body)) {
    throw new ChallengeError(PROVIDER, 'Rhenus Italia returned a browser check');
  }
  const $ = load(body);
  const form = $('#trackingForm');
  const history = form.find('#cd-timeline');
  const unavailable = form.find('label.tt-blue-bold-little').toArray().some(label =>
    /^Il Servizio non .+ al momento disponibile\.$/i.test(clean($(label).text(), 200)));
  if (form.length === 1 && history.length === 0 && unavailable) {
    // Both an unrecognized number and an unavailable tracker can show this screen.
    throw new IndeterminateError(PROVIDER, 'Rhenus Italia says the tracking service is unavailable');
  }
  const id = form.find('span').filter((_, label) => $(label).text().trim() === 'N. spedizione').next('span');
  if (form.length !== 1 || id.length !== 1 || id.text().trim().toUpperCase() !== number || history.length !== 1) {
    throw new SchemaError(PROVIDER, 'Rhenus Italia did not identify the requested shipment');
  }

  // The town the parcel goes to, "Bari (BA)": the page gives neither the name nor the street.
  const town = form.find('span').filter((_, label) => $(label).text().trim() === 'Dati di consegna').next('span');
  const address = town.length === 1 ? clean(town.text(), 160) : '';

  const events: CarrierEvent[] = history.find('.cd-timeline-block .cd-timeline-content').toArray().map(row => {
    const content = $(row);
    const description = clean(content.children('.trk-text-bold').text(), 400);
    const date = zonedTime(content.children('.trk-text').text(), 'dd/MM/yyyy HH:mm', 'UTC');
    if (!description || !date) throw new SchemaError(PROVIDER, 'Rhenus Italia returned an incomplete scan');
    const stage = statusMap.stage(null, normalizeStatusWording(description));
    return { local_time: date.iso.slice(0, 19), description, ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
  });
  const newest = events[0];
  if (!newest) throw new NoHistoryError(PROVIDER);
  const leading = leadingScan(events, statusMap);
  const stage = leading?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: (leading ?? newest).description,
    last_update: null,
    last_update_local: newest.local_time,
    ...appointment(clean(form.find('label.trk-text').text(), 4000), events, stage),
    ...(/\p{L}/u.test(address) ? { receiver_address: address } : {}),
    events,
  };
}
