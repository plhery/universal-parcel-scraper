/**
 * Mail Express's tracker, an ASP.NET WebForms page in its customer area. The page posts the item's ID as
 * `ctl01$iddi` with the form's state and its `Cerca` button, and answers with the same page: the ID back in
 * its field and, under it, the `ctl01_documento` table. For an item it holds, the table has one row giving the
 * product code (`Tipo`) and the time Mail Express took the item in (`Presa in carico`); for an ID it does not
 * hold, the table is empty.
 *
 * The page shows the time as `dd/mm/yyyy hh:mm:ss` without an offset: a wall clock.
 */
import { load, type CheerioAPI } from '../../core/transport/html.js';
import {
  IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError,
} from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';

export const PROVIDER = 'Mail Express';
export const MAIL_EXPRESS_MAX_BYTES = 512 * 1024;
// The form's own check: 14 digits, or 12.
const NUMBER = /^(?:\d{14}|\d{12})$/;
const ID_FIELD = 'ctl01$iddi';
const BUTTON = 'ctl01$esegui';
const TAKEN_IN = 'Presa in carico';
// Cloudflare fronts the customer area: a challenge or block page is no answer.
const BLOCKED = /<title>\s*(?:Just a moment|Attention Required|Access denied)|cf-chl-|challenge-platform|cf-error-details/i;
// The one row of the table: the product code, then the time the item was taken in.
const ROW = /^Tipo(?: (\S.*?))? Presa in carico(?: (\S.*))?$/;
const CLOCK = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})(?::(\d{2}))?$/;

/** A Mail Express ID, digits only, as the form takes it. */
export function normalizeMailExpressNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.replace(/[\s-]+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} IDs are 12 or 14 digits`);
  return number;
}

function page(html: string): CheerioAPI {
  if (BLOCKED.test(html)) throw new TransportError(PROVIDER, `${PROVIDER} returned a block page`);
  const $ = load(html);
  if ($(`form#Form1 input[name="${ID_FIELD}"]`).length !== 1 || $(`form#Form1 input[name="${BUTTON}"]`).length !== 1) {
    throw new SchemaError(PROVIDER, `${PROVIDER} no longer shows its tracking form`);
  }
  return $;
}

/** The form's state and its search button, with the ID, as the page posts them. */
export function searchForm(html: string, number: string): URLSearchParams {
  const $ = page(html);
  const fields = new URLSearchParams();
  $('form#Form1 input[type="hidden"][name]').each((_, input) => {
    fields.set($(input).attr('name')!, $(input).attr('value') ?? '');
  });
  if (!fields.get('__VIEWSTATE') || !fields.get('__EVENTVALIDATION')) {
    throw new SchemaError(PROVIDER, `${PROVIDER} omitted its tracking form state`);
  }
  fields.set(ID_FIELD, number);
  fields.set(BUTTON, $(`form#Form1 input[name="${BUTTON}"]`).attr('value') ?? 'Cerca');
  return fields;
}

/** `14/03/2026 10:32:05`, Italy's wall clock, checked as a real date and time. */
function wallClock(value: string): string {
  const match = CLOCK.exec(value);
  const day = match && calendarDay(Number(match[3]), Number(match[2]), Number(match[1]));
  if (!match || !day || Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6] ?? 0) > 59) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid time`);
  }
  return `${day}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
}

/** The page's answer to its search for the ID, bound to the ID it shows back in its field. */
export function parseMailExpressReply(html: string, raw: string): CarrierResult {
  const number = normalizeMailExpressNumber(raw);
  const $ = page(html);
  if (clean($(`input[name="${ID_FIELD}"]`).attr('value'), 64) !== number) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another ID`);
  }
  const results = $('#divTrack');
  const table = results.find('table#ctl01_documento');
  if (results.length !== 1 || table.length !== 1) throw new SchemaError(PROVIDER, `${PROVIDER} returned its page without its results`);
  // Anything else under the search is a part of the answer the parser does not know: never drop it silently.
  const rest = results.clone();
  rest.find('table#ctl01_documento').remove();
  if (clean(rest.text().replace(/<\/>/g, ''), 200)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an unknown result section`);

  const row = clean(table.text(), 300);
  if (!row) throw new NotFoundError(PROVIDER);
  const match = ROW.exec(row);
  const known = new Set(['ctl01_documento_tdes', 'ctl01_documento_Label6']);
  const extra = table.find('[id]').toArray().some((element) => !known.has($(element).attr('id')!) && clean($(element).text(), 40));
  if (!match || extra) throw new SchemaError(PROVIDER, `${PROVIDER} returned an unknown result layout`);

  const product = clean($('#ctl01_documento_tdes').text(), 40);
  const taken = clean($('#ctl01_documento_Label6').text(), 40);
  if (!taken) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  const event: CarrierEvent = { local_time: wallClock(taken), description: TAKEN_IN, stage: 'accepted', stage_source: 'carrier_map' };
  return {
    status: languageStageStatus('accepted'),
    current_stage: 'accepted',
    current_stage_source: 'carrier_map',
    last_status_text: TAKEN_IN,
    last_update: null,
    last_update_local: event.local_time!,
    expected_delivery: null,
    ...(product ? { service_name: product } : {}),
    events: [event],
  };
}
