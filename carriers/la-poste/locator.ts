/**
 * When a French Pickup shop, locker or post office is open, for a carrier that names it by its name and address: La
 * Poste's public locator lists the whole network, whose parcels Chronopost and DPD France leave there too.
 */
import type { CarrierResult } from '../../core/result/index.js';
import type { PickupHours } from '../../core/result/pickupHours.js';
import { PointDirectory, withPointAddress } from '../../core/runner/pointDirectory.js';
import { fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { pointHours } from './hours.js';

/** The locator's search by address. Asked for JSON, it gives the points within half a kilometre as their pages describe them. */
export const LOCATOR_SEARCH = 'https://localiser.laposte.fr/index.html';
/** The page's own settings come with each answer, over a megabyte of them. */
const MAX_BYTES = 4_000_000;

interface NamedPoint { name: string; street: string; postcode: string; town: string }

/** A point given as its name, its street on a line or two, then its French postcode and town. */
function namedPoint(point: string): NamedPoint | null {
  const lines = point.split('\n');
  const [, postcode, town] = /^(\d{5}) (\S.*)$/.exec(lines.at(-1)!) ?? [];
  return lines.length > 2 && postcode && town ? { name: lines[0]!, street: lines.slice(1, -1).join(' '), postcode, town } : null;
}

/** "Nino.Kid" and "NINO KID", "Rue de la Glacière" and "RUE DE LA GLACIERE" are written alike. */
const key = (value: unknown): string => typeof value === 'string'
  ? value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\d]/gu, '') : '';

/** A street without the number of the house, which DPD France often leaves out. */
const unnumbered = (street: unknown): string => typeof street === 'string' ? street.replace(/^\d+(?: ?(?:bis|ter|quater|[a-d]))?[ ,]+/i, '') : '';

/** Whether the locator's record is the point named: the same name, street and postcode. */
function isPoint(profile: Record<string, unknown>, { name, street, postcode }: NamedPoint): boolean {
  const address = profile.address;
  if (!isRecord(address) || address.countryCode !== 'FR' || address.postalCode !== postcode) return false;
  // A shop's own name is its `geomodifier`, and a post office's its town or quarter: "LA POSTE DE EXEMPLE CENTRE".
  const own = key(profile.geomodifier);
  const office = key(profile.name) === 'laposte' ? `lapostede${own}` : own;
  if (!own || ![own, office].includes(key(name))) return false;
  const { line1, line2 } = address;
  const streets = [key(line1), key(line1) + key(line2), ...(/^\d/.test(street) ? [] : [key(unnumbered(line1))])];
  return key(street) !== '' && streets.includes(key(street));
}

/** The hours in the locator's answer of the one point named, or null when it doesn't list it, or lists two. */
export function locatorHours(reply: unknown, point: string, readAt = new Date()): PickupHours | null {
  const named = namedPoint(point);
  const entities = isRecord(reply) && isRecord(reply.response) ? reply.response.entities : null;
  if (!named || !Array.isArray(entities)) return null;
  const found = entities.flatMap((entity: unknown) => isRecord(entity) && isRecord(entity.profile) && isPoint(entity.profile, named) ? [entity.profile] : []);
  return found.length === 1 ? pointHours(found[0]!, readAt) : null;
}

/** Tells when the point a parcel waits at is open. The history and the point stand without it. */
export class PickupLocator {
  private readonly points = new PointDirectory(async ({ timeoutMs, signal }, point): Promise<PickupHours | null> => {
    const { street, postcode, town } = namedPoint(point)!;
    const { bytes } = await fetchBounded(`${LOCATOR_SEARCH}?${new URLSearchParams({ q: `${street} ${postcode} ${town}` })}`, {
      signal, headers: { Accept: 'application/json', 'User-Agent': userAgentOf(this.userAgent) },
    }, { provider: 'La Poste locator', timeoutMs, maxBytes: MAX_BYTES, fetcher: this.fetcher });
    return locatorHours(parseJsonBytes(bytes, 'La Poste locator'), point);
  });

  constructor(private readonly fetcher?: typeof fetch, private readonly userAgent?: string) {}

  async withHours(result: CarrierResult, limits: { leftMs: number; signal?: AbortSignal }): Promise<CarrierResult> {
    // The carrier's partners abroad name their points alike.
    if (!namedPoint(result.pickup_point ?? '') || (result.destination_country ?? 'FR') !== 'FR') return result;
    let hours: PickupHours | null | undefined;
    const placed = await withPointAddress(result, limits, async (point, request) => {
      hours = await this.points.read(request, point);
      return null;
    });
    return hours ? { ...placed, pickup_hours: hours } : placed;
  }
}
