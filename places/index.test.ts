import { describe, expect, it, vi } from 'vitest';
import { airportTimeZone, locatePlace, nameExchangeOffices, placesForEvents, placeTimeZone, restoreLostLetters } from './index.js';

vi.setConfig({ testTimeout: 30_000 });

const place = (location: string, countries?: string[]) => locatePlace(location, { countries });

function expectPlace(location: string, expected: { country: string; name: string; latitude: number; longitude: number }, countries?: string[]) {
  const found = place(location, countries);
  expect(found, location).toMatchObject({ precision: 'city', country: expected.country, name: expected.name });
  expect(found!.latitude, location).toBeCloseTo(expected.latitude, 1);
  expect(found!.longitude, location).toBeCloseTo(expected.longitude, 1);
}

describe('locatePlace', () => {
  it('places a country operation without inventing a city', () => {
    expect(place('DHL Netherlands')).toMatchObject({ country: 'NL', precision: 'country', name: 'Netherlands' });
    // Its name in words, where the code after it puts the parcel: DE is also Delaware.
    expect(place('DPD GERMANY DE')).toMatchObject({ country: 'DE', precision: 'country' });
    // Or as its "-ian" word, where the parcel may be.
    expect(place('Latvian sorting center', ['EE', 'LV'])).toMatchObject({ country: 'LV', precision: 'country' });
    expect(place('Latvian sorting center', ['EE'])).toBeNull();
    expect(place('DE0001', ['DE'])).toBeNull();
    // A code the text also names in words is that country, wherever the parcel was: NL is
    // also Newfoundland, and a Holland is in Michigan.
    expect(place('Example Town, HOLLAND, NL', ['US'])).toMatchObject({ country: 'NL', precision: 'country' });
    expect(place('Example Town, NORTH HOLLAND, NL', ['US'])).toMatchObject({ country: 'NL', precision: 'country' });
    expect(place('Luxembourg, LU', ['US'])).toMatchObject({ country: 'LU', precision: 'city', name: 'Luxembourg' });
    // Between empty fields, and a partner's depot abroad by its number.
    expect(place(',,,DE', ['DE'])).toMatchObject({ country: 'DE', precision: 'country' });
    expect(place('SPAIN (12)', ['IT'])).toMatchObject({ country: 'ES', precision: 'country' });
    // So is a DPD partner's network BRT names in Italian or by its code, and Chronopost's is in France; an import depot is in Italy.
    for (const [network, country] of [['DPD-GE-SPAGNA (194)', 'ES'], ['DPD-BOV-SVIZZERA (292)', 'CH'], ['CHR-FR SUD (297)', 'FR'],
      ['DPD CHR VINTED (287)', 'FR'], ['DPD-ROV-AUSTRIA (191)', 'AT'], ['DPD-NL (378)', 'NL']] as const) {
      expect(locatePlace(network, { carriers: ['brt'], countries: ['IT'] }), network).toMatchObject({ country, precision: 'country' });
    }
    expect(locatePlace('DPD-ROV-GERMANIA (190)', { carriers: ['dpd-de'] })).toMatchObject({ country: 'DE', precision: 'country' });
    expect(locatePlace('DPD-ROV-EST EUROPA (294)', { carriers: ['brt'], countries: ['IT'] })).toBeNull();
    // A depot of its own by its town is no partner's network.
    expect(locatePlace('DPD DE MEERN (0520)', { carriers: ['dpd-nl'], countries: ['NL'] })).toMatchObject({ country: 'NL', name: 'De Meern' });
    expect(locatePlace('DPD Hamburg (123)', { carriers: ['dpd-de'], countries: ['DE'] })).toMatchObject({ country: 'DE', name: 'Hamburg' });
    expect(locatePlace('DPD - Milano (123)', { carriers: ['brt'], countries: ['IT'] })).toMatchObject({ country: 'IT', name: 'Milano' });
    expect(locatePlace('DPD-IMPORT VERONA (192)', { carriers: ['brt'], countries: ['IT'] })).toMatchObject({ country: 'IT', name: 'Verona' });
    // DPD France names a partner's depot by its country in French and its town; a town it cannot find leaves the country.
    for (const [depot, country, name] of [['ALLEMAGNE / Lübbenau/Spreewald (03222)', 'DE', 'Lübbenau'], ['BELGIQUE / Courcelles (6180)', 'BE', 'Courcelles'],
      ['POLOGNE / Parzniew (05800)', 'PL', 'Parzniew'], ['ESPAGNE / Salamanca (37008)', 'ES', 'Salamanca']] as const) {
      expect(locatePlace(depot, { carriers: ['dpd-fr'] }), depot).toMatchObject({ country, name, precision: 'city' });
    }
    expect(locatePlace('ALLEMAGNE / Example Depot (10000)', { carriers: ['dpd-fr'] })).toMatchObject({ country: 'DE', precision: 'country' });
    // CTT's office number and kind before a site's name are no place.
    expect(locatePlace('123456 - (PL) CENTRO DE TRATAMIENTO ADUANERO', { carriers: ['ctt'] })).toMatchObject({ country: 'ES', precision: 'country' });
    expect(locatePlace('1234567 - (CDP) 1234 - Almada 1234', { carriers: ['ctt'] })).toMatchObject({ country: 'PT', name: 'Almada' });
    // byt and shengao write a country with its clock's offset.
    expect(locatePlace('CN+08:00', { carriers: ['shengao'] })).toMatchObject({ country: 'CN', precision: 'country' });
    expect(locatePlace('US-05:00', { carriers: ['byt'] })).toMatchObject({ country: 'US', precision: 'country' });
    expect(locatePlace('CN+08:00', { carriers: ['dhl'] })).toBeNull();
    // Posti's sites abroad open with their country's code between dashes.
    expect(locatePlace('-EE-SmartPosti Estonia', { carriers: ['posti'] })).toMatchObject({ country: 'EE', precision: 'country' });
    expect(locatePlace('-LT-Kaunas', { carriers: ['posti'] })).toMatchObject({ country: 'LT', name: 'Kaunas' });
    expect(locatePlace('-UK-London', { carriers: ['posti'] })).toMatchObject({ country: 'GB', name: 'London' });
    expect(locatePlace('POSTNORD KARLSTAD LOVARTSGATAN UTLÄMNING', { carriers: ['postnord'] })).toMatchObject({ country: 'SE', name: 'Karlstad' });
  });

  it('reads the formats carriers print, with or without a country', () => {
    const zurich = { country: 'CH', name: 'Zürich', latitude: 47.37, longitude: 8.55 };
    for (const location of ['ZUERICH, CH', 'ZUERICH CH', 'ZURICH']) expectPlace(location, zurich);
    // Mixed case is the carrier's own spelling, and the journal shows the same.
    expectPlace('Zurich, CH', { ...zurich, name: 'Zurich' });
    expectPlace('Switzerland Zurich', { ...zurich, name: 'Zurich' });
    expectPlace('Urdorf, CH', { country: 'CH', name: 'Urdorf', latitude: 47.39, longitude: 8.43 });
    // Small letters alone are no spelling either.
    expectPlace('zurich, ch', zurich);
    // A Chinese city with the word for city joined to it, unless a city has that name.
    expectPlace('shenzhenshi', { country: 'CN', name: 'Shenzhen', latitude: 22.55, longitude: 114.07 });
    expectPlace('huangshi', { country: 'CN', name: 'Huangshi', latitude: 30.25, longitude: 115.05 });
    expectPlace('KOELN, DE', { country: 'DE', name: 'Köln', latitude: 50.93, longitude: 6.95 });
    // So are Nordic letters written out.
    expectPlace('Koege, DK', { country: 'DK', name: 'Koege', latitude: 55.46, longitude: 12.18 });
    expectPlace('TROMSOE, NO', { country: 'NO', name: 'Tromsø', latitude: 69.65, longitude: 18.96 });
    expectPlace('SEOUL, KR', { country: 'KR', name: 'Seoul', latitude: 37.57, longitude: 126.98 });
    expectPlace('Paris, Île-de-France, FR', { country: 'FR', name: 'Paris', latitude: 48.85, longitude: 2.35 });
    expectPlace('LONDON', { country: 'GB', name: 'London', latitude: 51.51, longitude: -0.13 });
    expectPlace('BARCELONA2', { country: 'ES', name: 'Barcelona', latitude: 41.39, longitude: 2.16 });
    // A depot's number after the country code.
    expectPlace('Vilvoorde - BE (depot 0001)', { country: 'BE', name: 'Vilvoorde', latitude: 50.93, longitude: 4.43 });
    // A Chinese feed's full-width comma parts the place as a comma does: China, not China in Maine.
    expect(locatePlace('，China', { countries: ['US'] })).toMatchObject({ country: 'CN', precision: 'country' });
    expect(locatePlace('shenzhen，china')).toMatchObject({ country: 'CN', name: 'Shenzhen' });
  });

  it('uses states and provinces to pick the right town of a shared name', () => {
    expectPlace('LAUREL, MD 20707', { country: 'US', name: 'Laurel', latitude: 39.1, longitude: -76.85 });
    expectPlace('WASHINGTON, DC 20212', { country: 'US', name: 'Washington', latitude: 38.9, longitude: -77.04 });
    expectPlace('Calgary, AB, CA', { country: 'CA', name: 'Calgary', latitude: 51.05, longitude: -114.09 });
    expectPlace('OTTAWA, ON', { country: 'CA', name: 'Ottawa', latitude: 45.41, longitude: -75.7 });
    expectPlace('Sausheim 68 (68)', { country: 'FR', name: 'Sausheim', latitude: 47.79, longitude: 7.37 });
    expectPlace('Buchs AG', { country: 'CH', name: 'Buchs', latitude: 47.39, longitude: 8.08 }, ['CH']);
    // A state the text gives holds: Earth City in Missouri, not Earth in Texas.
    expectPlace('Earth City, MO, United States', { country: 'US', name: 'Earth City', latitude: 38.77, longitude: -90.47 });
    expectPlace('Earth, TX', { country: 'US', name: 'Earth', latitude: 34.23, longitude: -102.41 });
    // A town named after a state is the one in the state written after it.
    expectPlace('WASHINGTON, MO 63090', { country: 'US', name: 'Washington', latitude: 38.56, longitude: -91.01 });
    expectPlace('Wyoming, MI, United States', { country: 'US', name: 'Wyoming', latitude: 42.91, longitude: -85.71 });
    expectPlace('Delaware, OH', { country: 'US', name: 'Delaware', latitude: 40.3, longitude: -83.07 });
    expectPlace('WASHINGTON MO DISTRIBUTION CENTER', { country: 'US', name: 'Washington', latitude: 38.56, longitude: -91.01 });
    // Not one whose name goes on.
    expectPlace('Washington Park, IL', { country: 'US', name: 'Washington Park', latitude: 38.63, longitude: -90.09 });
    expect(place('Washington Township, NJ', ['US'])).toMatchObject({ country: 'US', precision: 'country', region: 'NJ' });
    // On a parcel that may be in the US, a state names no town abroad, before a facility's words too:
    // a town the reader does not know keeps only the state.
    expect(place('HILLAH, NC', ['US'])).toMatchObject({ country: 'US', precision: 'country', region: 'NC' });
    expect(place('METRO OH DISTRIBUTION CENTER', ['US'])).toMatchObject({ country: 'US', precision: 'country', region: 'OH' });
    expect(place('TAMPA FL DISTRIBUTION CENTER', ['US'])).toMatchObject({ country: 'US', name: 'Tampa' });
    // USPS's centre is in the state it writes on a parcel nothing puts in the United States too: no Metro in Indonesia.
    for (const countries of [[], ['CN'], ['US']]) {
      expect(place('METRO WA DISTRIBUTION CENTER', countries)).toMatchObject({ country: 'US', precision: 'country', region: 'WA' });
      expect(place('Metro Wa Distribution Center', countries)).toMatchObject({ country: 'US', precision: 'country', region: 'WA' });
      // One named after a part of its state is in the town USPS gives its address in.
      expect(place('METRO NY DISTRIBUTION CENTER', countries)).toMatchObject({ country: 'US', name: 'New York' });
      expect(place('Metro Ny Distribution Center', countries)).toMatchObject({ country: 'US', name: 'New York' });
      expect(place('MID NY DISTRIBUTION CENTER, NY, US, 11747', countries)).toMatchObject({ country: 'US', name: 'Melville' });
      expect(place('SEMINOLE-ORLANDO FL DISTRIBUTION CENTER, US', countries)).toMatchObject({ country: 'US', name: 'Orlando' });
      expect(place('SOUTHERN ME DISTRIBUTION CENTER', countries)).toMatchObject({ country: 'US', name: 'Scarborough' });
      expect(place('SOUTHERN CT DISTRIBUTION CENTER', countries)).toMatchObject({ country: 'US', name: 'Wallingford' });
      expect(place('NORTH BAY CA DISTRIBUTION CENTER', countries)).toMatchObject({ country: 'US', name: 'Petaluma' });
      expect(place('Albany Ny Distribution Center', countries)).toMatchObject({ country: 'US', name: 'Albany' });
      expect(place('GREENSBORO NC PACKAGE SORTING CENTER', countries)).toMatchObject({ country: 'US', name: 'Greensboro' });
    }
    expect(place('NORTH BAY CA DISTRIBUTION CENTER', ['CA'])).toMatchObject({ country: 'CA', name: 'North Bay' });
    expect(place('North Bay CA', ['CA'])).toMatchObject({ country: 'CA', name: 'North Bay' });
    expect(place('CATANO PR DISTRIBUTION CENTER', [])).toMatchObject({ country: 'PR', name: 'Cataño' });
    expect(place('Kingston, ON', ['US', 'CA'])).toMatchObject({ country: 'CA', name: 'Kingston' });
    // A Mexican state as US freight carriers print it, though Canada has a province of those letters:
    // Monterrey in Nuevo León, not Newfoundland. Sonora keeps its own clock.
    expect(place('MONTERREY, NL', ['US', 'CA', 'MX'])).toMatchObject({ country: 'MX', name: 'Monterrey', precision: 'city' });
    expect(place('GANDER, NL', ['US', 'CA', 'MX'])).toMatchObject({ country: 'CA', name: 'Gander' });
    expect(placeTimeZone(place('QZXVILLE, SO', ['MX'])!)).toBe('America/Hermosillo');
    expect(place('Paris, FR', ['CH'])).toMatchObject({ country: 'FR', name: 'Paris' });
    // An Australian state in title case, as a provider relays Australia Post's places: Ipswich in Queensland, not
    // Suffolk; the town of Vic stays Catalan.
    expectPlace('Ipswich, Qld', { country: 'AU', name: 'Ipswich', latitude: -27.62, longitude: 152.76 });
    expectPlace('Richmond, Vic', { country: 'AU', name: 'Richmond', latitude: -37.82, longitude: 145 });
    expectPlace('Vic', { country: 'ES', name: 'Vic', latitude: 41.93, longitude: 2.25 });
  });

  it('keeps the state or province written after a town it does not know', () => {
    expect(place('QZXVILLE, AZ, US')).toMatchObject({ country: 'US', precision: 'country', region: 'AZ' });
    expect(place('QZXVILLE, CA, US')).toMatchObject({ country: 'US', precision: 'country', region: 'CA' });
    expect(place('QZXVILLE, BC, CA')).toMatchObject({ country: 'CA', precision: 'country', region: 'BC' });
    // With no country written, a state of the country the parcel is in; nothing else tells.
    expect(place('QZXVILLE, AZ', ['US'])).toMatchObject({ country: 'US', precision: 'country', region: 'AZ' });
    expect(place('QZXVILLE, AZ')).toBeNull();
    // A state's code that is also a country's names the state where the parcel is not in that country,
    // in Canada and Mexico too, and stays ambiguous where it may be.
    expect(place('QZXVILLE, AZ', ['US', 'CN'])).toMatchObject({ country: 'US', precision: 'country', region: 'AZ' });
    expect(place('QZXVILLE, CO', ['US', 'CA', 'MX'])).toMatchObject({ country: 'US', precision: 'country', region: 'CO' });
    expect(place('QZXVILLE, PE', ['US', 'CA', 'MX'])).toMatchObject({ country: 'CA', precision: 'country', region: 'PE' });
    expect(place('QZXVILLE, AZ', ['US', 'AZ'])).toBeNull();
    expect(place('QZXVILLE, CA', ['US', 'CA', 'MX'])).toBeNull();
    // On a parcel in the code's country alone, the country: euShipments' hub in Slovakia, not Saskatchewan.
    expect(place('QZXVILLE HUB, SK', ['BG', 'SK'])).toMatchObject({ country: 'SK', precision: 'country' });
    expect(placeTimeZone(place('QZXVILLE HUB, SK', ['BG', 'SK'])!)).toBe('Europe/Bratislava');
    expect(place('QZXVILLE HUB, SK', ['CA', 'SK'])).toBeNull();
    expect(place('QZXVILLE, TX', ['US', 'CN'])).toMatchObject({ country: 'US', region: 'TX' });
    // Brazil's states whose codes a country has too, after a comma or not: Amazonas and Rondônia keep their own clocks.
    expect(place('QZXVILLE, MG', ['BR', 'CN'])).toMatchObject({ country: 'BR', precision: 'country', region: 'MG' });
    for (const text of ['QZXVILLE, AM', 'QZXVILLE - AM', 'QZXVILLE / AM', 'QZXVILLE AM']) {
      const found = place(text, ['BR']);
      expect(found, text).toMatchObject({ country: 'BR', region: 'AM' });
      expect(placeTimeZone(found!), text).toBe('America/Manaus');
    }
    expect(placeTimeZone(place('QZXVILLE, RO', ['BR', 'CN'])!)).toBe('America/Porto_Velho');
    // A town known in the code's country stays there, and so does a parcel that may be in it.
    expect(place('MADRID, ES', ['BR', 'CN'])).toMatchObject({ country: 'ES', name: 'Madrid' });
    expect(place('YEREVAN, AM', ['BR'])).toMatchObject({ country: 'AM', name: 'Yerevan' });
    expect(place('QZXVILLE, ES', ['BR', 'ES'])).toMatchObject({ country: 'ES', precision: 'country' });
    expect(place('QZXVILLE, MG', ['CN'])).toMatchObject({ country: 'MG', precision: 'country' });
  });

  it("reads a town it does not know before a code that is also the parcel's country as the state, where the scans write states", () => {
    const at = (locations: string[], carrier = 'tforce-freight') => placesForEvents(locations, { carriers: [carrier] })
      .map((found) => found && [found.country, found.region ?? found.name]);
    // TForce Freight serves the US, Canada and Mexico: "CA" alone after a town may be Canada.
    expect(at(['QZXVILLE, CA'])).toEqual([null]);
    // Beside a scan that writes its town's state or province, it is California.
    expect(at(['DENVER, CO', 'QZXVILLE, CA'])).toEqual([['US', 'Denver'], ['US', 'CA']]);
    expect(at(['QZXVILLE, OH', 'QZXVILLE, CA'])).toEqual([['US', 'OH'], ['US', 'CA']]);
    expect(at(['OTTAWA, ON', 'QZXVILLE, CA'])).toEqual([['CA', 'Ottawa'], ['US', 'CA']]);
    // Not where another scan places a town in Canada by the country's code: that carrier writes countries.
    expect(at(['TORONTO, CA', 'DENVER, CO', 'QZXVILLE, CA'])).toEqual([['CA', 'Toronto'], ['US', 'Denver'], null]);
    expect(at(['TORONTO, CA', 'QZXVILLE, CA'])).toEqual([['CA', 'Toronto'], null]);
  });

  it('reads one text the same on scans in a row, by the scans around them and not by each other', () => {
    const at = (...locations: string[]) => placesForEvents(locations, { carriers: ['first-line'] }).map((found) => found && [found.country, found.name]);
    const [york, linden, medley] = [['US', 'New York'], ['US', 'Linden'], ['US', 'Medley']];
    expect(at('New York NY USA', 'HUB LINDEN, 07036', 'HUB MEDLEY, 33166')).toEqual([york, linden, medley]);
    // Alone, the name is a town's in Guyana too, which the first of the two is not to lend the second.
    expect(at('New York NY USA', 'HUB LINDEN, 07036', 'HUB LINDEN, 07036')).toEqual([york, linden, linden]);
    expect(at('New York NY USA', 'HUB LINDEN, 07036', 'HUB LINDEN, 07036', 'HUB MEDLEY, 33166')).toEqual([york, linden, linden, medley]);
    expect(at('New York NY USA', 'HUB LINDEN, 07036', 'HUB LINDEN, 07036', 'HUB LINDEN, 07036', 'HUB MEDLEY, 33166')).toEqual([york, linden, linden, linden, medley]);
    // A town clearly larger than its namesake near the other scans is where it is on both; one of about the same size goes by them.
    for (const carrier of ['fedex', 'gls', 'yunexpress', 'ems']) {
      for (const destination of [null, 'DE']) {
        const twice = (...locations: string[]) => placesForEvents(locations, { carriers: [carrier], destinationCountry: destination }).map((found) => found?.country);
        expect(twice('Los Angeles', 'Paris', 'Paris'), carrier).toEqual(['US', 'FR', 'FR']);
        expect(twice('Los Angeles', 'Paris', 'Paris', 'Paris'), carrier).toEqual(['US', 'FR', 'FR', 'FR']);
        expect(twice('New York', 'Vienna', 'Vienna'), carrier).toEqual(['US', 'AT', 'AT']);
        expect(twice('London', 'Perth', 'Perth'), carrier).toEqual(['GB', 'AU', 'AU']);
        expect(twice('Los Angeles', 'Cambridge', 'Cambridge'), carrier).toEqual(['US', 'US', 'US']);
      }
    }
    expect(placesForEvents(['New York', 'Lisbon', 'Lisbon'], { carriers: ['fedex'] }).map((found) => found?.country)).toEqual(['US', 'PT', 'PT']);
    expect(placesForEvents(['Southampton', 'Southampton', 'Baltimore'], { carriers: ['fedex'] }).map((found) => found?.country)).toEqual(['GB', 'GB', 'US']);
    // In a country the parcel is known to be in, one of its own carrier's, the text does tell.
    const [miami, bridgetown] = [['US', 'Miami'], ['BB', 'Bridgetown']];
    expect(placesForEvents(['Miami', 'Bridgetown', 'Bridgetown', 'Bridgetown'], { carriers: ['pasarex'] }).map((found) => found && [found.country, found.name]))
      .toEqual([miami, bridgetown, bridgetown, bridgetown]);
  });

  it("reads a Canadian town's name before a code the parcel's other scans write as a US state as that state", () => {
    const at = (locations: string[], carriers = ['tforce-freight']) => placesForEvents(locations, { carriers })
      .map((found) => found && [found.country, found.region ?? found.name]);
    // "VERNON, CA" beside "DENVER, CO" is in California, not Vernon in British Columbia.
    expect(at(['DENVER, CO', 'VERNON, CA'])).toEqual([['US', 'Denver'], ['US', 'Vernon']]);
    expect(at(['SHENZHEN', 'DENVER, CO', 'VERNON, CA'], [])).toEqual([['CN', 'Shenzhen'], ['US', 'Denver'], ['US', 'Vernon']]);
    // A town the reader knows in Canada alone, with the postcodes after the states too.
    expect(at(['DENVER, CO', 'MOOSE JAW, CA'])).toEqual([['US', 'Denver'], ['US', 'CA']]);
    expect(at(['DENVER, CO, 80202', 'VERNON, CA, 90058'])).toEqual([['US', 'Denver'], ['US', 'Vernon']]);
    expect(at(['KELOWNA, BC, V1Y 0A1', 'MOOSE JAW, CA'])).toEqual([['CA', 'Kelowna'], ['CA', 'Moose Jaw']]);
    // A town the state has none of keeps its country where other scans write countries after their towns.
    expect(at(['EAST RUTHERFORD, NJ', 'PARIS, FR', 'AMSTERDAM, NL', 'HÜCKELHOVEN, DE'], ['apc-postal-logistics']))
      .toEqual([['US', 'East Rutherford'], ['FR', 'Paris'], ['NL', 'Amsterdam'], ['DE', 'Hückelhoven']]);
    expect(at(['DOVER, DE', 'EAST RUTHERFORD, NJ', 'PARIS, FR'], ['apc-postal-logistics'])).toEqual([['US', 'Dover'], ['US', 'East Rutherford'], ['FR', 'Paris']]);
    // Not on a parcel another scan places in Canada, nor for a town of 100,000 people.
    expect(at(['KELOWNA, BC', 'MOOSE JAW, CA'])).toEqual([['CA', 'Kelowna'], ['CA', 'Moose Jaw']]);
    expect(at(['DENVER, CO', 'TORONTO, CA'])).toEqual([['US', 'Denver'], ['CA', 'Toronto']]);
  });

  it('reads a town before a state that is also a country, by the parcel and its other scans', () => {
    // "ONTARIO, CA" is the city in California, not the province of Canada.
    expectPlace('ONTARIO, CA', { country: 'US', name: 'Ontario', latitude: 34.06, longitude: -117.65 }, ['US']);
    const at = (...locations: string[]) => placesForEvents(locations).map((found) => found && [found.country, found.region ?? found.name]);
    expect(at('OAKLAND, CA', 'ONTARIO, CA')).toEqual([['US', 'Oakland'], ['US', 'Ontario']]);
    expect(at('TORONTO, CA', 'ONTARIO, CA')[1]).toEqual(['CA', 'Canada']);
    // The province on a parcel to Canada, unless the scans beside it are in the United States and none in Canada.
    const toCanada = (...locations: string[]) => placesForEvents(locations, { destinationCountry: 'CA' }).map((found) => found && [found.country, found.name]);
    expect(place('ONTARIO, CA', ['CA'])).toMatchObject({ country: 'CA', precision: 'country' });
    expect(toCanada('MISSISSAUGA, ON', 'ONTARIO, CA', 'TORONTO, ON')[1]).toEqual(['CA', 'Canada']);
    expect(at('MISSISSAUGA, ON', 'ONTARIO, CA', 'TORONTO, ON')[1]).toEqual(['CA', 'Canada']);
    expect(toCanada('BUFFALO, NY', 'ONTARIO, CA', 'TORONTO, ON')[1]).toEqual(['CA', 'Canada']);
    expect(toCanada('Shenzhen, CN', 'ONTARIO, CA', 'LOUISVILLE, KY', 'MISSISSAUGA, ON')[1]).toEqual(['US', 'Ontario']);
    expect(place('ONTARIO, CA 91761', ['CA'])).toMatchObject({ country: 'US', name: 'Ontario' });
    // Georgia is the state on a parcel to the United States, and the country on one that may be there.
    expectPlace('Norcross, Georgia', { country: 'US', name: 'Norcross', latitude: 33.94, longitude: -84.21 }, ['US']);
    expect(place('Tbilisi, Georgia', ['US', 'GE'])).toMatchObject({ country: 'GE', name: 'Tbilisi' });
  });

  it('keeps an unknown town in the country it writes, where the scans write countries', () => {
    const at = (...locations: string[]) => placesForEvents(locations).map((found) => found && [found.country, found.name]);
    expect(at('QZXVILLE LV', 'DUIVEN NL')).toEqual([['LV', 'Latvia'], ['NL', 'Duiven']]);
    // Welshpool is a town in Wales.
    expect(at('DUIVEN NL', 'WELSHPOOL AU')).toEqual([['NL', 'Duiven'], ['AU', 'Australia']]);
  });

  it('keeps a town in the country a code after it names, on a parcel far from there', () => {
    const at = (destinationCountry: string, ...locations: string[]) => placesForEvents(locations, { destinationCountry })
      .map((found) => found && [found.country, found.name]);
    // The United States have no state NL, and Canada's has no Rotterdam.
    for (const country of ['US', 'CA']) {
      expect(at(country, 'NEW YORK, NY', 'ROTTERDAM, NL', 'Shenzhen, CN')[1]).toEqual(['NL', 'Rotterdam']);
    }
    // In three letters too: neither Amsterdam in New York State nor Cologne in Minnesota.
    expect(at('US', 'Amsterdam, NLD', 'Cologne, DEU', 'Fredericia, DNK')).toEqual([['NL', 'Amsterdam'], ['DE', 'Cologne'], ['DK', 'Fredericia']]);
    // An airport's code that is also a country's, where the country has no such town.
    expect(at('US', 'INDIANAPOLIS, IND', 'GUANGZHOU, CAN')).toEqual([['US', 'Indianapolis'], ['CN', 'Guangzhou']]);
  });

  it('places a bare town where another scan writes its state or postcode', () => {
    const at = (...locations: string[]) => placesForEvents(locations, { destinationCountry: 'US' }).map((found) => found && [found.name, Math.round(found.longitude)]);
    expect(at('HOLCOMB', 'HOLCOMB, MS 38940')[0]).toEqual(at('HOLCOMB, MS 38940')[0]);
    expect(at('HOLCOMB', 'HOLCOMB, MS 38940', 'HOLCOMB, KS 67851')[0]).toEqual(at('HOLCOMB')[0]);
  });

  it('reads a part of China as China, not as a town of that name', () => {
    for (const text of ['South China Transit Center', 'East China Sorting Center', 'Mainland China', 'Chinese mainland', 'North China Hub', 'West China', 'Central-China']) {
      expect(place(text, ['US']), text).toMatchObject({ country: 'CN', precision: 'country' });
    }
    expect(place('East China, MI', ['US'])).toMatchObject({ country: 'US', precision: 'city', name: 'East China' });
    expect(place('Guangzhou, South China', ['US'])).toMatchObject({ country: 'CN', name: 'Guangzhou' });
  });

  it("reads a country's code before a place in it", () => {
    // SF Express's centres: Yanbu is also a city in Saudi Arabia.
    expect(place('CN Guangdong Province Yanbu Distribution Center', ['US'])).toMatchObject({ country: 'CN' });
    expectPlace('FR Paris 47A', { country: 'FR', name: 'Paris', latitude: 48.85, longitude: 2.35 });
    // A town's own first word is no code.
    expect(place('LA Crau', ['FR'])).toMatchObject({ country: 'FR', name: 'LA Crau' });
  });

  it('reads a town behind what a carrier shortens or puts before it', () => {
    expectPlace('Ft. Smith, AR', { country: 'US', name: 'Ft. Smith', latitude: 35.39, longitude: -94.4 }, ['US']);
    expectPlace('Mt. Laurel, NJ', { country: 'US', name: 'Mt. Laurel', latitude: 39.95, longitude: -74.9 }, ['US']);
    // The linking word that opens a town's own name stays.
    expectPlace('DES MOINES IA DISTRIBUTION CENTER', { country: 'US', name: 'Des Moines', latitude: 41.6, longitude: -93.61 }, ['US']);
    // CTT's operations centre at MARL, Loures, not Marl in Germany.
    expectPlace('C.O. LOURES-MARL', { country: 'PT', name: 'Loures', latitude: 38.83, longitude: -9.17 }, ['PT']);
  });

  it('reads a US state alone as the state on a parcel in the US alone', () => {
    expect(place('CA', ['US'])).toMatchObject({ country: 'US', precision: 'country', region: 'CA' });
    expect(place('AZ', ['US'])).toMatchObject({ country: 'US', precision: 'country', region: 'AZ' });
    expect(place('CA, US')).toMatchObject({ country: 'US', precision: 'country', region: 'CA' });
    // Where the parcel may also be elsewhere, or is in the country the letters name, they are that country.
    expect(place('CA', ['US', 'CN'])).toMatchObject({ country: 'CA', precision: 'country' });
    expect(place('CA', ['CA', 'US'])).toMatchObject({ country: 'CA', precision: 'country' });
    expect(place('AZ')).toMatchObject({ country: 'AZ', precision: 'country' });
    expect(place('TX', ['US', 'CN'])).toMatchObject({ country: 'US', region: 'TX' });
  });

  it('tells a province or an office code from a country', () => {
    // Royal Mail ends its mail centres with MC and its delivery offices with DO: not Monaco, nor the Dominican Republic.
    expectPlace('Norwich MC', { country: 'GB', name: 'Norwich', latitude: 52.63, longitude: 1.3 });
    expectPlace('Coventry South DO', { country: 'GB', name: 'Coventry', latitude: 52.41, longitude: -1.51 });
    // A town of the code's country keeps it.
    expectPlace('MONTE CARLO MC', { country: 'MC', name: 'Monte-Carlo', latitude: 43.74, longitude: 7.43 });
    expectPlace('SANTO DOMINGO DO', { country: 'DO', name: 'Santo Domingo', latitude: 18.47, longitude: -69.89 });
    // So on a parcel a reply says is bound there: Royal Mail's centre for a British town, the town for one of that country.
    expect(locatePlace('Chelmsford MC', { countries: ['MC'] })).toMatchObject({ country: 'GB', name: 'Chelmsford' });
    expect(locatePlace('Coventry South DO', { countries: ['DO'] })).toMatchObject({ country: 'GB', name: 'Coventry' });
    expect(locatePlace('MONTE CARLO MC', { countries: ['MC'] })).toMatchObject({ country: 'MC', name: 'Monte-Carlo' });
    expect(locatePlace('SANTO DOMINGO DO', { countries: ['DO'] })).toMatchObject({ country: 'DO', name: 'Santo Domingo' });
    // Its delivery offices by their whole names, on any carrier's parcel: not Stoke, Valley on Anglesey, nor Ireland.
    for (const [office, carrier, name, latitude] of [['Stoke Newington DO', 'royal-mail', 'London', 51.57], ['Wear Valley DO', 'royal-mail', 'Bishop Auckland', 54.657],
      ['Ireland Wood DO', 'royal-mail', 'Leeds', 53.846], ['The Hyde DO', 'yunexpress', 'London', 51.583], ['Brinklow DO', 'royal-mail', 'Milton Keynes', 52.031]] as const) {
      expect(locatePlace(office, { carriers: [carrier] }), office).toMatchObject({ precision: 'city', country: 'GB', name, latitude });
    }
    // An office it does not know is in no town that is one word of its name, nor in a country that opens it.
    for (const office of ['Example Valley DO', 'The Example DO', 'Tong Lane DO', 'Ireland Example DO']) {
      expect(locatePlace(office, { countries: ['GB'], carriers: ['royal-mail'] }), office).toBeNull();
    }
    // One in Southampton and one in Solihull have this name.
    for (const carrier of ['royal-mail', 'yunexpress']) expect(locatePlace('Shirley DO', { carriers: [carrier] })).toMatchObject({ country: 'GB', precision: 'country' });
    // A town's name before a part of the town, a postcode district, a letter, or before anything after a city's name, is the town.
    for (const [office, name] of [['Aylesbury Vale DO', 'Aylesbury'], ['Bedford MK40 DO', 'Bedford'], ['Exeter Rurals DO', 'Exeter'],
      ['Milton Keynes Example Farm DO', 'Milton Keynes'], ['GB ROCHDALE DO', 'Rochdale'],
      ['Hexham B DO', 'Hexham'], ['Ely South DO', 'Ely']] as const) {
      expect(locatePlace(office, { countries: ['GB'], carriers: ['royal-mail'] }), office).toMatchObject({ country: 'GB', name });
    }
    // Turin's province in brackets, not Tonga; the state of Bahia, not the Bahamas.
    expectPlace('PINEROLO (TO)', { country: 'IT', name: 'Pinerolo', latitude: 44.89, longitude: 7.33 });
    expectPlace('SALVADOR, BA', { country: 'BR', name: 'Salvador', latitude: -12.98, longitude: -38.49 });
    // Spain, unless the parcel is in Brazil, where ES is Espírito Santo.
    expect(place('VITORIA, ES')).toMatchObject({ precision: 'city', country: 'ES' });
    expect(place('VITORIA, ES', ['BR'])).toMatchObject({ precision: 'city', country: 'BR' });
    // A state the lookup has no code for, on a parcel in its country.
    expectPlace('MUMBAI, MH', { country: 'IN', name: 'Mumbai', latitude: 19.07, longitude: 72.88 }, ['IN']);
    // No town before the code, on a parcel known elsewhere: no country either.
    expect(place('Example Unit MC', ['GB'])).toBeNull();
    expect(place('UFFICIO POSTALE (TO)', ['IT'])).toBeNull();
    // A code that is also a state or canton, in brackets as after a comma: Delaware has no Bad Bevensen.
    expect(place('Bad Bevensen')).toBeNull();
    expect(place('Bad Bevensen (DE)')).toEqual(place('Bad Bevensen, DE'));
    expect(place('Bad Bevensen (DE)')).toMatchObject({ precision: 'city', country: 'DE', name: 'Bad Bevensen' });
    expect(place('Bad Bevensen (FR)')).toBeNull();
    // The parcel's own country is one.
    expect(place('MOKRONOS DOLNY (PL)', ['PL'])).toMatchObject({ precision: 'country', country: 'PL' });
    expect(place('Example Hub, CH', ['FR'])).toMatchObject({ precision: 'country', country: 'CH' });
  });

  it('reads DHL Express lines that end in a state or a country after a dash', () => {
    expectPlace('STERLING - Virginia - USA', { country: 'US', name: 'Sterling', latitude: 39.01, longitude: -77.43 });
    expectPlace('BENIN CITY - NIGERIA', { country: 'NG', name: 'Benin City', latitude: 6.34, longitude: 5.63 });
    expectPlace('LONDON - CANADA', { country: 'CA', name: 'London', latitude: 42.98, longitude: -81.23 });
    expectPlace('AMSTERDAM - NETHERLANDS, THE', { country: 'NL', name: 'Amsterdam', latitude: 52.37, longitude: 4.89 });
    expectPlace('HONG KONG - HONG KONG SAR, CHINA', { country: 'HK', name: 'Hong Kong', latitude: 22.28, longitude: 114.18 });
    // China's name after it, and its airport's, which has the country's name, are Hong Kong's too.
    expectPlace('Hong Kong, 999077, CN', { country: 'HK', name: 'Hong Kong', latitude: 22.28, longitude: 114.18 });
    for (const [text, carriers] of [['Hongkong International Airport - China', []], ['HK international airport', []], ['Hong Kong International Airport', ['sf-express']]] as const) {
      expect(locatePlace(text, { carriers: [...carriers] }), text).toMatchObject({ country: 'HK', precision: 'city', name: 'Hong Kong', site: 'Hong Kong International Airport' });
    }
    expect(['HONGKONG CN', '香港 CN', '澳门 CN', 'HONGKONG AIRPORT CN'].map((text) => place(text)?.country)).toEqual(['HK', 'HK', 'MO', 'HK']);
    // A city of China beside them is where the parcel is or goes.
    expect(['Hong Kong/Shenzhen, China', 'Hong Kong to Guangzhou, China', 'Macao Zhuhai, CN'].map((text) => place(text)?.name)).toEqual(['Shenzhen', 'Guangzhou', 'Zhuhai']);
    // The town after it is not one abroad of that name: Taiping is in Malaysia too.
    expect(place('Macao, Taiping, China')?.country).not.toBe('MY');
    expect(place('Macao, Longtan, China', ['US'])?.country).not.toBe('TW');
    // A country whose airport the table lacks stays the country.
    expect(place('Sint Maarten International Airport')).toMatchObject({ country: 'SX', precision: 'country' });
    // A Brazilian state, not Puerto Rico.
    expectPlace('CURITIBA - PR', { country: 'BR', name: 'Curitiba', latitude: -25.43, longitude: -49.27 });
    expectPlace('PANAMA CITY PA', { country: 'PA', name: 'Panama City', latitude: 8.99, longitude: -79.52 });
    // Queens, not the island, however USPS or Nova Poshta's US partner writes it; the name alone is the island.
    const queens = { country: 'US', name: 'Jamaica', latitude: 40.69, longitude: -73.81 };
    expectPlace('JAMAICA NY INTERNATIONAL DISTRIBUTION CENTER', queens);
    expectPlace('JAMAICA, NY', queens);
    expectPlace('JAMAICA, NEWYORK, US', queens);
    expect(place('JAMAICA', ['US'])).toMatchObject({ precision: 'country', country: 'JM' });
    // A US state written after the name, without a comma, is the US town's.
    expectPlace('JAMAICA NEW YORK', queens);
    expectPlace('JAMAICA NEW YORK 11430', queens);
    expect(place('JAMAICA VERMONT')).toMatchObject({ precision: 'city', country: 'US', name: 'Jamaica' });
    expect(place('JAMAICA PLAIN MA')).toMatchObject({ precision: 'city', country: 'US' });
    // Nor is it the island's with the United States in full after it, except on a parcel there.
    expectPlace('JAMAICA United States', queens);
    expectPlace('Jamaica, USA', queens);
    expect(place('JAMAICA United States', ['JM'])).toMatchObject({ country: 'JM' });
    expect(place('Poland United States')).toMatchObject({ country: 'US' });
    // An airport's code written twice, for the town and its region.
    expectPlace('YYZ YYZ CA', { country: 'CA', name: 'Toronto', latitude: 43.68, longitude: -79.63 });
    // A carrier that delivers only in the United States names USPS's centre alone too; one that
    // delivers abroad as well names the island, and so does anything that names the island's towns.
    expect(locatePlace('JAMAICA', { carriers: ['ontrac'] })).toMatchObject({ precision: 'city', country: 'US', name: 'Jamaica', site: expect.stringContaining('Kennedy') });
    expect(locatePlace('JAMAICA', { carriers: ['fedex'] })).toMatchObject({ precision: 'country', country: 'JM' });
    expect(locatePlace('JAMAICA', { carriers: ['ontrac'], countries: ['JM'] })).toMatchObject({ precision: 'country', country: 'JM' });
    // GOFO's hub in Vernon, by Los Angeles, whose scans write the town without its state, and the lines that relay them.
    for (const carrier of ['gofo', 'juxi-express', 'js-express', 'aliexpress', 'cainiao']) {
      expect(locatePlace('Vernon, US', { carriers: [carrier] }), carrier).toMatchObject({ country: 'US', name: 'Vernon', latitude: 34.004 });
    }
    expect(place('JAMAICA KINGSTON')).toMatchObject({ country: 'JM', name: 'Kingston' });
    expect(place('KINGSTON, JAMAICA')).toMatchObject({ country: 'JM', name: 'Kingston' });
  });

  it('reads a country named before other words as that country, not a small town named after it', () => {
    // JS Express's warehouse rows on a parcel to the United States are in China, not in China, Maine.
    for (const location of ['China, Sorting Center', 'China, Example Branch']) {
      expect(place(location, ['US'])).toMatchObject({ precision: 'country', country: 'CN' });
    }
    expect(place('China, Shenzhen', ['US'])).toMatchObject({ precision: 'city', country: 'CN', name: 'Shenzhen' });
    // A state written after it keeps the town.
    expect(place('China, ME', ['US'])).toMatchObject({ precision: 'city', country: 'US', name: 'China' });
    expect(place('China, Maine', ['US'])).toMatchObject({ precision: 'city', country: 'US', name: 'China' });
  });

  it('reads a country written before the postcode as the country of the text', () => {
    // Not Paris in Texas, Mansfield in Ohio, Surrey in British Columbia, nor Moscow.
    expect(place('Paris, France, 75001', ['US'])).toMatchObject({ precision: 'city', country: 'FR', name: 'Paris' });
    expect(place('MANSFIELD, GB, ZZ00 0ZZ', ['US'])).toMatchObject({ precision: 'city', country: 'GB', name: 'Mansfield' });
    expect(place('Weybridge, Surrey, GB, ZZ00 0ZZ')).toMatchObject({ precision: 'city', country: 'GB', name: 'Weybridge' });
    expect(place('Moscow, Bulgaria, 0000')).toMatchObject({ precision: 'country', country: 'BG' });
    expect(place('Example Terminal, Meppel, Netherlands, 0000AA')).toMatchObject({ precision: 'city', country: 'NL', name: 'Meppel' });
    expect(place('DALLAS, TX, US, 75261-0000')).toMatchObject({ precision: 'city', country: 'US', name: 'Dallas' });
    // A code that is a state's too is the town's state, and so is Georgia before a ZIP code.
    expect(place('Ontario, CA, 91761')).toMatchObject({ precision: 'city', country: 'US', name: 'Ontario' });
    expect(place('Norcross, Georgia, 30071', ['US'])).toMatchObject({ precision: 'city', country: 'US', name: 'Norcross' });
  });

  it('places the cities Toronto absorbed, which Canada Post still addresses', () => {
    const scarborough = { country: 'CA', name: 'Scarborough', latitude: 43.77, longitude: -79.25 };
    expectPlace('SCARBOROUGH - ONTARIO - CANADA', scarborough);
    expectPlace('SCARBOROUGH - ON - CANADA', scarborough);
    expectPlace('Scarborough, ON', scarborough);
    expectPlace('NORTH YORK - ONTARIO - CANADA', { country: 'CA', name: 'North York', latitude: 43.75, longitude: -79.44 });
    // Unconfirmed, the town in England is still the one meant.
    expectPlace('Scarborough', { country: 'GB', name: 'Scarborough', latitude: 54.28, longitude: -0.4 });
    // A former municipality whose postal areas are named after its parts ("Lachine East"), as Canpar writes it.
    expectPlace('LACHINE, QC', { country: 'CA', name: 'Lachine', latitude: 45.44, longitude: -73.69 }, ['CA']);
    expect(placeTimeZone(place('LACHINE, QC', ['CA'])!)).toBe('America/Toronto');
    expectPlace('DOWNSVIEW - ON - CANADA', { country: 'CA', name: 'Downsview', latitude: 43.73, longitude: -79.5 });
  });

  it('puts a scan at the airport or hub it names', () => {
    expect(place('Frankfurt Airport (FRA), Germany')).toMatchObject({ country: 'DE', name: 'Frankfurt', site: 'Frankfurt Main Airport', latitude: 50.027, longitude: 8.558 });
    expect(place('LONDON-HEATHROW - UK')).toMatchObject({ country: 'GB', name: 'London', site: 'London Heathrow Airport', latitude: 51.471, longitude: -0.46 });
    expect(place('HELSINKI-VANTAAN LENTOASEMA')).toMatchObject({ country: 'FI', name: 'Helsinki', site: 'Helsinki Vantaa Airport' });
    expect(place('LIEGE AIRPORT')).toMatchObject({ country: 'BE', name: 'Liège', site: 'Liège Airport' });
    // "Del" is "de el": the airport of El Prat.
    expect(place('EL AEROPUERTO DEL PRAT', ['ES'])).toMatchObject({ country: 'ES', site: 'Josep Tarradellas Barcelona-El Prat Airport' });
    // An airport of a city that has several, by the words of its own name.
    expect(place('Chicago O Hare Airport')).toMatchObject({ country: 'US', name: 'Chicago', site: "Chicago O'Hare International Airport", latitude: 41.979 });
    expect(place('Chicago Midway Airport')).toMatchObject({ country: 'US', site: 'Chicago Midway International Airport' });
    expect(place('Chicago Airport')?.site).toBeUndefined();
    // By those words alone, though Halle is also called Hare; not by a town's name another airport has.
    expect(place('O Hare Airport')).toMatchObject({ country: 'US', name: 'Chicago', site: "Chicago O'Hare International Airport" });
    expect(place('Boston Airport')).toMatchObject({ country: 'US', name: 'Boston', site: 'Boston Logan International Airport' });
    // Roissy is the airport, not Roissy-en-Brie on the other side of Paris.
    expect(place('ROISSY COURRIER INTERNATIONAL')).toMatchObject({ country: 'FR', name: 'Roissy-en-France', site: 'Charles de Gaulle International Airport' });
    expect(place('EAST MIDLANDS - UK')).toMatchObject({ country: 'GB', site: 'East Midlands Airport' });
    // A part that is an airport's own name, or names it with an airport word, before the airport
    // that serves the town: Narita lies beyond the 60 km a town's airports are looked for in.
    expect(place('LONDON - GATWICK - UK')).toMatchObject({ country: 'GB', name: 'London', site: 'London Gatwick Airport', latitude: 51.149 });
    expect(place('PARIS - CHARLES DE GAULLE - FRANCE')).toMatchObject({ country: 'FR', name: 'Paris', site: 'Charles de Gaulle International Airport' });
    expect(place('Narita Airport, Tokyo')).toMatchObject({ country: 'JP', name: 'Tokyo', site: 'Narita International Airport', latitude: 35.769 });
    expect(place('Tokyo Narita Airport')).toMatchObject({ site: 'Narita International Airport' });
    expect(place('Tokyo Airport')).toMatchObject({ site: 'Tokyo Haneda International Airport' });
    // Not by the city an airport serves ("Seoul Gimpo"), a district's name, or the town an airport is named after alone.
    expect(place('INCHEON NEAR SEOUL')).toMatchObject({ country: 'KR', name: 'Incheon', latitude: 37.456 });
    for (const location of ['INCHEON NEAR SEOUL', 'Baiyun, Guangzhou', 'Garliava, Kaunas', 'FRANKFURT MAIN']) expect(place(location)?.site, location).toBeUndefined();
    // A hub in a village the gazetteer does not list.
    for (const location of ['SEKOCIN STARY PL', 'SEKOCIN STARY, PL', 'Sekocin Stary, Poland']) {
      expect(place(location), location).toEqual({ precision: 'city', country: 'PL', name: location.startsWith('SEKOCIN') ? 'Sękocin Stary' : 'Sekocin Stary', latitude: 52.108, longitude: 20.88 });
    }
    // Cainiao's sorting centre in Fenggang, Dongguan, which GeoNames gives no population; not Fenggang in Jiangxi.
    expect(place('Fenggang Town')).toEqual({ precision: 'city', country: 'CN', name: 'Fenggang Town', latitude: 22.757, longitude: 114.149 });
    expect(place('FENGGANG TOWN', ['FR'])).toMatchObject({ country: 'CN', name: 'Fenggang', latitude: 22.757 });
    // Argentina's offices of exchange, not Avion in France.
    for (const office of ['BUE AVION', 'BUE SAL', 'BUE AVION, Argentina']) {
      expect(place(office), office).toMatchObject({ country: 'AR', name: 'Buenos Aires', precision: 'city' });
    }
    expect(place('Avion, France')).toMatchObject({ country: 'FR', name: 'Avion' });
    // Royal Mail's international hub by Heathrow, in a Langley the gazetteer does not list; not Langley in Canada.
    expect(place('LANGLEY HWDC')).toEqual({ precision: 'city', country: 'GB', name: 'Langley', latitude: 51.497, longitude: -0.532 });
    expect(place('LANGLEY', ['GB'])).toMatchObject({ country: 'GB', latitude: 51.497 });
    expect(place('LANGLEY BC')).toMatchObject({ country: 'CA', name: 'Langley' });
    expect(place('KINGS LANGLEY', ['GB'])).toMatchObject({ country: 'GB', name: 'Kings Langley', latitude: 51.714 });
    // Sites in small towns, on parcels of any country, and those a carrier names by its own code for a town.
    for (const [location, carrier, country, name] of [['Compans', 'aliexpress', 'FR', 'Compans'], ['GRÂCE-HOLLOGNE', 'js-express', 'BE', 'Grâce-Hollogne'],
      ['HUB BUH', 'fan-courier', 'RO', 'București'], ['Shopee YW', 'spx-br', 'CN', 'Yiwu'],
      ['DGM', 'mailamericas', 'CN', 'Dongguan'], ['BRØNDBY TERMINAL', 'postnord', 'DK', 'Brøndby'], ['Logistikzentrum Vorarlberg', 'austrian-post', 'AT', 'Wolfurt'],
      ['Centro operacional Devesas', 'ctt', 'PT', 'Vila Nova de Gaia'], ['CN Guangdong Province Yanbu Distribution Center', 'sf-express', 'CN', 'Foshan'],
      ['Altens DO', 'huaya-express', 'GB', 'Aberdeen'], ['东城立新', 'zto', 'CN', 'Dongguan'], ['里昂', 'aliexpress', 'FR', 'Lyon']] as const) {
      expect(locatePlace(location, { carriers: [carrier] }), location).toMatchObject({ precision: 'city', country, name });
    }
    // A depot or district at its town's name, whatever number the carrier writes after it.
    for (const [location, carrier, country, name, site] of [['Centre de tri DPD de St Rambert (126)', 'dpd-fr', 'FR', "Saint-Rambert-d'Albon", 'Centre de tri DPD de St Rambert'],
      ['Sunter DC', 'spx-id', 'ID', 'Jakarta', 'Sunter'], ['Pandan Sorting Center', 'spx-sg', 'SG', 'Singapore', 'Pandan'],
      ['Longwan District', 'aliexpress', 'CN', 'Wenzhou', 'Longwan District']] as const) {
      expect(locatePlace(location, { carriers: [carrier] }), location).toMatchObject({ precision: 'city', country, name, site });
    }
    for (const code of ['HUB BUH', 'DGM']) expect(place(code), code).toBeNull();
    // Two letters that are the carrier's own for a city.
    expect(placesForEvents(['QZ', 'NN'], { carriers: ['spx-br'], destinationCountry: 'BR' }).map((found) => found?.name)).toEqual(['Quanzhou', 'Nanning']);
    expect(placesForEvents(['QZ'], { carriers: ['shouwu'], destinationCountry: 'BR' })).toEqual([null]);
    // Mondial Relay's agency in Terrasson-Lavilledieu, under the town's short name.
    expect(place('TERRASSON', ['FR'])).toEqual({ precision: 'city', country: 'FR', name: 'Terrasson-Lavilledieu', latitude: 45.129, longitude: 1.32 });
    expect(place('Agence de Terrasson')).toMatchObject({ country: 'FR', latitude: 45.129, longitude: 1.32 });
    // Royal Mail's mail centres named after an area, and Cainiao's warehouse in Shatian, Dongguan.
    expect(place('South Midlands MC')).toEqual({ precision: 'city', country: 'GB', name: 'Northampton', site: 'South Midlands Mail Centre', latitude: 52.216, longitude: -0.953 });
    expect(place('Princess Royal Parcel Hub')).toMatchObject({ country: 'GB', name: 'London', site: 'Princess Royal Distribution Centre', latitude: 51.541 });
    // Its parcel super hubs, by Warrington and Daventry.
    expect(place('North West Super Hub')).toEqual({ precision: 'city', country: 'GB', name: 'Warrington', site: 'North West Super Hub', latitude: 53.409, longitude: -2.666 });
    expect(place('MIDLANDS SUPER HUB')).toEqual({ precision: 'city', country: 'GB', name: 'Daventry', site: 'Midlands Super Hub', latitude: 52.371, longitude: -1.172 });
    // Two hubs it names after a region, on its own parcels alone.
    expect(locatePlace('South West Parcel Hub', { carriers: ['royal-mail'] })).toEqual({ precision: 'city', country: 'GB', name: 'Bristol', site: 'South West Distribution Centre', latitude: 51.549, longitude: -2.651 });
    expect(locatePlace('Scottish Parcel Hub', { carriers: ['royal-mail'] })).toMatchObject({ country: 'GB', name: 'Wishaw', latitude: 55.774 });
    expect(locatePlace('South West Hub', { carriers: ['royal-mail'] })).toBeNull();
    expect(place('Shatian Town')).toEqual({ precision: 'city', country: 'CN', name: 'Shatian Town', latitude: 22.923, longitude: 113.613 });
    expect(place('Mayong Town', ['FR'])).toMatchObject({ country: 'CN', name: 'Mayong Town', latitude: 23.057 });
    // Shenzhen's port district, whose seat GeoNames gives no population; not the village of Fujian.
    expect(place('YANTIAN', ['NL'])).toMatchObject({ country: 'CN', name: 'Yantian', latitude: 22.56 });
    expect(place('YANTIAN, CN')).toMatchObject({ country: 'CN', latitude: 22.56 });
    // A longer name that contains a hub's is that place.
    expect(place('Terrasson-Lavilledieu', ['FR'])).toMatchObject({ country: 'FR', name: 'Terrasson-Lavilledieu' });
    expect(place('Terrasson-Lavilledieu', ['FR'])!.longitude).toBeCloseTo(1.3, 2);
    expect(place('BEAUREGARD DE TERRASSON', ['FR'])).toMatchObject({ country: 'FR', name: 'Beauregard-de-Terrasson' });
    expect(place('Beauregard-de-Terrasson')).toBeNull();
    expect(place('Roissy-en-Brie')).toMatchObject({ country: 'FR', name: 'Roissy-en-Brie' });
    // A country or a region in the text names no airport.
    for (const location of ['Cuernavaca, Mexico', 'HSINCHU - TAIWAN', 'Soyapango, San Salvador']) expect(place(location)?.site, location).toBeUndefined();
  });

  it("puts a station named by an airport's code and a number in that airport's town, where the parcel is", () => {
    expectPlace('BLQ 01', { country: 'IT', name: 'Bologna', latitude: 44.49, longitude: 11.34 }, ['IT']);
    expectPlace('NAP02', { country: 'IT', name: 'Napoli', latitude: 40.85, longitude: 14.27 }, ['AE', 'IT']);
    // The station is in the town, not at the airport.
    expect(place('BLQ 01', ['IT'])?.site).toBeUndefined();
    // A bare code, a code whose airport is abroad, and one no country backs place nothing.
    expect(place('BLQ', ['IT'])).toBeNull();
    expect(place('BLQ 01', ['FR'])).toBeNull();
    expect(place('BLQ 01')).toBeNull();
    // Three letters no airport has, or a station number too long for one.
    expect(place('QQX 03', ['IT'])).toBeNull();
    expect(place('BLQ 0123', ['IT'])).toBeNull();
    // Nor a town that shares a station's letters: iMile's Italian "CAN 01", whose code is Guangzhou's airport, is not
    // Çan, in Turkey.
    // On iMile's own parcel it is one of its stations, somewhere in Italy.
    expect(placesForEvents(['Milan center', 'CAN 01'], { destinationCountry: 'IT', carriers: ['imile'] })).toEqual([
      expect.objectContaining({ country: 'IT', name: 'Milan' }), expect.objectContaining({ country: 'IT', precision: 'country' })]);
    expect(place('CAN 01', ['IT', 'TR'])).toBeNull();
    // Copied by a carrier from China, it is no station of Guangzhou's once the parcel is in Italy, and one before it leaves.
    expect(placesForEvents(['Shenzhen', 'Milan center', 'CAN 01', 'CAN 01'], { destinationCountry: 'IT', carriers: ['four-px'] })
      .map((found) => found?.name ?? null)).toEqual(['Shenzhen', 'Milan', null, null]);
    expect(placesForEvents(['Shenzhen', 'CAN 01', 'Milan center'], { destinationCountry: 'IT', carriers: ['four-px'] })[1]).toMatchObject({ country: 'CN' });
    // iMile's Italian stations whose town reviews print are in that town, on its parcels and those it delivers for others.
    const italy = (texts: string[], carriers: string[], destinationCountry = 'IT') =>
      placesForEvents(texts, { destinationCountry, carriers }).map((found) => found && [found.name ?? null, found.site ?? null, found.precision]);
    expect(italy(['ROM 07', 'ACI 01', 'NAP01-Local', 'MON 02', 'BLQ 01'], ['imile'])).toEqual([
      ['Roma', null, 'city'], ['Roma', 'Acilia', 'city'], ['Napoli', null, 'city'], ['Italy', null, 'country'], ['Bologna', null, 'city']]);
    expect(italy(['ROM 07', 'MON 02'], ['four-px'])).toEqual([['Roma', null, 'city'], null]);
    expect(italy(['ROM 07', 'MON 02'], ['imile'], 'FR')).toEqual([null, null]);
    // J&T Express Germany's depot in Bavaria is in no town called Bay: it is in Bavaria, on a parcel in Germany.
    expect(place('C.BAY018', ['DE'])).toMatchObject({ country: 'DE', precision: 'country', region: 'BY' });
    expect(place('BAY018', ['DE'])).toMatchObject({ country: 'DE', region: 'BY' });
    expect(place('C.NRW004', ['DE'])).toMatchObject({ country: 'DE', region: 'NW' });
    expect(place('C.BAY018', ['FR'])).toBeNull();
    expect(place('C.XYZ001', ['DE'])).toBeNull();
    // GOFO's depot by its Italian province, and its French partners' by department, are that country with it in `region`.
    expect(place('GOFO-MI', ['IT'])).toMatchObject({ country: 'IT', precision: 'country', region: 'MI' });
    expect(place('75-ABC', ['FR'])).toMatchObject({ country: 'FR', precision: 'country', region: '75' });
    expect(place('2A-ABC', ['FR'])).toMatchObject({ country: 'FR', region: '2A' });
    for (const [code, countries] of [['GOFO-XX', ['IT']], ['GOFO-MI', ['FR']], ['75-ABC', ['IT']], ['96-ABC', ['FR']], ['75-AB', ['FR']]] as const) {
      expect(place(code, [...countries]), code).toBeNull();
    }
    expect(placesForEvents(['Milan center', 'Milan center', 'BLQ 01', 'BLQ 01'], { destinationCountry: 'IT', carriers: ['imile'] })
      .map((found) => found?.name)).toEqual(['Milan', 'Milan', 'Bologna', 'Bologna']);
  });

  it("puts J&T Express Germany's hubs whose town is known in it, not in the cities they are named after", () => {
    const hubs = (carrier: string) => placesForEvents(['Dusseldorf HUB', 'Frankfurt HUB', 'Berlin HUB', 'Munich HUB'],
      { destinationCountry: 'DE', carriers: [carrier] }).map((found) => found?.name);
    expect(hubs('js-express')).toEqual(['Langenfeld', 'Kelsterbach', 'Großbeeren', 'Munich']);
    expect(hubs('dhl')).toEqual(['Dusseldorf', 'Frankfurt', 'Berlin', 'Munich']);
  });

  it("reads the state in the name of iMile Brazil's centres, on its Brazilian parcels", () => {
    const centres = (destinationCountry: string, carrier: string) => placesForEvents(['CDC-SP', 'RDC-BA1', 'DC-MT2', 'CDC-GU', 'DC-BA'],
      { destinationCountry, carriers: [carrier] }).map((found) => found && [found.country, found.precision, found.region]);
    // A centre is in a town only where the code names it, CDC-GU in Guarulhos, or a public list gives its address.
    expect(centres('BR', 'imile')).toEqual([['BR', 'country', 'SP'], ['BR', 'country', 'BA'], ['BR', 'country', 'MT'], ['BR', 'city', 'SP'], ['BR', 'country', 'BA']]);
    expect(centres('MX', 'imile')).toEqual([null, null, null, null, null]);
  });

  it("puts iMile Brazil's sites and drop-off points in their towns, from its public map", () => {
    const sites = (destinationCountry: string, carrier: string) => placesForEvents(
      ['CDC-GU', 'TP IMN', 'CC IMN', 'DS FM CLZ', 'DS VAR', 'Drop LUZ 1', 'DROP STN 18', 'Drop CAM 3'],
      { destinationCountry, carriers: [carrier] }).map((found) => found && `${found.name}${found.site ? ` (${found.site})` : ''}`);
    expect(sites('BR', 'imile')).toEqual(['Guarulhos', 'São Paulo (Vila Maria)', 'São Paulo (Vila Maria)', 'São Paulo (Luz)',
      'São Paulo (Freguesia do Ó)', 'São Paulo (Luz)', 'Santo André', null]);
    expect(sites('MX', 'imile')).toEqual([null, null, null, null, null, null, null, null]);
    // Another carrier's "Drop LUZ 1" is not iMile's.
    expect(sites('BR', 'correios')[5]).toBe('Luz');
  });

  it("puts iMile Mexico's sites in the town they name in their airport's state, else in that airport's town", () => {
    const mexico = (texts: string[], destinationCountry = 'MX', carrier = 'imile') =>
      texts.map((text) => placesForEvents([text], { destinationCountry, carriers: [carrier] })[0]).map((found) => found && [found.name, found.precision]);
    expect(mexico(['TGZ-OCOSINGO FRA.DS', 'TGZ-FRA YAJALON OCURRE.DS', 'MZT-Villa Union.DS', 'VER-Bruno Pagliai.HUB', 'QRO-Hercules.DS',
      'HQ-MEX.DS', 'MEX- Centro Primero .PD.DS', 'SLC-San Antonio.HUB', 'AZC-Obrera PD.DS'])).toEqual([
      ['Ocosingo', 'city'], ['Yajalón', 'city'], ['Villa Union', 'city'], ['Veracruz', 'city'], ['Querétaro', 'city'],
      ['Mexico City', 'city'], ['Mexico City', 'city'], ['Mexico', 'country'], ['Mexico', 'country']]);
    // Or in a town near it, in another state.
    expect(mexico(['MEX-Naucalpan.DS', 'MEX-Ecatepec.DS', 'MEX-Toluca.DS'])).toEqual([['Naucalpan', 'city'], ['Ecatepec', 'city'], ['Toluca', 'city']]);
    expect(mexico(['VER-Bruno Pagliai.HUB', 'SLC-San Antonio.HUB'], 'US')[0]).toBeNull();
    // On a line's parcel that iMile delivers too, and on no other carrier's.
    expect(mexico(['VER-Bruno Pagliai.HUB'], 'MX', 'yunexpress')).toEqual([['Veracruz', 'city']]);
    expect(mexico(['VER-Bruno Pagliai.HUB'], 'MX', 'estafeta')).not.toEqual([['Veracruz', 'city']]);
    // Its "CJS Zaragoza Station" is in Ciudad Juárez, whose airport is CJS, not in the Zaragoza of Tijuana.
    expect(mexico(['CJS Zaragoza Station'])).toEqual([['Ciudad Juárez', 'city']]);
  });

  it("puts iMile Australia's partner depots in the town of the airport their code names", () => {
    const australia = (texts: string[], destinationCountry = 'AU') =>
      placesForEvents(texts, { destinationCountry, carriers: ['imile'] }).map((found) => found?.name ?? null);
    expect(australia(['MEL CSP 3', 'SYD CSP 1', 'ADL DS'])).toEqual(['Melbourne', 'Sydney', 'Adelaide']);
    expect(australia(['LAX DS'])).toEqual([null]);
    expect(australia(['MEL CSP 3', 'ADL DS'], 'NZ')).toEqual([null, null]);
    expect(placesForEvents(['ADL DS'], { destinationCountry: 'AU', carriers: ['yunexpress'] })[0]).toMatchObject({ name: 'Adelaide' });
    expect(placesForEvents(['ADL DS'], { destinationCountry: 'AU', carriers: ['australia-post'] })[0]?.name).not.toBe('Adelaide');
  });

  it("puts a line's hub named by an airport's code at that airport, where the parcel is", () => {
    expect(place('LAX HUB', ['US'])).toMatchObject({ country: 'US', name: 'Los Angeles', site: 'Los Angeles International Airport' });
    expect(place('EWR-HUB', ['CN', 'US'])).toMatchObject({ country: 'US', name: 'Newark', site: 'Newark Liberty International Airport' });
    expect(place('LAX HUB, US')).toMatchObject({ country: 'US', site: 'Los Angeles International Airport' });
    // Its code twice, the airport then its city.
    expect(place('LAX,LAX,US')).toMatchObject({ country: 'US', name: 'Los Angeles', site: 'Los Angeles International Airport' });
    expect(place('CVG Warehouse', ['US'])).toMatchObject({ country: 'US', site: 'Cincinnati Northern Kentucky International Airport' });
    expect(place('ATL HUB 30300', ['US'])).toMatchObject({ country: 'US', name: 'Atlanta' });
    // After the code of the gateway that sends it there.
    expect(place('EWR_BOS Warehouse', ['US'])).toMatchObject({ country: 'US', name: 'Boston' });
    expect(place('LA_SFO Warehouse', ['US'])).toMatchObject({ country: 'US', site: 'San Francisco International Airport' });
    // O'Hare, not Ord in Nebraska.
    expect(place('ORD HUB', ['US'])).toMatchObject({ country: 'US', name: 'Chicago', site: "Chicago O'Hare International Airport" });
    // Not an airport abroad: Skroutz's Greek "SLM HUB" is not at Salamanca.
    expect(place('SLM HUB', ['GR'])).toBeNull();
    expect(place('LAX HUB')).toBeNull();
    expect(place('LAX HUB, MX')?.site).toBeUndefined();
    // What is done there before the code: not Ord again.
    expect(place('Sorting ORD', ['US'])).toMatchObject({ country: 'US', name: 'Chicago', site: "Chicago O'Hare International Airport" });
    expect(place('Sorting JFK', ['US'])).toMatchObject({ country: 'US', site: 'John F. Kennedy International Airport' });
    expect(place('Sorting ORD', ['DE'])).toBeNull();
    // GLS's line from the United States: its gateway at O'Hare, not in Ord, Nebraska.
    expect(place('US ORD gateway')).toMatchObject({ country: 'US', name: 'Chicago', site: "Chicago O'Hare International Airport" });
    expect(place('US LAX gateway west', ['IT'])).toMatchObject({ country: 'US', site: 'Los Angeles International Airport' });
    expect(place('US FRA gateway')?.site).toBeUndefined();
    // USPS's international service centre there.
    expect(place('ORD USPS ISC')).toMatchObject({ country: 'US', name: 'Chicago', site: "Chicago O'Hare International Airport" });
    expect(place('JFK USPS ISC', ['FR'])).toMatchObject({ country: 'US', site: 'John F. Kennedy International Airport' });
  });

  it("puts SwiftX's hubs and warehouses in their towns, on its parcels and those of the lines that copy its scans", () => {
    const swiftx = (carrier: string) => placesForEvents(['LAX HUB', 'EWR HUB', 'EWR_PHL Warehouse', 'LAX HUB 91752'],
      { destinationCountry: 'US', carriers: [carrier] }).map((found) => found?.name);
    expect(swiftx('swiftx')).toEqual(['Eastvale', 'Carteret', 'Riverton', 'Eastvale']);
    expect(swiftx('js-express')).toEqual(['Eastvale', 'Carteret', 'Riverton', 'Eastvale']);
    // A warehouse no public page puts in a town is in the country, not at Tok in Alaska.
    expect(placesForEvents(['LA_TOK Warehouse'], { destinationCountry: 'US', carriers: ['js-express'] })[0]).toMatchObject({ precision: 'country', country: 'US' });
    // Such a line's own parcel elsewhere never was in one.
    expect(placesForEvents(['LAX HUB'], { destinationCountry: 'GB', carriers: ['cne'] })).toEqual([null]);
    // Another line's hub of the same name stays at the airport.
    expect(swiftx('yunexpress')).toEqual(['Los Angeles', 'Newark', 'Philadelphia', 'Los Angeles']);
  });

  it('puts a code with an airport word, or with its country or state, at that airport', () => {
    expect(place('JFK Airport')).toMatchObject({ country: 'US', name: 'New York', site: 'John F. Kennedy International Airport' });
    expect(place('JFK International Airport')).toMatchObject({ country: 'US', site: 'John F. Kennedy International Airport' });
    expect(place('JFK Airport, NY')).toMatchObject({ country: 'US', site: 'John F. Kennedy International Airport' });
    expect(place('BNE, AU')).toMatchObject({ country: 'AU', name: 'Brisbane', site: 'Brisbane International Airport' });
    expect(place('BNE - AUSTRALIA')).toMatchObject({ country: 'AU', name: 'Brisbane', site: 'Brisbane International Airport' });
    // Whatever town elsewhere has the letters: San in Mali, Ord in Nebraska.
    expect(place('SAN Airport')).toMatchObject({ country: 'US', name: 'San Diego', site: 'San Diego International Airport' });
    expect(place('ORD, US')).toMatchObject({ country: 'US', name: 'Chicago', site: "Chicago O'Hare International Airport" });
    // A town of 100,000 people with the letters keeps them, unless the text says airport.
    expect(place('POA, BR')).toMatchObject({ country: 'BR', name: 'Poá' });
    expect(place('POA, BR')?.site).toBeUndefined();
    expect(place('POA Airport')).toMatchObject({ country: 'BR', name: 'Porto Alegre', site: 'Porto Alegre-Salgado Filho International Airport' });
    // A country or state the airport is not in names no airport.
    expect(place('JFK Airport, CA')?.site).toBeUndefined();
    expect(place('BNE, NZ')).toMatchObject({ precision: 'country', country: 'NZ' });
    // An operator in brackets says nothing against it.
    expect(place('MUC(DE-POST), DE')).toMatchObject({ country: 'DE', site: 'Munich Airport' });
  });

  it('puts a UPU office of exchange in the town of the airport or location its code names', () => {
    expectPlace('DEFRAA', { country: 'DE', name: 'Frankfurt am Main', latitude: 50.12, longitude: 8.68 });
    expectPlace('SCSEZA', { country: 'SC', name: 'Victoria', latitude: -4.62, longitude: 55.45 });
    expect(place('PLWAWA, PL')).toMatchObject({ precision: 'city', country: 'PL', name: 'Warsaw' });
    // bpost writes the country's name after the code.
    expect(place('BEBRUA Belgium BE, BE')).toMatchObject({ precision: 'city', country: 'BE', name: 'Zaventem' });
    expect(place('PTLISL Portugal PT, PT')).toMatchObject({ precision: 'city', country: 'PT', name: 'Lisbon' });
    expect(place('PTLISL Spain PT, PT')).toMatchObject({ precision: 'country', country: 'PT' });
    expect(place('DEFRAA')?.site).toBeUndefined();
    // Without the office's letter, or in brackets; the country after it is where the parcel went on to.
    for (const [code, name] of [['BELGG', 'Liège'], ['BELGG, DE', 'Liège'], ['INBOM, FR', 'Mumbai'], ['(INBOM)', 'Mumbai'], ['(USJFKA)', 'New York']] as const) {
      expect(place(code), code).toMatchObject({ precision: 'city', name });
    }
    expect(place('INBOM', ['IN'])).toMatchObject({ precision: 'city', name: 'Mumbai' });
    // Five letters alone are any word, where nothing puts the parcel in that country.
    for (const word of ['RUPEE', 'RERUN', 'TRIST', '(USJFKA', 'INBOM']) expect(place(word), word).toBeNull();
    // Five letters that are a town's name too: an office only on a parcel in its country.
    expect(place('SESTO', ['SE'])).toMatchObject({ precision: 'city', name: 'Stockholm' });
    expect(place('CAVAN', ['IE'])).toMatchObject({ precision: 'city', country: 'IE', name: 'Cavan' });
    for (const town of ['SESTO', 'CAVAN', 'RUOMS']) expect(place(town), town).toBeNull();
    // Five letters no airport or location of that country answers to are no office, even where the parcel is.
    expect(place('DEPOT', ['DE'])).toBeNull();
    // A sea freight carrier's ports are UN/LOCODEs, never the towns their letters spell, and in their country when no list holds them.
    const port = (code: string, carrier = 'romocean') => locatePlace(code, { carriers: [carrier] });
    expect(port('MACAS')).toMatchObject({ precision: 'city', country: 'MA', name: 'Casablanca' });
    expect(port('CZPRG', 'saco-shipping-line')).toMatchObject({ precision: 'city', country: 'CZ', name: 'Prague' });
    expect(port('DEBRV', 'saco-shipping-line')).toMatchObject({ precision: 'country', country: 'DE' });
    expect(port('CZPRG', 'dhl')).toBeNull();
    // A UN/LOCODE location no airport of the country has.
    expect(place('FRROIC, FR')).toMatchObject({ precision: 'city', country: 'FR', name: 'Roissy-en-France' });
    expect(place('DEROUA')).toMatchObject({ precision: 'city', country: 'DE', name: 'Rodgau' });
    expectPlace('GBLALA', { country: 'GB', name: 'Langley', latitude: 51.497, longitude: -0.532 });
    // An airport of another country, and towns of six letters.
    expect(place('GBJFKA')).toBeNull();
    expect(place('ARUSHA')).toMatchObject({ country: 'TZ', name: 'Arusha' });
    expect(place('TRNAVA')).toMatchObject({ country: 'SK', name: 'Trnava' });
    // A code of no known location, or of another country's airport, is its country where the parcel is.
    expect(place('COQQQA', ['CO'])).toMatchObject({ precision: 'country', country: 'CO' });
    expect(place('GBJFKA', ['GB'])).toMatchObject({ precision: 'country', country: 'GB' });
    expect(place('COQQQA', ['ES'])).toBeNull();
    // A town of those letters comes first, a small one too.
    expect(place('MADRID', ['MA'])).toMatchObject({ country: 'ES', name: 'Madrid' });
    expect(place('BEDALE', ['BE'])).toBeNull();
  });

  it("reads a country's three-letter code as that country where the parcel is", () => {
    expect(place('ITA', ['IT'])).toMatchObject({ precision: 'country', country: 'IT', name: 'Italy' });
    // Alone, the code is no town of those letters either: not Itá in Paraguay.
    expect(place('ITA')).toBeNull();
    expect(placesForEvents(['Milano', 'ITA', 'Roma'])[1]).toMatchObject({ precision: 'country', country: 'IT' });
  });

  it("puts a bare airport code at its airport where the parcel's way bears it out", () => {
    const at = (locations: string[], options?: Parameters<typeof placesForEvents>[1]) =>
      placesForEvents(locations, options).map((found) => found && `${found.site ?? found.name}, ${found.country}`);
    // A hub between the scans around it, or on the way to the destination.
    expect(at(['Shenzhen', 'HKG', 'AMS', 'Lisboa'])).toEqual([
      'Shenzhen, CN', 'Hong Kong International Airport, HK', 'Amsterdam Airport Schiphol, NL', 'Lisboa, PT',
    ]);
    expect(at(['Shenzhen', 'DOH', 'Paris'])[1]).toBe('Hamad International Airport, QA');
    expect(at(['Chicago', 'ORD', 'New York'])[1]).toBe("Chicago O'Hare International Airport, US");
    expect(at(['Shenzhen', 'HKG'], { destinationCountry: 'PT' })[1]).toBe('Hong Kong International Airport, HK');
    // In the parcel's country.
    expect(at(['ZRH'], { destinationCountry: 'CH' })).toEqual(['Zürich Airport, CH']);
    // Guangzhou's airport on a parcel from China, not Çan in Turkey.
    expect(at(['CAN'], { carriers: ['four-px'], destinationCountry: 'DZ' })).toEqual(['Guangzhou Baiyun International Airport, CN']);
    // Off the way, or with nothing around it, the code places nothing.
    expect(at(['Milano', 'SAT', 'Roma'])[1]).toBeNull();
    expect(at(['SAT'])).toEqual([null]);
    // A great cargo airport's is its own with nothing around it, or on the way through Asia to Europe, but not among a country's own scans.
    expect(at(['EZE'])).toEqual(['Ezeiza International Airport - Ministro Pistarini, AR']);
    expect(at(['DOH', 'AMS'], { destinationCountry: 'DE' })).toEqual(['Hamad International Airport, QA', 'Amsterdam Airport Schiphol, NL']);
    expect(at(['Shenzhen', 'SIN', 'AMS', 'Berlin'])[1]).toBe('Singapore Changi Airport, SG');
    expect(at(['Culiacán', 'SIN', 'Mazatlán'], { destinationCountry: 'MX' })[1]).toBeNull();
    // A country's code where the parcel is, and a town of 100,000 people, keep their meaning.
    expect(at(['Toronto', 'CAN', 'Ottawa'], { destinationCountry: 'CA' })[1]).toBe('Canada, CA');
    expect(at(['São Paulo', 'POA'], { destinationCountry: 'BR' })[1]).toBe('Poá, BR');
  });

  it("puts an air cargo tracker's station at its airport where a leg ties it to a country the parcel is in", () => {
    const at = (locations: string[], options?: Parameters<typeof placesForEvents>[1]) =>
      placesForEvents(locations, options).map((found) => found && `${found.site ?? found.name}, ${found.country}`);
    // Turkish Cargo flies the waybill from Toronto to its Istanbul hub, then to India.
    expect(at(['YYZ', 'YYZ', 'IST', 'DEL'], { carriers: ['turkish-cargo'], destinationCountry: 'IN' })).toEqual([
      'Toronto Pearson International Airport, CA', 'Toronto Pearson International Airport, CA', 'İstanbul Airport, TR',
      'Indira Gandhi International Airport, IN',
    ]);
    // A leg from the hub, with no destination known; an airline's stations are airports, not Poá or Canada.
    expect(at(['PEK', 'SEA'], { carriers: ['hainan-airlines-cargo'] })[1]).toBe('Seattle–Tacoma International Airport, US');
    expect(at(['CAN', 'YVR'], { carriers: ['hainan-airlines-cargo'], destinationCountry: 'CA' })[0]).toBe('Guangzhou Baiyun International Airport, CN');
    expect(at(['GRU', 'POA'], { carriers: ['latam-cargo'], destinationCountry: 'BR' })[1]).toBe('Porto Alegre-Salgado Filho International Airport, BR');
    // Kuwait Airways flies the waybill through its hub.
    expect(at(['LHR', 'KWI', 'DEL'], { carriers: ['kuwait-airways-cargo'], destinationCountry: 'IN' })[1]).toBe('Kuwait International Airport, KW');
    // Another carrier's codes can be its depots': the same route, or a code beside Sydney, is not flown.
    expect(at(['YYZ', 'YYZ', 'IST', 'DEL'], { carriers: ['four-px'], destinationCountry: 'IN' })).toEqual([
      null, null, null, 'Indira Gandhi International Airport, IN',
    ]);
    expect(at(['SYD', 'BER'], { carriers: ['couriersplease'], destinationCountry: 'AU' })[1]).toBeNull();
    // Nor a code no leg ties to such a country, or one among scans that name towns.
    expect(at(['YQB', 'YYZ', 'IST'], { carriers: ['turkish-cargo'], destinationCountry: 'IN' })[0]).toBeNull();
    expect(at(['YYZ', 'Istanbul'], { carriers: ['turkish-cargo'], destinationCountry: 'IN' })[0]).toBeNull();
  });

  it("knows a carrier's own hub by the name the carrier gives it", () => {
    // DPD's Swiss depot is in Buchs in the canton of Zurich; any other Buchs still has to say so.
    expect(locatePlace('Buchs, CH', { carriers: ['dpd'] })).toMatchObject({ country: 'CH', name: 'Buchs', latitude: 47.452, longitude: 8.43 });
    expect(locatePlace('Buchs SG', { carriers: ['dpd'] })).toMatchObject({ latitude: 47.167, longitude: 9.478 });
    // Without the carrier, the country alone names none of its three Buchs; the scans around one tell it.
    expect(place('Buchs, CH')).toBeNull();
    // DHL's parcel centre is in Staufenberg in Lower Saxony, not the town in Hesse.
    expect(locatePlace('Staufenberg', { countries: ['DE'], carriers: ['dhl-ecommerce'] })).toMatchObject({ country: 'DE', latitude: 51.372, longitude: 9.634 });
    expect(place('Staufenberg', ['DE'])).toMatchObject({ country: 'DE', latitude: 50.662, longitude: 8.732 });
    // Mondial Relay's Dutch network, named after its country: there on Mondial Relay's parcels, nowhere on others.
    expect(locatePlace('MR Pays Bas', { carriers: ['mondial-relay'] })).toEqual({ precision: 'country', country: 'NL', name: 'Netherlands', latitude: 52.42, longitude: 5.61 });
    expect(placesForEvents(['HUB LYON', 'MR Pays Bas'], { carriers: ['mondial-relay'] }).map((found) => found?.country)).toEqual(['FR', 'NL']);
    expect(locatePlace('MR Pays Bas', { carriers: ['dpd'] })).toBeNull();
  });

  it("puts an office named after the parcel's carrier in a country it serves or the parcel is in", () => {
    // Estafeta's offices in Mexico, by the colonia or town after its name: no Valencia, Toledo or Córdoba abroad.
    const estafeta = { carriers: ['estafeta'], destinationCountry: 'MX' };
    expect(placesForEvents(['Estafeta Valencia( Sucursal Centro )', 'Estafeta Toledo', 'Estafeta Cordoba( Estafeta Cordoba )'], estafeta)
      .map((found) => found && `${found.country} ${found.name}`)).toEqual([null, null, 'MX Cordoba']);
    // Without the carrier, the words are a town's, wherever its name is best known.
    expect(placesForEvents(['Estafeta Valencia', 'Estafeta Cordoba( Estafeta Cordoba )'], { destinationCountry: 'MX' })
      .map((found) => found?.country)).toEqual(['VE', 'AR']);
    // A town in a country the parcel is in stays: a carrier's own warehouse at its destination.
    expect(locatePlace('Estafeta Valencia', { carriers: ['estafeta'], countries: ['MX', 'VE'] })).toMatchObject({ country: 'VE' });
  });

  it('reads Chinese, Japanese and Korean names', () => {
    const shenzhen = { country: 'CN', name: 'Shenzhen', latitude: 22.55, longitude: 114.07 };
    expectPlace('深圳市', shenzhen);
    expectPlace('广东省深圳市', shenzhen);
    expectPlace('Zhejiang Province Jinhua City', { country: 'CN', name: 'Jinhua', latitude: 29.11, longitude: 119.64 });
    expectPlace('東京都', { country: 'JP', name: 'Tokyo', latitude: 35.69, longitude: 139.69 });
    expectPlace('서울', { country: 'KR', name: 'Seoul', latitude: 37.57, longitude: 126.98 });
    // Ürümqi and Qiqihar shortened to their first character at a site's start, not Shashi; Yiwu keeps its own.
    for (const [site, name] of [['乌市沙区长江路网点', 'Ürümqi'], ['乌市转运中心', 'Ürümqi'], ['齐市龙沙', 'Qiqihar'], ['义乌市', 'Yiwu']] as const) {
      expect(place(site), site).toMatchObject({ precision: 'city', country: 'CN', name });
    }
    // Korea Post's letters for the city an office is in, on its parcels: Seoul, not Sierra Leone.
    for (const [office, name] of [['SL.SANGROK W.C', 'Seoul'], ['BS YEONG-DO', 'Busan'], ['IC.SONGDODONG', 'Incheon']] as const) {
      expect(locatePlace(office, { carriers: ['korea-post'], countries: ['CN'] }), office).toMatchObject({ precision: 'city', country: 'KR', name });
    }
    expect(locatePlace('BS NASSAU', { carriers: ['korea-post'], countries: ['BS'] })).toMatchObject({ country: 'BS', name: 'Nassau' });
    // A name in Latin letters with the Chinese word for city.
    expectPlace('Changsha市 00000001', { country: 'CN', name: 'Changsha', latitude: 28.2, longitude: 112.97 });
    // A city GeoNames names with its word for city alone, by its bare name before a facility's.
    expectPlace('安阳转运中心', { country: 'CN', name: 'Anyang', latitude: 36.1, longitude: 114.38 });
    expectPlace('臺北示例店', { country: 'TW', name: 'Taipei', latitude: 25.05, longitude: 121.53 });
    // After "China" before Macau, a store owner's possessive or a carrier's name.
    expectPlace('中国澳门', { country: 'MO', name: 'Macau', latitude: 22.2, longitude: 113.55 });
    expectPlace('菜鸟的杭州示例店', { country: 'CN', name: 'Hangzhou', latitude: 30.29, longitude: 120.16 });
    expectPlace('顺丰无锡示例中心', { country: 'CN', name: 'Wuxi', latitude: 31.57, longitude: 120.29 });
    for (const location of ['到达目的地处理中心', '您的快件已签收', '顺丰速运', '菜鸟驿站']) expect(place(location), location).toBeNull();
    // A depot named in Japanese is no town in China, whatever its name reads like there.
    expect(locatePlace('七宝営業所', { carriers: ['yamato'] })).toMatchObject({ country: 'JP', name: 'Shippō', precision: 'city' });
    expect(place('七宝営業所')?.country).not.toBe('CN');
    expect(place('羽田空港')).toMatchObject({ country: 'JP', name: 'Tokyo' });
    // Foreign cities and airports by their Chinese names, which GeoNames keeps for towns of China, Japan and Korea alone.
    expectPlace('悉尼示例中心', { country: 'AU', name: 'Sydney', latitude: -33.87, longitude: 151.21 });
    expect(place('安克雷奇国际机场')).toMatchObject({ country: 'US', name: 'Anchorage', site: 'Ted Stevens Anchorage International Airport' });
    expect(place('新郑国际机场')).toMatchObject({ country: 'CN', name: 'Zhengzhou', site: 'Zhengzhou Xinzheng International Airport' });
    // Taiwan as Chinese posts write it, as part of China or in its formal characters.
    for (const location of ['中国台湾', '臺灣']) expect(place(location), location).toMatchObject({ precision: 'country', country: 'TW' });
    // Countries by the names Chunghwa Post writes.
    for (const [location, country] of [['英國及北愛爾蘭', 'GB'], ['大陸地區', 'CN'], ['韓國', 'KR'], ['澳大利亞', 'AU'], ['多明尼加', 'DO'],
      ['俄羅斯聯邦', 'RU'], ['俄罗斯联邦', 'RU'], ['荷蘭王國', 'NL']] as const) {
      expect(place(location), location).toMatchObject({ precision: 'country', country });
    }
    // A site abroad by its Chinese name with its English in brackets, which can open with the country's code.
    expect(place('比利时示例航空站点（BE Liege Example Team）', ['FR'])).toMatchObject({ country: 'BE', name: 'Liege' });
    expect(place('比利时示例关务站(Belgium Antwerp Example)', ['FR'])).toMatchObject({ country: 'BE', name: 'Antwerp' });
    expect(place('示例站点（Example Team）')).toBeNull();
  });

  it('reads a town of a country written in Cyrillic by its Cyrillic name', () => {
    expect(place('Тюмень', ['RU'])).toMatchObject({ country: 'RU', latitude: 57.152, longitude: 65.527 });
    expect(place('Київ')).toMatchObject({ country: 'UA', latitude: 50.455, longitude: 30.524 });
    // Named in Latin letters, however the carrier writes it.
    expect(place('Москва')).toMatchObject({ country: 'RU', name: 'Moscow' });
    expect(place('Київ 01001')).toMatchObject({ country: 'UA', name: 'Kyiv' });
    expect(place('МОСКВА')).toMatchObject({ country: 'RU', name: 'Moscow' });
    // A small town too, and one whose first word another town is called.
    expect(place('Печора, Russia')).toMatchObject({ precision: 'city', country: 'RU', name: 'Pechora' });
    expect(place('Обь, Russia')).toMatchObject({ precision: 'city', country: 'RU', latitude: 54.989 });
    expect(place('Лесной Городок, Russia')).toMatchObject({ country: 'RU', name: 'Lesnoy Gorodok' });
    // A name several towns share says none of them.
    expect(place('Первомайский, Russia')).toBeNull();
  });

  it('keeps the North Caucasus on Moscow’s clock, and Astrakhan on its own', () => {
    // The office of exchange that sends Russian mail to Armenia, as IPS names it.
    const exchange = place('MINERALNYE VODY PCI, Russian Federation', ['RU'])!;
    expect(exchange).toMatchObject({ country: 'RU', name: 'Mineralnye Vody' });
    expect(placeTimeZone(exchange)).toBe('Europe/Moscow');
    for (const town of ['Makhachkala', 'Vladikavkaz', 'Nalchik']) expect(placeTimeZone(place(town, ['RU'])!), town).toBe('Europe/Moscow');
    expect(placeTimeZone(place('Astrakhan', ['RU'])!)).toBe('Europe/Astrakhan');
    expect(placeTimeZone(place('Volgograd', ['RU'])!)).toBe('Europe/Volgograd');
  });

  it("keeps Los Lagos, Chiloé included, on Santiago's clock, and Aysén on its own", () => {
    for (const town of ['Castro', 'Ancud', 'Puerto Montt', 'Osorno', 'Valdivia']) expect(placeTimeZone(place(town, ['CL'])!), town).toBe('America/Santiago');
    for (const town of ['Coyhaique', 'Puerto Aysen']) expect(placeTimeZone(place(town, ['CL'])!), town).toBe('America/Coyhaique');
    expect(placeTimeZone(place('Punta Arenas', ['CL'])!)).toBe('America/Punta_Arenas');
  });

  it('reads a town of a country written in Greek or Thai by its name in that script', () => {
    expect(place('ΑΘΗΝΑ 00000')).toMatchObject({ country: 'GR', name: 'Athens' });
    expect(place('Θεσσαλονίκη')).toMatchObject({ country: 'GR', latitude: 40.641 });
    expect(place('ΛΕΜΕΣΟΣ')).toMatchObject({ country: 'CY', name: 'Limassol' });
    // Thai writes vowels and tone marks as marks of the word.
    expect(place('กรุงเทพมหานคร')).toMatchObject({ country: 'TH', name: 'Bangkok' });
    expect(place('เชียงใหม่')).toMatchObject({ country: 'TH', name: 'Chiang Mai' });
    expect(place('หาดใหญ่ 00000')).toMatchObject({ country: 'TH', name: 'Hat Yai' });
    // Small towns too.
    expect(place('ΕΥΚΑΡΠΙΑ', ['GR'])).toMatchObject({ country: 'GR', latitude: 40.688 });
    expect(place('ปากช่อง', ['TH'])).toMatchObject({ country: 'TH', name: 'Pak Chong' });
    // The word for a district joined to its name, and the one for a province's own town; a district whose name begins with that word keeps it.
    for (const [location, name] of [['อำเภอบางเสาธง', 'Bang Sao Thong'], ['เขตสาทร', 'Sathon'], ['อำเภอเมืองสมุทรสาคร', 'Samut Sakhon'], ['อำเภอเมืองปาน', 'Mueang Pan']] as const) {
      expect(placesForEvents([location], { carriers: ['spx-th'] })[0], location).toMatchObject({ country: 'TH', precision: 'city', name });
    }
    expect(placesForEvents(['อำเภอเมือง'], { carriers: ['spx-th'] })).toEqual([null]);
  });

  it('reads a town a carrier names after the city it serves as that town', () => {
    expect(place('TORINO MONCALIERI (999)', ['IT'])).toMatchObject({ country: 'IT', name: 'Moncalieri', latitude: 44.999 });
    expect(place('LYON CORBAS 2', ['FR'])).toMatchObject({ country: 'FR', name: 'Corbas' });
    expect(place('LONDON CROYDON')).toMatchObject({ country: 'GB', name: 'Croydon' });
    // Or before the city in brackets; a river in brackets is no city.
    expect(place('Kerpen (Köln), Germany')).toMatchObject({ country: 'DE', name: 'Kerpen' });
    expect(place('HITZACKER (ELBE), DE')).toMatchObject({ country: 'DE', name: 'Hitzacker' });
    // Farther off than a suburb too.
    expect(place('CLOPPENBURG (OLDENBURG), DE')).toMatchObject({ country: 'DE', name: 'Cloppenburg' });
    // Not a word that is no town there, a quarter a hyphen or a regional border joins to the city,
    // nor before an airport the text names.
    expect(place('TORINO NORD')).toMatchObject({ country: 'IT', name: 'Turin' });
    expect(place('Zürich-Mülligen', ['CH'])).toMatchObject({ country: 'CH', name: 'Zürich' });
    expect(place('ZUERICH MUELLIGEN', ['CH'])).toMatchObject({ country: 'CH', name: 'Zürich' });
    expect(place('PARIS ORLY')).toMatchObject({ country: 'FR', name: 'Paris', site: 'Paris-Orly Airport' });
  });

  it('reads a Chinese address down to the county-level city it names after its prefecture', () => {
    const yiwu = { country: 'CN', name: 'Yiwu', latitude: 29.31, longitude: 120.08 };
    expectPlace('浙江省金华市义乌市示例路', yiwu);
    expectPlace('金华市义乌市', yiwu);
    expectPlace('江苏省徐州市新沂市', { country: 'CN', name: 'Xinyi', latitude: 34.38, longitude: 118.35 });
    // A district stays with its city, and so does a county-level city of that name in another province.
    expectPlace('广东省深圳市宝安区', { country: 'CN', name: 'Shenzhen', latitude: 22.55, longitude: 114.07 });
    expectPlace('广东省茂名市新沂市', { country: 'CN', name: 'Maoming', latitude: 21.66, longitude: 110.92 });
    // A town of the city's, which GeoNames gives no population.
    const houjie = { country: 'CN', name: 'Houjie', latitude: 22.95, longitude: 113.66 };
    expectPlace('广东省东莞市厚街镇', houjie);
    expectPlace('厚街镇', houjie, ['CN']);
    expectPlace('Houjie Town', houjie, ['CN']);
    expect(place('Houjie Town')).toBeNull();
    // A district of that name is not the town.
    expect(place('Houjie District', ['CN'])).toBeNull();
    // The province or the city can go without its word, and a facility can follow.
    expectPlace('浙江义乌市示例公司', yiwu);
    expectPlace('福建泉州晋江市示例网点', { country: 'CN', name: 'Jinjiang', latitude: 24.82, longitude: 118.57 });
    // A city named after its province stays the city.
    expectPlace('吉林吉林市', { country: 'CN', name: 'Jilin', latitude: 43.85, longitude: 126.56 });
    // A province alone says the country.
    for (const location of ['福建', '福建省']) expect(place(location), location).toMatchObject({ country: 'CN', precision: 'country' });
  });

  it('knows the counties, county-level cities and prefectures of China by their Chinese names', () => {
    const suning = { country: 'CN', name: 'Suning', latitude: 38.43, longitude: 115.84 };
    expectPlace('肃宁县', suning);
    expectPlace('肃宁转运中心', suning, ['CN']);
    // Its own name where the seat has another, and the mainland's rather than a namesake in Taiwan.
    expectPlace('永康市', { country: 'CN', name: 'Yongkang', latitude: 28.89, longitude: 120.04 });
    // A name of one character keeps its word, and its pinyin is no word of a sentence.
    expectPlace('永州市道县示例网点', { country: 'CN', name: 'Dao Xian', latitude: 25.47, longitude: 111.61 });
    expect(place('DAO DA MU DE DI', ['CN'])).toBeNull();
    // A word for a prefecture's peoples is part of its name, and a word for a city can begin one.
    expectPlace('贵州省黔南布依族苗族自治州', { country: 'CN', name: 'Duyun', latitude: 26.27, longitude: 107.52 });
    expectPlace('都江堰市', { country: 'CN', name: 'Dujiangyan', latitude: 31.03, longitude: 103.63 });
    // Districts many cities have say none, and a subdistrict is no county of its name.
    expect(place('鼓楼区', ['CN'])).toBeNull();
    expect(place('Jinghe Subdistrict', ['CN'])).toBeNull();
  });

  it('places a Japanese post office named after a part of its town in that town', () => {
    expectPlace('KAWASAKIHIGASHI, KANAGAWA', { country: 'JP', name: 'Kawasaki', latitude: 35.52, longitude: 139.72 });
    expectPlace('YOKOHAMAMINAMI, KANAGAWA, 232-0000', { country: 'JP', name: 'Yokohama', latitude: 35.43, longitude: 139.65 });
    expect(locatePlace('CHUBU INT, AICHI', { carriers: ['japan-post'] })).toMatchObject({ country: 'JP', site: 'Chubu Centrair International Airport' });
  });

  it('reads no town from a word of the state a field names', () => {
    for (const location of ['Baden-Württemberg, Germany', 'SACHSEN, Germany']) expect(place(location), location).toMatchObject({ country: 'DE', precision: 'country' });
    expectPlace('Dresden, Sachsen', { country: 'DE', name: 'Dresden', latitude: 51.05, longitude: 13.74 });
    // Towns of one name with nothing to tell them apart are in the country the text says.
    expect(place('Franklin Park, US')).toBeNull();
    expect(placesForEvents(['Franklin Park, US'])).toMatchObject([{ country: 'US', precision: 'country' }]);
  });

  it('knows municipalities and districts that no town of the gazetteer is named after', () => {
    expectPlace('Am Mellensee, DE', { country: 'DE', name: 'Am Mellensee', latitude: 52.15, longitude: 13.38 });
    expectPlace('ABIUL - PORTUGAL', { country: 'PT', name: 'Abiul', latitude: 39.87, longitude: -8.51 });
    expectPlace('AREMARK', { country: 'NO', name: 'Aremark', latitude: 59.22, longitude: 11.7 }, ['NO']);
    // A Mexican municipality at its seat when the two are named apart: El Marqués is La Cañada's,
    // Zapotlán el Grande Ciudad Guzmán's, not Zapotlán by Mexico City.
    expectPlace('EL MARQUES QRO MX', { country: 'MX', name: 'La Cañada', latitude: 20.61, longitude: -100.33 });
    expectPlace('Zapotlán el Grande, JAL, MX', { country: 'MX', name: 'Zapotlán el Grande', latitude: 19.7, longitude: -103.46 });
    // A Taiwanese district by its Chinese name, without the word for district.
    expectPlace('五股郵局', { country: 'TW', name: 'Wugu', latitude: 25.1, longitude: 121.43 }, ['TW']);
    // A US post office's town, though no town of 1,000 people: not Jaffa, once called Joppa.
    expectPlace('SPARROWS POINT, MD', { country: 'US', name: 'Sparrows Point', latitude: 39.23, longitude: -76.45 });
    expectPlace('JOPPA, MD', { country: 'US', name: 'Joppa', latitude: 39.42, longitude: -76.35 });
  });

  it('reads no town from a Chinese word for a facility', () => {
    for (const location of ['中心', '中心扫描', '新城', '示例园区中心']) expect(place(location), location).toBeNull();
    expectPlace('义乌转运中心', { country: 'CN', name: 'Yiwu', latitude: 29.31, longitude: 120.08 });
  });

  it('places the town a depot or a large namesake is in, not a smaller one that has the name whole', () => {
    for (const [location, carriers, latitude, longitude] of [
      // GLS's central hub in Hesse, and its hub and DPD's by the Hermsdorfer Kreuz in Thuringia; the towns are elsewhere.
      ['Germany Neuenstein', ['gls-de'], 50.9, 9.6], ['Neuenstein, Germany', ['dhl'], 49.2, 9.6], ['Germany Hermsdorf', ['gls-de'], 50.9, 11.9],
      ['Mörsdorf, DE', ['dpd-de'], 50.9, 11.8], ['Dobra - PL (depot 1300)', ['dpd-pl'], 51.9, 19.6], ['ZAKRZÓW (PL)', ['inpost'], 50, 20.1],
      ['Rivalta (TO), IT', ['brt'], 45, 7.5], ['Neufahrn, DE', ['dpd-de'], 48.3, 11.7],
      // The city, on any carrier's parcel.
      ['Newcastle (GB)', [], 55, -1.6], ['Halle, Germany', [], 51.5, 12], ['Germany Bernau OT Schönow', [], 52.7, 13.6],
      ['Lauf a d Pegnitz, Germany', [], 49.5, 11.3], ['Rosiori de Vede, Romania', [], 44.1, 25],
      ['Benito Juárez, Ciudad de México', [], 19.4, -99.2], ['Benito Juárez, Mexico', [], 19.4, -99.2],
      ['Salamanca, ES', ['tipsa'], 41, -5.7],
    ] as const) {
      const found = locatePlace(location, { carriers: [...carriers] });
      expect(found, location).toMatchObject({ precision: 'city', latitude: expect.closeTo(latitude, 0), longitude: expect.closeTo(longitude, 0) });
      expect(Math.hypot(found!.latitude - latitude, found!.longitude - longitude), location).toBeLessThan(0.15);
    }
    // The state written after it is another one's.
    expect(place('Benito Juárez, Zacatecas')?.latitude ?? 22.8).toBeGreaterThan(21);
    // A word of the country's name is no town: not in United, Pennsylvania.
    // Neither United in Pennsylvania nor Montana in Bulgaria.
    expect(place('United States, Montana, 59000')).toMatchObject({ precision: 'country', country: 'US' });
    expect(place('Germany, Berlin')).toMatchObject({ precision: 'city', name: 'Berlin' });
  });

  it("places a carrier's hub before a city of its name, on that carrier's parcels", () => {
    // SPX's sorting centre in Shiyan, Shenzhen, not the city of Shiyan in Hubei.
    expect(locatePlace('ShiYan', { carriers: ['spx-br'] })).toMatchObject({ country: 'CN', latitude: 22.686, longitude: 113.932 });
    expect(locatePlace('ShiYan')).toMatchObject({ country: 'CN', latitude: 32.648 });
    // Sites named after a town or a quarter they are not in: BRT's depot in Bologna's Roveri, Yamato's bases in Seki and Niiza,
    // Japan Post's Kasuya-Minami office in Shime.
    for (const [site, carrier, name, latitude] of [['BOLOGNA ROVERI (100)', 'brt', 'Bologna', 44.502], ['岐阜ベース', 'yamato', 'Seki', 35.496],
      ['武蔵野ベース', 'yamato', 'Niiza', 35.781], ['KASUYAMINAMI, FUKUOKA', 'japan-post', 'Shime', 33.576]] as const) {
      expect(locatePlace(site, { carriers: [carrier] }), site).toMatchObject({ precision: 'city', name, latitude });
    }
    // Hubs and offices whose names the gazetteer lacks or gives to another town.
    for (const [site, carrier, name] of [['National Parcel Hub', 'royal-mail', 'Crick'], ['INTERNATIONAL POST OFFICE', 'korea-post', 'Incheon'],
      ['Hub Internazionale', 'gls-it', 'Sordio'], ['BOG', 'skypostal', 'Bogotá'], ['华北转运中心', 'yto', 'Langfang'],
      ['Ovali Etail Hub', 'blue-dart', 'Bhiwandi'], ['CENTRALLAGER VIARED', 'postnord', 'Borås'], ['SHSGJHHJ', 'china-post', 'Shanghai']] as const) {
      expect(locatePlace(site, { carriers: [carrier] }), site).toMatchObject({ precision: 'city', name });
    }
    // A carrier's site whose town no public source gives places the scan in its country alone.
    for (const [site, carrier, country] of [['CENTRO DE TRATAMIENTO ADUANERO', 'ctt-express', 'ES'], ['Centro Di Smistamento - HUB', 'gls-it', 'IT'],
      ['东南转运中心', 'sf-express', 'CN'], ['Avrupa Tm Aktarma Merkezi', 'hepsijet', 'TR']] as const) {
      expect(locatePlace(site, { carriers: [carrier] }), site).toMatchObject({ precision: 'country', country });
    }
    expect(locatePlace('Centro Di Smistamento - HUB', { carriers: ['brt'] })).toBeNull();
    // Austrian Post's centre for Lower Austria is in Hagenbrunn; the region alone is no town.
    expect(locatePlace('Logistikzentrum Niederösterreich', { carriers: ['austrian-post'] })).toMatchObject({ country: 'AT', name: 'Hagenbrunn' });
    // China Post's international exchange offices by the initials of their Chinese names, on any parcel.
    expect(locatePlace('GZSGJHHJ')).toMatchObject({ country: 'CN', name: 'Guangzhou', site: 'Guangzhou International Exchange Office' });
    // One whose address nothing public gives is at its city's own point: a map has one stop there, not one for each scan.
    for (const [office, city] of [['SHSGJHHJ', 'Shanghai'], ['NBSGJHHJ', 'Ningbo'], ['QDSGJHHJ', 'Qingdao'], ['SDSYTSGJHHJ', 'Yantai']] as const) {
      const { latitude, longitude } = locatePlace(city, { countries: ['CN'] })!;
      expect(locatePlace(office, { carriers: ['china-post'] }), office).toMatchObject({ name: city, latitude, longitude });
    }
    // Royal Mail's mail centres named after an area, not a town: Valley is on Anglesey, East London in South Africa.
    const royalMail = { carriers: ['royal-mail'], countries: ['GB'] };
    for (const [location, name, site] of [['Home Counties North MC', 'Hemel Hempstead', 'Home Counties North Mail Centre'],
      ['Mount Pleasant MC', 'London', 'London Central Mail Centre'], ['Northern Ireland MC', 'Newtownabbey', 'Northern Ireland Mail Centre'],
      ['Thames Valley MC', 'Swindon', 'Thames Valley Mail Centre']] as const) {
      expect(locatePlace(location, royalMail), location).toMatchObject({ country: 'GB', name, site });
    }
    expect(locatePlace('East London MC', royalMail)).toMatchObject({ country: 'GB', name: 'London' });
    // Whatever the carrier: those it hands parcels to write them its way.
    expect(locatePlace('Mount Pleasant MC', { countries: ['US'] })).toMatchObject({ country: 'GB', site: 'London Central Mail Centre' });
    expect(place('Thames Valley MC')).toMatchObject({ country: 'GB', name: 'Swindon', site: 'Thames Valley Mail Centre' });
    expect(place('Thames Valley MC', ['GB'])).toMatchObject({ country: 'GB', name: 'Swindon' });
    // MRW's platform in Meres, Asturias, a village too small for the gazetteer, not Meres in Turkey.
    expect(locatePlace('00099 Meres (Plataforma)', { carriers: ['mrw'], countries: ['ES'] })).toMatchObject({ country: 'ES', name: 'Meres', latitude: 43.376 });
    // DPD France's centre in Le Coudray-Montceaux, south of Paris, not in Le Coudray by Chartres, on any line's parcel.
    for (const hints of [{}, { countries: ['FR'] }, { carriers: ['dpd-de'], countries: ['DE'] }]) {
      expect(locatePlace('Centre de tri DPD de Le Coudray (175)', hints))
        .toMatchObject({ country: 'FR', name: 'Le Coudray-Montceaux', latitude: 48.567, longitude: 2.474 });
    }
    // The warehouses in Logan Township, New Jersey, not Logan in Utah; another state's is not theirs.
    for (const location of ['LOGAN TOWNSHIP, USA', 'LOGAN TOWNSHIP, NJ, US']) {
      expect(locatePlace(location, { carriers: ['aliexpress'] }), location).toMatchObject({ country: 'US', name: 'Logan Township', latitude: 39.795 });
    }
    expect(locatePlace('LOGAN TOWNSHIP, PA, US', { carriers: ['aliexpress'] })).not.toMatchObject({ latitude: 39.795 });
    // Bulgaria's Dimitrovgrad in Cyrillic, on its post's parcels; elsewhere it is Russia's.
    expect(locatePlace('ДИМИТРОВГРАД', { carriers: ['bulgarian-posts'] })).toMatchObject({ country: 'BG', name: 'Dimitrovgrad' });
    expect(locatePlace('ДИМИТРОВГРАД', { carriers: ['russian-post'] })).toMatchObject({ country: 'RU', name: 'Dimitrovgrad' });
    // InPost's sorting centres in villages, by Wrocław, Poznań and Siedlce, and Amazon's station in Bobes, Asturias.
    expect(locatePlace('MOKRONOS DOLNY (PL)', { carriers: ['inpost'], countries: ['PL'] })).toMatchObject({ country: 'PL', name: 'Mokronos Dolny', latitude: 51.071 });
    expect(locatePlace('SZYMANÓW (PL)', { carriers: ['inpost'], countries: ['PL'] })).toMatchObject({ country: 'PL', name: 'Szymanów', latitude: 50.999 });
    // By Szczecin, Gliwice and Piotrków Trybunalski; InPost's ŁAZY is its centre by Warsaw, not the town of Łazy in Silesia,
    // and its WOLA BYKOWSKA is not Warsaw's Wola district.
    expect(locatePlace('ŁOZIENICA (PL)', { carriers: ['inpost'], countries: ['PL'] })).toMatchObject({ country: 'PL', name: 'Łozienica', latitude: 53.539 });
    expect(locatePlace('SZAŁSZA (PL)', { carriers: ['inpost'], countries: ['PL'] })).toMatchObject({ country: 'PL', name: 'Szałsza', latitude: 50.337 });
    expect(locatePlace('WOLA BYKOWSKA (PL)', { carriers: ['inpost'], countries: ['PL'] })).toMatchObject({ country: 'PL', name: 'Wola Bykowska', latitude: 51.458 });
    expect(locatePlace('ŁAZY (PL)', { carriers: ['inpost'], countries: ['PL'] })).toMatchObject({ country: 'PL', name: 'Łazy', latitude: 52.082 });
    expect(locatePlace('Łazy', { countries: ['PL'] })).toMatchObject({ country: 'PL', name: 'Łazy', latitude: 50.428 });
    expect(locatePlace('Bobes, Asturias, ES', { carriers: ['amazon-shipping'], countries: ['ES'] })).toMatchObject({ country: 'ES', name: 'Bobes', latitude: 43.396 });
    // SPX names its centre in Shenzhen the same way in every country it delivers in.
    expect(locatePlace('ShiYan', { carriers: ['spx-my'], countries: ['MY'] })).toMatchObject({ country: 'CN', latitude: 22.686, longitude: 113.932 });
    // XPO's terminal in North Huntingdon by Pittsburgh, which its page shortens, not the town of Huntingdon in the middle of the state.
    for (const location of ['No Huntingdon, PA', 'North Huntingdon, PA']) {
      expect(locatePlace(location, { carriers: ['xpo-ltl'], countries: ['US'] }), location)
        .toMatchObject({ country: 'US', name: 'North Huntingdon', latitude: 40.337, longitude: -79.748 });
    }
    expect(locatePlace('Huntingdon, PA', { carriers: ['xpo-ltl'], countries: ['US'] })).toMatchObject({ country: 'US', latitude: 40.485 });
    // The exchange office in Banja Luka, by its abbreviation (izmjenična pošta), with or without its postcode.
    for (const location of ['IP Banjaluka', 'IP Banjaluka, 78003']) {
      expect(locatePlace(location, { carriers: ['poste-srpske'], countries: ['BA'] }), location)
        .toMatchObject({ country: 'BA', name: 'Banja Luka', latitude: 44.772 });
    }
    // Paphos by its Greek name in Latin letters, its post offices and its quarters; the name alone is also the district's.
    for (const location of ['PAFOS D.P.O., Cyprus', 'PAFOS B.O.1, KENTRO PAFOU, Cyprus', 'ACS KATO PAFOU']) {
      expect(locatePlace(location, { countries: ['CY'] }), location).toMatchObject({ country: 'CY', name: 'Paphos', precision: 'city', latitude: 34.774 });
    }
    expect(locatePlace('Pafos', { carriers: ['js-express'], countries: ['CY'] })).toMatchObject({ country: 'CY', name: 'Paphos', precision: 'city' });
    // Metro Cebu's other cities by their official names, not Cebu City beside them.
    for (const [location, name, longitude] of [['CITY OF MANDAUE, CEBU', 'Mandaue', 123.943], ['CITY OF LAPU-LAPU, CEBU', 'Lapu-Lapu', 123.949],
      ['CITY OF CEBU, CEBU', 'Cebu City', 123.891]] as const) {
      expect(locatePlace(location, { countries: ['PH'] }), location).toMatchObject({ country: 'PH', name, longitude });
    }
    expect(locatePlace('PAROW NORTH, South Africa', { countries: ['ZA'] })).toMatchObject({ country: 'ZA', name: 'Parow', latitude: -33.903 });
    // Santiago's airport, which the carriers of Chile call the airport, and nobody else's.
    for (const location of ['AEROPUERTO', 'AEROPUERTO - SCL']) {
      expect(locatePlace(location, { carriers: ['chilexpress'], countries: ['CL'] }), location)
        .toMatchObject({ country: 'CL', name: 'Santiago', site: 'Arturo Merino Benítez International Airport', latitude: -33.389 });
    }
    expect(locatePlace('AEROPUERTO', { countries: ['ES'] })).toBeNull();
    // A district of Santiago, not Independência in Brazil; a post office on Lima's Avenida Tomás Valle, not a town Tomas.
    expect(locatePlace('SHIPIT INDEPENDENCIA', { carriers: ['chilexpress'], countries: ['CL'] })).toMatchObject({ country: 'CL', latitude: -33.422 });
    expect(locatePlace('OFICINA POSTAL TOMAS VALLE', { carriers: ['serpost'], countries: ['PE'] })).toMatchObject({ country: 'PE', latitude: -12.008, longitude: -77.059 });
    // Tampilisan is a town of the province Zamboanga del Norte, far from the city of Zamboanga.
    expect(locatePlace('OP Tampilisan Zamboanga Del Norte Hub', { carriers: ['spx-ph'], countries: ['PH'] })).toMatchObject({ country: 'PH', name: 'Tampilisan', latitude: 7.976 });
    // Towns written another way than the gazetteer does.
    expect(place('Madeena', ['SA'])).toMatchObject({ country: 'SA', latitude: 24.471, longitude: 39.611 });
    expect(locatePlace('Baha', { carriers: ['naqel'], countries: ['SA'] })).toMatchObject({ country: 'SA', latitude: 20.014 });
    expect(locatePlace('Farrukh Nagar', { carriers: ['valmo'], countries: ['IN'] })).toMatchObject({ country: 'IN', latitude: 28.467 });
    // Ekart's sort facility for Delhi's region is in the Bilaspur by Gurugram, not in the city of Chhattisgarh.
    expect(locatePlace('BILASPUR', { carriers: ['ekart'], countries: ['IN'] })).toMatchObject({ country: 'IN', name: 'Bilaspur', latitude: 28.288 });
    expect(locatePlace('Bilaspur, Chhattisgarh', { carriers: ['ekart'], countries: ['IN'] })).toMatchObject({ country: 'IN', latitude: 22.08 });
    // Joom writes Hong Kong under China's code, and towns by their UN/LOCODE before their country's.
    for (const [location, country, name] of [['HONG KONG, CN', 'HK', 'Hong Kong'], ['CNSZX, CN', 'CN', 'Shenzhen'], ['BELGG, BE', 'BE', 'Liège']] as const) {
      expect(locatePlace(location, { carriers: ['joom-logistics'] }), location).toMatchObject({ country, name, precision: 'city' });
    }
    // Overseas Express's hub for Croatia, and YITU's short names of the towns its parcels leave China from.
    expect(locatePlace('HUB (Central)', { carriers: ['overseas-express'], countries: ['HR'] })).toMatchObject({ country: 'HR', name: 'Hrvatski Leskovac' });
    expect(locatePlace('YW', { carriers: ['yitu'], countries: ['CN'] })).toMatchObject({ country: 'CN', latitude: 29.309 });
  });

  it('takes a longer place name for the place it names, not for a town that shares a word of it', () => {
    expect(place('Cartagena de Indias')).toMatchObject({ country: 'CO', latitude: 10.398 });
    expect(place('Santiago de Compostela')).toMatchObject({ country: 'ES' });
    // A country code the text writes settles which: Atena is a name of Athens.
    expect(place('Atena Lucana - IT (depot 0001)')).toMatchObject({ country: 'IT', name: 'Atena Lucana' });
    // A town named after its country is named after itself: Asunción, not Paraguay.
    expect(place('Asuncion del Paraguay')).toMatchObject({ precision: 'city', country: 'PY', name: 'Asuncion' });
    // Nor is a town nothing confirms the end of a longer name a place has elsewhere: Mill Hill is no Hill,
    // and only a city's other names are known enough alone. Trenton was once Mill Hill.
    expect(place('Mill Hill Example Office', ['GB'])).toBeNull();
    expect(place('Mill Hill Example Office')).toBeNull();
    expect(place('Mill Hill, NJ')).toMatchObject({ country: 'US', name: 'Mill Hill' });
    // A town near the longer name may still be the one meant.
    expect(place('NEW DELHI IN', ['IT'])).toMatchObject({ country: 'IN' });
  });

  it('takes no town from what a linking word ties a name to', () => {
    expect(place('Bernau bei Berlin', ['DE'])).toMatchObject({ country: 'DE', name: 'Bernau bei Berlin' });
    expect(place('Chazelles-sur-Lyon', ['FR'])).toMatchObject({ country: 'FR', name: 'Chazelles-sur-Lyon' });
    // With nothing to confirm the smaller town, the name places none.
    expect(place('Chazelles-sur-Lyon')).toBeNull();
    // A name the town goes by on its own is still that town.
    expect(place('Kingston upon Hull')).toMatchObject({ country: 'GB', name: 'Kingston upon Hull' });
    expect(place('Freiburg im Breisgau', ['DE'])).toMatchObject({ country: 'DE', name: 'Freiburg' });
  });

  it('joins a name the carrier parts in two when one town of the country has the joined name', () => {
    expect(place('KARANG ANYAR, JAWA TENGAH', ['ID'])).toMatchObject({ country: 'ID', name: 'Karanganyar', latitude: -7.598 });
    expect(place('TULUNG AGUNG, JAWA TIMUR', ['ID'])).toMatchObject({ country: 'ID', name: 'Tulungagung' });
    // Several towns are called Longhua, and nothing puts a parcel to Spain in Indonesia.
    expect(place('LONG HUA', ['CN'])).toBeNull();
    expect(place('TULUNG AGUNG', ['ES'])).toBeNull();
  });

  it("finds Indonesia's regencies by their seats and its provinces by their Indonesian names", () => {
    const named = (text: string, countries: string[] = []) => {
      const found = place(text, countries);
      return found && `${found.country} ${found.name}`;
    };
    expect(named('GROBOGAN, JAWA TENGAH')).toBe('ID Purwodadi');
    expect(named('MOROWALI, SULAWESI TENGAH')).toBe('ID Bungku');
    expect(named('BANYUASIN, SUMATERA SELATAN')).toBe('ID Pangkalan Balai');
    expect(named('BADUNG, BALI')).toBe('ID Mangupura');
    // One whose seat GeoNames doesn't mark is placed at its own point.
    expect(named('JAKARTA BARAT, DKI JAKARTA')).toBe('ID Jakarta Barat');
    // Bogor is a city and the regency around it.
    expect(named('BOGOR, JAWA BARAT')).toBe('ID Bogor');
    expect(named('LOMBOK TIMUR', ['ID'])).toBe('ID Selong');
    expect(named('LOMBOK TIMUR', ['FR'])).toBeNull();
    expect(place('JAWA TIMUR', ['ID'])).toMatchObject({ country: 'ID', precision: 'country' });
    // Districts and an airport that carriers name their hubs after.
    expect(named('BALARAJA, BANTEN')).toBe('ID Balaraja');
    expect(named('Transit Point Karawaci DC')).toBe('ID Karawaci');
    expect(named('Hub JAKARTASOEKARNOHATTA, 19400')).toBe('ID Jakarta');
  });

  it('reads a linking word abbreviated to a letter and a full stop', () => {
    expectPlace('Frankfurt a.d. Oder', { country: 'DE', name: 'Frankfurt a.d. Oder', latitude: 52.35, longitude: 14.55 }, ['DE']);
    expectPlace('Weil a. Rhein', { country: 'DE', name: 'Weil a. Rhein', latitude: 47.59, longitude: 7.62 }, ['DE']);
    expectPlace('Landsberg a. Lech', { country: 'DE', name: 'Landsberg a. Lech', latitude: 48.05, longitude: 10.88 }, ['DE']);
    expectPlace('Neustadt a. d. Weinstraße', { country: 'DE', name: 'Neustadt a. d. Weinstraße', latitude: 49.35, longitude: 8.14 }, ['DE']);
    // An initialism's letters link nothing.
    expect(place('C.O. RIO DE MOURO', ['PT'])).toMatchObject({ country: 'PT', name: 'Rio de Mouro' });
    expectPlace('Bernau b. Berlin', { country: 'DE', name: 'Bernau b. Berlin', latitude: 52.68, longitude: 13.59 }, ['DE']);
    expectPlace('Ústí n. Labem', { country: 'CZ', name: 'Ústí n. Labem', latitude: 50.66, longitude: 14.03 }, ['CZ']);
    // What follows it is no town on its own either, and a name GeoNames prints abbreviated is still found.
    expect(place('Example b. Berlin', ['DE'])).toBeNull();
    expect(place('Neumarkt i.d. OPf.', ['DE'])).toMatchObject({ country: 'DE', name: 'Neumarkt i.d. OPf' });
    // A first letter is no linking word.
    expect(place('A. Coruña', ['ES'])).toMatchObject({ country: 'ES' });
  });

  it('finds a town between other words of a name, when it is a city where the parcel is', () => {
    expect(place('Example Reading Station Lockers', ['GB'])).toMatchObject({ country: 'GB', name: 'Reading' });
    expect(place('Punkt Pocztowy Example Lublin L999', ['PL'])).toMatchObject({ country: 'PL', name: 'Lublin' });
    // Not a city abroad, nor a village where the parcel is.
    expect(place('Queen Elizabeth Example Park Lockers', ['GB'])).toBeNull();
    expect(place('Example Wells Station Lockers', ['GB'])).toBeNull();
  });

  it('reads Saint and Sainte where a carrier shortens them', () => {
    expect(place('ST QUENTIN FALLAVIER', ['FR'])).toMatchObject({ country: 'FR', name: 'Saint-Quentin-Fallavier' });
    expect(place('STE GENEVIEVE DES BOIS', ['FR'])).toMatchObject({ country: 'FR', name: 'Sainte-Geneviève-des-Bois' });
    // A name GeoNames gives shortened keeps it.
    expect(place('St Albans', ['GB'])).toMatchObject({ country: 'GB', name: 'St Albans' });
  });

  it('reads a saint\'s title that more words follow as the start of a longer name, not as a town of its own', () => {
    // San in Mali, on a Spanish depot written "San Fernando de Henares" in short.
    expect(place('SAN FDO. DE H.', ['ES'])).toBeNull();
    expect(place('SAN', ['ML'])).toMatchObject({ country: 'ML', name: 'San' });
    expect(place('SAO PAULO')).toMatchObject({ country: 'BR' });
    expect(place('Sankt Gallen')).toMatchObject({ country: 'CH' });
  });

  it('takes a region for its country, not for a town that shares a word of its name', () => {
    expect(place('Guangdong Province')).toMatchObject({ precision: 'country', country: 'CN' });
    expect(place('Cabo Delgado Province')).toMatchObject({ precision: 'country', country: 'MZ' });
    expect(place('Morona-Santiago Province')).toMatchObject({ precision: 'country', country: 'EC' });
    expect(place('Santa Catarina', ['BR'])).toMatchObject({ precision: 'country', country: 'BR' });
    // By its local name too, as its country's GeoNames dump gives it.
    expect(place('Catalunya', ['FR'])).toMatchObject({ precision: 'country', country: 'ES' });
    expect(place('Lombardia')).toMatchObject({ precision: 'country', country: 'IT' });
    // Mexico City by its name of today: a borough of it is no town of the State of Mexico.
    expect(place('Benito Juárez, Ciudad de México', ['MX'])).toMatchObject({ precision: 'city', latitude: 19.372, longitude: -99.158 });
    expect(place('Benito Juárez, CDMX', ['MX'])).toMatchObject({ precision: 'city', latitude: 19.372, longitude: -99.158 });
    // The airport of that name is not in the borough.
    expect(place('Mexico City Benito Juárez International Airport', ['MX'])).toMatchObject({ precision: 'city', name: 'Mexico City', latitude: 19.436, longitude: -99.07 });
    expect(place('Ciudad de México', ['MX'])).toMatchObject({ precision: 'city', latitude: 19.428, longitude: -99.128 });
    // By its old name too, in whichever country the parcel is.
    expect(place('Distrito Federal', ['MX'])).toMatchObject({ precision: 'country', country: 'MX' });
    expect(place('Distrito Federal', ['BR'])).toMatchObject({ precision: 'country', country: 'BR' });
    expect(place('Distrito Federal')).toBeNull();
    // A region named by points of the compass alone, only where the parcel is.
    expect(place('South West Parcel Hub', ['GB'])).toBeNull();
    expect(place('Far North Depot', ['AU'])).toBeNull();
    expect(place('North West', ['ZA'])).toMatchObject({ precision: 'country', country: 'ZA' });
    // Nor for a small town of its country outside it: no Wales in Yorkshire, and no Monaco either.
    expect(locatePlace('Mid Wales MC', { carriers: ['royal-mail'], countries: ['GB'] })).toMatchObject({ precision: 'country', country: 'GB' });
    expect(place('North Wales MC')).toMatchObject({ precision: 'country', country: 'GB' });
    // A town named like the region it lies in is still that town.
    expect(place('Example, Moscow')).toMatchObject({ precision: 'city', country: 'RU', name: 'Moscow' });
    // A city named like a region abroad, after letters that name no town there, is still that city: an Italian site
    // written as its province's letters and its town is not in Somalia's Bari region.
    expect(place('BA - BARI')).toMatchObject({ precision: 'city', country: 'IT', name: 'Bari' });
    expect(locatePlace('BA - BARI', { carriers: ['mondial-relay'] })).toMatchObject({ precision: 'city', country: 'IT', name: 'Bari' });
    expect(place('Bari, Somalia')).toMatchObject({ precision: 'country', country: 'SO' });
    // Nor is a post office's town, with its state after it, in a region abroad that nothing puts the parcel in: Rio Grande in
    // Rio Grande do Sul is not Río Grande in Puerto Rico, nor Alexandria in Louisiana Egypt's.
    expect(place('Agência dos Correios, RIO GRANDE - RS', ['BR'])).toMatchObject({ precision: 'city', country: 'BR', name: 'Rio Grande' });
    expect(place('Agência dos Correios, Santa Isabel, SP', ['BR'])).toMatchObject({ precision: 'city', country: 'BR', name: 'Santa Isabel' });
    expect(place('Post Office, ALEXANDRIA, LA', ['US'])).toMatchObject({ precision: 'city', country: 'US', name: 'Alexandria' });
    expectPlace('Frankfurt (Oder)', { country: 'DE', name: 'Frankfurt (Oder)', latitude: 52.35, longitude: 14.55 });
    // Or whose name joins what the brackets hold, however small and whatever else either part names.
    expectPlace('NEUSTADT (HOLSTEIN), DE', { country: 'DE', name: 'Neustadt in Holstein', latitude: 54.11, longitude: 10.82 });
    expectPlace('NEUSTADT (WEINSTRASSE), DE', { country: 'DE', name: 'Neustadt an der Weinstraße', latitude: 49.35, longitude: 8.14 });
    expectPlace('Essen (Oldenburg), DE', { country: 'DE', name: 'Essen (Oldenburg)', latitude: 52.7, longitude: 7.92 });
    expectPlace('Freiburg (Elbe), DE', { country: 'DE', name: 'Freiburg (Elbe)', latitude: 53.83, longitude: 9.29 });
  });

  it("reads a state's official name as its country, and no town from one it cannot read", () => {
    expect(place("Mainland China, People's Republic of China")).toMatchObject({ precision: 'country', country: 'CN' });
    expect(place('Riyadh, Kingdom of Saudi Arabia')).toMatchObject({ precision: 'city', country: 'SA', name: 'Riyadh' });
    expect(place('SEOUL, KOREA, REPUBLIC OF')).toMatchObject({ precision: 'city', country: 'KR', name: 'Seoul' });
    // Not Republic, Missouri, nor a United in the United States.
    for (const location of ['Hellenic Republic', 'Republic of China', 'United Kingdom of Great Britain and N. Ireland']) {
      expect(locatePlace(location, { carriers: ['usps'] }), location).toBeNull();
    }
    expect(locatePlace('Republic, MO', { carriers: ['usps'] })).toMatchObject({ precision: 'city', country: 'US', name: 'Republic' });
  });

  it('looks past facility words to the town', () => {
    expectPlace('Agence DPD de La Crau (283)', { country: 'FR', name: 'La Crau', latitude: 43.15, longitude: 6.07 });
    expectPlace('AGENCE PARIS', { country: 'FR', name: 'Paris', latitude: 48.85, longitude: 2.35 });
    expectPlace('Zürich-Mülligen', { country: 'CH', name: 'Zürich', latitude: 47.37, longitude: 8.55 });
    expect(place('Agence DPD de Le Coudray (000)', ['FR'])).toMatchObject({ country: 'FR', name: 'Le Coudray' });
    expect(place('TrondheimSorter', ['NO'])).toMatchObject({ country: 'NO', name: 'Trondheim' });
  });

  it('puts Swiss Post sorting centres on their own site', () => {
    const mulligen = { precision: 'city', country: 'CH', name: 'Zürich', site: 'Zürich-Mülligen', latitude: 47.3959, longitude: 8.4695 };
    expect(place('Zürich Briefzentrum 801050')).toEqual(mulligen);
    expect(place('Zürich Briefzentrum International 801053')).toEqual(mulligen);
    expect(place('Daillens Centre Colis 131000')).toEqual({ precision: 'city', country: 'CH', name: 'Daillens', latitude: 46.6327, longitude: 6.541 });
    // A site the table does not know stays on its town.
    expectPlace('Zürich 15 Zustellung 801500', { country: 'CH', name: 'Zürich', latitude: 47.37, longitude: 8.55 }, ['CH']);
    // The number alone is not enough: the name has to start with the site's town.
    expect(place('Basel 801050', ['CH'])).toMatchObject({ name: 'Basel' });
  });

  it('places India Post offices by their PIN code when their name is no town', () => {
    expectPlace('Example TMO 800001', { country: 'IN', name: 'Patna', latitude: 25.59, longitude: 85.14 }, ['IN']);
    // India among the parcel's countries is enough.
    expectPlace('Office - 12345678 700001', { country: 'IN', name: 'Kolkata', latitude: 22.56, longitude: 88.36 }, ['FR', 'IN']);
    expect(place('Example TMO 800001')).toBeNull();
    expect(place('Example TMO 800001', ['CH'])).toBeNull();
    // A foreign airport's code is an office of exchange abroad; 9 starts the Army Postal Service's PINs.
    for (const location of ['Office - FRA 400001', 'Office - DEFRA 400001', 'Example TMO 900056']) expect(place(location, ['IN']), location).toBeNull();
    // A town nothing confirms keeps its six digits: here a Swiss Post site.
    expect(place('Daillens Distribution 131070', ['FR', 'IN'])).toBeNull();
  });

  it("places a USPS scan at a ZIP Code in the town most of the code's area is", () => {
    expect(place('ZIP Code 60600')).toMatchObject({ precision: 'city', country: 'US', name: 'Chicago' });
    expect(place('ZIP Code 10099-1234')).toMatchObject({ precision: 'city', country: 'US', name: 'New York' });
    // The code twice, on a parcel that may be in the US.
    expect(place('60600,60600', ['US'])).toMatchObject({ precision: 'city', country: 'US', name: 'Chicago' });
    for (const location of ['60600,60600', '60600,60601']) expect(place(location), location).toBeNull();
    // An area shared by many towns, or a military one, is none of them.
    for (const location of ['ZIP Code 90200', 'ZIP Code 09000', 'ZIP Code 1234']) expect(place(location), location).toBeNull();
  });

  it('takes no namesake far from the postcode the text ends with', () => {
    // Not Hill, by Bristol, nor Street, in Somerset, nor the Newport in Wales.
    expect(place('Example Hill Post Office, PO14 1AA', ['GB'])).toMatchObject({ country: 'GB', name: 'Fareham' });
    expect(place('Example Street Post Office, L1 1AA', ['GB'])).toMatchObject({ country: 'GB', name: 'Liverpool' });
    expect(place('Newport Post Office, TF10 7AA', ['GB'])).toMatchObject({ country: 'GB', latitude: expect.closeTo(52.8, 0) });
    // An Indian PIN does the same: Kolkata's, not Salem in Tamil Nadu, nor one abroad.
    expect(place('Salem SO 700001', ['IN'])).toMatchObject({ country: 'IN', latitude: expect.closeTo(22.6, 0), longitude: expect.closeTo(88.4, 0) });
    expect(place('Salem SO 636001', ['IN'])).toMatchObject({ country: 'IN', name: 'Salem' });
    expect(place('Shenzhen 518000', ['IN'])).toMatchObject({ country: 'CN' });
    // The town by the postcode stays.
    expect(place('Newcastle, NE1 1AA', ['GB'])).toMatchObject({ country: 'GB', latitude: expect.closeTo(55, 0) });
    expect(place('Newcastle, BT33 0AA', ['GB'])).toMatchObject({ country: 'GB', latitude: expect.closeTo(54.2, 0) });
  });

  it('places a delivery given by its postcode alone, with its country or not', () => {
    // Austrian Post's four digits alone, or after "PLZ", on its parcels: Innsbruck's and Graz's postcodes, not a year.
    expect(placesForEvents(['6020', 'PLZ 8010', '0000'], { carriers: ['austrian-post'] }).map((found) => found && `${found.name}, ${found.country}`))
      .toEqual(['Innsbruck, AT', 'Graz, AT', null]);
    expect(placesForEvents(['1020', '1140', '1400'], { carriers: ['austrian-post'], destinationCountry: 'DE' }).map((found) => found?.name))
      .toEqual(['Vienna', 'Vienna', 'Vienna']);
    // Not where another country's postcodes have four digits too: 8010 is also one of Zürich's.
    for (const destinationCountry of ['CH', 'AU']) expect(placesForEvents(['8010', '2000'], { carriers: ['austrian-post'], destinationCountry })).toEqual([null, null]);
    expect(placesForEvents(['6020'], { carriers: ['dhl'], destinationCountry: 'AT' })).toEqual([null]);
    expect(place('60600, US')).toMatchObject({ precision: 'city', country: 'US', name: 'Chicago' });
    expect(place('60600, Illinois, US')).toMatchObject({ precision: 'city', country: 'US', name: 'Chicago' });
    for (const location of ['M1 1AE', 'm1 1ae', 'M1 1AE, GB', 'Example Post Office, M1 1AE']) {
      expect(place(location), location).toMatchObject({ precision: 'city', country: 'GB' });
    }
    expectPlace('M1 1AE', { country: 'GB', name: 'Manchester', latitude: 53.48, longitude: -2.23 });
    expectPlace('SW1A 1AA', { country: 'GB', name: 'London', latitude: 51.5, longitude: -0.13 });
    expect(place('JE1 1AA')).toMatchObject({ country: 'JE' });
    expect(place('GY1 1AA')).toMatchObject({ country: 'GG' });
    // A town named with it is read by its own name.
    expect(place('Leeds, M1 1AE')).toMatchObject({ country: 'GB', name: 'Leeds' });
    // No such district, a part of a code, or a parcel's place in another country.
    for (const location of ['ZZ9 9ZZ', 'M1', 'M1 1AE, France']) expect(place(location)?.precision, location).not.toBe('city');
  });

  it('finds small Swiss towns and postcodes when the parcel is in Switzerland', () => {
    expectPlace('Härkingen 4622', { country: 'CH', name: 'Härkingen', latitude: 47.3, longitude: 7.82 }, ['CH', 'LI']);
    expectPlace('Dintikon', { country: 'CH', name: 'Dintikon', latitude: 47.36, longitude: 8.22 }, ['CH']);
    expectPlace('Buchs SG 9470', { country: 'CH', name: 'Buchs', latitude: 47.16, longitude: 9.47 }, ['CH']);
    // Unconfirmed, a hamlet's name is not enough.
    expect(place('Dintikon')).toBeNull();
  });

  it('puts a hub named after a city that shares a country name in that city, on a parcel in its country', () => {
    expectPlace('BENIN HUB', { country: 'NG', name: 'Benin City', latitude: 6.34, longitude: 5.63 }, ['NG']);
    expect(placesForEvents(['LAGOS HUB', 'BENIN HUB'], { carriers: ['gig-logistics'] })[1]).toMatchObject({ precision: 'city', country: 'NG', name: 'Benin City' });
    expect(place('BENIN HUB')).toMatchObject({ precision: 'country', country: 'BJ' });
    expect(place('BENIN HUB', ['NG', 'BJ'])).toMatchObject({ precision: 'country', country: 'BJ' });
    expect(place('GERMANY HUB', ['NG'])).toMatchObject({ precision: 'country', country: 'DE' });
    expect(place('MEXICO HUB', ['US'])).toMatchObject({ precision: 'country', country: 'MX' });
  });

  it('prefers the country the parcel is in for names several countries share', () => {
    expect(place('Emmen')?.country).toBe('NL');
    expect(place('Emmen', ['CH'])?.country).toBe('CH');
    expect(place('Bienne', ['CH'])).toMatchObject({ country: 'CH' });
    expect(place('Cologne')).toMatchObject({ country: 'DE', name: 'Cologne' });
    expect(place('Genf')).toMatchObject({ country: 'CH', name: 'Genf' });
  });

  it('falls back to the country when only the country is known', () => {
    expect(place('Germany')).toMatchObject({ precision: 'country', country: 'DE', name: 'Germany' });
    expect(place('CH')).toMatchObject({ precision: 'country', country: 'CH' });
    expect(place('Example Hub, China')).toMatchObject({ precision: 'country', country: 'CN' });
    expect(place('Australia')).toMatchObject({ precision: 'country', country: 'AU', name: 'Australia', latitude: -24.13 });
  });

  it('declines text that names no place it can trust', () => {
    for (const location of [
      '', '   ', 'CENTRE DE TRI', 'Return location', 'Livré au destinataire', 'Example City', 'Home', 'Post branch',
      'Your neighbourhood', '示例市', 'FR0012', 'Maker SO 841215', 'EXAMPLE AIR HUB', 'Hub', 'CDG', 'GOFO-PR',
      // A US military post office, anywhere in its region.
      'Fpo, AE', 'APO AE', 'FPO, AP 96001', 'APO',
    ]) expect(place(location), location).toBeNull();
    expect(place('Warehouse 2024', ['CH'])).toBeNull();
    // DHL eCommerce Poland writes towns: its two letters alone are no country the parcel is not known to be in.
    expect(placesForEvents(['Zabrze', 'ML', 'PL'], { carriers: ['dhl-ecommerce-pl'], destinationCountry: 'PL' }).map((found) => found?.country ?? null))
      .toEqual(['PL', null, 'PL']);
    expect(locatePlace(undefined)).toBeNull();
  });

  it("reads no town from a direction, which only halves a district's name", () => {
    for (const location of ['SUD', 'EXAMPLE NORD (001)', 'CHR-FR SUD (000)']) expect(place(location), location).toBeNull();
    expect(place('Neustadt/Süd')).toMatchObject({ country: 'DE', name: 'Neustadt/Süd' });
    expect(place('Biel/Bienne')).toMatchObject({ country: 'CH', name: 'Biel/Bienne' });
  });

  it('reads towns a slash joins as neighbours that confirm each other', () => {
    // "Halle / Landsberg" is a hub between Halle (Saale) and Landsberg nearby, not in Halle, Belgium,
    // nor in Halle (Westfalen) on a parcel in Germany.
    for (const [location, countries] of [['Halle / Landsberg', []], ['HALLE/LANDSBERG', ['DK']], ['Halle / Landsberg', ['DE']]] as const) {
      const found = place(location, [...countries]);
      expect(found, location).toMatchObject({ country: 'DE', name: 'Landsberg' });
      expect(found!.latitude, location).toBeCloseTo(51.5, 0);
      expect(found!.longitude, location).toBeCloseTo(12.2, 0);
    }
    expect(place('Salamanca / Carbajosa de la Sagrada')).toMatchObject({ country: 'ES', name: 'Carbajosa de la Sagrada' });
    // The one in Spain by its region on a parcel to Mexico, which has a Salamanca too, and the one a state abroad says.
    expect(placesForEvents(['Salamanca, Castilla y León', 'Madrid', 'Ciudad de México'], { destinationCountry: 'MX' }).map((found) => found?.country)).toEqual(['ES', 'ES', 'MX']);
    expect(placesForEvents(['Salamanca', 'Ciudad de México'], { destinationCountry: 'MX' }).map((found) => found?.country)).toEqual(['MX', 'MX']);
    expect(place('SALAMANCA, NY', ['ES'])).toMatchObject({ country: 'US', name: 'Salamanca' });
    // By its name alone such a town is no surer than its namesake where the parcel is delivered: Halle near Brussels, not Halle (Saale).
    expect(placesForEvents(['Leipzig', 'Brucargo', 'Halle'], { destinationCountry: 'BE', carriers: ['dhl', 'bpost'] }).map((found) => found?.country)).toEqual(['DE', 'BE', 'BE']);
    expect(place('Halle, NL')).toMatchObject({ country: 'NL', name: 'Halle' });
    // Where it is delivered it stands before one that only its carrier's country has.
    expect(placesForEvents(['Ciudad de México', 'Madrid', 'Salamanca'], { destinationCountry: 'ES', carriers: ['estafeta'] }).map((found) => found?.country)).toEqual(['MX', 'ES', 'ES']);
    // The district by its postcode or its word.
    for (const text of ['28006 Salamanca', 'Salamanca, 28006', 'Barrio Salamanca']) expect(place(text, ['ES'])?.longitude, text).toBeCloseTo(-3.7, 1);
  });

  it('reads no town from a three-letter alternate name, a code more often than a name', () => {
    // GeoNames gives Lognes "Lon" and Jizhou "Chi": a British office of exchange is no French town.
    for (const location of ['LON E ET BEA', 'CHI', 'BIN']) expect(place(location), location).toBeNull();
    expect(placesForEvents(['LONDON BPI, United Kingdom', 'LON E ET BEA'])[1]).toBeNull();
    // A town's own three-letter name still places it.
    expect(place('ATH')).toMatchObject({ country: 'BE', name: 'Ath' });
  });

  it("reads no town from GeoNames' transliteration of a name in another script", () => {
    // "noman" is Norman in Japanese, "yuan" Ichihara's last character read in Chinese.
    expect(place('Noman Example Store', ['GB'])).toBeNull();
    expect(place('TA YUAN DISTRICT TW')).toMatchObject({ country: 'TW', name: 'Dayuan' });
    // Chinese carriers spell their own towns so.
    expect(place('SHEN ZHEN', ['CN'])).toMatchObject({ country: 'CN', name: 'Shenzhen' });
    // "Membris" is Mömbris in Russian.
    expect(place('Membris')).toBeNull();
  });

  it('reads translations in the languages carriers print', () => {
    expect(place('FRANCOFORTE')).toMatchObject({ country: 'DE', name: 'Frankfurt am Main' });
    expect(place('Londres')).toMatchObject({ country: 'GB' });
    expect(place('HCM CITY')).toMatchObject({ country: 'VN', name: 'Ho Chi Minh City' });
    // "Pastas" is Pasto in Lithuanian, and paštas the Lithuanian for post.
    expect(place('Pavyzdžio paštas')).toBeNull();
  });

  it('reads a Spanish town without its article and a Greek one spelt as Greek carriers do', () => {
    expect(place('BORGES DEL CAMP', ['ES'])).toMatchObject({ country: 'ES', name: 'les Borges del Camp' });
    expect(place('00669 Garriga,La', ['ES'])).toMatchObject({ country: 'ES', latitude: 41.683 });
    expect(place('VRACHATI', ['GR'])).toMatchObject({ country: 'GR', name: 'Vrakháti' });
  });
});

