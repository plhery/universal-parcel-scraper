import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { lastMovement } from '../../core/result/pickup.js';
import { dayStands } from '../../core/result/window.js';
import type { Stage } from '../../core/status/index.js';
import { paddedDate } from '../../core/time/fields.js';
import { clean } from '../../core/transport/index.js';
import { estafetaCustomerReport, estafetaNotice, estafetaStatus, estafetaWording, estafetaRoundNotice } from './status.js';

export interface EstafetaLookup {
  number: string;
  guide: string;
  latestDate: string;
  latestClock: string;
  state: string;
  service?: string;
  // Who took a delivered parcel.
  receiver?: string;
  // The town of the scan the summary dates, with its postcode.
  place?: { town: string; postcode: string };
  // Set when the guide exists but Estafeta has not yet received the parcel.
  registered?: string;
  // Set when the summary shows the current step in red: the parcel is held back after that step's scan.
  held?: true;
  // The day Estafeta schedules the delivery for, as an ISO date.
  scheduled?: string;
  // The office a parcel waits at: its name, then its address.
  office?: string;
}

const LABEL_ONLY = 'la guia ha sido generada sin embargo el envio aun no es depositado en estafeta';

// A letter can take the 13th or 14th place (two-day guides carry a D in the 14th).
const FULL_GUIDE = /^(?:\d{12}[A-Z0-9]{2}\d{8}|\d{15}[A-Z0-9]{7})$/;

export function normalizeEstafetaNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!/^\d{10}$/.test(number) && !FULL_GUIDE.test(number)) throw new InvalidInputError('Estafeta', 'Estafeta requires a tracking code or full guide');
  return number;
}

function page(html: string) {
  const $ = load(html);
  if (/just a moment|verify.*human|captcha/i.test($('title').text()) || $('.g-recaptcha,.h-captcha,#challenge-form').length) throw new ChallengeError('Estafeta');
  $('script,style,noscript').remove();
  return $;
}

/** The office behind the "Ver Dirección" link of the step "Disponible en Oficina": its name, then its address. */
function pickupOffice($: ReturnType<typeof load>): string {
  const step = $('.stateDescription').filter((_, node) => $(node).find('a[data-target]').length > 0 && /^Disponible en Oficina\b/i.test(clean($(node).text(), 80)));
  const details = $('.officeInfoValues');
  if (step.length !== 1 || details.length !== 1) return '';
  const name = clean(details.prev('div').children('p').last().text(), 120);
  const row = details.find('.officeInfoLabel').filter((_, node) => clean($(node).text(), 40) === 'Dirección:');
  const address = row.length === 1 ? clean(row.next('.officeInfoValue').text(), 300).replace(/ ,/g, ',').replace(/\.$/, '') : '';
  return [name, address].every((text) => /\p{L}/u.test(text)) ? `${name}\n${address}` : '';
}

