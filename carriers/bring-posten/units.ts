import { dayHours, pickupHours, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { clean, cleanScalar, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';

/** The national map pages a pickup point's link opens, with the country each one's list of units is asked by. */
const MAPS: Readonly<Record<string, string>> = {
  'www.posten.no/kart': 'NO', 'www.bring.no/kart': 'NO', 'www.bring.se/karta': 'SE', 'www.bring.dk/kort': 'DK',
};
const ZONES: Readonly<Record<string, string>> = { NO: 'Europe/Oslo', SE: 'Europe/Stockholm', DK: 'Europe/Copenhagen' };
const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
/** The kind of hours that are the unit's own, beside those of its post boxes. */
const OPENING_HOURS = 1000;
/** The `openingStatus` of a unit the map calls temporarily closed. */
const SHUT_FOR_NOW = 2;
/** Hours stand for the seven days after they are read, and the list is kept for one. */
const HOURS_COVER_MS = 8 * 24 * 3_600_000;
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

/** What the map tells about a unit. */
interface Listed { address: string; week: (DayHours | null)[] | null }

/** Whether a dated notice, or hours for a time, touches the days an answer of today covers. */
function comingUp(from: unknown, until: unknown, now: number): boolean {
  const [start, end] = [Date.parse(clean(from, 40)), Date.parse(clean(until, 40))];
  return !(start > now + HOURS_COVER_MS) && !(end < now);
}

/**
 * The unit's week: a weekday's spans (`10.00–12.00, 16.00–18.00`) or `open24H`. A weekday left out is unknown. While the
 * unit is shut, a notice stands or other hours count for a time, which are often a holiday's, the ordinary week says nothing.
 */
function weekOf(unit: Record<string, unknown>, now: number): (DayHours | null)[] | null {
  const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isRecord) : []);
  if (unit.openingStatus === SHUT_FOR_NOW || list(unit.messages).some(({ fromDate, toDate }) => comingUp(fromDate, toDate, now))
    || list(unit.temporaryOpeningHours).some(({ validFrom, validTo }) => comingUp(validFrom, validTo, now))) return null;
  const own = list(unit.apningstider).filter(({ type }) => type === OPENING_HOURS);
  const days = own.length === 1 && isRecord(own[0]!.perDay) ? own[0]!.perDay : {};
  const week = WEEKDAYS.map((day) => {
    const content = clean(isRecord(days[day]) ? days[day].content : '', 120);
    if (content === 'open24H') return dayHours([['00:00', '24:00']]);
    const spans = content.split(/\s*,\s*/).map((span) => /^(\d{1,2})\.(\d{2})\s*[–-]\s*(\d{1,2})\.(\d{2})$/.exec(span));
    return spans.every((span) => span !== null) ? dayHours(spans.map((span) => [`${span[1]}:${span[2]}`, `${span[3]}:${span[4]}`] as const)) : null;
  });
  return week.some(Boolean) ? week : null;
}

/** Every unit by its id: its visiting address, the street, then the postcode and town, and its week. */
export function bringUnits(payload: unknown, now = Date.now()): Map<string, Listed> {
  const units = new Map<string, Listed>();
  for (const unit of isRecord(payload) && Array.isArray(payload.units) ? payload.units : []) {
    const row = isRecord(unit) && isRecord(unit.attributes) ? unit.attributes : {};
    const id = cleanScalar(row.enhetsnr, 32);
    const street = clean(row.besoksadresse, 160);
    const town = [cleanScalar(row.besoksadresse_postnr, 12), clean(row.besoksadresse_poststed, 100)].filter(Boolean).join(' ');
    if (id && street && town) units.set(id, { address: `${street}\n${town}`, week: weekOf(row, now) });
  }
  return units;
}

/** The map pages' lists of units, one a country, each kept for a day: they answer no question about a single unit. */
export class BringUnits {
  private readonly lists = new Map<string, { units: Map<string, Listed>; readAt: number }>();

  constructor(private readonly options: { fetcher?: typeof fetch; userAgent?: string } = {}) {}

  /** The unit's address and hours, or null when the list lacks it or cannot be read in time. */
  async find(unit: BringUnit, signal: AbortSignal, leftMs: number): Promise<{ address: string; hours: PickupHours | null } | null> {
    const country = MAPS[unit.map]!;
    const told = ({ units, readAt }: { units: Map<string, Listed>; readAt: number }) => {
      const listed = units.get(unit.id);
      return listed ? { address: listed.address,
        hours: listed.week && pickupHours({ time_zone: ZONES[country], read_at: new Date(readAt).toISOString(), week: listed.week }) } : null;
    };
    const kept = this.lists.get(country);
    if (kept && kept.readAt + LIST_KEPT_MS > Date.now()) return told(kept);
    const timeoutMs = Math.min(LIST_TIMEOUT_MS, Math.floor(leftMs) - LIST_RESERVE_MS);
    if (timeoutMs < 500) return null;
    try {
      const { bytes } = await fetchBounded(`https://${unit.map}/_/service/no.posten.map/enonicUnits?country=${country}`,
        { signal, headers: { Accept: 'application/json', 'User-Agent': userAgentOf(this.options.userAgent) } },
        { provider: 'Bring', timeoutMs, maxBytes: LIST_MAX_BYTES, fetcher: this.options.fetcher });
      const list = { units: bringUnits(parseJsonBytes(bytes, 'Bring')), readAt: Date.now() };
      if (list.units.size) this.lists.set(country, list);
      return told(list);
    } catch {
      signal.throwIfAborted();
      return null;
    }
  }
}
