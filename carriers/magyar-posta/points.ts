import { dayHours, pickupHours, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { clean } from '../../core/transport/index.js';

/** Magyar Posta's public lists of its post offices, lockers and partners' points, which it renews every day. */
const LISTS = 'https://httpmegosztas.posta.hu/PartnerExtra/Out/PostInfo_';

/**
 * The list a point is in, by how the tracker names it: a locker "277 sz. automata - ...", a filling station's or
 * shop's point "45254 sz. MOL töltőállomás", and a post office by its town. The offices' list, the longest, is 2 MB.
 */
export function magyarPostaPointList(point: string): string {
  return `${LISTS}${/^\d+ sz\. automata\b/i.test(point) ? 'CS' : /^\d+ sz\./i.test(point) ? 'PP' : 'PM'}.xml`;
}

const WEEKDAYS = ['Hétfő', 'Kedd', 'Szerda', 'Csütörtök', 'Péntek', 'Szombat', 'Vasárnap'];

/** A point as its list has it: its name, street and town, and its week. */
interface MagyarPostaPoint { text: string; week: (DayHours | null)[] }

/** When the point is open. */
export function magyarPostaHours({ week }: MagyarPostaPoint, readAt: string): PickupHours | null {
  return pickupHours({ time_zone: 'Europe/Budapest', read_at: readAt, week });
}

/** A point's week: each day's one or two spans, a locker's `00:00`-`23:59` the whole day. A day left out is unknown. */
function weekOf(post: string): (DayHours | null)[] {
  const days = [...post.matchAll(/<days>(.*?)<\/days>/gs)].map(([, day]) => new Map([...day!.matchAll(/<(\w+)>([^<]*)<\/\1>/g)].map(([, name, value]) => [name, value!.trim()])));
  return WEEKDAYS.map((name) => {
    const [day, ...more] = days.filter((candidate) => candidate.get('day') === name);
    if (!day || more.length) return null;
    const span = (index: number) => [day.get(`From${index}`) ?? '', day.get(`To${index}`) ?? ''] as const;
    return dayHours([span(1), ...(span(2).some(Boolean) ? [span(2)] : [])]);
  });
}

/**
 * The points of one list with their streets and hours, by name and town as the tracker writes them, "Kaba posta, Kaba". The list's
 * `zipCode` is often the office's own for its mail, 1826 for a locker in Budapest's 19th district, so it is left out.
 */
export function parseMagyarPostaPoints(xml: string): Map<string, MagyarPostaPoint> {
  const points = new Map<string, MagyarPostaPoint>();
  for (const [, body] of xml.matchAll(/<post\b[^>]*>(.*?)<\/post>/gs)) {
    const field = (name: string, within = body!) => clean(new RegExp(`<${name}>([^<]*)</${name}>`).exec(within)?.[1], 160);
    // The street's own name stands in a field named as the point's.
    const [, before = '', street = ''] = /^(.*?)<street>(.*?)<\/street>/s.exec(body!) ?? [];
    const [name, town] = [field('name', before), field('city', before)];
    const [road, type] = [field('name', street), field('type', street)];
    // A road's name can end with its type already.
    const line = [road, road.endsWith(` ${type}`) ? '' : type, field('houseNumber', street)].filter(Boolean).join(' ');
    if (name && town && line) points.set(`${name}, ${town}`, { text: `${name}\n${line}\n${town}`, week: weekOf(body!) });
  }
  return points;
}