describe('placesForEvents', () => {
  it('lets a scan borrow the country of the scans around it', () => {
    const [zurich, buchs, empty] = placesForEvents(['ZUERICH, CH', 'Buchs', '  ']);
    expect(zurich?.country).toBe('CH');
    expect(buchs).toMatchObject({ country: 'CH', name: 'Buchs' });
    expect(empty).toBeNull();
    expect(placesForEvents(['Kyoto', 'Emmen', 'Leipzig'])[1]?.country).toBe('NL');
    expect(placesForEvents(['Bern', 'Emmen'])[1]?.country).toBe('CH');
  });

  it('reads a state named alone in the country the parcel is in, before what else its letters name', () => {
    const states = placesForEvents(['NSW', 'SA', 'VIC', 'TAS', 'WA', 'QLD', 'NT', 'ACT'], { destinationCountry: 'AU', carriers: ['couriersplease'] });
    expect(states.map((found) => found && [found.country, found.precision, found.region])).toEqual(
      ['NSW', 'SA', 'VIC', 'TAS', 'WA', 'QLD', 'NT', 'ACT'].map((code) => ['AU', 'country', code]));
    expect(locatePlace('VIC, AU')).toMatchObject({ country: 'AU', region: 'VIC' });
    expect(locatePlace('SA AUSTRALIA')).toMatchObject({ country: 'AU', region: 'SA', precision: 'country' });
    expect(locatePlace('ON CANADA')).toMatchObject({ country: 'CA', region: 'ON' });
    expect(locatePlace('NEW MEXICO')?.country).not.toBe('MX');
    expect(locatePlace('NT', { countries: ['CA', 'AU'] })).toMatchObject({ country: 'CA', region: 'NT' });
    // Without the country, the letters keep what they name; on a parcel through Saudi Arabia, so does "SA".
    expect(locatePlace('VIC')).toMatchObject({ country: 'ES', name: 'Vic' });
    expect(locatePlace('SA', { countries: ['AU', 'SA'] })).toMatchObject({ country: 'SA', precision: 'country' });
    expect(locatePlace('SA', { countries: ['FR'] })?.country).toBe('SA');
    // A reply that writes a country by its code alone writes its others so: Meest's "NL" beside its "US".
    for (const suffix of [' CA', ', CA']) {
      expect(placesForEvents(['MX', 'San Diego' + suffix, 'CA', 'Los Angeles' + suffix], { destinationCountry: 'US' })[2])
        .toMatchObject({ country: 'US', region: 'CA' });
    }
    const coded = placesForEvents(['US', 'NL'], { carriers: ['meest'] });
    expect(coded.map((found) => found && [found.country, found.precision])).toEqual([['US', 'country'], ['NL', 'country']]);
    expect(coded[1]?.region).toBeUndefined();
    // Alone, the letters stay the province of a country the carrier serves; beside "AU", "SA" stays South Australia.
    expect(placesForEvents(['NL'], { carriers: ['meest'] })[0]).toMatchObject({ country: 'CA', region: 'NL' });
    expect(placesForEvents(['AU', 'SA'], { destinationCountry: 'AU' })[1]).toMatchObject({ country: 'AU', region: 'SA' });
    // A state's code alone among a US parcel's scans that write their towns' states is the state, whatever
    // country its letters also name: "NE" after "OMAHA, NE" is Nebraska, not Niger.
    const alone = placesForEvents(['OMAHA, NE', 'OMAHA, NE', 'NE', 'IA', 'DUBUQUE, IA'], { destinationCountry: 'US', carriers: ['jcex'] });
    expect(alone[2]).toMatchObject({ country: 'US', region: 'NE' });
    for (const [town, code, next] of [['DENVER, CO', 'CO', 'DENVER, CO'], ['DOVER, DE', 'DE', 'PHILADELPHIA, PA'], ['ATLANTA, GA', 'GA', 'MACON, GA'],
      ['INDIANAPOLIS, IN', 'IN', 'COLUMBUS, OH'], ['BIRMINGHAM, AL', 'AL', 'ATLANTA, GA'], ['LITTLE ROCK, AR', 'AR', 'MEMPHIS, TN'],
      ['PORTLAND, ME', 'ME', 'BOSTON, MA'], ['BOSTON, MA', 'MA', 'HARTFORD, CT'], ['PITTSBURGH, PA', 'PA', 'COLUMBUS, OH'],
      ['COLUMBIA, SC', 'SC', 'CHARLOTTE, NC'], ['NASHVILLE, TN', 'TN', 'LOUISVILLE, KY']] as const) {
      expect(placesForEvents([town, code, next], { destinationCountry: 'US', carriers: ['jcex'] })[1]).toMatchObject({ country: 'US', region: code });
    }
    // So among scans that write the state before the town.
    expect(placesForEvents(['GA, Buford', 'GA, Buford', 'GA', 'GA', 'NY', 'NEW YORK'], { destinationCountry: 'US', carriers: ['jcex'] }).slice(2, 4))
      .toMatchObject([{ country: 'US', region: 'GA' }, { country: 'US', region: 'GA' }]);
    expect(placesForEvents(['NY, Elmhurst', 'NY', 'MT', 'MT, BIG SKY'], { destinationCountry: 'US', carriers: ['jcex'] })[2]).toMatchObject({ country: 'US', region: 'MT' });
    // At the end of the history, the scan beside it must write that state; a country the parcel's
    // scans place it in keeps its code, as does one the parcel may be in.
    expect(placesForEvents(['MEMPHIS, TN', 'TN'], { destinationCountry: 'US', carriers: ['jcex'] })[1]).toMatchObject({ country: 'US', region: 'TN' });
    expect(placesForEvents(['ATLANTA, GA', 'TN'], { destinationCountry: 'US', carriers: ['jcex'] })[1]).toMatchObject({ country: 'TN', precision: 'country' });
    expect(placesForEvents(['MIAMI, FL', 'CO', 'BOGOTA, CO'], { destinationCountry: 'US', carriers: ['jcex'] })[1]).toMatchObject({ country: 'CO' });
    // One that writes its states alone writes the last one so too, once the parcel is in their country: "DE" ahead of the US stays Germany.
    expect(placesForEvents(['TX, Example Town', 'TX', 'TX', 'CA'], { destinationCountry: 'US', carriers: ['jcex'] })[3]).toMatchObject({ country: 'US', region: 'CA' });
    expect(placesForEvents(['CN', 'DE', 'US', 'TX', 'CA'], { destinationCountry: 'US', carriers: ['jcex'] }).map((found) => found && [found.country, found.region]))
      .toEqual([['CN', undefined], ['DE', undefined], ['US', undefined], ['US', 'TX'], ['US', 'CA']]);
    expect(placesForEvents(['TX', 'CA'], { destinationCountry: 'CA', carriers: ['jcex'] })[1]).toMatchObject({ country: 'CA', precision: 'country' });
    expect(placesForEvents(['DENVER, CO', 'CO', 'DENVER, CO'], { destinationCountry: 'CO', carriers: ['jcex'] })[1]?.region).toBeUndefined();
    expect(placesForEvents(['DENVER, CO', 'CO', 'DENVER, CO'], { carriers: ['jcex'] })[1]?.region).toBeUndefined();
  });

  it('moves every scan with the same text to a point the carrier gave for one of them', () => {
    const gpo = { latitude: 25.6036, longitude: 85.1326 };
    const places = placesForEvents(['Patna GPO 800001', 'Patna GPO 800001', 'Patna NSH 800001'], { carrierCountries: ['IN'], points: [null, gpo, null] });
    expect(places.map((found) => found && [found.latitude, found.longitude])).toEqual([[25.6036, 85.1326], [25.6036, 85.1326], [25.594, 85.136]]);
    // A point far from the town its scan names is not used.
    expect(placesForEvents(['Patna GPO 800001'], { carrierCountries: ['IN'], points: [{ latitude: 28.6448, longitude: 77.2167 }] })[0])
      .toMatchObject({ latitude: 25.594, longitude: 85.136 });
  });

  it('places a site whose text names no town at the carrier\'s own point, in a country the parcel is in', () => {
    const at = (location: string, point: { latitude: number; longitude: number }, carrier: string) =>
      placesForEvents([location], { carriers: [carrier], points: [point] })[0];
    expect(at('SOCE', { latitude: 13.6, longitude: 100.83 }, 'spx-th'))
      .toEqual({ latitude: 13.6, longitude: 100.83, precision: 'city', country: 'TH', name: 'Bang Bo District' });
    // A town of the name abroad gives way to it: Pinang here is a quarter of Tangerang, not Penang in Malaysia.
    expect(at('Pinang Hub', { latitude: -6.22, longitude: 106.67 }, 'spx-id')).toMatchObject({ latitude: -6.22, longitude: 106.67, country: 'ID' });
    // A town the text names where the parcel is stays, and so does no place for a point in a country the parcel isn't in.
    expect(at('Chiang Mai', { latitude: 13.6, longitude: 100.83 }, 'spx-th')).toMatchObject({ country: 'TH', name: 'Chiang Mai' });
    expect(at('SOCE', { latitude: 48.85, longitude: 2.35 }, 'spx-th')).toBeNull();
    // A country named alone is told more closely by a point inside it.
    expect(at('Thailand', { latitude: 13.6, longitude: 100.83 }, 'spx-th')).toMatchObject({ precision: 'city', name: 'Bang Bo District' });
  });

  it('reads "USA" as the United States, never as the airport of Concord', () => {
    for (const destinationCountry of ['US', 'DE']) {
      expect(placesForEvents(['Shenzhen', 'USA', 'Los Angeles, CA'], { destinationCountry })[1]).toMatchObject({ precision: 'country', country: 'US' });
    }
    expect(airportTimeZone('USA')).toBeNull();
  });

  it('reads a Dutch province after a town as its province, and alone as the Netherlands', () => {
    const dutch = (location: string) => locatePlace(location, { countries: ['NL'] });
    expect(dutch('Example Street, Waalre, Noord-Brabant')).toMatchObject({ country: 'NL', name: 'Waalre' });
    for (const text of ['Example Street, Example Village, Noord-Holland', 'Noord-Brabant', 'ZUID-HOLLAND, Netherlands']) {
      expect(dutch(text), text).toMatchObject({ precision: 'country', country: 'NL' });
    }
    expect(locatePlace('Zuid-Holland')).toMatchObject({ precision: 'country', country: 'NL' });
    expect(dutch('Amsterdam Noord')).toMatchObject({ precision: 'city', country: 'NL' });
  });

  it('places the logistics sites Mondial Relay names, as the app asks for a French carrier', () => {
    const sites = ['METZ', 'HUB de Troyes', 'REIMS', 'BORDEAUX', 'TERRASSON', 'BRIVE', 'NIORT', 'REAU'];
    const places = placesForEvents(sites, { carrierCountries: ['FR'] });
    expect(places.map((found) => found && `${found.name}, ${found.country}`)).toEqual([
      'Metz, FR', 'Troyes, FR', 'Reims, FR', 'Bordeaux, FR', 'Terrasson-Lavilledieu, FR', 'Brive-la-Gaillarde, FR', 'Niort, FR', 'Réau, FR',
    ]);
    // Réau in Seine-et-Marne, by Melun.
    expect(places[7]!.latitude).toBeCloseTo(48.61, 1);
    expect(places[7]!.longitude).toBeCloseTo(2.62, 1);
  });

  it('places the towns Cainiao writes in brackets', () => {
    const places = placesForEvents(['Fenggang Town', 'Xiaoshan District', 'Mitry-Mory', 'Bordeaux', 'Saint-médard-en-jalles']);
    expect(places.map((found) => found && `${found.name}, ${found.country}`)).toEqual([
      'Fenggang Town, CN', 'Xiaoshan, CN', 'Mitry-Mory, FR', 'Bordeaux, FR', 'Saint-médard-en-jalles, FR',
    ]);
    expect(places[0]).toMatchObject({ latitude: 22.757, longitude: 114.149 });
  });

  it('uses the destination and the carrier before guessing', () => {
    expect(placesForEvents(['Dintikon'], { carrierCountries: ['CH', 'LI'] })[0]?.name).toBe('Dintikon');
    expect(placesForEvents(['Emmen'], { destinationCountry: 'CH' })[0]?.country).toBe('CH');
    expect(placesForEvents(['Dintikon'])[0]).toBeNull();
  });

  const route = (locations: (string | null)[], options?: Parameters<typeof placesForEvents>[1]) =>
    placesForEvents(locations, options).map((found) => found && `${found.name}, ${found.country}`);

  it('leaves a carrier\'s own code of three letters out of the airports', () => {
    // On a sea line to Canada, "LAR" is a port, not the airport of Laramie in Wyoming.
    const line = ['Shenzhen, China', 'USA', 'LAR', 'USA', 'Vancouver, Canada'];
    expect(route(line, { destinationCountry: 'CA', carriers: ['jiayou'] })[2]).toBe('United States of America, US');
    expect(route(line, { destinationCountry: 'CA', carriers: ['ups'] })[2]).toBe('Laramie, US');
  });

  it('places a word of a longer name nothing confirms in no country of its own', () => {
    // Royal Mail's post office on Forest Road is not in Forest, in Belgium.
    expect(route(['Forest Road Post Office', 'Heathrow'], { carriers: ['royal-mail'] })).toEqual([null, 'Heathrow, GB']);
    // The name alone, a large city's and a town another scan's country confirms stay.
    expect(route(['Forest', 'Liège'], { carriers: ['royal-mail'] })).toEqual(['Forest, BE', 'Liège, BE']);
    expect(route(['International Helsinki Main', 'Shenzhen'])).toEqual(['Helsinki, FI', 'Shenzhen, CN']);
    // A shop's name is no Candia, however often the parcel is scanned there; an airport's own name beside its town is no other word.
    expect(route(['Liège', 'BOUTIQUE CANDIE', 'BOUTIQUE CANDIE'], { destinationCountry: 'BE', carriers: ['bpost'] })).toEqual(['Liège, BE', null, null]);
    expect(route(['Hong Kong', 'Doha Hamad International Airport'], { destinationCountry: 'CH', carriers: ['sxw-express'] })).toEqual(['Hong Kong, HK', 'Doha, QA']);
  });

  it("reads Puerto Rico's and the Virgin Islands' ZIP codes, and a state ahead of its town", () => {
    const usps = { destinationCountry: 'US', carriers: ['usps'] };
    expect(route(['CEIBA, PR 00735', 'CHRISTIANSTED, VI 00820'], usps)).toEqual(['Ceiba, PR', 'Christiansted, VI']);
    expect(route(['MO, Saint Louis'], { destinationCountry: 'US', carriers: ['jcex'] })).toEqual(['Saint Louis, US']);
    // A town the reader does not know leaves the state.
    expect(placesForEvents(['SHEN ZHEN', 'CA, Exampleville'], { destinationCountry: 'US', carriers: ['jcex'] })[1])
      .toMatchObject({ precision: 'country', country: 'US', region: 'CA' });
    // Macao stays Macao on a parcel that is not bound for the United States.
    expect(route(['MO, Example Site'], { destinationCountry: 'PT', carriers: ['jcex'] })).toEqual(['Macao, MO']);
  });

  it("takes a code after a town for the country the parcel's other scans write so, not for a state", () => {
    const line = { destinationCountry: 'CA', carriers: ['4px'] };
    expect(route(['Shenzhen', 'VANCOUVER,CA', 'RICHMOND,CA'], line)).toEqual(['Shenzhen, CN', 'Vancouver, CA', 'Richmond, CA']);
    // A code that is no state of the town's country leaves the town where it is.
    expect(route(['EINDHOVEN,NL', 'grâce-hollogne,NL'], { destinationCountry: 'NL' })).toEqual(['Eindhoven, NL', 'Grâce-Hollogne, BE']);
    // A town of both countries and one the reader has in the state alone, beside a city that is Canada's alone, or beside one that is California's.
    const ock = { destinationCountry: 'CA', carriers: ['ock-cn'] };
    expect(route(['RICHMOND CA', 'KENNEDY CA', 'TORONTO CA'], ock)).toEqual(['Richmond, CA', 'Canada, CA', 'Toronto, CA']);
    expect(route(['RICHMOND CA', 'LOS ANGELES CA', 'TORONTO CA'], ock)[0]).toBe('Richmond, US');
    // So it is where the reply names no destination and nothing puts the parcel in either country.
    expect(route(['RICHMOND CA', 'KELOWNA CA'], { carriers: ['ock-cn'] })).toEqual(['Richmond, CA', 'Kelowna, CA']);
  });

  it("reads an Australian state after its town, and keeps a town nobody lists in that state", () => {
    const post = { destinationCountry: 'AU', carriers: ['australia-post'] };
    expect(route(['CHULLORA NSW', 'REGENCY PARK SA', 'WELSHPOOL WA', 'PINKENBA QLD 4008'], post))
      .toEqual(['Chullora, AU', 'Regency Park, AU', 'Welshpool, AU', 'Pinkenba, AU']);
    // Example Bay is no town the gazetteer has, and the Gilberton it has is in South Australia.
    expect(placesForEvents(['EXAMPLE BAY QLD', 'GILBERTON QLD'], post).map((found) => [found?.precision, found?.country, found?.region]))
      .toEqual([['country', 'AU', 'QLD'], ['country', 'AU', 'QLD']]);
    // Elsewhere the letters are no state.
    expect(route(['Example Bay ACT'], { destinationCountry: 'GB' })).toEqual([null]);
  });

  it("places France's overseas departments and Gibraltar by their names, and their codes only where they are no region's", () => {
    expect(route(['Réunion', 'MQ', 'Guadeloupe', 'Gibraltar'], { carriers: ['la-poste'] }).map((label) => label?.slice(-2))).toEqual(['RE', 'MQ', 'GP', 'GI']);
    // Reggio Emilia's province and Yukon.
    expect(route(['CORREGGIO RE'], { destinationCountry: 'IT' })).toEqual(['Correggio, IT']);
    expect(route(['WHITEHORSE, YT'], { destinationCountry: 'CA' })).toEqual(['Whitehorse, CA']);
  });

  it('keeps a town in the province its text writes', () => {
    const sf = { destinationCountry: 'US', carriers: ['sf-express'] };
    // Shengli and Kaiyuan are towns of Shandong and Liaoning.
    expect(placesForEvents(['CN Guangdong Province Shengli Industrial Park Distribution Center', 'CN Henan Province Kaiyuan Service Station'], sf)
      .map((found) => [found?.precision, found?.country])).toEqual([['country', 'CN'], ['country', 'CN']]);
    expect(route(['CN Guangdong Province Hualong Distribution Center', 'CN chekiang Province Jinhua Jindong Distribution Center'], sf))
      .toEqual(['Hualong, CN', 'Jinhua, CN']);
    // Hutang is a town of Zhejiang, and a larger one of Jiangsu.
    expect(placesForEvents(['CN chekiang Province Hutang Service Station'], sf)[0]).toMatchObject({ name: 'Hutang', latitude: 30.075 });
    expect(route(['Santo Domingo Province, Santo Domingo'], { destinationCountry: 'DO' })).toEqual(['Santo Domingo, DO']);
  });

  it("places a carrier's own names for its sites, and a town under a spelling the gazetteer lacks", () => {
    // By the name a carrier gives a hub, on its parcels alone.
    for (const [location, carrier, expected] of [['HUB International', 'fan-courier', 'Arad, RO'], ['HUB KIPROU', 'acs-courier', 'Nicosia, CY'],
      ['KDT ATHINAS', 'elta', 'Athens, GR'], ['HUB MEX', 'estafeta', 'Cuautitlán Izcalli, MX'], ['BARBERA', 'nacex', 'Barberà del Vallès, ES'],
      ['Airport (MKC)', 'freightways-global', 'Auckland, NZ'], ['國際航空郵件科', 'chunghwa-post', 'Taoyuan, TW'], ['Bial Hub', 'blue-dart', 'Bengaluru, IN'],
      ['CDD ESCOBAR', 'correo-argentino', 'Belén de Escobar, AR'], ['Dpd Kerry', 'dpd-ie', 'Farranfore, IE'],
      ['HUB CHRONOPOST VAL D OISE', 'chronopost', "Val-d'Oise, FR"], ['Transit Center KTN GATEWAY', 'j-and-t-my', 'Kota Bharu, MY']] as const) {
      expect(route([location], { carriers: [carrier] }), location).toEqual([expected]);
      expect(route([location]), location).toEqual([null]);
    }
    expect(placesForEvents(['DPD-BE-LUX (196)'], { carriers: ['brt'] })[0]).toMatchObject({ precision: 'country', country: 'BE' });
    // The branch is named by its quarter, then its street, or by its town: neither Belgrano nor Paraná in Brazil.
    expect(placesForEvents(['Monserrat (av Belgrano)', 'Parana (av. Churruarin)'], { carriers: ['andreani'] }))
      .toMatchObject([{ country: 'AR', name: 'Buenos Aires', site: 'Monserrat' }, { country: 'AR', name: 'Paraná' }]);
    // Freightways ends a round's name with its depot's code: no town named Bay in China.
    expect(route(['EXAMPLE TOWN / EXAMPLE BAY (AKLN)'], { carriers: ['post-haste'], destinationCountry: 'NZ' })).toEqual(['Auckland, NZ']);
    // Quarters of a city that carriers write as its town; the Charlestons of other states stay.
    expect(placesForEvents(['Gwinnett Village, GA, US', 'Charleston, NV, US', 'Charleston, SC, US'])).toMatchObject([
      { name: 'Norcross', site: 'Gwinnett Village' }, { name: 'Las Vegas', site: 'Charleston' }, { name: 'Charleston', latitude: 32.776 }]);
    expect(placesForEvents(['Kadıköy', 'Beşiktaş', 'Bakırköy', 'Keçiören'], { destinationCountry: 'TR' })).toMatchObject([
      { name: 'İstanbul', site: 'Kadıköy' }, { name: 'İstanbul', site: 'Beşiktaş' }, { name: 'İstanbul', site: 'Bakırköy' }, { name: 'Ankara', site: 'Keçiören' }]);
    // A county, where the carrier names no town.
    expect(route(['IE,Co Laois'])).toEqual(['Co Laois, IE']);
    // The town of a carrier's own site, not the site's words, wherever in the text they are.
    expect(route(['Dział Obsługi Masowych Nadawców Sortownia Lisi Ogon'], { carriers: ['poczta-polska'] })).toEqual(['Lisi Ogon, PL']);
    expect(route(['Jolarpettai RMS MIX 635851'], { carriers: ['india-post'] })).toEqual(['Jolarpet, IN']);
    // For every carrier: a city in Chinese or Russian, a district in Thai, another spelling, a village.
    expect(route(['东京', '韩国首尔', 'Лос-Анджелес', 'เมืองปทุมธานี, ปทุมธานี', 'RETHIMNO', 'CTP COM. RIVADAVIA', 'dao Erritsø', 'EMC Brucargo, BE']))
      .toEqual(['Tokyo, JP', 'Seoul, KR', 'Los Angeles, US', 'Pathum Thani, TH', 'Rethymno, GR', 'Comodoro Rivadavia, AR', 'Erritsø, DK', 'Machelen, BE']);
    // The towns that share such a name stay: Dongjingcheng in Heilongjiang, Elk Grove in California, Tremblay in Brittany.
    expect(route(['东京城镇'], { destinationCountry: 'CN' })).toEqual(['Dongjingcheng, CN']);
    expect(placesForEvents(['Elk Grove, IL', 'Elk Grove, CA'], { destinationCountry: 'US' })).toMatchObject([{ latitude: 42.004 }, { latitude: 38.409 }]);
    const tremblay = (carrier: string) => placesForEvents(['TREMBLAY'], { carriers: [carrier], destinationCountry: 'FR' })[0];
    expect([tremblay('tnt')?.latitude, tremblay('chronopost')?.latitude]).toEqual([48.98, 48.422]);
  });

  it('places depots a carrier names by a village, a province, an initial or a misspelt town', () => {
    for (const [location, carrier, expected] of [['SoC_SP_Santana', 'spx-br', 'Santana de Parnaíba, BR'], ['Dobra Strykow, Poland', 'ups', 'Dobra, PL'],
      ['dhl hub reinberg', 'jrt', 'Rheinberg, DE'], ['DUCHNÓW (PL)', 'inpost', 'Duchnów, PL'], ['Robakowo', 'dhl', 'Robakowo, PL'],
      ['Wydział Regionalny Logistyki - Sortownia w Ciemnym', 'poczta-polska', 'Ciemne, PL'], ['C.O. SANT BOI', 'ctt-express', 'Sant Boi de Llobregat, ES'],
      ['Centro operacional Pinheiro de Fora', 'ctt', 'Sacavém, PT'], ['Bizkaia', 'dhl', 'Bilbao, ES'], ['Maglod RDC', 'imile', 'Maglód, HU'],
      ['Koege - DK (depot 0051)', 'chronopost', 'Køge, DK'], ['BWI.H', 'js-express', 'Elkridge, US'], ['SAMUTPRAKARN TH', 'fedex', 'Samut Prakan, TH']] as const) {
      expect(route([location], { carriers: [carrier] }), location).toEqual([expected]);
    }
    // InPost's Kowale is by Gdańsk, not the one by Wrocław.
    expect(placesForEvents(['KOWALE (PL)'], { carriers: ['inpost'], destinationCountry: 'PL' })[0]).toMatchObject({ latitude: 54.311 });
    // At the airport the carrier flies to: Clark for the province of Pampanga.
    expect(placesForEvents(['Pampanga, Philippines', 'Changi, Singapore', 'Taoyuan, Taiwan'], { carriers: ['ups'] }))
      .toMatchObject([{ country: 'PH', site: expect.stringContaining('Clark') }, { country: 'SG', site: 'Singapore Changi Airport' }, { country: 'TW', site: expect.stringContaining('Taoyuan') }]);
    // USPS's plant for two counties of Massachusetts, not the town of Essex; Miami's suburb; three misspelt cities.
    expect(route(['MIDDLESEX-ESSEX MA DISTRIBUTION CENTER', 'US, MEDLEY, MIA HUB', 'Mount Hope, ON, Canada', 'FOZHOU Y EMS, CHINA', 'NEUM NSTER DE']))
      .toEqual(['North Reading, US', 'Medley, US', 'Mount Hope, CA', 'Fuzhou, CN', 'Neumünster, DE']);
    expect(placesForEvents(['Cincinati, OH', 'NJacksonville, FL 32218'])).toMatchObject([{ country: 'US', latitude: 39.101 }, { country: 'US', latitude: 30.326 }]);
    // A country alone, where the name tells no more: neither a town in Turkey nor nothing.
    for (const [location, carrier, country] of [['ANT-ANTIOQUIA.HUB', 'imile', 'CO'], ['HERMES DE', 'mondial-relay', 'DE'], ['SORTOWNIA', 'mondial-relay', 'PL'],
      ['DPD DE VINTED (336)', 'brt', 'DE'], ['MACEDONIA, THE FORMER YUGOSLAV REP OF', 'spring-gds', 'MK']] as const) {
      expect(placesForEvents([location], { carriers: [carrier] })[0], location).toMatchObject({ precision: 'country', country });
    }
  });

  it('reads an Indian quarter named with Nagar as no town of Nagar', () => {
    const india = { destinationCountry: 'IN', carriers: ['blue-dart'] };
    expect(route(['Laxman Nagar Hub', 'Krishna Nagar HO', 'A B Nagar', 'A.B. Nagar Hub'], india)).toEqual([null, null, null, null]);
    // But where Blue Dart has a branch in one, its city.
    expect(route(['Anna Nagar', 'Transport Nagar'], india)).toEqual(['Chennai, IN', 'Lucknow, IN']);
    expect(route(['Nagar', 'Kanpur Nagar', 'Ulhas Nagar', 'Ulhas Nagar Hub', 'Rudrapur Udham Singh Nagar'], india))
      .toEqual(['Nagar, IN', 'Kanpur, IN', 'Ulhasnagar, IN', 'Ulhasnagar, IN', 'Rudrapur, IN']);
  });

  it("reads no town in an Indian company's name that opens with a small one's", () => {
    const india = { destinationCountry: 'IN', carriers: ['blue-dart'] };
    expect(route(['Silvassa Polymers Ltd', 'Manesar Industries Private Limited', 'Silvassa Corp'], india)).toEqual([null, null, null]);
    expect(route(['Silvassa', 'Silvassa Industrial Estate', 'Pune Technologies Ltd'], india)).toEqual(['Silvassa, IN', 'Silvassa, IN', 'Pune, IN']);
    // A Chinese company's name opens with the town it is registered in.
    expect(route(['Haining Example Trading Co Ltd'], { destinationCountry: 'DE', carriers: ['four-px'] })).toEqual(['Haining, CN']);
  });

  it("places 4PX's Nancheng in Dongguan and San Andrés by Buenos Aires on a parcel to Argentina", () => {
    expect(route(['Nancheng'], { destinationCountry: 'FR', carriers: ['four-px'] })).toEqual(['Dongguan, CN']);
    // A post it hands parcels to repeats its rows, beside its own.
    expect(route(['Nancheng', 'LANGLEY HWDC'], { destinationCountry: 'GB', carriers: ['four-px', 'royal-mail'] })[0]).toBe('Dongguan, CN');
    expect(route(['Nancheng'], { destinationCountry: 'CN' })).toEqual(['Nancheng, CN']);
    expect(placesForEvents(['SAN ANDRES', 'Buenos Aires, Buenos Aires'], { destinationCountry: 'AR', carriers: ['mailamericas'] })[0])
      .toMatchObject({ country: 'AR', name: 'San Andrés' });
  });

  it("places MailAmericas's Santa Anita in Lima and NACEX's shortened Vila Nova de Gaia", () => {
    expect(placesForEvents(['Santa Anita', 'Lima, PE'], { destinationCountry: 'PE', carriers: ['mailamericas'] })[0])
      .toMatchObject({ country: 'PE', name: 'Santa Anita', latitude: -12.049 });
    expect(route(['VILA NOVA DE G.'], { destinationCountry: 'PT', carriers: ['nacex'] })).toEqual(['Vila Nova de Gaia, PT']);
  });

  it("places a carrier's own site by its whole name on that carrier's parcels", () => {
    expect(route(['Planta Logistica Postal', 'Chuy'], { destinationCountry: 'UY', carriers: ['correo-uruguayo'] })).toEqual(['Pando, UY', 'Chuy, UY']);
    expect(route(['Palau - solità i Plegamans'], { carriers: ['mondial-relay'] })).toEqual(['Palau-solità i Plegamans, ES']);
    expect(route(['Malmö Brevterminal'], { carriers: ['postnord'] })).toEqual(['Malmö, SE']);
  });

  it("takes a carrier's countries and hubs from the catalog", () => {
    expect(route(['Dintikon'], { carriers: ['swiss-post'] })).toEqual(['Dintikon, CH']);
    // Royal Mail is British, whatever clock its scans keep: Langley by Heathrow, not Langley in Canada.
    expect(route(['Norwich MC', 'LANGLEY', 'Roissy'], { carriers: ['royal-mail'] })).toEqual(['Norwich, GB', 'Langley, GB', 'Roissy, FR']);
    expect(placesForEvents(['Rothenburg, CH', 'Buchs, CH'], { carriers: ['dpd'] })[1]).toMatchObject({ latitude: 47.452, longitude: 8.43 });
    // Andreani's tracker reads Argentina's branches, though its company is in Brazil too, where the names are towns as well.
    expect(route(['RIO GRANDE', 'PARANA (AV. CHURRUARIN)', 'Flores (Receptoría)', 'VICENTE LOPEZ (AV MAIPU)'], { carriers: ['andreani'] }))
      .toEqual(['Río Grande, AR', 'Paraná, AR', 'Flores, AR', 'Vicente López, AR']);
    // A carrier the catalog does not know adds nothing.
    expect(route(['Dintikon'], { carriers: ['example-carrier'] })).toEqual([null]);
  });

  it('gives a namesake far off the way of the parcel no place', () => {
    const royalMail = { carriers: ['royal-mail'] };
    // The mail centre for Cornwall is not in Cornwall, Ontario, and the next scan is not in Nova Scotia after it.
    expect(route(['Plymouth MC', 'Cornwall MC', 'Truro DO'], royalMail)).toEqual(['Plymouth, GB', null, 'Truro, GB']);
    expect(route(['FR', 'Cornwall', 'GB'])).toEqual(['France, FR', null, 'United Kingdom, GB']);
    // Where the scans stop there is no way to be off, only a distance: a name several towns share is not enough.
    expect(route(['Plymouth MC', 'Cornwall MC'], royalMail)).toEqual(['Plymouth, GB', null]);
    expect(route(['Mount Vernon MC'], royalMail)).toEqual([null]);
    // Nor a Royal Mail office the gazetteer lacks, on a parcel from the United States, where Castle is a town.
    expect(route(['Bell, CA', 'Birmingham MC', 'Castle Example DO'], { destinationCountry: 'GB', carriers: ['royal-mail', 'apc-postal-logistics'] }))
      .toEqual(['Bell, US', 'Birmingham, GB', null]);
    // Nor FedEx's Japanese station by Narita, which another name of a town in China resembles.
    expect(route(['SANBU-GUN SHIBAYAMA-MACHI JP', 'MEMPHIS, TN'], { destinationCountry: 'US', carriers: ['fedex'] })).toEqual([null, 'Memphis, US']);
    expect(place('SANBU-GUN SHIBAYAMA-MACHI JP')).toMatchObject({ country: 'JP', precision: 'country' });
    // An old name that is all of the text, before its state's letters, is the town's: Haryana's are Croatia's.
    expect(route(['GURGAON HR', 'BOMBAY MH', 'PEKING BJ', 'PRISHTINA RS'], { destinationCountry: 'GB' })).toEqual(['Gurugram, IN', 'Mumbai, IN', 'Beijing, CN', 'Pristina, XK']);
    // Its own text, the destination or a scan nearby keeps the town.
    expect(route(['Plymouth MC', 'Cornwall, ON'], royalMail)).toEqual(['Plymouth, GB', 'Cornwall, CA']);
    expect(route(['Plymouth MC', 'Cornwall'], { ...royalMail, destinationCountry: 'CA' })).toEqual(['Plymouth, GB', 'Cornwall, CA']);
    expect(route(['Heathrow', 'Mississauga', 'Cornwall'], royalMail)).toEqual(['Heathrow, GB', 'Mississauga, CA', 'Cornwall, CA']);
    // So does a name no other town has, or a world city's.
    expect(route(['Xiaoshan District'], { carriers: ['ecoscooting'] })).toEqual(['Xiaoshan, CN']);
    expect(route(['Heathrow', 'Chicago'], royalMail)).toEqual(['Heathrow, GB', 'Chicago, US']);
    // A hub on the way is no detour, and a parcel nothing is known about keeps what its scans say.
    expect(route(['Shenzhen', 'Liège', 'Paris'], { carriers: ['la-poste'] })).toEqual(['Shenzhen, CN', 'Liège, BE', 'Paris, FR']);
    expect(route(['Mount Pleasant'])).toEqual(['Mount Pleasant, US']);
  });

  it('tells towns of one name in one country apart by the scans around them', () => {
    const royalMail = { carriers: ['royal-mail'] };
    const kennington = (locations: string[]) => placesForEvents(locations, royalMail)[locations.indexOf('Kennington DO')];
    // In London between London's scans, in Kent by Ashford.
    expect(kennington(['Croydon MC', 'Kennington DO', 'Mount Pleasant MC'])).toMatchObject({ country: 'GB', name: 'Kennington', latitude: 51.488 });
    expect(kennington(['Ashford DO', 'Kennington DO'])).toMatchObject({ country: 'GB', name: 'Kennington', latitude: 51.167 });
    // With nothing around to tell, neither.
    expect(kennington(['Kennington DO'])).toBeNull();
    expect(locatePlace('Kennington DO', { ...royalMail, countries: ['GB'] })).toBeNull();
  });

  it('tells two towns a hyphen joins in a facility name apart by the scans around it', () => {
    const usps = { destinationCountry: 'US', carriers: ['usps'] };
    const site = 'ALBANY-BUFFALO NY DISTRIBUTION CENTER';
    const facility = (locations: string[]) => placesForEvents(locations, usps)[locations.indexOf(site)];
    expect(facility(['BUFFALO, NY 14202', site])).toMatchObject({ country: 'US', name: 'Buffalo' });
    expect(facility(['ALBANY, NY 12207', site])).toMatchObject({ country: 'US', name: 'Albany' });
    expect(facility([site])).toBeNull();
    // A town whose name has a hyphen stays one town.
    expect(placesForEvents(['WINSTON-SALEM NC DISTRIBUTION CENTER'], usps)[0]).toMatchObject({ name: 'Winston-Salem' });
  });

  it('reads the last scan of a world city by the clock the carrier states for it', () => {
    const last = (location: string, offset: string) => placesForEvents(['South Hackensack NJ, 07606', location],
      { carrierCountries: ['US'], destinationCountry: 'FR', times: ['2026-01-05T08:52:11-05:00', `2026-01-08T09:36:56${offset}`] })[1];
    expect(last('AMSTERDAM', '+01:00')).toMatchObject({ country: 'NL', name: 'Amsterdam' });
    // One the clock of its American namesake fits stays there, and one offset for every scan says nothing.
    expect(last('AMSTERDAM', '-05:00')).toMatchObject({ country: 'US' });
  });

  it('keeps a world city in its own country when a namesake would take it off the way', () => {
    // A Ukrainian parcel flown to the United States leaves from Warsaw and Paris, not from their American namesakes.
    for (const options of [{ destinationCountry: 'US', carriers: ['gofo', 'nova-poshta'] }, { carriers: ['nova-poshta'] }]) {
      expect(route(['Lviv', 'Warsaw', 'New York'], options)).toEqual(['Lviv, UA', 'Warsaw, PL', 'New York, US']);
      expect(route(['Lviv', 'Warsaw', 'Warsaw', 'New York'], options)).toEqual(['Lviv, UA', 'Warsaw, PL', 'Warsaw, PL', 'New York, US']);
      expect(route(['Lviv', 'Paris', 'New York'], options)).toEqual(['Lviv, UA', 'Paris, FR', 'New York, US']);
    }
    // A namesake on the way stays, and so does a town the parcel's country holds that no larger one outweighs.
    expect(route(['Dallas, TX', 'Paris', 'Memphis, TN'], { destinationCountry: 'US' })).toEqual(['Dallas, US', 'Paris, US', 'Memphis, US']);
    expect(route(['Toronto, ON', 'London', 'Windsor, ON'], { destinationCountry: 'CA' })).toEqual(['Toronto, CA', 'London, CA', 'Windsor, CA']);
    expect(route(['ORLEANS'])).toEqual(['Orléans, CA']);
    expect(route(['ORLEANS', 'Tours'], { carriers: ['yunexpress'] })).toEqual(['Orléans, FR', 'Tours, FR']);
    expect(route(['Paris', 'ORLEANS', 'Tours'], { carriers: ['yunexpress'] })).toEqual(['Paris, FR', 'Orléans, FR', 'Tours, FR']);
    expect(route(['Lausanne', 'Chavannes', 'Daillens Centre Colis'])).toEqual(['Lausanne, CH', 'Chavannes, CH', 'Daillens, CH']);
    expect(route(['CH', 'Chavannes', 'Daillens Centre Colis', 'CH'], { destinationCountry: 'CH', carriers: ['swiss-post'] }))
      .toEqual(['Switzerland, CH', 'Chavannes, CH', 'Daillens, CH', 'Switzerland, CH']);
  });

  it('tells a country\'s towns of one name apart by the offset the carrier states for each scan', () => {
    const towns = (locations: string[], offsets: string[]) => placesForEvents(locations, {
      destinationCountry: 'US', times: offsets.map((offset, day) => `2026-10-2${day}T08:00:00${offset}`),
    }).map((place) => place && [placeTimeZone(place), Math.round(place.longitude)]);
    // A Lincoln at -04:00 after Boston is not Nebraska's, when the parcel's other towns keep their own offsets.
    expect(towns(['Omaha, USA', 'Boston, USA', 'Lincoln, USA'], ['-05:00', '-04:00', '-04:00'])?.[2])
      .toEqual(['America/New_York', -71]);
    // A carrier stating one offset everywhere tells nothing.
    expect(towns(['Omaha, USA', 'Boston, USA', 'Lincoln, USA'], ['-04:00', '-04:00', '-04:00'])?.[2])
      .toEqual(['America/Chicago', -97]);
    // Part of Florida keeps Central time, so a town there keeps either offset.
    for (const offset of ['-05:00', '-04:00']) {
      expect(towns(['Boston, USA', 'Mobile, USA', 'Marianna, USA'], ['-04:00', '-05:00', offset])?.[2]).toEqual(['America/Chicago', -85]);
    }
    // A town whose state or postcode the text writes is in that state, whatever the clock.
    expect(towns(['Omaha, USA', 'Boston, USA', 'HOUSTON, TX 77002'], ['-05:00', '-04:00', '-04:00'])?.[2]).toEqual(['America/Chicago', -95]);
    expect(towns(['TORONTO, ON', 'VANCOUVER, BC', 'RICHMOND, BC'], ['-04:00', '-07:00', '-04:00'])?.[2]).toEqual(['America/Vancouver', -123]);
  });

  it('gives a town one name on a parcel, however its scans spell it', () => {
    expect(route(['Aparecida de Goiania - GO', 'Aparecida de Goiânia - GO', 'APARECIDA DE GOIANIA - GO'], { destinationCountry: 'BR' }))
      .toEqual(Array(3).fill('Aparecida de Goiânia, BR'));
    expect(route(['Bogota, Colombia', 'Bogotá, Colombia'])).toEqual(['Bogotá, CO', 'Bogotá, CO']);
    // Two names of one town: the gazetteer's.
    expect(route(['Warsaw, PL', 'Warszawa, PL', 'Warszawa, PL'])).toEqual(Array(3).fill('Warsaw, PL'));
    expect(route(['ShenZhen, CN', 'ShenZhen, CN', 'SHENZHEN, CN'])).toEqual(Array(3).fill('Shenzhen, CN'));
    expect(route(['Warszawa, PL', 'Warszawa, PL'])).toEqual(Array(2).fill('Warszawa, PL'));
    // Two towns of one name each keep theirs.
    expect(route(['Neuenstein, Germany', 'Öhringen, Germany'])).toEqual(['Neuenstein, DE', 'Öhringen, DE']);
  });

  it("reads a town in a shop's name only near the towns around it", () => {
    expect(route(['Milano', 'STAZIONE DI SERVIZIO TAMOIL'], { carriers: ['poste-italiane'], destinationCountry: 'IT' })).toEqual(['Milano, IT', null]);
    // Nor near the hamlet called Stazione: those words say what kind of shop it is.
    expect(route(['Prato', 'STAZIONE DI SERVIZIO TAMOIL'], { carriers: ['poste-italiane'], destinationCountry: 'IT' })).toEqual(['Prato, IT', null]);
    // With no shop's name after it, Bar is the port in Montenegro.
    expect(route(['Bar, ME', 'BAR, MNE', 'Bar 85000', 'Bari'], { carriers: ['poste-italiane'], destinationCountry: 'IT' })).toEqual(['Bar, ME', 'Bar, ME', 'Bar, ME', 'Bari, IT']);
    expect(route(['Milano', 'BAR VITERBO'], { carriers: ['poste-italiane'], destinationCountry: 'IT' })).toEqual(['Milano, IT', null]);
    expect(route(['High Street (12) Post Office', 'Heathrow'], { carriers: ['royal-mail'], destinationCountry: 'GB' })).toEqual([null, 'Heathrow, GB']);
    // By the town the parcel came from, and the town alone.
    expect(route(['Milano', 'EDICOLA MONZA CENTRO'], { carriers: ['poste-italiane'], destinationCountry: 'IT' })).toEqual(['Milano, IT', 'Monza, IT']);
    expect(route(['Milano', 'Viterbo, IT'], { carriers: ['poste-italiane'], destinationCountry: 'IT' })).toEqual(['Milano, IT', 'Viterbo, IT']);
  });

  it('gives a lone notice filed in a far country, between scans of another, no place', () => {
    const scans = (list: [string, string, string][], destinationCountry: string | null = null) => route(list.map(([location]) => location), {
      stages: list.map(([, stage]) => stage), times: list.map(([, , time]) => `2026-01-${time}:00Z`), carriers: ['shouwu'], destinationCountry });
    // Import customs opened in Chicago while the parcel waits in China, and a label made in Berlin.
    expect(scans([['Shenzhen', 'in_transit', '05T08:00'], ['Chicago, IL', 'customs', '05T20:00'], ['Shenzhen', 'in_transit', '06T03:00'], ['Chicago, IL', 'in_transit', '10T03:00']]))
      .toEqual(['Shenzhen, CN', null, 'Shenzhen, CN', 'Chicago, US']);
    expect(scans([['Shenzhen', 'in_transit', '05T08:00'], ['Berlin', 'in_transit', '05T13:00'], ['Shenzhen', 'in_transit', '06T10:00']], 'DE'))
      .toEqual(['Shenzhen, CN', null, 'Shenzhen, CN']);
    // A departure from the country it left, told after it landed and moved on.
    expect(scans([['Miami, FL, US', 'in_transit', '05T08:00'], ['São Paulo, Brazil', 'in_transit', '07T08:00'], ['Campinas, Brazil', 'in_transit', '08T08:00'],
      ['Miami, FL, US', 'in_transit', '08T10:00'], ['Campinas, Brazil', 'in_transit', '09T08:00']]).map((found) => found?.slice(-2))).toEqual(['US', 'BR', 'BR', undefined, 'BR']);
    // The export customs of the country it left, on a parcel that has arrived.
    expect(scans([['Shenzhen', 'in_transit', '05T08:00'], ['Chicago, IL', 'in_transit', '08T08:00'], ['Shenzhen', 'customs', '08T20:00']], 'US'))
      .toEqual(['Shenzhen, CN', 'Chicago, US', null]);
    // A courier has the parcel; a country it neither goes to nor comes from is a hub on the way; so are two scans there.
    expect(scans([['Shenzhen', 'in_transit', '05T08:00'], ['Berlin', 'out_for_delivery', '06T13:00'], ['Shenzhen', 'in_transit', '08T07:00']], 'DE')[1]).toBe('Berlin, DE');
    expect(scans([['Shenzhen', 'in_transit', '05T08:00'], ['Seoul', 'in_transit', '06T13:00'], ['Shenzhen', 'in_transit', '08T07:00']], 'US')[1]).toBe('Seoul, KR');
    expect(scans([['Shenzhen', 'in_transit', '05T08:00'], ['Berlin', 'in_transit', '06T13:00'], ['Berlin', 'in_transit', '06T19:00'], ['Shenzhen', 'in_transit', '08T10:00']], 'DE')[1]).toBe('Berlin, DE');
  });

  it('gives paperwork filed away from the parcel no place', () => {
    const scans = (list: [string, string, string][]) => route(list.map(([location]) => location), {
      stages: list.map(([, stage]) => stage),
      times: list.map(([, , time]) => time),
    });
    const hongKong = 'HONG KONG - HONG KONG SAR, CHINA';
    const basel = 'BASEL - SWITZERLAND';
    // The destination's customs office clears the parcel while it is still being sorted in Hong Kong.
    expect(scans([[hongKong, 'in_transit', '2026-01-05T11:47:00Z'], [basel, 'customs', '2026-01-05T15:53:00Z']]))
      .toEqual(['Hong Kong, HK', null]);
    expect(scans([[hongKong, 'in_transit', '2026-01-05T11:47:00Z'], [basel, 'customs', '2026-01-05T15:53:00Z'],
      [hongKong, 'in_transit', '2026-01-05T16:18:00Z'], ['BAHRAIN - BAHRAIN', 'in_transit', '2026-01-06T08:27:00Z']]))
      .toEqual(['Hong Kong, HK', null, 'Hong Kong, HK', 'Bahrain, BH']);
    expect(route([hongKong, basel, hongKong])).toEqual(['Hong Kong, HK', 'Basel, CH', 'Hong Kong, HK']);
    // Once the parcel has had time to get there, the clearance is where it is; a clock without its offset proves nothing.
    expect(scans([[hongKong, 'in_transit', '2026-01-05T11:47:00Z'], ['LEIPZIG - GERMANY', 'in_transit', '2026-01-06T08:00:00Z'],
      [basel, 'customs', '2026-01-06T20:00:00Z'], [basel, 'in_transit', '2026-01-06T22:00:00Z']]))
      .toEqual(['Hong Kong, HK', 'Leipzig, DE', 'Basel, CH', 'Basel, CH']);
    expect(scans([[hongKong, 'in_transit', '2026-01-05T11:47:00'], [basel, 'customs', '2026-01-05T15:53:00']]))
      .toEqual(['Hong Kong, HK', 'Basel, CH']);
    // A status of the destination's customs, filed as onward transit between two scans in Istanbul: each leg fits a clock two hours
    // off, the way there and back does not.
    const istanbul = 'ISTANBUL - TURKEY';
    const there = (back: string) => scans([[istanbul, 'accepted', '2026-01-05T14:20:00Z'], ['PARIS - FRANCE', 'in_transit', '2026-01-05T14:50:00Z'],
      [istanbul, 'in_transit', back], ['PARIS - FRANCE', 'in_transit', '2026-01-06T09:00:00Z']]);
    expect(there('2026-01-05T16:35:00Z')).toEqual(['Istanbul, TR', null, 'Istanbul, TR', 'Paris, FR']);
    // So is a lone one the parcel would have flown to and back from in a day, before it flies there. A depot across a border can
    // see a parcel sent astray twice, and a sorted parcel, several scans in Paris, was there.
    expect(there('2026-01-06T07:35:00Z')).toEqual(['Istanbul, TR', null, 'Istanbul, TR', 'Paris, FR']);
    expect(scans([['Utrecht', 'in_transit', '2026-01-05T04:00:00Z'], ['Liège', 'in_transit', '2026-01-05T20:00:00Z'],
      ['Utrecht', 'in_transit', '2026-01-06T04:00:00Z'], ['Liège', 'in_transit', '2026-01-06T20:00:00Z']]))
      .toEqual(['Utrecht, NL', 'Liège, BE', 'Utrecht, NL', 'Liège, BE']);
    expect(scans([[istanbul, 'accepted', '2026-01-05T14:20:00Z'], ['PARIS - FRANCE', 'in_transit', '2026-01-05T22:00:00Z'],
      ['PARIS - FRANCE', 'in_transit', '2026-01-06T02:00:00Z'], [istanbul, 'in_transit', '2026-01-06T12:00:00Z'], ['PARIS - FRANCE', 'in_transit', '2026-01-07T09:00:00Z']]))
      .toEqual(['Istanbul, TR', 'Paris, FR', 'Paris, FR', 'Istanbul, TR', 'Paris, FR']);
    // A customs entry lodged ahead of the flight, in the town it lands in.
    expect(scans([['Miami, FL, US', 'in_transit', '2026-01-05T22:20:00Z'], ['São Paulo, Brazil', 'in_transit', '2026-01-06T16:51:00Z'], ['Miami, FL, US', 'in_transit', '2026-01-07T00:27:00Z'],
      ['São Paulo, Brazil', 'in_transit', '2026-01-07T08:28:00Z']]).map((found) => found?.slice(-2))).toEqual(['US', undefined, 'US', 'BR']);
    // A label made at the office of the courier that delivers, between scans that name only the country the parcel is in.
    expect(scans([['China, Transit Center', 'in_transit', '2026-01-05T08:05:00Z'], ['Linden, NJ', 'registered', '2026-01-05T08:06:00Z'],
      ['China, Transit Center', 'in_transit', '2026-01-06T00:00:00Z'], ['Linden, NJ', 'in_transit', '2026-01-16T21:00:00Z']]))
      .toEqual(['China, CN', null, 'China, CN', 'Linden, US']);
    // The label of the courier that will deliver, while the parcel is on its way to that country. Where it goes elsewhere, it can start there.
    const labelled = (destinationCountry: string | null, label: string | null = '2026-01-05T08:06:00Z') =>
      route(['Linden, NJ', '广州', 'Shenzhen'], { stages: ['registered', 'accepted', 'in_transit'],
        times: [label, '2026-01-07T08:00:00Z', '2026-01-08T08:00:00Z'], destinationCountry });
    expect(labelled('US')).toEqual([null, 'Guangzhou, CN', 'Shenzhen, CN']);
    expect(labelled('CA')).toEqual(['Linden, US', 'Guangzhou, CN', 'Shenzhen, CN']);
    expect(labelled(null)).toEqual(['Linden, US', 'Guangzhou, CN', 'Shenzhen, CN']);
    // Read without its time, to date it, it keeps the office whose clock it is on.
    expect(labelled('US', null)).toEqual(['Linden, US', 'Guangzhou, CN', 'Shenzhen, CN']);
    // An import released by a central office the parcel never went to.
    expect(scans([['Barcelona, BC, ES', 'in_transit', '2026-01-05T15:51:00Z'], ['Madrid, MD, ES', 'customs', '2026-01-07T11:07:00Z'],
      ['Barcelona, BC, ES', 'in_transit', '2026-01-08T18:02:00Z']])).toEqual(['Barcelona, ES', null, 'Barcelona, ES']);
    // The delivering carrier registers the parcel, and misses it, before it has crossed.
    expect(scans([['FR', 'registered', '2026-01-05T11:09:00Z'], ['LONDON - UNITED KINGDOM', 'accepted', '2026-01-07T07:49:00Z'],
      ['FR', 'pending', '2026-01-07T11:52:00Z'], ['AMSTERDAM - NETHERLANDS', 'in_transit', '2026-01-08T07:27:00Z'],
      ['FR', 'delivered', '2026-01-10T14:32:00Z']]))
      .toEqual([null, 'London, GB', null, 'Amsterdam, NL', 'France, FR']);
    expect(scans([['Germany', 'registered', '2026-01-05T10:05:00Z'], ['Shanghai, China', 'accepted', '2026-01-05T10:05:56Z']]))
      .toEqual([null, 'Shanghai, CN']);
    // A label created where the parcel sets off stays, and so does a hub only a country names on its way.
    expect(scans([['Poland', 'registered', '2026-01-05T21:25:00Z'], ['Warsaw', 'accepted', '2026-01-07T09:00:00Z'],
      ['Berlin', 'in_transit', '2026-01-08T09:00:00Z']])).toEqual(['Poland, PL', 'Warsaw, PL', 'Berlin, DE']);
    expect(scans([['Poland', 'registered', '2026-01-05T21:25:00Z'], ['Strasbourg', 'accepted', '2026-01-07T09:00:00Z'],
      ['Berlin', 'in_transit', '2026-01-08T09:00:00Z'], ['Warsaw', 'delivered', '2026-01-09T09:00:00Z']]))
      .toEqual([null, 'Strasbourg, FR', 'Berlin, DE', 'Warsaw, PL']);
    expect(scans([['Shenzhen', 'in_transit', '2026-01-05T10:00:00Z'], ['Hong Kong International Hub', 'in_transit', '2026-01-06T21:04:00Z'],
      ['Leipzig', 'in_transit', '2026-01-07T09:00:00Z']])).toEqual(['Shenzhen, CN', 'Hong Kong, HK', 'Leipzig, DE']);
    // A registration in the country a provider names alone, while the parcel is still being handled at origin.
    expect(scans([['Shenzhen', 'accepted', '2026-01-05T10:00:00Z'], ['Guangzhou', 'in_transit', '2026-01-05T20:00:00Z'],
      ['DE', 'registered', '2026-01-06T06:05:00Z']])).toEqual(['Shenzhen, CN', 'Guangzhou, CN', null]);
    expect(scans([['Frankfurt', 'in_transit', '2026-01-05T10:00:00Z'], ['DE', 'registered', '2026-01-05T12:00:00Z']]))
      .toEqual(['Frankfurt, DE', 'Germany, DE']);
    // The US hub that will take the parcel in records it while the line has it in China, whose own scans name no place.
    const hub = 'Grapevine, TX, US';
    const flownIn = (list: [string | null, string][], carriers: string[]) => route(list.map(([location]) => location), {
      stages: list.map(([, stage]) => stage), times: list.map((_, index) => `2026-01-${10 + index}T12:00:00Z`), destinationCountry: 'US', carriers });
    const line: [string | null, string][] = [[null, 'registered'], [hub, 'registered'], [null, 'accepted'], [null, 'in_transit'], [hub, 'in_transit']];
    expect(flownIn(line, ['ywe', 'yanwen'])).toEqual([null, null, null, null, 'Grapevine, US']);
    expect(flownIn(line, ['ywe'])).toEqual([null, 'Grapevine, US', null, null, 'Grapevine, US']);
    expect(flownIn([[hub, 'registered'], [hub, 'accepted'], [null, 'in_transit']], ['ywe', 'yanwen'])).toEqual(['Grapevine, US', 'Grapevine, US', null]);
  });

  it('gives an announcement where the parcel goes no place until it is there', () => {
    const scans = (list: [string | null, string][], destinationCountry: string | null = 'BR', carriers: string[] = []) => route(list.map(([location]) => location), {
      stages: list.map(([, stage]) => stage), times: list.map((_, index) => `2026-01-${10 + index}T12:00:00Z`), destinationCountry, carriers });
    // The delivering carrier's customs notice is the newest scan of a parcel still in China. Once a scan handles the parcel there, it was there.
    const abroad: [string, string][] = [['Dongguan', 'in_transit'], ['Valinhos, SP, BR', 'registered']];
    expect(scans(abroad)).toEqual(['Dongguan, CN', null]);
    expect(scans([...abroad, ['Valinhos, SP, BR', 'customs']])).toEqual(['Dongguan, CN', null, 'Valinhos, BR']);
    expect(scans([...abroad, ['Valinhos, SP, BR', 'in_transit']]).at(-1)).toBe('Valinhos, BR');
    expect(scans(abroad, null)).toEqual(['Dongguan, CN', 'Valinhos, BR']);
    // Registered in two countries: the parcel comes from the one it doesn't go to.
    expect(scans([['NJ, US', 'registered'], ['Shenzhen', 'registered']], 'US')).toEqual([null, 'Shenzhen, CN']);
    // A line from China registers it without a place, its partner in the destination's country. "Tracking added" is a follower's row.
    expect(scans([[null, 'registered'], ['Belgium', 'registered']], 'BE', ['yunexpress'])).toEqual([null, null]);
    expect(scans([[null, 'registered'], ['Belgium', 'registered']], 'BE', ['bpost'])).toEqual([null, 'Belgium, BE']);
    expect(scans([[null, 'pending'], ['Castle Douglas, GB', 'registered']], 'GB', ['yunexpress'])).toEqual([null, 'Castle Douglas, GB']);
    // A true start at home stays, and so does the only scan.
    expect(scans([['Valinhos, SP, BR', 'registered'], ['Valinhos, SP, BR', 'accepted']])).toEqual(['Valinhos, BR', 'Valinhos, BR']);
    expect(scans([['Valinhos, SP, BR', 'registered']])).toEqual(['Valinhos, BR']);
    // The first carrier copies the announcement as a step on the way.
    const copied = (time: string) => route(['Ningbo', 'Chullora NSW', 'Chullora NSW'], { stages: ['accepted', 'registered', 'in_transit'],
      times: ['2026-01-10T12:00:00Z', '2026-01-11T14:52:00Z', time], destinationCountry: 'AU' });
    expect(copied('2026-01-11T14:52:00Z')).toEqual(['Ningbo, CN', null, null]);
    expect(copied('2026-01-11T18:52:00Z').at(-1)).toBe('Chullora, AU');
  });

  it('gives a lone scan that names a far country alone, between two of another, no place', () => {
    const scans = (list: [string, string][], destinationCountry: string | null = null) => route(list.map(([location]) => location), {
      stages: list.map(() => 'in_transit'), times: list.map(([, time]) => `2026-01-${time}:00Z`), destinationCountry });
    // Canada's customs approves the data while the parcel waits for its flight.
    expect(scans([['China', '05T08:00'], ['Canada', '06T18:00'], ['China', '08T09:00'], ['Canada', '09T20:00']])).toEqual(['China, CN', null, 'China, CN', 'Canada, CA']);
    expect(scans([['Hong Kong', '05T08:00'], ['US', '06T18:00'], ['China', '06T22:00']], 'US')).toEqual(['Hong Kong, HK', null, 'China, CN']);
    // Two scans there, a week, a country next door or one it doesn't go to: the parcel can have been there.
    expect(scans([['China', '05T08:00'], ['Canada', '06T18:00'], ['Canada', '07T18:00'], ['China', '08T09:00'], ['Canada', '09T20:00']])[1]).toBe('Canada, CA');
    expect(scans([['China', '05T08:00'], ['Canada', '08T18:00'], ['China', '13T09:00'], ['Canada', '14T20:00']])[1]).toBe('Canada, CA');
    expect(scans([['Netherlands', '05T08:00'], ['Germany', '06T18:00'], ['Netherlands', '07T09:00'], ['Germany', '09T20:00']])[1]).toBe('Germany, DE');
    expect(scans([['China', '05T08:00'], ['Canada', '06T18:00'], ['China', '08T09:00']], 'GB')[1]).toBe('Canada, CA');
    // The parcel comes back to the country it started in.
    expect(scans([['China', '05T08:00'], ['US', '08T18:00'], ['China', '10T09:00'], ['US', '12T09:00']], 'US')).toEqual(['China, CN', null, 'China, CN', 'United States of America, US']);
  });

  it('names a code by the city its airport serves, not the town it lies in', () => {
    expect(route(['PVG', 'SHA'], { destinationCountry: 'CN' })).toEqual(['Shanghai, CN', 'Shanghai, CN']);
    expect(route(['LGG', 'BRU'], { destinationCountry: 'BE' })).toEqual(['Liège, BE', 'Brussels, BE']);
    expect(route(['LEJ', 'FRA'], { destinationCountry: 'DE' })).toEqual(['Leipzig, DE', 'Frankfurt am Main, DE']);
    expect(route(['Paris, France', 'TLS'], { destinationCountry: 'FR' })).toEqual(['Paris, FR', 'Toulouse, FR']);
    expect(route(['Pudong'], { destinationCountry: 'CN' })).toEqual(['Pudong, CN']);
  });

  it('gives a handling scan the parcel could not have been at no place', () => {
    const scans = (list: [string, string, string][], destinationCountry?: string) => placesForEvents(list.map(([location]) => location), {
      stages: list.map(([, stage]) => stage), times: list.map(([, , time]) => time), destinationCountry,
    }).map((found) => found && `${found.name}, ${found.country}`);
    // A clearance update at the destination, staged as a step on the way.
    expect(scans([['LEIPZIG - GERMANY', 'in_transit', '2026-01-05T20:00:00Z'], ['MEXICO CITY - MEXICO', 'in_transit', '2026-01-05T22:00:00Z'],
      ['LEIPZIG - GERMANY', 'in_transit', '2026-01-06T01:00:00Z'], ['MEXICO CITY - MEXICO', 'in_transit', '2026-01-07T09:00:00Z']], 'MX'))
      .toEqual(['Leipzig, DE', null, 'Leipzig, DE', 'Mexico City, MX']);
    // Several notices where the parcel goes, while it is still in China.
    expect(scans([['Los Angeles, CA', 'in_transit', '2026-01-05T08:00:00Z'], ['Los Angeles, CA', 'in_transit', '2026-01-05T08:30:00Z'],
      ['Shenzhen, China', 'accepted', '2026-01-05T09:00:00Z'], ['Los Angeles, CA', 'in_transit', '2026-01-08T09:00:00Z']], 'US'))
      .toEqual([null, null, 'Shenzhen, CN', 'Los Angeles, US']);
    // The delivery is assigned to the depot in Montreal before the parcel is sorted in Toronto and sent there.
    const assigned = (sorted: string, last = 'Montreal', stage = 'in_transit') => scans([['Toronto', 'in_transit', '2026-01-05T21:00:00Z'],
      ['Montreal', stage, '2026-01-06T01:00:00Z'], ['Toronto', 'in_transit', sorted], [last, 'in_transit', '2026-01-08T03:00:00Z']], 'CA').map((found) => found?.split(',')[0]);
    expect(assigned('2026-01-06T03:00:00Z')).toEqual(['Toronto', undefined, 'Toronto', 'Montreal']);
    // With the time for a lorry to go there and back, or no later scan there, it can have been sent astray.
    expect(assigned('2026-01-06T22:00:00Z')).toEqual(['Toronto', 'Montreal', 'Toronto', 'Montreal']);
    expect(assigned('2026-01-06T03:00:00Z', 'Ottawa')).toEqual(['Toronto', 'Montreal', 'Toronto', 'Ottawa']);
    // Nor what a courier does there, nor scans that only have their day.
    expect(assigned('2026-01-06T03:00:00Z', 'Montreal', 'ready_for_pickup')).toEqual(['Toronto', 'Montreal', 'Toronto', 'Montreal']);
    expect(scans([['Toronto', 'in_transit', '2026-01-06T00:00:00Z'], ['Montreal', 'in_transit', '2026-01-06T00:00:00Z'], ['Toronto', 'in_transit', '2026-01-06T00:00:00Z'],
      ['Montreal', 'in_transit', '2026-01-08T00:00:00Z']], 'CA')).toEqual(['Toronto, CA', 'Montreal, CA', 'Toronto, CA', 'Montreal, CA']);
    // A scan on the way stays: its clock is wrong, not its place. So does the last one.
    expect(scans([['Shenzhen, China', 'accepted', '2026-01-05T09:00:00Z'], ['Leipzig, Germany', 'in_transit', '2026-01-05T10:00:00Z'],
      ['Paris, France', 'in_transit', '2026-01-07T10:00:00Z']], 'FR')).toEqual(['Shenzhen, CN', 'Leipzig, DE', 'Paris, FR']);
    expect(scans([['Shenzhen, China', 'accepted', '2026-01-05T09:00:00Z'], ['Paris, France', 'in_transit', '2026-01-05T10:00:00Z']], 'FR'))
      .toEqual(['Shenzhen, CN', 'Paris, FR']);
    // A landing stays before a scan that names its country alone, however far the country's nearest town is.
    for (const country of ['Buenos Aires, Argentina', 'Argentina']) {
      expect(scans([['MAD', 'in_transit', '2026-01-05T09:00:00Z'], ['EZE', 'in_transit', '2026-01-05T10:00:00Z'], [country, 'in_transit', '2026-01-07T10:00:00Z']], 'AR')[1],
        country).toBe('Buenos Aires, AR');
    }
    // Two countries named alone aren't one town, so a hub between them stays though its country comes again.
    expect(scans([['Hong Kong', 'in_transit', '2026-01-05T09:00:00Z'], ['HK', 'in_transit', '2026-01-05T10:00:00Z'], ['Frankfurt', 'in_transit', '2026-01-06T10:00:00Z'],
      ['PL', 'in_transit', '2026-01-07T10:00:00Z'], ['Frankfurt', 'in_transit', '2026-01-08T10:00:00Z']], 'PL')[2]).toBe('Frankfurt, DE');
    // Without a time that says so, nothing is away.
    expect(scans([['Leipzig, Germany', 'in_transit', '2026-01-05T20:00:00'], ['Mexico City, Mexico', 'in_transit', '2026-01-05T22:00:00'],
      ['Leipzig, Germany', 'in_transit', '2026-01-06T01:00:00']], 'MX')).toEqual(['Leipzig, DE', 'Mexico City, MX', 'Leipzig, DE']);
  });
});