export function parseEstafetaLookup(html: string, rawNumber: string): EstafetaLookup {
  const number = normalizeEstafetaNumber(rawNumber);
  const $ = page(html);
  const cards = $('.shipmentByOne');
  if ($('[data-tracking-code],.clsnTrackingCode,.multiplesWaybillList,.MultipleLink').length || cards.length > 1) {
    throw new IndeterminateError('Estafeta', 'Estafeta requires a specific single-piece guide');
  }
  if (!cards.length && $('.TimeLineErrorRow h4').length === 1
    && clean($('.TimeLineErrorRow h4').text()) === 'Lo sentimos, no se encontró información') {
    // The observed error omits the requested reference and also describes
    // unavailable information; it does not prove parcel absence. It is still Estafeta's own empty answer.
    throw new IndeterminateError('Estafeta', 'Estafeta returned no bound parcel information', { reason: 'portal_not_found' });
  }
  if (cards.length !== 1 || cards.find('.shipmentInfoDiv').length !== 1 || $('title').text().trim() !== 'Resultado') throw new SchemaError('Estafeta');
  const field = (label: string) => {
    const nodes = cards.find('.shipmentInfoSeparator').filter((_, node) => clean($(node).children('.fontRoman').text()) === label);
    if (nodes.length !== 1 || nodes.children('.fontBold').length !== 1) throw new SchemaError('Estafeta', 'Estafeta returned incomplete parcel identity');
    return clean(nodes.children('.fontBold').text(), 64);
  };
  const guide = field('Número de guía:');
  const code = field('Código de rastreo:');
  if (!FULL_GUIDE.test(guide) || !/^\d{10}$/.test(code) || (number.length === 10 ? code !== number : guide !== number)) {
    throw new SchemaError('Estafeta', 'Estafeta returned a different parcel');
  }
  const controls = cards.find('.showHistory');
  if (controls.length !== 1 || controls.attr('data-shipment-index') !== guide) throw new SchemaError('Estafeta', 'Estafeta returned a different history target');
  const services = cards.find('.shipmentInfoSeparator').filter((_, node) => clean($(node).children('.fontRoman').text()) === 'Servicio:');
  const service = services.length === 1 ? clean(services.children('.fontBold').text(), 80) : '';
  // The current step, in the colour of a step under way, or in red with a "!" beside it while the parcel is held back,
  // as when it waits to be scheduled for a round. The newest scan then gives the stage.
  const state = cards.find('.stateDescription.fontColorCurrentProcess, .stateDescription.fontColorError');
  const messages = cards.find('.fontColorCurrentProcessMessage');
  const notice = cards.find('#i09');
  if (!state.length && !messages.length && notice.length === 1 && estafetaWording(notice.text()) === LABEL_ONLY) {
    return { number, guide, state: '', latestClock: '', latestDate: '', registered: clean(notice.text(), 200), ...(service ? { service } : {}) };
  }
  const parts = messages.contents().filter((_, node) => node.nodeType === 3).map((_, node) => clean($(node).text(), 100)).get().filter(Boolean);
  if (state.length !== 1 || messages.length !== 1 || parts.length < 2) throw new SchemaError('Estafeta', 'Estafeta returned incomplete latest activity');
  // A step at an office links its address, as "Ver Dirección" under "Disponible en Oficina": the link is not the step.
  const step = state.clone(); step.find('a').remove();
  const received = cards.find('.shipmentInfoDiv p').filter((_, node) => /^Recibió:/.test(clean($(node).text())));
  // A three-letter code of Estafeta's can stand before the name, as "SOE: ".
  const receiver = received.length === 1 ? clean(received.children('.fontBold').text(), 120).replace(/^[A-Z]{3}:\s*/, '') : '';
  const place = /^(\d{5}), (\S.*)$/.exec(parts[2] ?? '');
  const dates = cards.find('.shipmentInfoDiv .scheduledDate');
  const scheduled = dates.length === 1 ? clock(clean(dates.text(), 40), '00:00').local_time?.slice(0, 10) : undefined;
  const office = pickupOffice($);
  return { number, guide, state: clean(step.text(), 200), latestClock: parts[0]!, latestDate: parts[1]!, ...(service ? { service } : {}),
    ...(/\p{L}/u.test(receiver) ? { receiver } : {}), ...(place ? { place: { postcode: place[1]!, town: place[2]! } } : {}),
    ...(state.is('.fontColorError') ? { held: true as const } : {}), ...(scheduled ? { scheduled } : {}), ...(office ? { office } : {}) };
}

// A label-only guide has no scans yet, so the notice stands alone as its status.
export function estafetaRegistered(lookup: EstafetaLookup): CarrierResult {
  return { status: 'pending', current_stage: 'registered', last_status_text: lookup.registered ?? null, last_update: null, last_update_local: null, expected_delivery: null,
    ...(lookup.service ? { service_name: lookup.service } : {}), ...(lookup.number !== lookup.guide ? { canonical_tracking_number: lookup.guide } : {}), summary_only: true, events: [] };
}

/** A date group's target, the guide and the group's index after the collapse's name, which Estafeta spells "remainig". */
function targetsGuide(target: string, guide: string): boolean {
  const name = /^#remainin?gEventInfo/.exec(target)?.[0];
  return name !== undefined && target.startsWith(guide, name.length) && /^\d{1,3}$/.test(target.slice(name.length + guide.length));
}

function clockText(raw: string): string { return raw.replace(/\s+hrs\.$/i, '').trim(); }

function minutes(text: string): number | undefined {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text);
  return match ? Number(match[1]) * 60 + Number(match[2]) : undefined;
}

function clock(day: string, time: string): { local_time?: string; provider_time_text?: string } {
  const date = paddedDate(day);
  const rawClock = paddedDate(clockText(time));
  const validated = /^\d{2}\/\d{2}\/\d{4}$/.test(date) && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(rawClock)
    ? DateTime.fromFormat(`${date} ${rawClock}`, 'dd/MM/yyyy HH:mm', { zone: 'UTC' }) : null;
  return validated?.isValid ? { local_time: validated.toISO({ includeOffset: false, suppressMilliseconds: true }) }
    : { provider_time_text: clean(`${day} ${time}`, 100) };
}

