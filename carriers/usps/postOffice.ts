// The office's opening hours, which end the place: "Mon-Fri 9:00 AM-4:30 PMSat 10:00 AM-11:30 AM".
const HOURS = /\s(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b[^,]*\d{1,2}:\d{2} [AP]M.*$/;
// The office named after its town: "EXAMPLE CITY 12 MAIN ST EXAMPLE CITY NY 10001-9998".
const OWN_TOWN = /^(.+?) (.+) \1 ([A-Z]{2}) (\d{5})(?:-\d{4})?$/;
// Another office: "EXAMPLE STATION 12 MAIN ST EXAMPLE CITY NY 10001-9998". Nothing parts its street from its town.
const OTHER_NAME = /^(\D+?) (\d.*) ([A-Z]{2}) (\d{5})(?:-\d{4})?$/;

export interface PostOffice {
  /** The town with its state and ZIP code, as USPS writes any other scan's; with the street before it when nothing parts the two. */
  location: string;
  /** The office's name, then its address on the lines below. */
  point: string;
}

/**
 * The post office an item waits at. "Available for Pickup" gives it in one line where other scans give a town: its
 * name, its address and its opening hours. The hours are not kept. Null for any other place.
 */
export function uspsPostOffice(place: string): PostOffice | null {
  const address = place.replace(HOURS, '').trim();
  const own = OWN_TOWN.exec(address);
  if (own) {
    const town = `${own[1]}, ${own[3]} ${own[4]}`;
    return { location: town, point: `${own[1]} Post Office\n${own[2]}\n${town}` };
  }
  const other = address === place ? null : OTHER_NAME.exec(address);
  if (!other) return null;
  const rest = `${other[2]}, ${other[3]} ${other[4]}`;
  return { location: rest, point: `${other[1]} Post Office\n${rest}` };
}

// What USPS writes between the city and the country of an office of exchange in Japan: "TOKYO INT V BAG 9, JAPAN".
const MAIL_BAG = / INT V BAG \d+(?=,|$)/;

/** A scan's place as USPS writes it, without the number of a mail bag: "TOKYO, JAPAN". */
export const uspsPlace = (place: string): string => place.replace(MAIL_BAG, '');
