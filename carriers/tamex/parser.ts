import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { ChallengeError, IndeterminateError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { scanStage } from './status.js';

const provider = 'tamex';
// "Reasons for the failure :", before the reason itself.
const REASON = /^اسباب الفشل\s*:\s*/;

export function parseTracking(html: string, number: string, httpStatus: number): CarrierResult {
  if (/cf-chl|_Incapsula_Resource|<title>\s*(?:Just a moment|Access Denied)/i.test(html)) {
    throw new ChallengeError(provider, 'Tamex tracker requires verification');
  }
  if (httpStatus !== 200) throw new SchemaError(provider, 'Tamex tracker unavailable');
  const $ = load(html);
  const forms = $('form').filter((_, form) => $(form).attr('action') === 'https://tamex.com.sa/track');
  const headings = $('.card-body > h2.text-center');
  if (forms.length !== 1 || headings.length !== 1) throw new SchemaError(provider, 'Unexpected Tamex tracking page');
  if (headings.text().trim() !== number) throw new IndeterminateError(provider, 'Tamex answered for another shipment');

  const rows = $('.card-body').filter((_, card) => $(card).children('h5.card-title, p.card-text').length > 0);
  if (!rows.length && headings.siblings('p.text-center').text().trim() === 'لايتوفر سجل للشحنة') throw new NotFoundError(provider);
  // Oldest first. The warehouses receive the parcel again in the customer's city, after the sorting: a receipt then
  // moves it on rather than accepting it.
  let moved = false;
  const events = rows.toArray().map(card => {
    const date = $(card).children('h5.card-title');
    // A failed delivery has a second line, its reason.
    const [wording = '', reason = '', ...more] = $(card).children('p.card-text').toArray().map(line => $(line).text().trim());
    const local_time = date.text().trim();
    const description = reason ? `${wording}: ${reason.replace(REASON, '')}` : wording;
    if (date.length !== 1 || !wording || more.length
        || !/^\d{4}-\d{2}-\d{2}$/.test(local_time) || !DateTime.fromISO(local_time, { zone: 'utc' }).isValid) {
      throw new SchemaError(provider, 'Invalid Tamex history row');
    }
    const read = scanStage(wording);
    const stage = read?.stage === 'accepted' && moved ? { ...read, stage: 'in_transit' as const } : read;
    if (stage && stage.stage !== 'registered' && stage.stage !== 'accepted') moved = true;
    return { local_time, description, ...(stage ? { stage: stage.stage, stage_source: stage.source } : {}) };
  }).reverse();

  const newest = events[0];
  if (!newest) throw new IndeterminateError(provider, 'Tamex returned no history');
  return {
    status: newest.stage ? languageStageStatus(newest.stage) : 'unknown',
    ...(newest.stage ? { current_stage: newest.stage, current_stage_source: newest.stage_source } : {}),
    last_status_text: newest.description, last_update_local: newest.local_time, events,
  };
}
