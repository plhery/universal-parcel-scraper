import { load, type CheerioAPI } from '../../core/transport/html.js';
import { carrierIdFromPartner } from '../../core/catalog/hints.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { gcxStage, statusMap } from './status.js';

export const provider = 'gcx';
export const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 200;

const verification = /<title>\s*(?:Access Denied|Just a moment|Attention Required|Request Rejected)|cf-chl|_Incapsula_Resource|\/_sec\/cp_challenge|g-recaptcha/i;

/**
 * A GCX number as its tracker looks it up. Recipients write it with the brand in front, as `GCX-SN…`,
 * and the tracker finds such a number only without it.
 */
export function normalizeGcxNumber(raw: string): string {
  const typed = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  const number = typed.replace(/^GCX(?=[A-Z0-9]{6})/, '');
  if (!/^[A-Z0-9]{6,30}$/.test(number) || !/\d/.test(number)) {
    throw new InvalidInputError(provider, 'Enter the GCX number from the shipping notice');
  }
  return number;
}

function page(html: string): CheerioAPI {
  if (verification.test(html)) throw new ChallengeError(provider, 'GCX returned a verification page');
  const $ = load(html);
  if ($('form#MainForm input#tbHAWB_NUM').length !== 1) throw new SchemaError(provider, 'GCX no longer shows its tracking form');
  return $;
}

/** The form's state and its search button, ready to take the number. */
export function searchForm(html: string, number: string): URLSearchParams {
  const $ = page(html);
  const fields = new URLSearchParams();
  $('form#MainForm input[type="hidden"][name]').each((_, input) => {
    fields.set($(input).attr('name')!, $(input).attr('value') ?? '');
  });
  const button = $('form#MainForm input[type="submit"]#BtnTrack');
  if (!fields.get('__VIEWSTATE') || !fields.get('__EVENTVALIDATION') || button.length !== 1) {
    throw new SchemaError(provider, 'GCX omitted its tracking form state');
  }
  fields.set('tbHAWB_NUM', number);
  fields.set(button.attr('name') ?? 'BtnTrack', button.attr('value') ?? '');
  return fields;
}

/** `20/08/2026` and `09:31:00`, Israel's wall clock without an offset. */
function wallClock(date: string, time: string): string {
  const day = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date);
  const clock = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(time);
  const iso = day && calendarDay(Number(day[3]), Number(day[2]), Number(day[1]));
  if (!iso) throw new SchemaError(provider, 'GCX returned an invalid scan date');
  if (!time) return iso;
  if (!clock || Number(clock[1]) > 23 || Number(clock[2]) > 59 || Number(clock[3] ?? 0) > 59) {
    throw new SchemaError(provider, 'GCX returned an invalid scan time');
  }
  return `${iso}T${clock[1]!.padStart(2, '0')}:${clock[2]}${clock[3] ? `:${clock[3]}` : ''}`;
}

function scan(english: string, hebrew: string, date: string, time: string): CarrierEvent {
  const description = english || hebrew;
  if (!description) throw new SchemaError(provider, 'GCX returned a scan without its status');
  const stage = gcxStage(english, hebrew);
  return { local_time: wallClock(date, time), description, ...(stage && { stage, stage_source: 'carrier_map' }) };
}

/** The tracker's answer to its search for the number, bound to the number it echoes in its form. */
export function parseGcxTracking(html: string, number: string): CarrierResult {
  const $ = page(html);
  const shown = clean($('input#tbHAWB_NUM').attr('value'), 64).toUpperCase();
  if (shown !== number) throw new IndeterminateError(provider, 'GCX answered for another number');
  const panel = $('#DataPanel');
  if (!panel.length) {
    const message = clean($('#LbSearchRes').text(), 200);
    if (/Could not find HAWB|לא נמצאו תוצאות/.test(message)) throw new NotFoundError(provider);
    throw new SchemaError(provider, message ? 'GCX returned an unknown search message' : 'GCX returned its form without an answer');
  }

  const cells = $('#EventsTable td');
  if (cells.length > MAX_ROWS) throw new SchemaError(provider, 'GCX returned too many scans');
  const text = (cell: ReturnType<typeof $>, prefix: string) => clean(cell.find(`span[id^="${prefix}"]`).first().text(), 200);
  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  cells.each((_, element) => {
    const cell = $(element);
    const event = scan(text(cell, 'lbEventDescrEng'), text(cell, 'lbEventDescrHeb'), text(cell, 'lbEventDate'), text(cell, 'lbEventTime'));
    const key = JSON.stringify([event.description, event.local_time]);
    if (!seen.has(key)) {
      seen.add(key);
      events.push(event);
    }
  });

  const name = clean($('#lbDeliveryCompnyName').text(), 80);
  const partner = name ? carrierIdFromPartner(name, clean($('#lbDeliveryCompLink').text(), 200)) : undefined;
  const handoff = partner && partner !== provider ? { delivery_carrier: partner } : {};

  if (!events.length) {
    // The panel's current status stands alone when the table lists no scan.
    const english = clean($('#LbCurrentStatusEng').text(), 200);
    const hebrew = clean($('#LbCurrentStatusHeb').text(), 200);
    if (!english && !hebrew) throw new NoHistoryError(provider);
    const current = scan(english, hebrew, clean($('#LbDateOfCurrentStat').text(), 20), clean($('#LBTimeOfCurrentStat').text(), 20));
    return { ...summary(current, current), summary_only: true, events: [], ...handoff };
  }
  // The table lists the newest scan first.
  return { ...summary(events[0]!, leadingScan(events, statusMap)), events, ...handoff };
}

function summary(latest: CarrierEvent, lead: CarrierEvent | undefined): CarrierResult {
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage && { current_stage: stage, current_stage_source: 'carrier_map' }),
    last_status_text: latest.description,
    last_update: null,
    last_update_local: latest.local_time,
  };
}
