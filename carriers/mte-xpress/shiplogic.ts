import type { AdapterFactory } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
// Ship Logic is the portal Internet Express tracks on: the same status codes, wording and delivery window for every courier on it.
import { shipLogicWindow } from '../internet-express/parser.js';
import { HIDDEN_CODES, internetExpressStage, internetExpressWording, stageCollectionLegs } from '../internet-express/status.js';

/** A courier's portal on Ship Logic: its API host and its provider id there. */
export interface ShipLogicTenant {
  carrier: string;
  provider: string;
  /** The provider id the portal's provider directory gives the courier's portal host. */
  providerId: number;
  /** The API host the portal calls, e.g. `api.portal.mtexpress.co.za`. */
  api: string;
}

function status(tenant: ShipLogicTenant, code: unknown) {
  if (typeof code !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(code)) {
    throw new SchemaError(tenant.provider, 'Invalid Ship Logic status code');
  }
  return { code, description: internetExpressWording(code), stage: internetExpressStage(code) };
}

// Couriers write the two ends of a shipment as they like: a house number, a masked name, the place it is collected at or a
// stock word is no recipient.
const NO_NAME = /[\d*]|\b(?:lockers?|doors?|kiosks?|counters?)\b|^(?:customer|client|consignee|recipient|receiver)$/i;

export function parseShipLogic(payload: unknown, number: string, tenant: ShipLogicTenant): CarrierResult {
  const { provider } = tenant;
  if (!isRecord(payload) || !Array.isArray(payload.shipments)) throw new SchemaError(provider, 'Invalid shipment envelope');
  const shipment: unknown = payload.shipments[0];
  if (payload.shipments.length !== 1 || !isRecord(shipment) || shipment.provider_id !== tenant.providerId
      || ![shipment.custom_tracking_reference, shipment.short_tracking_reference].some(ref => clean(ref, 64).toUpperCase() === number)) {
    throw new IndeterminateError(provider, `Reply does not identify one matching ${provider} shipment`);
  }
  const rows = shipment.tracking_events;
  if (!Array.isArray(rows) || rows.length > 500) throw new SchemaError(provider, 'Invalid shipment history');
  const history = rows.flatMap((row: unknown) => {
    if (!isRecord(row) || typeof row.parcel_id !== 'number' || !Number.isSafeInteger(row.parcel_id) || row.parcel_id < 0) {
      throw new SchemaError(provider, 'Invalid scan record');
    }
    // Piece scans, and the operational events the portal leaves out of the history it shows.
    if (row.parcel_id !== 0 || (typeof row.status === 'string' && HIDDEN_CODES.has(row.status))) return [];
    const clock = explicitOffsetTime(row.date);
    if (!clock) throw new SchemaError(provider, 'Invalid scan time');
    const scan = status(tenant, row.status);
    const location = clean(row.location, 120);
    return [{ timestamp: clock.timestamp, event: {
      time: clock.iso, description: scan.description, provider_code: scan.code,
      ...(location ? { location } : {}),
      ...(scan.stage ? { stage: scan.stage, stage_source: 'carrier_map' } : {}),
    } }];
  });
  if (!history.length) throw new NoHistoryError(provider);
  history.sort((a, b) => b.timestamp - a.timestamp);
  const events = history.map(scan => scan.event);
  const summary = status(tenant, shipment.status);
  const current = HIDDEN_CODES.has(summary.code) ? status(tenant, events[0]!.provider_code) : summary;
  const stage = stageCollectionLegs(events, current.code);
  const delivered = stage === 'delivered' ? events.find(event => event.stage === 'delivered') : undefined;
  const service = clean(shipment.service_level_name, 80);
  const recipient = clean(shipment.delivery_to, 120);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    ...(current.code !== events[0]!.provider_code ? { provider_code: current.code } : {}),
    last_status_text: current.description,
    last_update: events[0]!.time,
    ...shipLogicWindow(shipment, stage, history[0]!.timestamp),
    ...(delivered ? { delivered_at: delivered.time } : {}),
    ...(service ? { service_name: service } : {}),
    ...(recipient && !NO_NAME.test(recipient) ? { receiver_name: recipient } : {}),
    events,
  };
}

/** One `GET {api}/tracking/shipments` with the reference and the courier's provider id, as its portal sends it. */
export function shipLogicAdapter(tenant: ShipLogicTenant): AdapterFactory {
  const { carrier, provider } = tenant;
  return environment => ({
    id: carrier,
    recordsSteps: true,
    steps: ['direct'],
    async track(input, context = {}) {
      context.signal?.throwIfAborted();
      const number = input.number.trim().toUpperCase();
      if (!/^[A-Z0-9]{5,40}$/.test(number)) throw new InvalidInputError(provider, 'Invalid tracking reference');
      return runSteps({ carrier, budgetMs: context.budgetMs ?? 15_000,
        signal: context.signal, recorder: environment.recorder }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
        const url = new URL(`https://${tenant.api}/tracking/shipments`);
        url.searchParams.set('tracking_reference', number);
        url.searchParams.set('provider_id', String(tenant.providerId));
        const { response, bytes } = await fetchBounded(url, {
          signal, headers: { 'User-Agent': userAgentOf(environment.userAgent), Accept: 'application/json' },
        }, { provider, timeoutMs: Math.max(1, Math.floor(remainingMs)), maxBytes: 512_000,
          allowHttpStatuses: [404], fetcher: environment.fetcher });
        const body = decodeText(bytes);
        if (/<title>\s*Just a moment|_cf_chl_opt|AwsWafIntegration/i.test(body.slice(0, 64_000))) {
          throw new ChallengeError(provider, `${provider} returned a browser check`);
        }
        if (response.status === 404) {
          if (body.trim() === 'could not find shipment or parcel with reference ' + number) throw new NotFoundError(provider);
          throw new IndeterminateError(provider, `${provider} tracking endpoint returned HTTP 404`);
        }
        let payload: unknown;
        try {
          payload = JSON.parse(body);
        } catch (cause) {
          throw new SchemaError(provider, `${provider} returned invalid JSON`, { cause });
        }
        return parseShipLogic(payload, number, tenant);
      } }]);
    },
  });
}
