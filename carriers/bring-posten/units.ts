import { clean, cleanScalar, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';

/** The national map pages a pickup point's link opens, with the country each one's list of units is asked by. */
const MAPS: Readonly<Record<string, string>> = {
  'www.posten.no/kart': 'NO', 'www.bring.no/kart': 'NO', 'www.bring.se/karta': 'SE', 'www.bring.dk/kort': 'DK',
};
const LIST_TIMEOUT_MS = 6_000;
// What the list leaves of the lookup's time, so that its end never becomes the lookup's.
const LIST_RESERVE_MS = 500;
// Norway's list is five megabytes unpacked, half a megabyte on the way.
const LIST_MAX_BYTES = 16_000_000;
const LIST_KEPT_MS = 24 * 3_600_000;

export interface BringUnit { id: string; map: string }

/** The unit a parcel names as its pickup point, when the link beside it opens that unit on a national map. */
export function bringUnit(parcel: Record<string, unknown>): BringUnit | null {
  const id = cleanScalar(parcel.expectedPickupUnitId, 32);
  const link = clean(parcel.expectedPickupUnitURL, 300);
  if (!/^\d{4,10}$/.test(id) || !URL.canParse(link)) return null;
  const url = new URL(link);
  const map = `${url.host}${url.pathname}`;
  return Object.hasOwn(MAPS, map) && url.searchParams.get('ID') === id ? { id, map } : null;
}

/** Every unit's visiting address by its id: the street, then the postcode and town. */
export function bringAddresses(payload: unknown): Map<string, string> {
  const addresses = new Map<string, string>();
  for (const unit of isRecord(payload) && Array.isArray(payload.units) ? payload.units : []) {
    const row = isRecord(unit) && isRecord(unit.attributes) ? unit.attributes : {};
    const id = cleanScalar(row.enhetsnr, 32);
    const street = clean(row.besoksadresse, 160);
    const town = [cleanScalar(row.besoksadresse_postnr, 12), clean(row.besoksadresse_poststed, 100)].filter(Boolean).join(' ');
    if (id && street && town) addresses.set(id, `${street}\n${town}`);
  }
  return addresses;
}

/** The map pages' lists of units, one a country, each kept for a day: they answer no question about a single unit. */
export class BringUnits {
  private readonly lists = new Map<string, { addresses: Map<string, string>; until: number }>();

  constructor(private readonly options: { fetcher?: typeof fetch; userAgent?: string } = {}) {}

  /** The unit's address, or null when the list lacks it or cannot be read in time. */
  async address(unit: BringUnit, signal: AbortSignal, leftMs: number): Promise<string | null> {
    const country = MAPS[unit.map]!;
    const kept = this.lists.get(country);
    if (kept && kept.until > Date.now()) return kept.addresses.get(unit.id) ?? null;
    const timeoutMs = Math.min(LIST_TIMEOUT_MS, Math.floor(leftMs) - LIST_RESERVE_MS);
    if (timeoutMs < 500) return null;
    try {
      const { bytes } = await fetchBounded(`https://${unit.map}/_/service/no.posten.map/enonicUnits?country=${country}`,
        { signal, headers: { Accept: 'application/json', 'User-Agent': userAgentOf(this.options.userAgent) } },
        { provider: 'Bring', timeoutMs, maxBytes: LIST_MAX_BYTES, fetcher: this.options.fetcher });
      const addresses = bringAddresses(parseJsonBytes(bytes, 'Bring'));
      if (addresses.size) this.lists.set(country, { addresses, until: Date.now() + LIST_KEPT_MS });
      return addresses.get(unit.id) ?? null;
    } catch {
      signal.throwIfAborted();
      return null;
    }
  }
}
