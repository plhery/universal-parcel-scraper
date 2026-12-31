import { describe, expect, it, vi } from 'vitest';
import type { CarrierEvent } from '../core/result/index.js';
import { airportTimeZone, carrierHomeZone, dateLocalClocks, locatePlace, placeTimeZone, splitRegionTownZone } from './index.js';
import { exchangeOfficeZone } from './exchangeOffices.js';

vi.setConfig({ testTimeout: 30_000 });

const zoneOf = (location: string) => placeTimeZone(locatePlace(location)!);
const dated = (event: CarrierEvent | undefined) => event && [event.time, event.time_zone, event.time_zone_basis];

describe('placeTimeZone', () => {
  it("reads Indonesia's towns on their own clock where another clock's principal place is nearer", () => {
    const zone = (town: string) => placeTimeZone(locatePlace(town, { countries: ['ID'] })!);
    for (const town of ['JEMBER, JAWA TIMUR', 'BANYUWANGI, JAWA TIMUR', 'SURABAYA, JAWA TIMUR', 'JAKARTA']) expect(zone(town), town).toBe('Asia/Jakarta');
    for (const town of ['DENPASAR, BALI', 'MATARAM', 'MAKASSAR', 'MANADO', 'BALIKPAPAN', 'BANJARMASIN']) expect(zone(town), town).toBe('Asia/Makassar');
    for (const town of ['PONTIANAK', 'PALANGKARAYA']) expect(zone(town), town).toBe('Asia/Pontianak');
    for (const town of ['AMBON', 'TERNATE', 'JAYAPURA']) expect(zone(town), town).toBe('Asia/Jayapura');
  });

  it('keeps Central time in Florida west of the Apalachicola River, but Eastern in Gulf County south of the waterway', () => {
    for (const town of ['Pensacola, FL', 'Panama City, FL', 'Mexico Beach, FL', 'Marianna, FL', 'Blountstown, FL', 'Wewahitchka, FL']) {
      expect(zoneOf(town), town).toBe('America/Chicago');
    }
    for (const town of ['Port St. Joe, FL', 'Apalachicola, FL', 'Bristol, FL', 'Chattahoochee, FL', 'Tallahassee, FL', 'Orlando, FL']) {
      expect(zoneOf(town), town).toBe('America/New_York');
    }
    // A town an adapter reads with its state: null in a state of one clock or for a town not found there.
    expect(splitRegionTownZone('US', 'FL', 'PENSACOLA')).toBe('America/Chicago');
    expect(splitRegionTownZone('US', 'FL', 'Orlando')).toBe('America/New_York');
    expect(splitRegionTownZone('US', 'FL', 'Example City')).toBeNull();
    expect(splitRegionTownZone('US', 'NY', 'Albany')).toBeNull();
  });

  it("keeps Mountain time in Texas's El Paso and Hudspeth counties, Central east of them", () => {
    for (const town of ['El Paso, TX', 'Fort Hancock, TX', 'Sierra Blanca, TX', 'Dell City, TX']) expect(zoneOf(town), town).toBe('America/Denver');
    for (const town of ['Van Horn, TX', 'Valentine, TX', 'Odessa, TX', 'Houston, TX']) expect(zoneOf(town), town).toBe('America/Chicago');
    expect(splitRegionTownZone('US', 'TX', 'SIERRA BLANCA')).toBe('America/Denver');
    expect(splitRegionTownZone('US', 'TX', 'Hankamer')).toBe('America/Chicago');
  });

  it('keeps Eastern time in eastern Tennessee and Central time in western Kentucky, on either side of the county lines', () => {
    for (const town of ['Bristol, TN', 'Knoxville, TN', 'Chattanooga, TN', 'Oneida, TN', 'Harriman, TN', 'Dayton, TN']) {
      expect(zoneOf(town), town).toBe('America/New_York');
    }
    for (const town of ['Nashville, TN', 'Crossville, TN', 'Jamestown, TN', 'Pikeville, TN', 'Jasper, TN']) {
      expect(zoneOf(town), town).toBe('America/Chicago');
    }
    for (const town of ['Bowling Green, KY', 'Paducah, KY', 'Hardinsburg, KY', 'Columbia, KY', 'Albany, KY']) {
      expect(zoneOf(town), town).toBe('America/Chicago');
    }
    for (const town of ['Louisville, KY', 'Brandenburg, KY', 'Campbellsville, KY', 'Somerset, KY', 'Monticello, KY']) {
      expect(zoneOf(town), town).toBe('America/New_York');
    }
    expect(splitRegionTownZone('US', 'TN', 'BRISTOL')).toBe('America/New_York');
    expect(splitRegionTownZone('US', 'KY', 'BOWLING GREEN')).toBe('America/Chicago');
  });

  it("keeps Central time in Indiana's north-western and south-western counties, Eastern in the rest", () => {
    for (const town of ['Gary, IN', 'Michigan City, IN', 'Valparaiso, IN', 'Knox, IN', 'Rensselaer, IN', 'Evansville, IN',
      'Princeton, IN', 'Boonville, IN', 'Tell City, IN']) expect(zoneOf(town), town).toBe('America/Chicago');
    for (const town of ['South Bend, IN', 'Plymouth, IN', 'Winamac, IN', 'Monticello, IN', 'Indianapolis, IN', 'Vincennes, IN',
      'Petersburg, IN', 'Jasper, IN', 'English, IN', 'Corydon, IN']) expect(zoneOf(town), town).toBe('America/New_York');
    expect(splitRegionTownZone('US', 'IN', 'EVANSVILLE')).toBe('America/Chicago');
    expect(splitRegionTownZone('US', 'IN', 'Indianapolis')).toBe('America/New_York');
  });

  it("keeps the other clock in the parts of Idaho, Oregon, Michigan, the Plains and the Dakotas that have one", () => {
    for (const [zone, towns] of [
      ['America/Los_Angeles', ['Sandpoint, ID', 'Priest River, ID', "Coeur d'Alene, ID", 'Lewiston, ID', 'Moscow, ID', 'Grangeville, ID', 'Elk City, ID', 'Portland, OR', 'Huntington, OR', 'Burns, OR']],
      ['America/Boise', ['Boise, ID', 'Riggins, ID', 'McCall, ID', 'Salmon, ID', 'Ontario, OR', 'Vale, OR', 'Jordan Valley, OR']],
      ['America/Chicago', ['Ironwood, MI', 'Iron Mountain, MI', 'Menominee, MI', 'Colby, KS', 'North Platte, NE', 'Valentine, NE', 'Pierre, SD',
        'Fort Pierre, SD', 'Mobridge, SD', 'Bismarck, ND', 'Watford City, ND']],
      ['America/Detroit', ['Marquette, MI', 'Escanaba, MI', 'Ontonagon, MI']],
      ['America/Denver', ['Goodland, KS', 'Scottsbluff, NE', 'Ogallala, NE', 'Mullen, NE', 'Rapid City, SD', 'Lemmon, SD', 'Philip, SD', 'Dickinson, ND', 'Bowman, ND']],
    ] as const) for (const town of towns) expect(zoneOf(town), town).toBe(zone);
    expect(splitRegionTownZone('US', 'ID', 'SANDPOINT')).toBe('America/Los_Angeles');
    expect(splitRegionTownZone('US', 'SD', 'Sioux Falls')).toBe('America/Chicago');
  });

  it('keeps the other clock in the border towns and far parts of states and provinces elsewhere', () => {
    for (const [zone, towns] of [
      ['America/New_York', ['Phenix City, AL', 'Atlanta, GA']],
      ['America/Chicago', ['Auburn, AL', 'Eufaula, AL']],
      ['America/Denver', ['West Wendover, NV']],
      ['America/Los_Angeles', ['Elko, NV']],
      ['America/Edmonton', ['Cranbrook, BC', 'Fernie, BC']],
      ['America/Vancouver', ['Kelowna, BC', 'Nelson, BC']],
      ['America/Winnipeg', ['Kenora, ON', 'Dryden, ON']],
      ['America/Toronto', ['Thunder Bay, ON']],
      ['America/Goose_Bay', ['Labrador City, NL', 'Happy Valley-Goose Bay, NL']],
      ['America/St_Johns', ['Corner Brook, NL']],
      ['America/Rankin_Inlet', ['Arviat, NU', 'Rankin Inlet, NU']],
      ['Australia/Broken_Hill', ['Broken Hill, NSW']],
      ['Australia/Sydney', ['Dubbo, NSW']],
    ] as const) for (const town of towns) expect(zoneOf(town), town).toBe(zone);
  });

  it("reads a town's clock from its region in Mexico, Russia, Indonesia, Mongolia and DR Congo, not from the nearest city", () => {
    for (const [country, zone, towns] of [
      ['MX', 'America/Mexico_City', ['Guadalajara', 'Aguascalientes', 'Zacatecas', 'Tuxtla Gutiérrez']],
      ['MX', 'America/Mazatlan', ['Tepic', 'Culiacán']],
      ['MX', 'America/Monterrey', ['Durango', 'Torreón', 'Tampico']],
      ['MX', 'America/Matamoros', ['Nuevo Laredo', 'Reynosa', 'Piedras Negras']],
      ['MX', 'America/Tijuana', ['Mexicali']],
      ['MX', 'America/Cancun', ['Chetumal']],
      ['MX', 'America/Ciudad_Juarez', ['Ciudad Juárez']],
      ['RU', 'Europe/Moscow', ['Kazan', 'Voronezh', 'Tambov', 'Ukhta', 'Grozny']],
      ['RU', 'Asia/Yekaterinburg', ['Orenburg', 'Surgut', 'Nizhnevartovsk']],
      ['RU', 'Asia/Krasnoyarsk', ['Norilsk']],
      ['RU', 'Asia/Vladivostok', ['Khabarovsk']],
      ['RU', 'Asia/Yakutsk', ['Yakutsk', 'Mirny', 'Neryungri']],
      ['ID', 'Asia/Makassar', ['Atambua']],
      ['MN', 'Asia/Ulaanbaatar', ['Uliastay']],
      ['PG', 'Pacific/Port_Moresby', ['Rabaul']],
      ['CD', 'Africa/Lubumbashi', ['Kisangani', 'Goma']],
      ['XK', 'Europe/Belgrade', ['Pristina']],
    ] as const) for (const town of towns) expect(placeTimeZone(locatePlace(town, { countries: [country] })!), town).toBe(zone);
  });

  it('keeps Acre\'s offset in Amazonas west of the line from Tabatinga to Porto Acre, Manaus\'s east of it', () => {
    // The tz database's own examples on either side.
    for (const town of ['Eirunepé, AM', 'Envira, AM', 'Ipixuna, AM', 'Benjamin Constant, AM', 'Atalaia do Norte, AM']) {
      expect(zoneOf(town), town).toBe('America/Eirunepe');
    }
    for (const town of ['Boca do Acre, AM', 'Jutaí, AM', 'Manaus, AM', 'Lábrea, AM', 'Carauari, AM']) expect(zoneOf(town), town).toBe('America/Manaus');
    expect(splitRegionTownZone('BR', 'AM', 'EIRUNEPE')).toBe('America/Eirunepe');
    expect(splitRegionTownZone('BR', 'AM', 'Manaus')).toBe('America/Manaus');
    expect(splitRegionTownZone('BR', 'SP', 'Campinas')).toBeNull();
  });

  it('reads a country of one clock, a state or province, or the nearest zone of a large country', () => {
    expect(zoneOf('Leipzig/Halle Hub')).toBe('Europe/Berlin');
    expect(zoneOf('Changsha')).toBe('Asia/Shanghai');
    expect(zoneOf('Dallas TX')).toBe('America/Chicago');
    expect(zoneOf('PERRIS, CA')).toBe('America/Los_Angeles');
    expect(zoneOf('Brisbane, AU')).toBe('Australia/Brisbane');
    expect(zoneOf('Manaus')).toBe('America/Manaus');
    expect(zoneOf('Tijuana')).toBe('America/Tijuana');
    expect(zoneOf('Las Palmas de Gran Canaria')).toBe('Atlantic/Canary');
    expect(zoneOf('Ponta Delgada')).toBe('Atlantic/Azores');
  });

  it('gives a country with several zones named alone the zone most of its people live on', () => {
    expect(zoneOf('UNITED STATES')).toBe('America/New_York');
  });

  it('reads an airport its code names, alone, with an airport word or with its country', () => {
    expect(locatePlace('AMS')).toBeNull();
    expect(airportTimeZone('AMS')).toBe('Europe/Amsterdam');
    expect(airportTimeZone('Ams')).toBeNull();
    expect(airportTimeZone('JFK Airport')).toBe('America/New_York');
    expect(airportTimeZone('BNE, AU')).toBe('Australia/Brisbane');
    expect(airportTimeZone('BNE, NZ')).toBeNull();
    expect(airportTimeZone('Example Airport')).toBeNull();
    // An office of exchange is named after its country and airport.
    expect(['USLAXA', 'BRCWBA', 'GBLAXA', 'LAX'].map(exchangeOfficeZone)).toEqual(['America/Los_Angeles', 'America/Sao_Paulo', null, null]);
  });
});

