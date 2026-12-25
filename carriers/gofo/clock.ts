/**
 * The clocks GOFO US dates its scans on, for a relay that keeps only a scan's
 * station and wall clock: Ship24's feed names the station GOFO gives
 * (`processLocation`), without its state, and writes the wall clock of the
 * zone GOFO gives it (`processTimeZone`). GOFO's own API names that zone on
 * every scan, which the adapter reads.
 */

/**
 * The stations GOFO named on the corpus's and benchmark's parcels and in its
 * replies the app read, by the zone it gave them. A delivery round is named
 * after the recipient's town and is left out: it keeps its delivery
 * station's zone.
 */
const STATION_ZONES: Readonly<Record<string, readonly string[]>> = {
  // GOFO dates Charlotte's scans on Eastern time too, the station SXW's copies name, and those of Livonia, by Detroit, which SPTEXP's copies name.
  // DHLink's copies name IND.H by its town, Lebanon, or as INDH.
  'America/New_York': ['Allentown', 'Ambridge', 'Apopka', 'Atlanta', 'Beltsville', 'Brooklyn', 'BWI.H', 'Carlstadt', 'Carteret', 'Charleston', 'Charlotte',
    'Cincinnati', 'Detroit', 'Doral', 'Elkridge', 'Fort Pierce', 'Hanover', 'Hicksville', 'IND.H', 'INDH', 'Jamaica', 'Lakeland', 'Lake Worth', 'Lebanon',
    'Livonia', 'Miami', 'Milford', 'New York', 'Oakland Park', 'Ocala', 'Orlando', 'Perth Amboy', 'Philadelphia', 'Raleigh', 'Springfield Gardens',
    'Suwanee', 'VPC01'],
  // The station serving Pensacola is in Cantonment, Florida's Panhandle: GOFO dates its scans, and the
  // round the feed names after Pensacola, on Central time. So it dates its Texas stations' scans.
  'America/Chicago': ['Austin', 'Cantonment', 'Cedar Rapids', 'Franklin Park', 'Houston', 'Kansas City', 'Katy', 'Kenner', 'Lewisville', 'McAllen',
    'Melrose Park', 'Mesquite', 'Omaha', 'Pensacola', 'Saint Louis', 'St Louis', 'St. Louis'],
  // Newark and Richmond are the Bay Area hubs. ORD02.V picks up in Chicago, on Pacific time.
  'America/Los_Angeles': ['Chino', 'Elk Grove', 'Fontana', 'LAX.H', 'Los Angeles', 'Newark', 'ORD02.V', 'Portland', 'Richmond', 'San Fernando Valley', 'San Francisco',
    'Seattle', 'Vernon'],
};

const STATIONS = new Map(Object.entries(STATION_ZONES).flatMap(([zone, names]) => names.map((name) => [name.toLowerCase(), zone])));

/** GOFO dates a label's creation on Pacific time wherever the parcel is (`processTimeZone` "US/Pacific"). */
const LABEL = /^shipping label created\b/i;

/** The zone of a GOFO US scan at `station`, worded `status`. Null for a name not listed, a delivery round's included. */
export function gofoScanZone(station: string, status: string): string | null {
  const name = station.trim().toLowerCase();
  if (name) return STATIONS.get(name) ?? null;
  return LABEL.test(status.trim()) ? 'America/Los_Angeles' : null;
}
