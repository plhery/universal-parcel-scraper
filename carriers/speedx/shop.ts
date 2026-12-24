/**
 * The parcelshop a parcel waits at. SpeedX's page says only "Parcelshop" and its town, but the shop's own scans have the
 * shop's position, and SpeedX's parcelshops are Vinted Go's in the United States, whose public map lists each shop's
 * name, address and position: the same position, to the scan's six decimals, is the same shop.
 */
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';

/** A position in millionths of a degree, as finely as a scan gives it. */
export interface ShopPosition { latitude: number; longitude: number }

const MAP = 'https://vintedgo.com/en/carrier-locations';
const MICRO = 1_000_000;
// Half the side of the square asked for, some fifty metres: the shop alone, or it and its neighbours.
const AROUND = 500;
const MAX_NODES = 250_000;

/** The position two coordinates give, as the page's strings or the map's numbers, or undefined. */
export function speedxPosition(latitude: unknown, longitude: unknown): ShopPosition | undefined {
  const [north, east] = [latitude, longitude].map((value) =>
    (typeof value === 'number' || (typeof value === 'string' && /^-?\d{1,3}\.\d{4,}$/.test(value)) ? Number(value) : NaN));
  if (!(Math.abs(north!) <= 90 && Math.abs(east!) <= 180) || (north === 0 && east === 0)) return undefined;
  return { latitude: Math.round(north! * MICRO), longitude: Math.round(east! * MICRO) };
}

/** The map's page for the few metres around a position. */
export function shopMapUrl({ latitude, longitude }: ShopPosition): string {
  const bounds = { south: (latitude - AROUND) / MICRO, west: (longitude - AROUND) / MICRO,
    north: (latitude + AROUND) / MICRO, east: (longitude + AROUND) / MICRO };
  return `${MAP}?${new URLSearchParams({ country: 'us', region: 'usa', bounds: JSON.stringify(bounds) })}`;
}

// The map writes a coordinate with seven decimals, so its sixth can round either way.
const same = (left: number, right: number) => Math.abs(left - right) <= 1;

/**
 * The shop of the map's reply at a position: its name, then its street and its town. Rows are the JSON rows of the
 * reply (`flightRows`). No shop there, or two, is none.
 */
export function shopAt(rows: readonly unknown[], position: ShopPosition): string | null {
  const found = new Map<string, string>();
  const stack: unknown[] = [...rows];
  for (let visited = 0; stack.length && visited < MAX_NODES; visited += 1) {
    const node = stack.pop();
    if (Array.isArray(node)) { for (const child of node) stack.push(child); continue; }
    if (!isRecord(node)) continue;
    const at = node.point_type === 'parcel_shop' ? speedxPosition(node.lat, node.lng) : undefined;
    if (at && same(at.latitude, position.latitude) && same(at.longitude, position.longitude)) {
      const [name, street, town, state, postcode] = [node.name, node.address, node.city, node.state, node.postal_code].map((part) =>
        (typeof part === 'string' ? clean(part, 160) : ''));
      const point = [name, street, [town, [state, postcode].filter(Boolean).join(' ')].filter(Boolean).join(', ')];
      if (name && street) found.set(point.join('\n'), point.filter(Boolean).join('\n'));
      continue;
    }
    for (const child of Object.values(node)) stack.push(child);
  }
  return found.size === 1 ? [...found.values()][0]! : null;
}
