import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { ChallengeError, IndeterminateError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { holdsCollectionCode, languageStageStatus, trackingLanguageStage, type Stage } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { stageForWording } from './status.js';

export const provider = 'marken';
export const referencePattern = /^[A-Z0-9]{6,20}$/;

// Who signed, after a scan's own words: "Delivered, signed by Sample Person".
const SIGNER = /[\s,;:–-]*\bsigned (?:for )?by\b\s*:?\s*(\S.*?)[.\s]*$/i;
// Words for whoever took it, which name nobody.
const NOBODY = /^(?:the )?(?:self|customer|client|consignee|recipient|receiver|reception)$/i;

function clockOf(value: string): string | undefined {
  const parsed = DateTime.fromFormat(value.replace(/\bSEPT\b/i, 'SEP'), "yyyy MMM d 'AT' HH:mm", {
    locale: 'en', zone: 'UTC',
  });
  return parsed.isValid ? parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") : undefined;
}

function eventOf(wording: string, rawClock: string): CarrierEvent & { stage?: Stage } {
  const clock = clockOf(rawClock);
  const words = wording.replace(SIGNER, '') || wording;
  const mapped = stageForWording(words);
  const stage = mapped ?? trackingLanguageStage(words);
  return {
    ...(wording ? { description: wording, provider_code: words } : {}),
    ...(clock ? { local_time: clock } : {}),
    ...(stage ? { stage, stage_source: mapped ? 'carrier_map' : 'wording:language' } : {}),
  };
}

// "Town, Region<br>Country", with the ZIP code before the country in the United States.
function destinationOf(markup: string): Pick<CarrierResult, 'destination_country' | 'receiver_address'> {
  const [town, second, ...more] = markup.split(/<br\s*\/?>/i).map(line => clean(load(line).text(), 150));
  const [, zip, name] = /^(?:([A-Z0-9 -]*\d[A-Z0-9 -]*),\s*)?(\D+)$/i.exec(second ?? '') ?? [];
  const country = more.length ? null : countryCode(name);
  if (!country) return {};
  return { destination_country: country, ...(town ? { receiver_address: [town, zip].filter(Boolean).join(' ') } : {}) };
}

export function parseTracking(html: string, reference: string): CarrierResult {
  const $ = load(html);
  if (/^(?:Just a moment|Access Denied|Verification required)/i.test(clean($('title').text()))
    || $('form#challenge-form').length) {
    throw new ChallengeError(provider, 'Marken returned a verification page');
  }
  const field = $('form input#jobNumber[name="jobNumber"]');
  if (field.length !== 1) throw new SchemaError(provider, 'Marken omitted its job tracking form');
  if (clean(field.attr('value')).toUpperCase() !== reference) {
    throw new IndeterminateError(provider, 'Marken echoed a different job reference');
  }
  const wrapper = field.closest('form').siblings('div.mt-4');
  const panel = wrapper.children('div.border-t');
  if (panel.length === 0 && /(?:no (?:shipment|result|record)|not found|could not find)/i.test(clean(wrapper.text()))) {
    throw new NotFoundError(provider);
  }
  const fields = panel.children('dl').children('dt').toArray();
  const destination = fields.findIndex(term => clean($(term).text()) === 'Destination');
  const values = new Map(fields.flatMap<[string, string]>((term, index) =>
    index % 2 === 0 && fields[index + 1] ? [[clean($(term).text()), clean($(fields[index + 1]).text())]] : []));
  if (panel.length !== 1 || !values.has('Tracking ID')) {
    throw new SchemaError(provider, 'Marken omitted the tracked shipment panel');
  }
  if (values.get('Tracking ID')?.toUpperCase() !== reference) {
    throw new IndeterminateError(provider, 'Marken returned a different shipment');
  }
  const events = panel.children('ul').children('li').toArray().flatMap(row => {
    const spans = $(row).children('div').children('span.block');
    const wording = clean(spans.eq(-2).text(), 150);
    const rawClock = clean(spans.last().text(), 70);
    return wording && !holdsCollectionCode(wording) && rawClock ? [eventOf(wording, rawClock)] : [];
  }).reverse();

  const summary = panel.children('div').first().children('p');
  const rawStatus = clean(summary.first().text(), 170);
  const wording = /^Delivered\s+at\b/i.test(rawStatus) ? 'Delivered'
    : holdsCollectionCode(rawStatus) ? '' : rawStatus;
  const current = wording ? eventOf(wording, clean(summary.eq(1).text(), 70)) : events[0];
  if (!current) throw new NoHistoryError(provider);

  const weight = /^(\d+(?:[.,]\d+)?)\s*kg$/i.exec(values.get('Weight') ?? '');
  const staged = current.stage ? current : events.find(event => event.stage);
  const stage = staged?.stage;
  // The page gives the signer in a box of its own under the banner, or in the banner.
  const signature = panel.children('div').toArray().slice(1).map(box => clean($(box).text(), 170))
    .find(text => /^signed by\b/i.test(text)) ?? rawStatus;
  const named = stage === 'delivered' && !holdsCollectionCode(signature) ? SIGNER.exec(signature)?.[1] : undefined;
  const signer = named && !NOBODY.test(named) ? named : undefined;
  const due = clockOf(values.get('Scheduled Delivery Date') ?? '')?.slice(0, 10);
  const reached = [current, ...events].map(event => event.local_time?.slice(0, 10) ?? '').sort().at(-1) ?? '';
  const awaited = due && due >= reached && !['delivered', 'returned', 'ready_for_pickup'].includes(stage ?? '');
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged?.stage_source } : {}),
    ...(current.provider_code ? { provider_code: current.provider_code } : {}),
    last_status_text: signer && signature === rawStatus && wording === 'Delivered' ? `Delivered (signed by ${signer})` : current.description ?? null,
    ...(signer ? { signed_by: signer } : {}),
    last_update: null,
    ...(current.local_time ? { last_update_local: current.local_time } : {}),
    ...(awaited ? { expected_delivery: due } : {}),
    ...(destination >= 0 ? destinationOf($(fields[destination + 1]).html() ?? '') : {}),
    ...(weight ? { weight_kg: Number(weight[1]!.replace(',', '.')) } : {}),
    ...(events.length === 0 ? { summary_only: true } : {}),
    events,
  };
}