describe('dateLocalClocks', () => {
  it('dates scans by their place, else by the leg the parcel was on', () => {
    const result = dateLocalClocks('china-post', { status: 'delivered', last_update_local: '2026-10-20T09:00:00', events: [
      { local_time: '2026-10-20T09:00:00', description: 'Delivered', stage: 'delivered' },
      { local_time: '2026-10-19T18:00:00', description: 'Out for delivery', location: 'Madrid' },
      { local_time: '2026-10-18T03:00:00', description: 'Departed' },
      { local_time: '2026-10-15T10:00:00', description: 'Posted', location: '广州' },
    ] });
    expect(result.events!.map(dated)).toEqual([
      ['2026-10-20T09:00:00+02:00', 'Europe/Madrid', 'neighbour'],
      ['2026-10-19T18:00:00+02:00', 'Europe/Madrid', 'place'],
      ['2026-10-18T03:00:00+08:00', 'Asia/Shanghai', 'neighbour'],
      ['2026-10-15T10:00:00+08:00', 'Asia/Shanghai', 'place'],
    ]);
    expect(result.events![0]!.local_time).toBe('2026-10-20T09:00:00');
    expect(result.last_update).toBe('2026-10-20T09:00:00+02:00');
  });

  it('reads scans listed oldest first the same way', () => {
    const result = dateLocalClocks('china-post', { status: 'in_transit', events: [
      { local_time: '2026-10-15T10:00:00', description: 'Posted', location: '广州' },
      { local_time: '2026-10-19T18:00:00', description: 'Arrived', location: 'Madrid' },
      { local_time: '2026-10-20T09:00:00', description: 'Sorted' },
    ] });
    expect(result.events!.map((event) => event.time_zone)).toEqual(['Asia/Shanghai', 'Europe/Madrid', 'Europe/Madrid']);
  });

  it('keeps a scan on the clock of the leg it was on, whatever scans follow', () => {
    const scans: CarrierEvent[] = [
      { local_time: '2026-10-21T09:00:00', description: 'Arrived at facility', location: 'Dallas TX' },
      { local_time: '2026-10-20T02:41:00', description: 'In Transit, Arriving On Time' },
      { local_time: '2026-10-19T08:40:00', description: 'In Transit to Next Facility' },
      { local_time: '2026-10-19T03:00:00', description: 'Departed facility', location: 'Fresno, CA' },
    ];
    const zones = (events: CarrierEvent[]) => dateLocalClocks('usps', { status: 'in_transit', events }).events!.map((event) => event.time_zone);
    expect(zones(scans)).toEqual(['America/Chicago', 'America/Los_Angeles', 'America/Los_Angeles', 'America/Los_Angeles']);
    expect(zones(scans.slice(1))).toEqual(['America/Los_Angeles', 'America/Los_Angeles', 'America/Los_Angeles']);
  });

  it('dates a place-less scan out for delivery on the clock of the next scan with a zone, not the start of its leg', () => {
    // COPE's rows: picked up in Victoria, loaded for delivery with no place, delivered in Western Australia.
    const scans: CarrierEvent[] = [
      { local_time: '2026-05-21T13:14:00', description: 'Delivery at receiver', location: 'ELLENBROOK WA', stage: 'delivered' },
      { local_time: '2026-05-21T10:26:00', description: 'Articles loaded for delivery', stage: 'out_for_delivery' },
      { local_time: '2026-05-21T10:25:00', description: 'Articles in movement', stage: 'in_transit' },
      { local_time: '2026-05-12T16:11:00', description: 'Job created', location: 'BROADMEADOWS VIC', stage: 'registered' },
    ];
    const events = (list: CarrierEvent[]) => dateLocalClocks('cope-sensitive-freight', { status: 'in_transit', events: list }).events!;
    expect(events(scans).slice(1).map(dated)).toEqual([
      ['2026-05-21T10:26:00+08:00', 'Australia/Perth', 'neighbour'],
      ['2026-05-21T10:25:00+10:00', 'Australia/Melbourne', 'neighbour'],
      ['2026-05-12T16:11:00+10:00', 'Australia/Melbourne', 'place'],
    ]);
    // Before the delivery is scanned, the leg's start is the only clock there is.
    expect(events(scans.slice(1))[0]).toMatchObject({ time_zone: 'Australia/Melbourne', time_zone_basis: 'neighbour' });
    // A round that ends in an attempt with no place, the parcel then back in Victoria a week later: the depot the
    // round left from, not the return leg.
    const returned = events([
      { local_time: '2026-05-28T10:00:00', description: 'Articles in movement', location: 'BROADMEADOWS VIC', stage: 'in_transit' },
      { local_time: '2026-05-21T15:30:00', description: 'Delivery attempted, card left', stage: 'failed_attempt' },
      { local_time: '2026-05-21T10:26:00', description: 'Articles loaded for delivery', stage: 'out_for_delivery' },
      { local_time: '2026-05-21T07:10:00', description: 'Arrived at depot', location: 'ELLENBROOK WA', stage: 'in_transit' },
      { local_time: '2026-05-12T16:11:00', description: 'Job created', location: 'BROADMEADOWS VIC', stage: 'registered' },
    ]);
    expect(dated(returned[2])).toEqual(['2026-05-21T10:26:00+08:00', 'Australia/Perth', 'neighbour']);
  });

  it("lends the zone a carrier read from a scan's place itself before the one the gazetteer finds for it", () => {
    // A universal provider's result names no carrier or destination, so a bare "Vernon", GOFO's hub in California, is
    // the town in British Columbia; the provider dated its scans on Los Angeles's clock.
    const hub = { location: 'Vernon', time_zone: 'America/Los_Angeles', time_zone_basis: 'place' };
    expect(dateLocalClocks('unknown', { status: 'in_transit', events: [
      { ...hub, time: '2026-12-20T16:28:46.000Z', description: 'Departed GOFO Regional Hub' },
      { local_time: '2026-12-20T08:28:36', description: 'Loaded on Vehicle' },
      { ...hub, time: '2026-12-19T10:07:55.000Z', description: 'Arrived at GOFO Regional Hub' },
    ] }).events![1]).toMatchObject({ time: '2026-12-20T08:28:36-08:00', time_zone: 'America/Los_Angeles', time_zone_basis: 'neighbour' });
  });

  it("dates a site known by its country alone on the clock its hub list gives, and the country's scans beside it", () => {
    // JiaYou's port on the sea line to Canada, on the Pacific coast.
    const events = dateLocalClocks('jiayou', { status: 'in_transit', destination_country: 'CA', events: [
      { local_time: '2026-01-10T09:00:00', description: 'Departed the port', location: 'USA', stage: 'in_transit' },
      { local_time: '2026-01-09T09:00:00', description: 'Arrived at the port', location: 'LAR', stage: 'in_transit' },
    ] }).events!;
    expect(events.map((event) => [event.time, event.time_zone_basis])).toEqual([['2026-01-10T09:00:00-08:00', 'neighbour'], ['2026-01-09T09:00:00-08:00', 'place']]);
  });

  it("dates iMile's scans at a centre in a Brazilian state on Brasília's clock, which its tracker writes all of them on", () => {
    const events = (carrier: string): CarrierEvent[] => dateLocalClocks(carrier, { status: 'in_transit', destination_country: 'BR', events: [
      { local_time: '2026-12-18T20:41:37', description: 'Your order has arrived at DC-AM4 warehouse.', location: 'DC-AM4', stage: 'in_transit' },
      { local_time: '2026-12-18T09:13:52', description: 'Picked up', location: 'Manaus, AM', stage: 'in_transit' },
    ] }).events!;
    expect(events('imile').map((event) => [event.time, event.time_zone, event.time_zone_basis])).toEqual([
      ['2026-12-18T20:41:37-03:00', 'America/Sao_Paulo', 'carrier'], ['2026-12-18T09:13:52-03:00', 'America/Sao_Paulo', 'carrier'],
    ]);
    expect(events('jadlog')[1]).toMatchObject({ time: '2026-12-18T09:13:52-04:00', time_zone: 'America/Manaus' });
  });

  it("dates BRT's scans at a depot of DPD Portugal on Italy's clock", () => {
    expect(dateLocalClocks('brt', { status: 'in_transit', events: [
      { local_time: '2026-10-08T08:00:00', description: 'DEPARTED', location: 'DPD PORTOGALLO VINTE (339)', stage: 'in_transit' },
    ] }).events![0]).toMatchObject({ time: '2026-10-08T08:00:00+02:00', time_zone: 'Europe/Rome', time_zone_basis: 'carrier' });
  });

  it("dates a container's moves on the clock of the port each names by its UN/LOCODE", () => {
    const events = dateLocalClocks('saco-shipping-line', { status: 'in_transit', events: [
      { local_time: '2026-10-08T08:00:00', description: 'Vessel arrived at port of discharge', location: 'USNYC', stage: 'in_transit' },
      { local_time: '2026-09-21T08:00:00', description: 'Vessel departed from port of loading', location: 'DEBRV', stage: 'in_transit' },
      { local_time: '2026-08-20T08:00:00', description: 'Booking Confirmed', location: 'CZPRG', stage: 'registered' },
    ] }).events!;
    expect(events.map((event) => event.time)).toEqual(['2026-10-08T08:00:00-04:00', '2026-09-21T08:00:00+02:00', '2026-08-20T08:00:00+02:00']);
  });

  it('dates USPS\'s bare "JAMAICA", its international centre at JFK, and the place-less scan after it on New York\'s clock', () => {
    // A parcel sent back from Spain: USPS's rows abroad name the country, its own the centre in Jamaica, New York.
    const events = (destination_country: string): CarrierEvent[] => dateLocalClocks('usps', { status: 'in_transit', destination_country, events: [
      { time: '2026-10-26T18:51:00-04:00', description: 'Arrived at USPS Facility', location: 'JAMAICA NY INTERNATIONAL DISTRIBUTION CENTER' },
      { local_time: '2026-10-26T18:51:00', description: 'Inbound Out of Customs' },
      { local_time: '2026-10-25T10:55:00', description: 'Processed Through USPS Facility', location: 'JAMAICA' },
      { local_time: '2026-10-08T03:21:00', description: 'Customs Clearance', location: 'SPAIN' },
      { local_time: '2026-10-07T13:39:00', description: 'Departed', location: 'Madrid, SPAIN' },
    ] }).events!;
    expect(events('ES').slice(1, 3).map((event) => [event.time, event.time_zone_basis])).toEqual([
      ['2026-10-26T18:51:00-04:00', 'neighbour'], ['2026-10-25T10:55:00-04:00', 'place'],
    ]);
    // On a parcel to Jamaica, the country; and on another carrier's parcel too.
    expect(events('JM')[2]).toMatchObject({ time: '2026-10-25T10:55:00-05:00', time_zone: 'America/Jamaica' });
    // India Post relays USPS's rows for a parcel to the United States, the bare name included.
    expect(dateLocalClocks('india-post', { status: 'in_transit', destination_country: 'US', events: [
      { local_time: '2026-07-19T00:45:00', description: 'Arrived at sorting Centre', location: 'JAMAICA' },
      { local_time: '2026-07-18T00:45:00', description: 'Item received at office of exchange (Inb)', location: 'ISC NEW YORK NY (USPS)' },
    ] }).events![0]).toMatchObject({ time: '2026-07-19T00:45:00-04:00', time_zone: 'America/New_York', time_zone_basis: 'place' });
    expect(dateLocalClocks('india-post', { status: 'in_transit', destination_country: 'JM', events: [
      { local_time: '2026-07-19T00:45:00', description: 'Arrived at sorting Centre', location: 'JAMAICA' },
    ] }).events![0]).toMatchObject({ time_zone: 'America/Jamaica' });
    // "APO" alone, a military post office, takes the clock of the scans around it; it is Apartadó's airport only on a parcel of Colombia's.
    const apo = (carrier: string, country: string) => dateLocalClocks(carrier, { status: 'in_transit', destination_country: country, events: [
      { local_time: '2026-12-03T09:20:00', description: 'Arrived at Post Office', location: 'APO' },
      { local_time: '2026-11-30T22:40:00', description: 'Arrived at facility', location: 'LONDON, GB' },
    ] }).events![0];
    expect(apo('usps', 'US')).toMatchObject({ time: '2026-12-03T09:20:00+00:00', time_zone_basis: 'neighbour' });
    expect(apo('usps', 'CO')).toMatchObject({ time: '2026-12-03T09:20:00-05:00', time_zone: 'America/Bogota' });
    // JCEX and Juxi Express relay American lines whose hubs beside JFK bear the name.
    for (const carrier of ['jcex', 'juxi-express']) {
      expect(dateLocalClocks(carrier, { status: 'in_transit', destination_country: 'US', events: [
        { local_time: '2026-07-19T00:45:00', description: 'Arrived at the delivery station', location: 'Jamaica' },
      ] }).events![0], carrier).toMatchObject({ time: '2026-07-19T00:45:00-04:00', time_zone: 'America/New_York' });
    }
    expect(dateLocalClocks('dhl', { status: 'in_transit', destination_country: 'ES', events: [
      { local_time: '2026-10-25T10:55:00', description: 'Processed', location: 'JAMAICA' },
    ] }).events![0]).toMatchObject({ time_zone: 'America/Jamaica' });
  });

  it("dates a line's hub named by an airport's code on that airport's clock, not its neighbour's", () => {
    // JCEX's US gateways: a landing at LAX before the trucks to O'Hare.
    const events = dateLocalClocks('jcex', { status: 'in_transit', destination_country: 'US', events: [
      { local_time: '2026-11-06T09:12:30', description: 'Departed from Destination Hub', location: 'ORD HUB' },
      { local_time: '2026-11-05T22:40:10', description: 'Arrived at Destination Hub', location: 'ORD HUB' },
      { local_time: '2026-11-04T11:50:56', description: 'Arrived at Destination Hub', location: 'LAX HUB' },
      { local_time: '2026-11-04T08:05:00', description: 'Import released', location: 'US' },
    ] }).events!;
    expect(events.map(dated)).toEqual([
      ['2026-11-06T09:12:30-06:00', 'America/Chicago', 'place'],
      ['2026-11-05T22:40:10-06:00', 'America/Chicago', 'place'],
      ['2026-11-04T11:50:56-08:00', 'America/Los_Angeles', 'place'],
      ['2026-11-04T08:05:00-08:00', 'America/Los_Angeles', 'neighbour'],
    ]);
  });

  it('dates a place-less scan between rows in China, written with the country first, on China\'s clock', () => {
    // On a parcel to the United States, "China, Sorting Center" is no China in Maine.
    const events = dateLocalClocks('js-express', { status: 'in_transit', destination_country: 'US', events: [
      { time: '2026-10-31T03:43:40+08:00', description: 'Item outbound in sorting center.', location: 'China, Sorting Center' },
      { local_time: '2026-10-30T04:53:57', description: 'Item departed from origin.' },
      { time: '2026-10-30T00:41:12+08:00', description: 'Item inbound in sorting center.', location: 'China, Sorting Center' },
    ] }).events!;
    expect(dated(events[1])).toEqual(['2026-10-30T04:53:57+08:00', 'Asia/Shanghai', 'neighbour']);
  });

  it('takes the next place once a scan on the leg says the parcel landed', () => {
    const result = dateLocalClocks('yunexpress', { status: 'in_transit', destination_country: 'ES', events: [
      { local_time: '2026-10-15T10:00:00', description: 'Accepted', location: 'Hanoi' },
      { local_time: '2026-10-16T09:00:00', description: 'Export customs cleared', location: 'Vietnam' },
      { local_time: '2026-10-16T13:00:00', description: 'Handed over to the airline' },
      { local_time: '2026-10-16T23:30:00', description: 'Flight departed' },
      { local_time: '2026-10-17T06:10:00', description: 'Flight landed' },
      { local_time: '2026-10-17T11:00:00', description: 'Arrived at sort facility', location: 'Zaragoza' },
    ] });
    expect(result.events!.map((event) => [event.time_zone, event.time_zone_basis])).toEqual([
      ['Asia/Ho_Chi_Minh', 'place'], ['Asia/Ho_Chi_Minh', 'place'], ['Asia/Ho_Chi_Minh', 'neighbour'],
      ['Asia/Ho_Chi_Minh', 'neighbour'], ['Europe/Madrid', 'neighbour'], ['Europe/Madrid', 'place'],
    ]);
    // With no place before, a scan the parcel lands after is not on the next place's clock.
    const unplaced = dateLocalClocks('yunexpress', { status: 'in_transit', destination_country: 'ES', events: [
      { local_time: '2026-10-16T13:00:00', description: 'Handed over to the airline' },
      { local_time: '2026-10-17T06:10:00', description: 'Flight landed' },
      { local_time: '2026-10-17T11:00:00', description: 'Arrived at sort facility', location: 'Zaragoza' },
    ] });
    expect(unplaced.events!.map((event) => [event.time_zone, event.time_zone_basis])).toEqual([
      ['Asia/Shanghai', 'carrier'], ['Europe/Madrid', 'neighbour'], ['Europe/Madrid', 'place'],
    ]);
    // Nor on the clock of the landing itself, in JS Express's words, a synthetic history: its first place is the airport abroad.
    const flown = dateLocalClocks('js-express', { status: 'in_transit', destination_country: 'DE', events: [
      { local_time: '2026-10-16T19:00:00', description: 'Released From Export Customs' },
      { local_time: '2026-10-17T03:30:00', description: 'Item Flight departure' },
      { local_time: '2026-10-17T10:30:00', description: 'Item Flight landing', location: 'AMS' },
    ] });
    expect(flown.events!.map((event) => [event.time_zone, event.time_zone_basis])).toEqual([
      ['Asia/Shanghai', 'carrier'], ['Asia/Shanghai', 'carrier'], ['Europe/Amsterdam', 'place'],
    ]);
  });

  it('dates a country written by its code alone on that country\'s clock, beside another so written', () => {
    // Live shape: Meest serves Canada, and its "NL" was read as Newfoundland, three and a half hours behind the scan.
    const scans = dateLocalClocks('meest', { status: 'in_transit', events: [
      { local_time: '2026-11-02T15:27:00', description: 'Pending customs clearance', location: 'NL' },
      { local_time: '2026-11-02T15:18:00', description: 'Batch of parcels Arrival at transit hub', location: 'NL' },
      { local_time: '2026-10-30T13:23:25', description: 'Posting / Collection', location: 'US' },
    ] }).events!.map(dated);
    expect(scans).toEqual([
      ['2026-11-02T15:27:00+01:00', 'Europe/Amsterdam', 'place'],
      ['2026-11-02T15:18:00+01:00', 'Europe/Amsterdam', 'place'],
      ['2026-10-30T13:23:25-04:00', 'America/New_York', 'place'],
    ]);
  });

  it('dates a Chinese city a forwarder based in China writes by a country\'s code on China\'s clock', () => {
    // Live shapes: Shouwu's "SZ" after Shenzhen's airport was read as Eswatini, six hours late, and JCEX's
    // "SH" before the flight to Chicago as Saint Helena, eight hours late.
    const china = (carrier: string, location: string, destination_country?: string) => dateLocalClocks(carrier, { status: 'in_transit',
      ...(destination_country ? { destination_country } : {}), events: [
        { local_time: '2026-11-17T02:50:58', description: 'Depart from the sorting center', location },
        { local_time: '2026-11-16T17:40:09', description: 'Shipment arrived at facility', location: 'SZX' },
      ] }).events!.map(dated)[0];
    expect(china('shouwu', 'SZ', 'GB')).toEqual(['2026-11-17T02:50:58+08:00', 'Asia/Shanghai', 'place']);
    expect(china('jcex', 'SH', 'US')).toEqual(['2026-11-17T02:50:58+08:00', 'Asia/Shanghai', 'place']);
    expect(china('jcex', 'BJ')).toEqual(['2026-11-17T02:50:58+08:00', 'Asia/Shanghai', 'place']);
    // For a parcel to the country of that code, or from a carrier based elsewhere, the code is the country.
    expect(china('shouwu', 'SZ', 'SZ')).toEqual(['2026-11-17T02:50:58+02:00', 'Africa/Mbabane', 'place']);
    expect(china('meest', 'SZ')).toEqual(['2026-11-17T02:50:58+02:00', 'Africa/Mbabane', 'place']);
  });

  it('dates a landing with no place after it on the destination’s clock, not the clock of the country the parcel left', () => {
    const scans = (destination_country?: string, events: CarrierEvent[] = []) => dateLocalClocks('yunexpress', { status: 'in_transit', destination_country, events: [
      { local_time: '2026-10-28T16:33:00', description: 'Export customs clearance completed', location: 'Shenzhen' },
      { local_time: '2026-10-29T23:10:00', description: 'Flight departed' },
      ...events,
      { local_time: '2026-10-30T14:20:00', description: 'Flight arrived' },
      { local_time: '2026-10-30T21:05:00', description: 'Clearance processing completed - Import' },
    ] }).events!.map(dated).slice(1);
    expect(scans('DE')).toEqual([
      ['2026-10-29T23:10:00+08:00', 'Asia/Shanghai', 'neighbour'],
      ['2026-10-30T14:20:00+01:00', 'Europe/Berlin', 'destination'],
      ['2026-10-30T21:05:00+01:00', 'Europe/Berlin', 'destination'],
    ]);
    // A country of several zones, named alone, gives the one most of its people live on.
    expect(scans('US').map((event) => event![1])).toEqual(['Asia/Shanghai', 'America/New_York', 'America/New_York']);
    // A scan since on a clock the destination keeps tells the leg.
    expect(scans('US', [{ local_time: '2026-10-30T09:00:00', description: 'Customs clearance started', location: 'Chicago, IL' }]).slice(2))
      .toEqual([['2026-10-30T14:20:00-05:00', 'America/Chicago', 'neighbour'], ['2026-10-30T21:05:00-05:00', 'America/Chicago', 'neighbour']]);
    // Without a destination, nothing tells where the parcel landed.
    expect(scans().map((event) => event![1])).toEqual(['Asia/Shanghai', 'Asia/Shanghai', 'Asia/Shanghai']);
  });

  it('keeps a landing on the way, and the next flight, on the clock of the country the parcel left', () => {
    // China Post's flights as Mayi Yinfu and JS Express copy them, synthetic histories.
    const scans = (carrier: string, later: CarrierEvent[]) => dateLocalClocks(carrier, { status: 'in_transit', destination_country: 'CH', events: [
      { local_time: '2026-03-07T11:27:00', description: 'Handed over to carrier', location: '成都市' },
      { local_time: '2026-03-08T08:01:00', description: 'Airline departure' },
      { local_time: '2026-03-08T10:41:00', description: 'Plane has landed' },
      ...later,
    ] }).events!.map((event) => event.time).slice(1);
    const onward = [
      { local_time: '2026-03-09T00:44:00', description: 'Airline departure' },
      { local_time: '2026-03-09T06:57:00', description: 'Plane has landed' },
      { local_time: '2026-03-10T07:20:00', description: 'Arrived at processing centre' },
    ];
    for (const carrier of ['mayiyinfu', 'js-express']) {
      expect(scans(carrier, onward), carrier).toEqual(['2026-03-08T08:01:00+08:00', '2026-03-08T10:41:00+08:00', '2026-03-09T00:44:00+08:00',
        '2026-03-09T06:57:00+01:00', '2026-03-10T07:20:00+01:00']);
      expect(scans(carrier, []), carrier).toEqual(['2026-03-08T08:01:00+08:00', '2026-03-08T10:41:00+01:00']);
      // A departure after the arrival in the country, such as the way back's, leaves the landing abroad.
      expect(scans(carrier, [{ local_time: '2026-03-08T15:00:00', description: 'Arrived at destination' }, ...onward.slice(0, 1)])[1], carrier).toBe('2026-03-08T10:41:00+01:00');
    }
  });

  it('dates customs after the export\'s clearance, and the scans after it, on the destination\'s clock', () => {
    // Evri's own wording, a synthetic history: export cleared in the Netherlands, customs and delivery in the UK.
    const scans = (destination_country?: string) => dateLocalClocks('evri', { status: 'delivered', destination_country, events: [
      { local_time: '2026-11-17T10:49:00', description: 'Delivered' },
      { local_time: '2026-11-15T11:39:00', description: 'At the local depot' },
      { local_time: '2026-11-14T16:58:55', description: 'Customs cleared' },
      { local_time: '2026-11-14T16:27:00', description: 'In customs' },
      { local_time: '2026-11-13T18:38:11', description: 'Export Customs Clearance Complete' },
      { local_time: '2026-11-13T16:09:25', description: 'Consolidated', location: 'Utrecht, NL' },
    ] }).events!.map(dated);
    expect(scans('GB')).toEqual([
      ['2026-11-17T10:49:00+00:00', 'Europe/London', 'destination'],
      ['2026-11-15T11:39:00+00:00', 'Europe/London', 'destination'],
      ['2026-11-14T16:58:55+00:00', 'Europe/London', 'destination'],
      ['2026-11-14T16:27:00+00:00', 'Europe/London', 'destination'],
      ['2026-11-13T18:38:11+01:00', 'Europe/Amsterdam', 'neighbour'],
      ['2026-11-13T16:09:25+01:00', 'Europe/Amsterdam', 'place'],
    ]);
    // Without a destination, nothing tells where the parcel crossed to.
    expect(scans().map((event) => event![1])).toEqual(Array(6).fill('Europe/Amsterdam'));
    // Customs before the export's clearance is still the origin's.
    const origin = dateLocalClocks('evri', { status: 'in_transit', destination_country: 'GB', events: [
      { local_time: '2026-11-13T18:38:11', description: 'In customs' },
      { local_time: '2026-11-13T16:09:25', description: 'Consolidated', location: 'Utrecht, NL' },
    ] }).events!.map(dated);
    expect(origin[0]).toEqual(['2026-11-13T18:38:11+01:00', 'Europe/Amsterdam', 'neighbour']);
  });

  it('dates the arrival at the port of destination, and the pickup there, on the destination\'s clock', () => {
    // Yanwen's line to the US in its words, as Shouwu relays it, a synthetic history: the departure is China's, the
    // arrival named after the port and the local carrier's pickup there the destination's.
    const result = dateLocalClocks('shouwu', { status: 'in_transit', destination_country: 'US', events: [
      { local_time: '2026-11-24T15:09:00', description: '货物已收到', location: 'Yi Wu' },
      { local_time: '2026-12-03T18:52:00', description: 'Port of departure - Departure' },
      { local_time: '2026-12-03T21:27:00', description: 'Port of destination - Arrival' },
      { local_time: '2026-12-04T11:37:00', description: 'Pick up by local carrier at destination port' },
      { local_time: '2026-12-04T11:47:00', description: 'International shipment release - Import' },
    ] });
    expect(result.events!.map(dated).slice(1)).toEqual([
      ['2026-12-03T18:52:00+08:00', 'Asia/Shanghai', 'neighbour'],
      ['2026-12-03T21:27:00-05:00', 'America/New_York', 'destination'],
      ['2026-12-04T11:37:00-05:00', 'America/New_York', 'destination'],
      ['2026-12-04T11:47:00-05:00', 'America/New_York', 'destination'],
    ]);
    // A leg to the port of destination, or its expected arrival there, is no landing.
    for (const description of ['Departed to destination port', 'Estimated time of arrival at destination port']) {
      const leg = dateLocalClocks('shouwu', { status: 'in_transit', destination_country: 'US', events: [
        { local_time: '2026-11-24T15:09:00', description: '货物已收到', location: 'Yi Wu' },
        { local_time: '2026-12-03T18:52:00', description },
      ] });
      expect(dated(leg.events![1]), description).toEqual(['2026-12-03T18:52:00+08:00', 'Asia/Shanghai', 'neighbour']);
    }
  });

  it('dates a scan in the country of destination, and the round after it, on the destination\'s clock', () => {
    // Airmia's line to Canada, a synthetic history: its towns are China's only, and no scan says the parcel landed.
    const result = dateLocalClocks('airmia', { status: 'delivered', destination_country: 'CA', events: [
      { local_time: '2030-07-12T11:34:35', description: '货物离开操作中心', location: '深圳' },
      { local_time: '2030-07-14T11:13:52', description: 'Linehaul Agent, Parcel departure in Transit Facility, Parcel Departure' },
      { local_time: '2030-07-21T16:47:44', description: 'CANADA, The item has been processed in the country of destination' },
      { local_time: '2030-07-23T10:32:06', description: 'CANADA, The item is out for delivery', stage: 'out_for_delivery' },
      { local_time: '2030-07-23T13:15:55', description: 'delivered', stage: 'delivered' },
    ] });
    expect(result.events!.map(dated).slice(1)).toEqual([
      ['2030-07-14T11:13:52+08:00', 'Asia/Shanghai', 'neighbour'],
      ['2030-07-21T16:47:44-04:00', 'America/Toronto', 'destination'],
      ['2030-07-23T10:32:06-04:00', 'America/Toronto', 'destination'],
      ['2030-07-23T13:15:55-04:00', 'America/Toronto', 'destination'],
    ]);
    const sent = dateLocalClocks('airmia', { status: 'in_transit', destination_country: 'CA', events: [
      { local_time: '2030-07-12T11:34:35', description: '货物离开操作中心', location: '深圳' },
      { local_time: '2030-07-14T11:13:52', description: 'Departed to the country of destination' },
    ] });
    expect(dated(sent.events![1])).toEqual(['2030-07-14T11:13:52+08:00', 'Asia/Shanghai', 'neighbour']);
  });

  it('dates a scan of or in the destination country, in Russian, on the destination\'s clock', () => {
    // Kazpost's lines to the US in its words, and other carriers' Russian ones, a synthetic history.
    const scan = (description: string) => dated(dateLocalClocks('kazpost', { status: 'in_transit', destination_country: 'US', events: [
      { local_time: '2026-11-25T17:39:17', description: 'Отправлено из центра сортировки', location: 'Astana, Kazakhstan' },
      { local_time: '2026-11-28T16:06:00', description },
    ] }).events![1]);
    for (const description of ['Прибыло в учреждение обмена страны назначения', 'Предъявлено импортной таможне в стране назначения',
      'Ваше отправление прибыло в страну назначения. Ожидается таможенное оформление']) {
      expect(scan(description), description).toEqual(['2026-11-28T16:06:00-05:00', 'America/New_York', 'destination']);
    }
    // Sent to the destination country, or on the way to its border, it has not crossed.
    for (const description of ['Отправлено в страну назначения', 'Заказ на пути к границе страны назначения']) {
      expect(scan(description), description).toEqual(['2026-11-28T16:06:00+05:00', 'Asia/Almaty', 'neighbour']);
    }
  });

  it('dates an arrival in the destination country, in Spanish, on the destination\'s clock', () => {
    // MailAmericas' line to Argentina in its words, a synthetic history.
    const scan = (description: string) => dated(dateLocalClocks('mailamericas', { status: 'in_transit', destination_country: 'AR', events: [
      { local_time: '2026-11-25T17:39:17', description: 'Despachado', location: 'Hong Kong' },
      { local_time: '2026-11-28T16:06:00', description },
    ] }).events![1]);
    for (const description of ['Arribado a país destino: Entregado por Aerolínea', 'Arribado al pais de destino']) {
      expect(scan(description), description).toEqual(['2026-11-28T16:06:00-03:00', 'America/Argentina/Buenos_Aires', 'destination']);
    }
    // On its way there, it has not landed.
    expect(scan('Tránsito a país destino')).toEqual(['2026-11-28T16:06:00+08:00', 'Asia/Hong_Kong', 'neighbour']);
  });

  it("dates An Post's scans after an item arrived abroad on the destination's clock", () => {
    // DHL dates the same scans an hour before Dublin's clock would.
    const scans = (destination_country?: string) => dateLocalClocks('an-post', { status: 'in_transit', destination_country, events: [
      { local_time: '2026-11-11T09:29:00', description: 'Your item is out for delivery' },
      { local_time: '2026-11-10T19:24:00', description: 'Your item is being sorted by the local delivery provider' },
      { local_time: '2026-11-10T19:22:00', description: 'Your item arrived abroad. We will aim to show tracking information from the receiving post, but would recommend tracking the item further on their site' },
      { time: '2026-11-08T01:37:00+00:00', local_time: '2026-11-08T01:37:00', description: 'Your item is being sent internationally. We will aim to show tracking updates as they become available, or visit the site' },
    ] }).events!.map(dated).slice(0, 3);
    expect(scans('DE')).toEqual([
      ['2026-11-11T09:29:00+01:00', 'Europe/Berlin', 'destination'],
      ['2026-11-10T19:24:00+01:00', 'Europe/Berlin', 'destination'],
      ['2026-11-10T19:22:00+01:00', 'Europe/Berlin', 'destination'],
    ]);
  });

  it('keeps a flight that took off and awaits its arrival on the clock of the leg it left', () => {
    // HuaHan's US line in its words, a synthetic history: the takeoff is no landing; the arrival is.
    const result = dateLocalClocks('huahan', { status: 'in_transit', destination_country: 'US', events: [
      { local_time: '2026-11-04T02:27:21', description: 'Departed from origin facility', location: 'Shenzhen' },
      { local_time: '2026-11-08T22:40:00', description: '预计10号航班。—Departed from warehouse & Outbound customs declaration（in progress）' },
      { local_time: '2026-11-10T22:33:00', description: '航班，待抵达。—The flight has taken off and is awaiting arrival' },
      { local_time: '2026-11-12T10:13:00', description: '航班已抵达，待拆板。—The flight has arrived and is awaiting unloading' },
    ] });
    expect(result.events!.map(dated).slice(1)).toEqual([
      ['2026-11-08T22:40:00+08:00', 'Asia/Shanghai', 'neighbour'],
      ['2026-11-10T22:33:00+08:00', 'Asia/Shanghai', 'neighbour'],
      ['2026-11-12T10:13:00-05:00', 'America/New_York', 'destination'],
    ]);
  });

  it('dates a scan filed where the parcel was not on the clock of the office that filed it, and lends that clock to no other', () => {
    // The label registered in the United States before the parcel leaves China, newest first.
    const result = dateLocalClocks('jcex', { status: 'in_transit', destination_country: 'US', events: [
      { local_time: '2026-10-20T05:19:21', description: 'Arrived at destination hub', location: 'New York NY', stage: 'in_transit' },
      { local_time: '2026-10-18T06:31:21', description: 'Departed from sort facility', location: 'Shenzhen', stage: 'in_transit' },
      { local_time: '2026-10-17T09:59:03', description: 'Shipment information received', stage: 'registered' },
      { local_time: '2026-10-16T21:59:04', description: 'Shipping label created', location: 'Linden, NJ', stage: 'registered' },
    ] });
    expect(result.events!.map(dated)).toEqual([
      ['2026-10-20T05:19:21-04:00', 'America/New_York', 'place'],
      ['2026-10-18T06:31:21+08:00', 'Asia/Shanghai', 'place'],
      ['2026-10-17T09:59:03+08:00', 'Asia/Shanghai', 'neighbour'],
      ['2026-10-16T21:59:04-04:00', 'America/New_York', 'place'],
    ]);
  });

  it('keeps a label its carrier files under a country of several clocks alone on a clock of that country, not of the pickup abroad', () => {
    const label = (carrier: string, sent: string, country: string, landed: string) => dated(dateLocalClocks(carrier, { status: 'in_transit', destination_country: landed, events: [
      { local_time: '2030-11-17T00:02:00', description: 'Arrived at facility', location: country, stage: 'in_transit' },
      { local_time: '2030-11-14T21:32:00', description: 'Departed from facility', location: sent, stage: 'in_transit' },
      { local_time: '2030-11-12T16:02:00', description: 'Picked up', location: sent, stage: 'accepted' },
      { local_time: '2030-11-11T20:33:00', description: 'Label created', location: country, stage: 'registered' },
    ] }).events![3]);
    // UPS's own answers state the offset of a label at "United States": an American one.
    expect(label('ups', 'Hong Kong', 'United States', 'US')).toEqual(['2030-11-11T20:33:00-05:00', 'America/New_York', 'place']);
    // A line from China writes its record of the order there, whatever country it names.
    expect(label('huaya-express', 'Shenzhen', 'Spain', 'ES')).toEqual(['2030-11-11T20:33:00+08:00', 'Asia/Shanghai', 'neighbour']);
  });

  it('lends the clock of a registration in a country where the carrier does not work to no scan that handles the parcel', () => {
    // The German carrier's record of the sender's data, which a line from China copies before the parcel leaves.
    const events = [
      { local_time: '2030-03-01T07:00:00', description: 'The instruction data for this shipment have been provided by the sender to DHL electronically',
        location: 'DE', stage: 'registered' },
      { local_time: '2030-03-03T11:30:00', description: 'Arrived at origin facility', stage: 'in_transit' },
    ];
    expect(dateLocalClocks('prd', { status: 'in_transit', destination_country: 'DE', events }).events!.map(dated)).toEqual([
      ['2030-03-01T07:00:00+01:00', 'Europe/Berlin', 'place'],
      ['2030-03-03T11:30:00+08:00', 'Asia/Shanghai', 'carrier'],
    ]);
    // A carrier that works there keeps the parcel on that clock.
    expect(dated(dateLocalClocks('gls-de', { status: 'in_transit', destination_country: 'DE', events }).events![1]))
      .toEqual(['2030-03-03T11:30:00+01:00', 'Europe/Berlin', 'neighbour']);
    // Paperwork beside it shares its clock; the line's own label after its pickup is on the line's.
    const labels = dateLocalClocks('prd', { status: 'in_transit', destination_country: 'DE', events: [
      { local_time: '2030-03-03T11:30:05', description: 'Label created', stage: 'registered' },
      { local_time: '2030-03-03T11:30:00', description: 'Picked up', stage: 'accepted' },
      { local_time: '2030-03-01T07:05:00', description: 'Label created', stage: 'registered' },
      events[0]!,
    ] });
    expect(labels.events!.map(dated)).toEqual([
      ['2030-03-03T11:30:05+08:00', 'Asia/Shanghai', 'carrier'],
      ['2030-03-03T11:30:00+08:00', 'Asia/Shanghai', 'carrier'],
      ['2030-03-01T07:05:00+01:00', 'Europe/Berlin', 'neighbour'],
      ['2030-03-01T07:00:00+01:00', 'Europe/Berlin', 'place'],
    ]);
    // A registration in another country than the destination is where the parcel starts, and lends its clock.
    const origin = dateLocalClocks('asendia', { status: 'delivered', destination_country: 'CH', events: [
      { local_time: '2026-08-29T11:42:00', description: 'Delivered', location: 'Zurich, CH', stage: 'delivered' },
      { local_time: '2026-08-28T07:18:00', description: 'Arrived at destination', location: 'Zurich, CH', stage: 'in_transit' },
      { local_time: '2026-08-25T18:30:00', description: 'Item received by carrier', stage: 'accepted' },
      { local_time: '2026-08-25T16:03:00', description: 'Shipment information received', location: 'Hong Kong, HK', stage: 'registered' },
    ] }).events!;
    expect(origin.slice(2).map(dated)).toEqual([
      ['2026-08-25T18:30:00+08:00', 'Asia/Hong_Kong', 'neighbour'],
      ['2026-08-25T16:03:00+08:00', 'Asia/Hong_Kong', 'place'],
    ]);
  });

  it('borrows the clock of an airport its code alone names', () => {
    const result = dateLocalClocks('yunexpress', { status: 'in_transit', events: [
      { local_time: '2026-10-15T10:00:00', description: 'Accepted', location: 'Hanoi' },
      { local_time: '2026-10-16T07:00:00', description: 'Arrived at the airport', location: 'LHR' },
      { local_time: '2026-10-16T09:00:00', description: 'Cargo tally in progress' },
    ] });
    expect(dated(result.events![2])).toEqual(['2026-10-16T09:00:00+01:00', 'Europe/London', 'neighbour']);
  });

  it('dates a scan at an airport its code and an airport word name on that airport’s clock, not its neighbour’s', () => {
    const result = dateLocalClocks('evri', { status: 'in_transit', destination_country: 'US', events: [
      { local_time: '2026-10-21T08:00:00', description: 'Arrived at the destination airport', location: 'JFK Airport' },
      { local_time: '2026-10-20T15:00:00', description: 'Left the hub', location: 'Birmingham' },
    ] });
    expect(result.events!.map(dated)).toEqual([
      ['2026-10-21T08:00:00-04:00', 'America/New_York', 'place'],
      ['2026-10-20T15:00:00+01:00', 'Europe/London', 'place'],
    ]);
  });

  it('dates a facility a country code prefixes in that country, not in a town its name shares', () => {
    const result = dateLocalClocks('cne', { status: 'in_transit', destination_country: 'US', events: [
      { local_time: '2026-10-29T14:01:34', description: 'Depart From Local Facility', location: 'CN.CNE East China Sort Facility' },
    ] });
    expect(dated(result.events![0])).toEqual(['2026-10-29T14:01:34+08:00', 'Asia/Shanghai', 'place']);
  });

  it('dates a scan that names a state alone on the state’s clock', () => {
    const result = dateLocalClocks('couriersplease', { status: 'in_transit', destination_country: 'AU', events: [
      { local_time: '2026-10-21T08:00:00', description: 'Delivered', location: 'WA' },
      { local_time: '2026-10-20T15:00:00', description: 'Arrived at depot', location: 'SA' },
    ] });
    expect(result.events!.map(dated)).toEqual([
      ['2026-10-21T08:00:00+08:00', 'Australia/Perth', 'place'],
      ['2026-10-20T15:00:00+10:30', 'Australia/Adelaide', 'place'],
    ]);
  });

  it('takes a town of the same country around a scan that names only a country with several zones', () => {
    const result = dateLocalClocks('gofo', { status: 'in_transit', events: [
      { local_time: '2026-10-20T09:00:00', description: 'Arrived', location: 'UNITED STATES' },
      { local_time: '2026-10-19T18:00:00', description: 'Sorted', location: 'PERRIS, CA' },
    ] });
    expect(dated(result.events![0])).toEqual(['2026-10-20T09:00:00-07:00', 'America/Los_Angeles', 'neighbour']);
  });

  it('falls back to the destination the carrier delivers in, then to its home clock', () => {
    const scan = { local_time: '2026-03-02T11:00:00', description: 'In transit' };
    expect(dated(dateLocalClocks('mailamericas', { destination_country: 'EC', events: [scan] }).events![0]))
      .toEqual(['2026-03-02T11:00:00-05:00', 'America/Guayaquil', 'destination']);
    expect(dated(dateLocalClocks('mailamericas', { destination_country: 'DO', events: [scan] }).events![0]))
      .toEqual(['2026-03-02T11:00:00-04:00', 'America/Santo_Domingo', 'destination']);
    expect(dated(dateLocalClocks('seur', { events: [scan] }).events![0]))
      .toEqual(['2026-03-02T11:00:00+01:00', 'Europe/Madrid', 'carrier']);
    // A catalog zone of UTC says the feed mixes clocks: the home is the carrier's first country.
    expect(dated(dateLocalClocks('china-post', { events: [scan] }).events![0]))
      .toEqual(['2026-03-02T11:00:00+08:00', 'Asia/Shanghai', 'carrier']);
    // An office named after the carrier is in a country it serves, not in a town of that name abroad.
    expect(dated(dateLocalClocks('estafeta', { events: [{ ...scan, location: 'Estafeta Valencia( Sucursal Centro )' }] }).events![0]))
      .toEqual(['2026-03-02T11:00:00-06:00', 'America/Mexico_City', 'carrier']);
  });

  it('keeps a carrier’s own clock in a country of several where nothing names a state', () => {
    const scan = { local_time: '2026-03-02T11:00:00', description: 'In transit' };
    // GLS US is at home on Pacific time: a scan with no place, or naming the US alone, reads there, destination or not.
    for (const result of [{ events: [scan] }, { destination_country: 'US', events: [scan] }, { events: [{ ...scan, location: 'US' }] }]) {
      expect(dated(dateLocalClocks('gls-us', result).events![0])).toEqual(['2026-03-02T11:00:00-08:00', 'America/Los_Angeles', 'carrier']);
    }
    // A town it does not know keeps the state written after it, and a state alone is that state.
    expect(dated(dateLocalClocks('gls-us', { events: [{ ...scan, location: 'QZXVILLE, AZ, US' }] }).events![0]))
      .toEqual(['2026-03-02T11:00:00-07:00', 'America/Phoenix', 'place']);
    expect(dated(dateLocalClocks('gls-us', { destination_country: 'US', events: [{ ...scan, location: 'AZ' }] }).events![0]))
      .toEqual(['2026-03-02T11:00:00-07:00', 'America/Phoenix', 'place']);
    // A carrier on the clock most of the country keeps keeps it, as the destination's.
    expect(dated(dateLocalClocks('usps', { destination_country: 'US', events: [scan] }).events![0]))
      .toEqual(['2026-03-02T11:00:00-05:00', 'America/New_York', 'destination']);
  });

  it('reads a town it does not know on its state’s clock when the state’s code is also a country’s', () => {
    const scan = { local_time: '2026-03-02T11:00:00', description: 'Arrived at terminal' };
    const zones = (...locations: string[]) => dateLocalClocks('tforce-freight', { events: locations.map((location) => ({ ...scan, location })) })
      .events!.map((event) => `${event.time_zone} ${event.time_zone_basis}`);
    // TForce Freight serves the US, Canada and Mexico, none of them Colombia or Azerbaijan.
    expect(zones('QZXVILLE, CO')).toEqual(['America/Denver place']);
    expect(zones('QZXVILLE, AZ')).toEqual(['America/Phoenix place']);
    // "CA" may be Canada, unless the other scans write their towns' states: then it is California, before the scan beside it.
    expect(zones('QZXVILLE, CA')).toEqual(['America/New_York carrier']);
    expect(zones('QZXVILLE, CA', 'DENVER, CO')).toEqual(['America/Los_Angeles place', 'America/Denver place']);
  });

  it('dates a US state written by its code alone between towns written with their states on the state’s clock', () => {
    // JCEX's partner rows on a parcel to the US: "NE" is Nebraska, not Niger; "CO" Colorado, not Colombia.
    const result = dateLocalClocks('jcex', { status: 'delivered', destination_country: 'US', events: [
      { local_time: '2026-11-14T16:09:00', description: 'Departed from Facility', location: 'DENVER, CO' },
      { local_time: '2026-11-14T17:28:00', description: 'In Transit to Next Facility', location: 'CO' },
      { local_time: '2026-11-15T16:32:00', description: 'Departed from Facility', location: 'OMAHA, NE' },
      { local_time: '2026-11-16T08:32:00', description: 'In Transit to Next Facility', location: 'NE' },
      { local_time: '2026-11-16T16:00:00', description: 'Arrived Regional Destination Facility', location: 'IA' },
    ] });
    expect(result.events!.map(dated)).toEqual([
      ['2026-11-14T16:09:00-07:00', 'America/Denver', 'place'],
      ['2026-11-14T17:28:00-07:00', 'America/Denver', 'place'],
      ['2026-11-15T16:32:00-06:00', 'America/Chicago', 'place'],
      ['2026-11-16T08:32:00-06:00', 'America/Chicago', 'place'],
      ['2026-11-16T16:00:00-06:00', 'America/Chicago', 'place'],
    ]);
  });

  it('gives a carrier’s home clock: the zone its result declares, its catalog zone, or with UTC there its first country’s', () => {
    expect(carrierHomeZone('seur')).toBe('Europe/Madrid');
    expect(carrierHomeZone('usps')).toBe('America/New_York');
    expect(carrierHomeZone('china-post')).toBe('Asia/Shanghai');
    expect(carrierHomeZone('usps', { timezone: 'America/Chicago' })).toBe('America/Chicago');
    expect(carrierHomeZone('usps', { timezone: 'Not/AZone' })).toBe('America/New_York');
    expect(carrierHomeZone('unknown')).toBeNull();
  });

  it('reads a wall clock the clocks repeat as its first occurrence', () => {
    const result = dateLocalClocks('seur', { events: [{ local_time: '2026-10-25T02:30:00', description: 'Sorted' }] });
    expect(result.events![0]!.time).toBe('2026-10-25T02:30:00+02:00');
  });

  it('leaves a scan its place would date after the read on its wall clock alone', () => {
    const result = { status: 'in_transit' as const, last_update_local: '2026-10-20T09:00:00', events: [
      { local_time: '2026-10-20T09:00:00', description: 'Arrived', location: 'Madrid' },
      { local_time: '2026-10-19T18:00:00', description: 'Departed', location: 'Madrid' },
    ] };
    const read = dateLocalClocks('china-post', result, Date.parse('2026-10-20T06:00:00Z'));
    expect(read.events!.map(dated)).toEqual([[undefined, undefined, undefined], ['2026-10-19T18:00:00+02:00', 'Europe/Madrid', 'place']]);
    expect(read.events![0]!.local_time).toBe('2026-10-20T09:00:00');
    expect(read.last_update).toBeUndefined();
    expect(dateLocalClocks('china-post', result, Date.parse('2026-10-20T07:04:00Z')).events![0]!.time).toBe('2026-10-20T09:00:00+02:00');
    expect(dateLocalClocks('china-post', result).last_update).toBe('2026-10-20T09:00:00+02:00');
  });

  it('dates a scan written down before its place’s clock would have it on the carrier’s own clock, when that fits', () => {
    const scan = (local_time: string, written_at?: string) => ({ local_time, description: 'Arriving at the destination airport', location: 'New York',
      stage: 'in_transit' as const, ...(written_at ? { written_at } : {}) });
    const zoneFor = (event: CarrierEvent) => dated(dateLocalClocks('hua-express', { status: 'in_transit', destination_country: 'US', events: [event] }).events![0]);
    expect(zoneFor(scan('2026-03-10T08:55:00', '2026-03-10T10:44:13+08:00'))).toEqual(['2026-03-10T08:55:00+08:00', 'Asia/Shanghai', 'carrier']);
    // Written after the scan on either clock, hours ahead of it on both, or with no writing time: the place decides.
    for (const written of ['2026-03-11T09:00:00+08:00', '2026-03-10T05:00:00+08:00', undefined]) {
      expect(zoneFor(scan('2026-03-10T08:55:00', written)), written).toEqual(['2026-03-10T08:55:00-04:00', 'America/New_York', 'place']);
    }
  });

  it('keeps a scan written down less than two hours early on its place’s clock, unless another there was written hours early', () => {
    const scan = (local_time: string, written_at: string, location: string) => ({ local_time, written_at, description: 'In transit', location, stage: 'in_transit' as const });
    const read = (...events: CarrierEvent[]) => dateLocalClocks('hua-express', { status: 'in_transit', destination_country: 'US', events }).events!.map(dated);
    // USPS's rows, as Huahai's and XS Express's tenants of the platform write them.
    expect(read(scan('2026-05-22T09:01:00', '2026-05-22T23:54:16+08:00', 'SAN DIEGO, CA, US'))).toEqual([['2026-05-22T09:01:00-07:00', 'America/Los_Angeles', 'place']]);
    expect(read(scan('2026-08-31T07:03:00', '2026-08-31T17:10:55+08:00', 'JAMAICA, NY'))).toEqual([['2026-08-31T07:03:00-04:00', 'America/New_York', 'place']]);
    // Two rows written together, the later a few minutes ahead of its writing on Beijing's clock as well.
    expect(read(
      scan('2026-11-15T17:06:53', '2026-11-16T10:20:19+08:00', 'New York'),
      scan('2026-11-14T17:41:00', '2026-11-14T17:04:20+08:00', 'New York'),
      scan('2026-11-14T12:45:00', '2026-11-14T17:04:20+08:00', 'New York'),
    )).toEqual([
      ['2026-11-15T17:06:53-05:00', 'America/New_York', 'place'],
      ['2026-11-14T17:41:00+08:00', 'Asia/Shanghai', 'carrier'],
      ['2026-11-14T12:45:00+08:00', 'Asia/Shanghai', 'carrier'],
    ]);
    // Hermes's rows of one morning, copied on Beijing's clock and written together: all move, not only those hours early.
    expect(read(
      scan('2026-12-10T14:44:35', '2026-12-10T17:13:16+08:00', 'Isny, DE'),
      scan('2026-12-10T10:30:10', '2026-12-10T17:13:16+08:00', 'Graben, DE'),
    ).map((scan) => scan?.[0])).toEqual(['2026-12-10T14:44:35+08:00', '2026-12-10T10:30:10+08:00']);
  });

  it('dates a scan before the first town on that town’s clock when the parcel arrives there within the country', () => {
    const read = (carrier: string, location: string | undefined, destination_country: string) => dated(dateLocalClocks(carrier, { status: 'in_transit', destination_country, events: [
      { local_time: '2026-05-18T10:03:00', description: 'Arrived at USPS Regional Destination Facility', location: 'LOS ANGELES, CA', stage: 'in_transit' },
      { local_time: '2026-05-17T15:12:22', description: 'The local carrier is delivering urgently', stage: 'in_transit', ...(location ? { location } : {}) },
    ] }).events![1]);
    expect(read('huahai-express', 'US', 'US')).toEqual(['2026-05-17T15:12:22-07:00', 'America/Los_Angeles', 'neighbour']);
    // With no place, only in the country the carrier works from: a forwarder's row there may be from before the flight.
    expect(read('osm-worldwide', undefined, 'US')).toEqual(['2026-05-17T15:12:22-07:00', 'America/Los_Angeles', 'neighbour']);
    expect(read('huahai-express', undefined, 'US')?.[1]).not.toBe('America/Los_Angeles');
  });

  it('lends the zone a carrier read from a scan’s place to the scans around it, as a place’s own', () => {
    const site = { local_time: '2026-01-10T07:03:46', time: '2026-01-10T07:03:46-08:00', time_zone: 'America/Los_Angeles', description: 'Out for Delivery',
      location: 'LA_ZZZ Warehouse', stage: 'out_for_delivery' };
    const events = (basis: string): CarrierEvent[] => [
      { local_time: '2026-01-10T11:10:40', description: 'Delivered', location: 'Example Town', stage: 'delivered' },
      { ...site, time_zone_basis: basis },
      { time: '2026-01-05T06:27:14+08:00', description: 'Arrive at the destination airport', location: 'United States', stage: 'in_transit' },
      { time: '2026-01-03T06:13:36+08:00', description: 'Depart from the original airport', location: 'China', stage: 'in_transit' },
    ];
    const read = (basis: string) => dated(dateLocalClocks('techlink', { status: 'delivered', destination_country: 'US', events: events(basis) }).events![0]);
    expect(read('place')).toEqual(['2026-01-10T11:10:40-08:00', 'America/Los_Angeles', 'neighbour']);
    // A zone the carrier keeps everywhere says nothing of the next scan's place.
    expect(read('carrier')).toEqual(['2026-01-10T11:10:40-05:00', 'America/New_York', 'destination']);
  });

  it('dates GLS’s gateway abroad on GLS’s clock, and lends it to the scans after it without a place', () => {
    const events: CarrierEvent[] = [
      { local_time: '2026-11-20T15:48:00', description: 'In-Transit', stage: 'in_transit' },
      { local_time: '2026-11-19T04:26:00', description: 'In Transit', location: 'US ORD gateway', stage: 'in_transit' },
      { local_time: '2026-11-17T08:05:00', description: 'In-Transit', stage: 'in_transit' },
      { local_time: '2026-11-17T06:31:00', description: 'Arrived at GlobalPost Facility', location: 'Itasca, IL', stage: 'accepted' },
    ];
    expect(dateLocalClocks('unknown', { status: 'in_transit', destination_country: 'IT', events }).events!.map(dated)).toEqual([
      ['2026-11-20T15:48:00+01:00', 'Europe/Berlin', 'neighbour'],
      ['2026-11-19T04:26:00+01:00', 'Europe/Berlin', 'carrier'],
      ['2026-11-17T08:05:00-06:00', 'America/Chicago', 'neighbour'],
      ['2026-11-17T06:31:00-06:00', 'America/Chicago', 'place'],
    ]);
  });

  it('leaves instants, offset-less times and scans dated by their day alone as they are', () => {
    const events: CarrierEvent[] = [
      { time: '2026-03-02T11:00:00+01:00', description: 'Delivered', location: 'Madrid' },
      { time: '2026-03-02T09:00:00', description: 'Out for delivery' },
      { local_time: '2026-03-01', description: 'Sorted' },
    ];
    const result = { status: 'delivered' as const, last_update: '2026-03-02T11:00:00+01:00', events };
    expect(dateLocalClocks('seur', result)).toBe(result);
  });
});
