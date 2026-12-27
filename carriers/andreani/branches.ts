import { dayHours, pickupHours, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';

/** Andreani's public list of its branches, which online shops read to offer them at checkout, without a key. */
export const ANDREANI_BRANCHES = 'https://apis.andreani.com/v2/sucursales';
/** Some 1,200 branches and plants. */
export const ANDREANI_BRANCHES_MAX_BYTES = 6_000_000;
const ZONE = 'America/Argentina/Buenos_Aires';

/** What the list tells about a branch: its address, and when it is open. */
export interface AndreaniBranch { address: string; hours: PickupHours | null }

const key = (name: string): string => name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const SPAN = String.raw`(\d{1,2}(?::\d{2})?) a (\d{1,2}(?::\d{2})?)`;
// "Lunes a viernes de 08:00 a 18:00 – Sábados de 08:00 a 13:00Hs", with a noon break at some: "10:00 a 14:00 y 18:00 a 22:00".
const WEEK = new RegExp(String.raw`^lunes a viernes:?(?: de)? ${SPAN}(?: y ${SPAN})?(?: ?hs)?(?:(?: ?[–-] ?| y )s[áa]bados?:?(?: de)? ${SPAN}(?: ?hs)?)?$`, 'iu');
const time = (text: string): string => text.includes(':') ? text : `${text}:00`;

/** The hours a branch's line tells, whole or not at all. It never speaks of Sundays, nor of Saturdays at some branches. */
function hoursOf(line: unknown, readAt: Date): PickupHours | null {
  const [, from, until, later, last, saturday, noon] = WEEK.exec(clean(line, 120)) ?? [];
  if (!from || !until) return null;
  const opening = (start?: string, end?: string): [string, string][] => start && end ? [[time(start), time(end)]] : [];
  const weekday = dayHours([...opening(from, until), ...opening(later, last)]);
  const weekend: DayHours | null = saturday ? dayHours(opening(saturday, noon)) : null;
  return weekday && pickupHours({ time_zone: ZONE, read_at: readAt.toISOString(), week: [...Array<DayHours>(5).fill(weekday), weekend, null] });
}

/**
 * The branches open to the public by their name for comparison, or null for a name several share. The list repeats many
 * under the numbers of Andreani's other systems, with test hours: the tracker's branches are those of its B2C channel.
 */
export function readAndreaniBranches(reply: unknown, readAt = new Date()): Map<string, AndreaniBranch | null> {
  const branches = new Map<string, AndreaniBranch | null>();
  for (const row of Array.isArray(reply) ? reply : []) {
    if (!isRecord(row) || row.canal !== 'B2C' || !isRecord(row.datosAdicionales) || row.datosAdicionales.seHaceAtencionAlCliente !== true) continue;
    const name = key(clean(row.descripcion, 120)), place = isRecord(row.direccion) ? row.direccion : {};
    if (!name) continue;
    const street = clean(place.calle, 120), number = clean(place.numero, 20), town = clean(place.localidad, 80);
    // A street without a number has a 0 for it.
    const address = street && town ? `${number && number !== '0' ? `${street} ${number}` : street}\n${clean(`${clean(place.codigoPostal, 12)} ${town}`)}` : '';
    branches.set(name, branches.has(name) || !address ? null : { address, hours: hoursOf(row.horarioDeAtencion, readAt) });
  }
  return branches;
}

/** The branch a parcel waits at, by the name its scan gives: "Sucursal Ejemplo (calle 1)". */
export const andreaniBranch = (branches: ReadonlyMap<string, AndreaniBranch | null>, point: string): AndreaniBranch | null =>
  branches.get(key(point.replace(/^Sucursal /, ''))) ?? null;