export function parseEstafetaHistory(html: string, lookup: EstafetaLookup): CarrierResult {
  const $ = page(html);
  const groups = $('.historyEventRow');
  if (!groups.length) throw new IndeterminateError('Estafeta', 'Estafeta returned no parcel history');
  if (groups.length > 500 || $('.eventInfo').length > 500) throw new SchemaError('Estafeta', 'Estafeta returned excessive history');
  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  let scanCount = 0;
  const listed: Array<{ day: string; clock: string; description: string }> = [];
  for (const group of groups.toArray()) {
    const root = $(group);
    const bindings = root.find('.remainingHistoryEvents[data-shipmentindex]');
    const dayCell = root.children('.col-xs-2');
    const eventBox = root.children('.col-xs-9');
    const rows = eventBox.find('.eventInfo');
    // A day's later scans sit in a collapse naming the guide, which the group's target names too. A day with a single
    // scan has no collapse, so its target names the guide alone.
    const target = root.attr('data-target');
    const bound = bindings.length === 1 ? bindings.attr('data-shipmentindex') === lookup.guide : bindings.length === 0 && rows.length === 1 && target !== undefined;
    if (!bound || (target !== undefined && !targetsGuide(target, lookup.guide)) || dayCell.length !== 1 || eventBox.length !== 1
      || root.find('.historyEventRow').length) throw new SchemaError('Estafeta', 'Estafeta returned a different or ambiguous history group');
    const day = clean(dayCell.text(), 64);
    if (!rows.length) throw new SchemaError('Estafeta', 'Estafeta returned an empty history group');
    for (const row of rows.toArray()) {
      const cells = $(row).children('div');
      if (cells.length !== 3 || cells.eq(0).is('.col-sm-2') === false || cells.eq(1).is('.col-sm-3') === false || cells.eq(2).is('.col-sm-7') === false) throw new SchemaError('Estafeta');
      const time = clean(cells.eq(0).text(), 64);
      const description = clean(cells.eq(2).text(), 500);
      if (!description) throw new SchemaError('Estafeta', 'Estafeta returned an empty scan');
      scanCount++;
      listed.push({ day, clock: clockText(time), description });
      const mapped = estafetaStatus(description);
      const event: CarrierEvent = { ...clock(day, time), description, location: clean(cells.eq(1).text(), 200), ...(mapped ? { stage: mapped.stage } : {}) };
      const key = JSON.stringify(event);
      if (!seen.has(key)) { seen.add(key); events.push(event); }
    }
  }
  if (scanCount !== $('.eventInfo').length) throw new SchemaError('Estafeta', 'Estafeta returned scans outside its parcel groups');
  // A customer's report is no scan: it can follow the delivery, and the summary keeps dating the scan before it.
  const scans = listed.filter(({ description }) => !estafetaCustomerReport(description));
  // The summary dates the newest scan, or, for a parcel held back, the newest scan of the step it shows: the notice that
  // holds the parcel, such as the wait to be scheduled for a round or a delay on the road, comes after it. The step shows
  // in red while the parcel is held, and later as under way while that notice is still the newest scan. A held summary
  // can still date the newest scan, as when the hub marks the parcel fragile minutes after a delay on the road.
  const holding = lookup.held || (scans[0] !== undefined && estafetaNotice(scans[0].description));
  const ofStep = ({ description }: { description: string }) => estafetaWording(description) === estafetaWording(lookup.state);
  const dated = (scan: { day: string; clock: string } | undefined) => scan?.day === lookup.latestDate && scan.clock === clockText(lookup.latestClock);
  const summaryClock = minutes(clockText(lookup.latestClock));
  // The history can leave out the step's scan of the day the summary dates, such as the parcel's arrival at the office
  // that then holds it: the notice holding the parcel still follows the summary's clock on that day.
  const stepScanMissing = holding && summaryClock !== undefined && !scans.some(scan => ofStep(scan) && scan.day === lookup.latestDate)
    && scans.some(({ day, clock: time, description }) => day === lookup.latestDate && estafetaRoundNotice(description) && (minutes(time) ?? -1) >= summaryClock);
  // The summary can name a step the history does not list yet, after the newest scan, such as the parcel waiting at the
  // office minutes after the scan that sent it there. That step, when it is a known one short of delivery, is then the
  // newest scan, on the summary's clock.
  const summaryStep = estafetaStatus(lookup.state);
  const summaryTime = clock(lookup.latestDate, lookup.latestClock).local_time;
  const newestTime = scans[0] ? clock(scans[0].day, scans[0].clock).local_time : undefined;
  // It can leave out the step's whole day: then only notices follow the summary's clock, and an older scan comes before it.
  const instants = scans.map(({ day, clock: time }) => clock(day, time).local_time);
  const stepDayMissing = holding && summaryTime !== undefined && instants.every((at) => at !== undefined && at.slice(0, 10) !== summaryTime.slice(0, 10))
    && instants.some((at) => at! < summaryTime) && instants.some((at) => at! > summaryTime)
    && scans.every(({ description }, index) => instants[index]! < summaryTime || estafetaNotice(description));
  const matched = stepScanMissing || stepDayMissing || dated(scans[0]) || (holding && dated(scans.find(ofStep)));
  const ahead = !matched && summaryStep !== undefined && summaryStep.stage !== 'delivered' && !scans.some(ofStep)
    && summaryTime !== undefined && newestTime !== undefined && summaryTime > newestTime;
  // The summary can date a later transit scan the history does not list yet, while the newest scan listed is that same
  // step: the history then stands as listed, without a row the summary alone would give.
  const later = !matched && !holding && scans[0] !== undefined && ofStep(scans[0]) && summaryStep?.stage === 'in_transit'
    && summaryTime !== undefined && newestTime !== undefined && summaryTime > newestTime;
  if (!matched && !ahead && !later) throw new IndeterminateError('Estafeta', 'Estafeta latest summary does not match its first scan');
  const { place } = lookup;
  if (ahead) events.unshift({ local_time: summaryTime, description: lookup.state, stage: summaryStep.stage, ...(place ? { location: `${place.town}, ${place.postcode}` } : {}) });
  // The history names the town alone of the scan whose postcode the summary gives.
  else if (place) for (const event of events) if (event.local_time && event.local_time === summaryTime && event.location === place.town) event.location = `${place.town}, ${place.postcode}`;
  // A later site writes "Recibido por estafeta" too when it takes the parcel in: after a scan under way that is one more
  // step, not the acceptance. The first receipt can share its minute with such a scan, so only an earlier one counts.
  const underWay = events.flatMap(({ stage, local_time: at }) => stage && !['registered', 'accepted'].includes(stage) && at ? [at] : []);
  for (const event of events) if (event.stage === 'accepted' && underWay.some((at) => at < (event.local_time ?? ''))) event.stage = 'in_transit';
  const latest = events.find(({ description }) => !estafetaCustomerReport(String(description))) ?? events[0]!;
  const worded = estafetaStatus(String(latest.description));
  const current = worded && { ...worded, stage: (latest.stage as Stage | undefined) ?? worded.stage };
  const summary = estafetaStatus(lookup.state);
  if ((current?.stage === 'delivered' || summary?.stage === 'delivered') && current?.stage !== summary?.stage) throw new IndeterminateError('Estafeta', 'Estafeta returned inconsistent delivery evidence');
  // The scheduled day stays on the page after the delivery, and when the parcel is late: it stands until the parcel
  // waits at the office past that day.
  const scheduled = lookup.scheduled && current?.stage !== 'delivered' && current?.stage !== 'returned'
    && dayStands(lookup.scheduled, events.slice(events.indexOf(latest)), ({ local_time: at }) => at) ? lookup.scheduled : null;
  return { status: current?.status ?? 'unknown', ...(current ? { current_stage: current.stage } : {}),
    last_status_text: latest.description, last_update: null, last_update_local: latest.local_time ?? null, expected_delivery: scheduled,
    ...(lookup.service ? { service_name: lookup.service } : {}), ...(lookup.receiver && current?.stage === 'delivered' ? { signed_by: lookup.receiver } : {}),
    ...(lookup.office && (current?.stage === 'ready_for_pickup' || (current?.stage === 'delivered' && lastMovement(events) === 'ready_for_pickup')) ? { pickup_point: lookup.office } : {}),
    ...(lookup.number !== lookup.guide ? { canonical_tracking_number: lookup.guide } : {}), events: events.slice(0, 100) };
}