describe('nameExchangeOffices', () => {
  const named = (location: string) => nameExchangeOffices({ status: 'in_transit', last_status_text: 'Departed', last_update: null, expected_delivery: null,
    events: [{ time: '2026-10-24T11:00:00Z', location, description: 'Departed' }] }).events?.[0]?.location;

  it('shows the town a UPU office of exchange is in, not its code', () => {
    for (const [code, town] of [['DEFRAA', 'Frankfurt am Main, DE'], ['USJFKA', 'New York, US'], ['RUMOWV', 'Moscow, RU'], ['MXMEX4', 'Mexico City, MX'],
      ['CNSHAD', 'Shanghai, CN'], ['CNBJSA', 'Beijing, CN'], ['CAYTOA', 'Toronto, CA'], ['KRSELB', 'Seoul, KR'], ['JPOSAA', 'Osaka, JP'], ['UAIEVD', 'Kyiv, UA'],
      ['NLHAGA', 'The Hague, NL'], ['NLHFDW', 'Hoofddorp, NL'], ['ARBUEA', 'Buenos Aires, AR'], ['USJECS', 'Jersey City, US'],
      // By UN/LOCODE's code of the city, whose airports have others.
      ['ITMILR', 'Milan, IT'], ['GBLONA', 'London, GB'], ['JPTYOA', 'Tokyo, JP'], ['SESTOA', 'Stockholm, SE'], ['BABNXA', 'Banja Luka, BA'], ['RUMRVA', 'Mineralnye Vody, RU']] as const) {
      expect(named(code), code).toBe(town);
    }
  });

  it('leaves towns, other words, codes no list holds and offices named with their country', () => {
    for (const place of ['INDORE', 'LUGANO', 'BERGEN', 'FRANCE', 'CANADA', 'INPOST', 'BOTANY', 'SYSTEM', 'AUMXBT', 'BEBRUH, BE', 'Office - FRA', 'defraa', 'NL350']) {
      expect(named(place), place).toBe(place);
    }
  });
});

