import { DateTime } from 'luxon';
import type { AdapterFactory } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { classifyWording, languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { xmlDocument, type XmlNode } from '../../core/transport/xml.js';

/**
 * FACTS, Carrier Logistics' freight system, whose tracker serves each carrier on it under
 * tracking.carrierlogistics.com/scripts/<code>.pol/, or on the carrier's own host. Its open XML trace
 * `protracexml.htm` takes a PRO number and answers the shipment and its history rows, or
 * `Invalid pronumber <number>`. A tenant brings its path code or own directory, its number shape and the
 * stage of its own row wordings.
 */
export type FactsSite = FactsTenant & (
  /** The tenant's segment in /scripts/<code>.pol/ on Carrier Logistics' host. */
  | { readonly code: string; readonly base?: never }
  /** The trace's directory on the carrier's own FACTS host, ending in a slash. */
  | { readonly base: string; readonly code?: never }
);

interface FactsTenant {
  readonly provider: string;
  readonly number: RegExp;
  /** A row's stage from its wording; the platform's wordings and the shared wording rules when omitted. */
  readonly scanStage?: (wording: string) => ClassifiedWording | null;
  /** Whether a row is a truck en route, which after the round has started is the round. */
  readonly isEnRoute?: (wording: string) => boolean;
}

export const maxBytes = 256 * 1024;
const place = /^\p{L}[\p{L} .'-]{0,59}, [A-Z]{2}$/u;

/**
 * Row wordings the platform gives its tenants alike, which the shared wording rules do not read:
 * Moran Transportation's, BSP Trans's and Gardewine's traces open with the shipper's pickup request.
 */
const platformStages = new Map<string, Stage>([['pickup request received', 'registered']]);

/** A row's stage by the platform's wordings and the shared wording rules, for a tenant whose own wordings are unseen. */
export function sharedScanStage(wording: string): ClassifiedWording | null {
  const platform = platformStages.get(normalizeStatusWording(wording));
  if (platform) return { stage: platform, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

function field(provider: string, node: XmlNode, name: string): string {
  const fields = node.children.filter(child => child.name === name && !child.uri);
  if (fields.length > 1 || fields[0]?.children.length) throw new SchemaError(provider, `Invalid ${name}`);
  return fields[0]?.text.trim() ?? '';
}

/** A tenant's trace for one PRO number. */
export function parseFactsTrace(site: FactsSite, xml: string, number: string, httpStatus: number): CarrierResult {
  const { provider } = site;
  if (/cf-chl|_Incapsula_Resource|<title>\s*(?:Just a moment|Access Denied)/i.test(xml)) {
    throw new ChallengeError(provider, `${provider} tracker requires verification`);
  }
  const root = xmlDocument(xml, maxBytes);
  if (httpStatus !== 200 || !root || root.uri) throw new SchemaError(provider, 'Invalid shipment trace');
  if (root.name === 'error' && field(provider, root, 'errormessage') === `Invalid pronumber ${number}`) throw new NotFoundError(provider);
  if (root.name !== 'protrace') throw new SchemaError(provider, 'Unexpected shipment trace');
  // The tracker drops a number's leading zeros and answers that shorter PRO, which is another shipment.
  if (field(provider, root, 'pronumb') !== number) throw new IndeterminateError(provider, `${provider} answered for another PRO`);

  const histories = root.children.filter(child => child.name === 'shiphists' && !child.uri);
  if (histories.length !== 1) throw new IndeterminateError(provider, `${provider} returned no usable history`);
  const scanStage = site.scanStage ?? sharedScanStage;
  const events: CarrierEvent[] = histories[0]!.children.map(row => {
    if (row.name !== 'shiphist' || row.uri) throw new SchemaError(provider, 'Invalid history row');
    const description = field(provider, row, 'histcode');
    const day = field(provider, row, 'histdate');
    const time = field(provider, row, 'histtime');
    const clock = DateTime.fromISO(/\d/.test(time) ? `${day}T${time}` : day, { zone: 'utc' });
    if (!description || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !clock.isValid) throw new SchemaError(provider, 'Invalid history event');
    const local_time = /\d/.test(time) ? clock.toFormat("yyyy-MM-dd'T'HH:mm:ss") : day;
    const remark = field(provider, row, 'histremarks');
    const stage = scanStage(description);
    return { description, local_time, ...(place.test(remark) ? { location: remark } : {}),
      ...(stage ? { stage: stage.stage, stage_source: stage.source } : {}) };
  }).sort((left, right) => right.local_time.localeCompare(left.local_time));

  if (site.isEnRoute) {
    let previous: string | undefined;
    for (const event of [...events].reverse()) {
      if (previous === 'out_for_delivery' && site.isEnRoute(event.description!)) event.stage = previous;
      previous = event.stage ?? previous;
    }
  }
  const newest = events[0];
  if (!newest) throw new NoHistoryError(provider);
  const lead = events.find(event => event.stage);
  const delivered = field(provider, root, 'prodelivered').toLowerCase() === 'yes';
  const stage = delivered ? 'delivered' : lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: delivered ? 'carrier_map' : lead!.stage_source } : {}),
    last_status_text: newest.description!, last_update_local: newest.local_time!, events,
  };
}

/** The trace's address for one PRO number. */
export function factsTraceUrl(site: FactsSite, number: string): string {
  const directory = site.base ?? `https://tracking.carrierlogistics.com/scripts/${site.code}.pol/`;
  return `${directory}protracexml.htm?` + new URLSearchParams({ pronum: number }).toString();
}

/** A FACTS tenant's adapter: one read of its open trace. */
export function factsAdapter(site: FactsSite): AdapterFactory {
  const { provider } = site;
  return environment => ({
    id: provider, recordsSteps: true, steps: ['direct'],
    async track(input, context = {}) {
      const number = input.number.trim().toUpperCase();
      if (!site.number.test(number)) throw new InvalidInputError(provider, 'Invalid tracking number format');
      return runSteps({ carrier: provider, recorder: environment.recorder, signal: context.signal, budgetMs: context.budgetMs ?? 15_000 }, [{
        id: 'direct',
        async run({ signal, remainingMs }) {
          const { bytes, response } = await fetchBounded(factsTraceUrl(site, number), { signal, headers: { 'User-Agent': userAgentOf(environment.userAgent) } }, {
            provider, timeoutMs: remainingMs, fetcher: environment.fetcher, maxBytes, allowHttpStatuses: [404, 410],
          });
          return parseFactsTrace(site, decodeText(bytes, 'windows-1252'), number, response.status);
        },
      }]);
    },
  });
}
