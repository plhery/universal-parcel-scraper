import type { CarrierResult } from '../../core/result/index.js';
import { cleanScalar } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';

const record = (value: unknown): JsonObject => (isRecord(value) ? value : {});

/**
 * The postcode and town a shipment is delivered to. eos repeats them in the `GeoLocation` of its
 * rows, whose own `City` is where the row was scanned; rows that disagree name no single place.
 */
function deliveryPlace(shipments: readonly JsonObject[]): string {
  const places = new Set(shipments.flatMap((shipment) => (Array.isArray(shipment.History) ? shipment.History as unknown[] : []))
    .map((row) => record(record(row).GeoLocation))
    .map((place) => [cleanScalar(place.Zip, 20), cleanScalar(place.City, 120)].filter(Boolean).join(' ')).filter(Boolean));
  return places.size === 1 ? [...places][0]! : '';
}

/**
 * Who an eos shipment is for: its `Recipient` block (`Name`, `Street`, `City` with the postcode) or
 * `Consignee` block (`Name`, `Address`), else the postcode and town its rows give. Shared with PostLogistics.
 */
export function eosRecipient(shipments: readonly JsonObject[]): Pick<CarrierResult, 'receiver_name' | 'receiver_address'> {
  const block = shipments.flatMap((shipment) => [record(shipment.Recipient), record(shipment.Consignee)])
    .find((recipient) => Object.keys(recipient).length) ?? {};
  const name = cleanScalar(block.Name, 120);
  // `Address` is the whole address; `Street` stands above the town.
  const address = cleanScalar(block.Address, 300)
    || [cleanScalar(block.Street, 200), cleanScalar(block.City, 120) || deliveryPlace(shipments)].filter(Boolean).join('\n');
  return { ...(name ? { receiver_name: name } : {}), ...(address ? { receiver_address: address } : {}) };
}

/** The name in a shipment's `Signature` block; its image is not read. */
export function eosSigner(shipments: readonly JsonObject[]): string | undefined {
  return shipments.map((shipment) => cleanScalar(record(shipment.Signature).Name, 120)).find(Boolean);
}
