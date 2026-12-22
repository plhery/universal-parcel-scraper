import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { IndeterminateError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { classifyWording, holdsCollectionCode, languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';

export const PROVIDER = 'Tusk Logistics';
const stages = new Map<string, Stage>([
  ['created', 'registered'],
  ['label created', 'registered'],
  ['received by carrier', 'accepted'],
  ['in transit', 'in_transit'],
  ['out for delivery', 'out_for_delivery'],
  ['delivered', 'delivered'],
]);

// Who signed, after a scan's own words: "Delivered, signed by Sample Person".
const SIGNER = /[\s,;:–-]*\bsigned (?:for )?by\b\s*:?\s*(\S.*?)[.\s]*$/i;

/** A status's stage: the map, else the shared wording rules, else none. */
function statusStage(status: string): ClassifiedWording | null {
  const mapped = stages.get(status.toLowerCase());
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(status, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export function parseTuskLogistics(html: string, number: string): CarrierResult {
  const $ = load(html);
  const detail = $('li').toArray().map(item => $(item).text().trim());
  const references = detail.filter(text => /^Tracking Number:\s*/i.test(text));
  if (!references.length && $('h1').toArray().some(item => $(item).text().trim() === 'Shipment not found!')) {
    throw new NotFoundError(PROVIDER);
  }
  if (references.length !== 1 || references[0]!.replace(/^Tracking Number:\s*/i, '').toUpperCase() !== number) {
    throw new IndeterminateError(PROVIDER, 'Guest page did not identify the requested shipment');
  }
  const rows = $('table.parcel_table').filter((_, table) =>
    $(table).find('thead th').toArray().map(cell => $(cell).text().trim()).join('|') === 'Event Time|Status|City|State|Details',
  ).find('tbody tr').toArray();
  if (!rows.length) throw new NoHistoryError(PROVIDER);
  if (rows.length > 500) throw new SchemaError(PROVIDER, 'Tusk Logistics returned too many rows');
  const events = rows.map(row => {
    const cells = $(row).children('td').toArray();
    const [clock, status, city, state, details] = cells.map(cell => clean($(cell).text(), 240));
    const wall = DateTime.fromFormat(clock ?? '', 'M/d/yyyy h:mm a', { locale: 'en-US', zone: 'UTC' });
    if (cells.length !== 5 || !status || !wall.isValid) throw new SchemaError(PROVIDER, 'Invalid dated Tusk scan');
    const stage = statusStage(status);
    const location = [city, state].filter(Boolean).join(', ');
    return {
      local_time: wall.toFormat("yyyy-MM-dd'T'HH:mm:ss"),
      // The partner's sentence, unless it holds a code: then the status alone.
      description: details && !holdsCollectionCode(details) ? details : status,
      ...(location ? { location } : {}),
      ...(stage ? { stage: stage.stage, stage_source: stage.source } : {}),
    };
  });
  const latest = events[0]!;
  const summary = detail.find(text => /^Label Status:\s*/i.test(text))?.replace(/^Label Status:\s*/i, '');
  const summed = summary ? statusStage(summary) : null;
  const stage = summed?.stage ?? latest.stage;
  const signer = stage === 'delivered' ? SIGNER.exec(events.find((event) => event.stage === 'delivered')?.description ?? '')?.[1] : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: summed?.source ?? latest.stage_source } : {}),
    last_status_text: summary ?? latest.description,
    last_update: null,
    last_update_local: latest.local_time,
    expected_delivery: null,
    ...(signer ? { signed_by: signer } : {}),
    events,
  };
}