describe('restoreLostLetters', () => {
  const lost = (location: string, description = '') => restoreLostLetters({
    status: 'in_transit', last_status_text: description, last_update: '2026-10-24T11:00:00Z', expected_delivery: null,
    events: [{ time: '2026-10-24T11:00:00Z', location, description }],
  });

  it('fills a letter a carrier lost from the one town of its country it fits', () => {
    expect(lost('SAINT-\uFFFDTIENNE, France').events?.[0]?.location).toBe('SAINT-ÉTIENNE, France');
    expect(lost('Saint \uFFFDtienne, France').events?.[0]?.location).toBe('Saint Étienne, France');
    expect(lost('B\uFFFDziers, France').events?.[0]?.location).toBe('Béziers, France');
    // Münster and Munster are both German towns.
    expect(lost('M\uFFFDNSTER, Germany').events?.[0]?.location).toBe('M\uFFFDNSTER, Germany');
    expect(lost('SAINT-\uFFFDTIENNE, Germany').events?.[0]?.location).toBe('SAINT-\uFFFDTIENNE, Germany');
    expect(lost('SAINT-\uFFFDTIENNE').events?.[0]?.location).toBe('SAINT-\uFFFDTIENNE');
  });

  it('restores the place and the wording that names it', () => {
    const result = lost('SAINT-\uFFFDTIENNE, France', 'The shipment was prepared in SAINT-\uFFFDTIENNE for further shipping (France).');
    expect(result.last_status_text).toBe('The shipment was prepared in SAINT-ÉTIENNE for further shipping (France).');
    expect(result.events?.[0]).toMatchObject({ location: 'SAINT-ÉTIENNE, France', description: result.last_status_text });
  });
});
