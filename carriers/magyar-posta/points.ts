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

/**
 * The points of one list with their streets, by name and town as the tracker writes them, "Kaba posta, Kaba". The list's
 * `zipCode` is often the office's own for its mail, 1826 for a locker in Budapest's 19th district, so it is left out.
 */
export function parseMagyarPostaPoints(xml: string): Map<string, string> {
  const points = new Map<string, string>();
  for (const [, body] of xml.matchAll(/<post\b[^>]*>(.*?)<\/post>/gs)) {
    const field = (name: string, within = body!) => clean(new RegExp(`<${name}>([^<]*)</${name}>`).exec(within)?.[1], 160);
    // The street's own name stands in a field named as the point's.
    const [, before = '', street = ''] = /^(.*?)<street>(.*?)<\/street>/s.exec(body!) ?? [];
    const [name, town] = [field('name', before), field('city', before)];
    const [road, type] = [field('name', street), field('type', street)];
    // A road's name can end with its type already.
    const line = [road, road.endsWith(` ${type}`) ? '' : type, field('houseNumber', street)].filter(Boolean).join(' ');
    if (name && town && line) points.set(`${name}, ${town}`, `${name}\n${line}\n${town}`);
  }
  return points;
}
