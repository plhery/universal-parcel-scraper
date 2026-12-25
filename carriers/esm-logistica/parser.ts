import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { ChallengeError, IndeterminateError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { holdsCollectionCode, languageStageStatus } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { stages } from './status.js';

export const provider = 'esm-logistica';

// Who signed, after a scan's own words: "ENTREGADO, FIRMADO POR EJEMPLO". The stage is read without it.
const SIGNER = /[\s,;:-]*\bfirmad[oa] por\b[\s:]*(.*)$/i;
// Words for whoever took it, which name nobody.
const NOBODY = /^(?:(?:el|la) )?(?:mism[oa]|titular|cliente|destinatari[oa]|recepci[oó]n)$/iu;
const months = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const datePattern = /^(\d{1,2}) ([a-z]+) (\d{4})(?:\s+(\d{1,2}):(\d{2}) (am|pm))?$/i;

function localTime(value: string): string | undefined {
  const match = datePattern.exec(clean(value));
  if (!match) return undefined;
  const [, day, monthName, year, hour, minute, period] = match;
  const month = months.indexOf(monthName!.toLowerCase().slice(0, 3)) + 1;
  if (hour && (+hour < 1 || +hour > 12)) return undefined;
  const clockHour = hour ? (+hour % 12) + (period?.toLowerCase() === 'pm' ? 12 : 0) : 0;
  const date = DateTime.fromObject(
    { year: +year!, month, day: +day!, hour: clockHour, minute: minute ? +minute : 0 },
    { zone: 'utc' },
  );
  if (!date.isValid) return undefined;
  return hour ? date.toFormat("yyyy-MM-dd'T'HH:mm") : date.toISODate();
}

export function parseTracking(body: string, number: string): CarrierResult {
  if (/<title>\s*(?:Just a moment|Access Denied|Security Check)|cf-chl|_Incapsula_Resource/i.test(body)) {
    throw new ChallengeError(provider, 'ESM Logística requires verification');
  }
  const $ = load(body);
  if (!$('#seguimientoForm #seguimientoGuia').length) {
    throw new SchemaError(provider, 'ESM Logística did not return its public tracker');
  }
  const guide = clean($('.tracking-result__guia-badge').text()).match(/^Guía #\s*(\d+)$/i)?.[1];
  if (!guide && $('#seguimientoGuia').attr('value') === number
    && /^No se encontraron datos para esta\b/i.test(clean($('.tracking-error').text()))) {
    throw new NotFoundError(provider);
  }
  if (guide !== number) {
    throw new IndeterminateError(provider, 'ESM Logística did not return the requested guide');
  }

  const summary = clean($('.tracking-result__estado').text());
  const stage = stages.get(summary.replace(SIGNER, '').toLowerCase());
  const events: CarrierEvent[] = [];
  for (const row of $('.esm-timeline-item').toArray()) {
    const description = clean($(row).find('.esm-timeline-title').text());
    const date = $(row).find('.esm-timeline-date');
    const day = date.clone().children().remove().end().text();
    const local = localTime(clean(day) + ' ' + clean(date.find('small').text()));
    if (!local || !description || holdsCollectionCode(description)) continue;
    const eventStage = stages.get(description.replace(SIGNER, '').toLowerCase());
    events.push({
      description, local_time: local,
      ...(eventStage && { stage: eventStage, stage_source: 'carrier_map' }),
    });
  }
  events.sort((a, b) => b.local_time!.localeCompare(a.local_time!));
  if (!events.length && !stage) {
    throw new IndeterminateError(provider, 'ESM Logística returned the guide without a status or dated events', { reason: 'listed' });
  }
  // A card for the sender and one for the recipient: the name, then the town. A dash stands for a blank.
  const party = (label: string) => {
    const card = $('.tracking-result__info-card').filter((_, element) => clean($(element).children(':header').text()) === label).first();
    const [name, town] = ['p', 'span'].map(tag => clean(card.children(tag).first().text(), 150)).map(text => /\p{L}/u.test(text) ? text : '');
    return { name, town };
  };
  const sender = party('Remitente');
  const receiver = party('Destinatario');
  const signer = stage === 'delivered' && !holdsCollectionCode(summary) ? clean(SIGNER.exec(summary)?.[1], 120) : '';
  const summaryEvent = events.find(event => event.description?.toLowerCase() === summary.toLowerCase());
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage && { current_stage: stage, current_stage_source: 'carrier_map' }),
    ...(summary && !holdsCollectionCode(summary) && { last_status_text: summary }),
    ...(summaryEvent && { last_update_local: summaryEvent.local_time }),
    ...(sender.name ? { sender_name: sender.name } : {}),
    ...(receiver.name ? { receiver_name: receiver.name } : {}),
    ...(receiver.town ? { receiver_address: receiver.town } : {}),
    ...(signer && !NOBODY.test(signer) ? { signed_by: signer } : {}),
    ...(events.length ? { events } : { summary_only: true }),
  };
}
