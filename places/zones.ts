/**
 * The clocks `countryTimeZone` (core/time) leaves out: countries whose code is
 * also a US state's or a Swiss canton's, and countries keeping several zones,
 * each zone with its principal place, from the tz database's zone.tab. Spain
 * and Portugal are here too, for the Canaries and the Azores, and Kosovo,
 * whose code zone.tab doesn't know.
 */
import { canadaProvinceTimeZone, countryTimeZone, usStateTimeZone } from '../core/time/zones.js';

const SINGLE_CLOCKS: Readonly<Record<string, string>> = {
  AL: 'Europe/Tirane', AS: 'Pacific/Pago_Pago', AZ: 'Asia/Baku', GA: 'Africa/Libreville', GE: 'Asia/Tbilisi',
  GU: 'Pacific/Guam', KY: 'America/Cayman', LA: 'Asia/Vientiane', MA: 'Africa/Casablanca',
  MD: 'Europe/Chisinau', ME: 'Europe/Podgorica', MO: 'Asia/Macau', MP: 'Pacific/Saipan',
  MS: 'America/Montserrat', NC: 'Pacific/Noumea', NE: 'Africa/Niamey', NU: 'Pacific/Niue',
  PA: 'America/Panama', PE: 'America/Lima', PR: 'America/Puerto_Rico', SC: 'Indian/Mahe',
  SD: 'Africa/Khartoum', TN: 'Africa/Tunis', VA: 'Europe/Vatican', VI: 'America/St_Thomas', XK: 'Europe/Belgrade',
  YT: 'Indian/Mayotte',
};

type Clock = readonly [zone: string, latitude: number, longitude: number];

const COUNTRY_CLOCKS: Readonly<Record<string, readonly Clock[]>> = {
  AR: [['America/Argentina/Buenos_Aires', -34.6, -58.5], ['America/Argentina/Cordoba', -31.4, -64.2],
    ['America/Argentina/Salta', -24.8, -65.4], ['America/Argentina/Jujuy', -24.2, -65.3],
    ['America/Argentina/Tucuman', -26.8, -65.2], ['America/Argentina/Catamarca', -28.5, -65.8],
    ['America/Argentina/La_Rioja', -29.4, -66.8], ['America/Argentina/San_Juan', -31.5, -68.5],
    ['America/Argentina/Mendoza', -32.9, -68.8], ['America/Argentina/San_Luis', -33.3, -66.3],
    ['America/Argentina/Rio_Gallegos', -51.6, -69.2], ['America/Argentina/Ushuaia', -54.8, -68.3]],
  AU: [['Australia/Lord_Howe', -31.6, 159.1], ['Antarctica/Macquarie', -54.5, 158.9],
    ['Australia/Hobart', -42.9, 147.3], ['Australia/Melbourne', -37.8, 145], ['Australia/Sydney', -33.9, 151.2],
    ['Australia/Broken_Hill', -31.9, 141.4], ['Australia/Brisbane', -27.5, 153],
    ['Australia/Lindeman', -20.3, 149], ['Australia/Adelaide', -34.9, 138.6], ['Australia/Darwin', -12.5, 130.8],
    ['Australia/Perth', -31.9, 115.8], ['Australia/Eucla', -31.7, 128.9]],
  BR: [['America/Noronha', -3.9, -32.4], ['America/Belem', -1.4, -48.5], ['America/Fortaleza', -3.7, -38.5],
    ['America/Recife', -8.1, -34.9], ['America/Araguaina', -7.2, -48.2], ['America/Maceio', -9.7, -35.7],
    ['America/Bahia', -13, -38.5], ['America/Sao_Paulo', -23.5, -46.6], ['America/Campo_Grande', -20.4, -54.6],
    ['America/Cuiaba', -15.6, -56.1], ['America/Santarem', -2.4, -54.9], ['America/Porto_Velho', -8.8, -63.9],
    ['America/Boa_Vista', 2.8, -60.7], ['America/Manaus', -3.1, -60], ['America/Eirunepe', -6.7, -69.9],
    ['America/Rio_Branco', -10, -67.8]],
  CA: [['America/St_Johns', 47.6, -52.7], ['America/Halifax', 44.6, -63.6], ['America/Glace_Bay', 46.2, -60],
    ['America/Moncton', 46.1, -64.8], ['America/Goose_Bay', 53.3, -60.4], ['America/Blanc-Sablon', 51.4, -57.1],
    ['America/Toronto', 43.6, -79.4], ['America/Iqaluit', 63.7, -68.5], ['America/Atikokan', 48.8, -91.6],
    ['America/Winnipeg', 49.9, -97.2], ['America/Resolute', 74.7, -94.8], ['America/Rankin_Inlet', 62.8, -92.1],
    ['America/Regina', 50.4, -104.7], ['America/Swift_Current', 50.3, -107.8], ['America/Edmonton', 53.5, -113.5],
    ['America/Cambridge_Bay', 69.1, -105.1], ['America/Inuvik', 68.3, -133.7], ['America/Vancouver', 49.3, -123.1],
    ['America/Creston', 49.1, -116.5], ['America/Dawson_Creek', 55.8, -120.2],
    ['America/Fort_Nelson', 58.8, -122.7], ['America/Whitehorse', 60.7, -135.1], ['America/Dawson', 64.1, -139.4]],
  CD: [['Africa/Kinshasa', -4.3, 15.3], ['Africa/Lubumbashi', -11.7, 27.5]],
  CL: [['America/Santiago', -33.5, -70.7], ['America/Coyhaique', -45.6, -72.1], ['America/Punta_Arenas', -53.1, -70.9],
    ['Pacific/Easter', -27.1, -109.4]],
  EC: [['America/Guayaquil', -2.2, -79.8], ['Pacific/Galapagos', -0.9, -89.6]],
  ES: [['Europe/Madrid', 40.4, -3.7], ['Atlantic/Canary', 28.1, -15.4]],
  FM: [['Pacific/Chuuk', 7.4, 151.8], ['Pacific/Pohnpei', 7, 158.2], ['Pacific/Kosrae', 5.3, 163]],
  GL: [['America/Nuuk', 64.2, -51.7], ['America/Danmarkshavn', 76.8, -18.7], ['America/Scoresbysund', 70.5, -22],
    ['America/Thule', 76.6, -68.8]],
  ID: [['Asia/Jakarta', -6.2, 106.8], ['Asia/Pontianak', 0, 109.3], ['Asia/Makassar', -5.1, 119.4], ['Asia/Jayapura', -2.5, 140.7]],
  KI: [['Pacific/Tarawa', 1.4, 173], ['Pacific/Kanton', -2.8, -171.7], ['Pacific/Kiritimati', 1.9, -157.3]],
  MH: [['Pacific/Majuro', 7.2, 171.2], ['Pacific/Kwajalein', 9.1, 167.3]],
  MN: [['Asia/Ulaanbaatar', 47.9, 106.9], ['Asia/Hovd', 48, 91.7]],
  MX: [['America/Mexico_City', 19.4, -99.2], ['America/Cancun', 21.1, -86.8], ['America/Merida', 21, -89.6],
    ['America/Monterrey', 25.7, -100.3], ['America/Matamoros', 25.8, -97.5], ['America/Chihuahua', 28.6, -106.1],
    ['America/Ciudad_Juarez', 31.7, -106.5], ['America/Ojinaga', 29.6, -104.4], ['America/Mazatlan', 23.2, -106.4],
    ['America/Bahia_Banderas', 20.8, -105.2], ['America/Hermosillo', 29.1, -111], ['America/Tijuana', 32.5, -117]],
  NZ: [['Pacific/Auckland', -36.9, 174.8], ['Pacific/Chatham', -44, -176.6]],
  PF: [['Pacific/Tahiti', -17.5, -149.6], ['Pacific/Marquesas', -9, -139.5], ['Pacific/Gambier', -23.1, -134.9]],
  PG: [['Pacific/Port_Moresby', -9.5, 147.2], ['Pacific/Bougainville', -6.2, 155.6]],
  PS: [['Asia/Gaza', 31.5, 34.5], ['Asia/Hebron', 31.5, 35.1]],
  PT: [['Europe/Lisbon', 38.7, -9.1], ['Atlantic/Madeira', 32.6, -16.9], ['Atlantic/Azores', 37.7, -25.7]],
  RU: [['Europe/Kaliningrad', 54.7, 20.5], ['Europe/Moscow', 55.8, 37.6], ['Europe/Kirov', 58.6, 49.6],
    ['Europe/Volgograd', 48.7, 44.4], ['Europe/Astrakhan', 46.4, 48], ['Europe/Saratov', 51.6, 46],
    ['Europe/Ulyanovsk', 54.3, 48.4], ['Europe/Samara', 53.2, 50.1], ['Asia/Yekaterinburg', 56.9, 60.6],
    ['Asia/Omsk', 55, 73.4], ['Asia/Novosibirsk', 55, 82.9], ['Asia/Barnaul', 53.4, 83.8],
    ['Asia/Tomsk', 56.5, 85], ['Asia/Novokuznetsk', 53.8, 87.1], ['Asia/Krasnoyarsk', 56, 92.8],
    ['Asia/Irkutsk', 52.3, 104.3], ['Asia/Chita', 52, 113.5], ['Asia/Yakutsk', 62, 129.7],
    ['Asia/Khandyga', 62.7, 135.6], ['Asia/Vladivostok', 43.2, 131.9], ['Asia/Ust-Nera', 64.6, 143.2],
    ['Asia/Magadan', 59.6, 150.8], ['Asia/Sakhalin', 47, 142.7], ['Asia/Srednekolymsk', 67.5, 153.7],
    ['Asia/Kamchatka', 53, 158.7], ['Asia/Anadyr', 64.8, 177.5]],
  US: [['America/New_York', 40.7, -74], ['America/Detroit', 42.3, -83],
    ['America/Kentucky/Louisville', 38.3, -85.8], ['America/Kentucky/Monticello', 36.8, -84.8],
    ['America/Indiana/Indianapolis', 39.8, -86.2], ['America/Indiana/Vincennes', 38.7, -87.5],
    ['America/Indiana/Winamac', 41.1, -86.6], ['America/Indiana/Marengo', 38.4, -86.3],
    ['America/Indiana/Petersburg', 38.5, -87.3], ['America/Indiana/Vevay', 38.7, -85.1],
    ['America/Chicago', 41.9, -87.7], ['America/Indiana/Tell_City', 38, -86.8],
    ['America/Indiana/Knox', 41.3, -86.6], ['America/Menominee', 45.1, -87.6],
    ['America/North_Dakota/Center', 47.1, -101.3], ['America/North_Dakota/New_Salem', 46.8, -101.4],
    ['America/North_Dakota/Beulah', 47.3, -101.8], ['America/Denver', 39.7, -105], ['America/Boise', 43.6, -116.2],
    ['America/Phoenix', 33.4, -112.1], ['America/Los_Angeles', 34.1, -118.2], ['America/Anchorage', 61.2, -149.9],
    ['America/Juneau', 58.3, -134.4], ['America/Sitka', 57.2, -135.3], ['America/Metlakatla', 55.1, -131.6],
    ['America/Yakutat', 59.5, -139.7], ['America/Nome', 64.5, -165.4], ['America/Adak', 51.9, -176.7],
    ['Pacific/Honolulu', 21.3, -157.9]],
  UZ: [['Asia/Samarkand', 39.7, 66.8], ['Asia/Tashkent', 41.3, 69.3]],};

/** The zone most of a country's people live on, for a scan that names only the country. */
const MAIN_CLOCKS: Readonly<Record<string, string>> = {
  AR: 'America/Argentina/Buenos_Aires', AU: 'Australia/Sydney', BR: 'America/Sao_Paulo', CA: 'America/Toronto',
  CD: 'Africa/Kinshasa', CL: 'America/Santiago', EC: 'America/Guayaquil', ES: 'Europe/Madrid', FM: 'Pacific/Pohnpei',
  GL: 'America/Nuuk', ID: 'Asia/Jakarta', KI: 'Pacific/Tarawa', MH: 'Pacific/Majuro',
  MN: 'Asia/Ulaanbaatar', MX: 'America/Mexico_City', NZ: 'Pacific/Auckland', PF: 'Pacific/Tahiti',
  PG: 'Pacific/Port_Moresby', PS: 'Asia/Hebron', PT: 'Europe/Lisbon', RU: 'Europe/Moscow', US: 'America/New_York',
  UZ: 'Asia/Tashkent',
};

// Australian states and territories by postal code. Broken Hill keeps Adelaide's clock in New South Wales.
const AUSTRALIA_STATE_ZONES: Readonly<Record<string, string>> = {
  ACT: 'Australia/Sydney', NSW: 'Australia/Sydney', NT: 'Australia/Darwin', QLD: 'Australia/Brisbane',
  SA: 'Australia/Adelaide', TAS: 'Australia/Hobart', VIC: 'Australia/Melbourne', WA: 'Australia/Perth',
};

// Brazilian states by postal code, each on its majority zone.
const BRAZIL_STATE_ZONES: Readonly<Record<string, string>> = {
  AC: 'America/Rio_Branco', AM: 'America/Manaus', RO: 'America/Porto_Velho', RR: 'America/Boa_Vista',
  MT: 'America/Cuiaba', MS: 'America/Campo_Grande', PA: 'America/Belem', AP: 'America/Belem', TO: 'America/Araguaina',
  MA: 'America/Fortaleza', PI: 'America/Fortaleza', CE: 'America/Fortaleza', RN: 'America/Fortaleza',
  PB: 'America/Fortaleza', PE: 'America/Recife', AL: 'America/Maceio', SE: 'America/Maceio', BA: 'America/Bahia',
  DF: 'America/Sao_Paulo', ES: 'America/Sao_Paulo', GO: 'America/Sao_Paulo', MG: 'America/Sao_Paulo',
  PR: 'America/Sao_Paulo', RJ: 'America/Sao_Paulo', RS: 'America/Sao_Paulo', SC: 'America/Sao_Paulo',
  SP: 'America/Sao_Paulo',
};

// Mexican states by the code US freight carriers print, each on its majority zone.
const MEXICO_STATE_ZONES = byRegion({
  'America/Mexico_City': 'AG CL CS CX DF EM GR GT HG JA MI MO OA PU QT SL TB TL VE ZA', 'America/Merida': 'CM YU',
  'America/Monterrey': 'CO DG NL TM', 'America/Chihuahua': 'CH', 'America/Mazatlan': 'BS NA SI', 'America/Hermosillo': 'SO',
  'America/Tijuana': 'BC', 'America/Cancun': 'QR',
});

// Regions by GeoNames' codes, as the tz database draws their clocks, in countries where many a region lies nearer another
// clock's principal place than its own's. Yakutia (RU 63), with three clocks, and Valparaíso (CL 01), with Easter Island, are
// left to the nearest one.
const CODED_REGION_ZONES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  CD: byRegion({
    'Africa/Kinshasa': '02 06 08 19 20 24 25 26 28 31', 'Africa/Lubumbashi': '04 10 11 12 13 14 15 16 17 18 21 22 23 27 29 30',
  }),
  CL: byRegion({
    'America/Santiago': '03 04 05 06 07 08 11 12 14 15 16 17 18', 'America/Coyhaique': '02', 'America/Punta_Arenas': '10',
  }),
  ID: byRegion({
    'Asia/Jakarta': '01 03 04 05 07 08 10 15 24 26 30 32 33 35 37 40', 'Asia/Pontianak': '11 13',
    'Asia/Makassar': '02 12 14 17 18 21 22 31 34 38 41 42', 'Asia/Jayapura': '28 29 36 39 PD PE PS PT',
  }),
  MN: byRegion({ 'Asia/Ulaanbaatar': '01 02 06 07 08 09 10 11 13 14 15 16 17 18 20 21 23 24 25', 'Asia/Hovd': '03 12 19' }),
  PG: byRegion({ 'Pacific/Port_Moresby': '01 02 03 04 05 06 08 09 10 11 12 13 14 15 16 17 18 19 20 21 22', 'Pacific/Bougainville': '07' }),
  RU: byRegion({
    'Europe/Moscow': `01 06 09 10 12 16 17 19 21 22 24 25 27 28 34 37 38 41 42 43 45 46 47 48 49 50 51 52 56 57 60 61 62 66 68 69 70
      72 73 76 77 83 85 86 88`, 'Europe/Kaliningrad': '23', 'Europe/Kirov': '33', 'Europe/Volgograd': '84',
    'Europe/Astrakhan': '07', 'Europe/Saratov': '67', 'Europe/Ulyanovsk': '81', 'Europe/Samara': '65 80',
    'Asia/Yekaterinburg': '08 13 32 40 55 71 78 87 90', 'Asia/Omsk': '54', 'Asia/Novosibirsk': '53', 'Asia/Barnaul': '03 04',
    'Asia/Tomsk': '75', 'Asia/Novokuznetsk': '29', 'Asia/Krasnoyarsk': '31 79 91', 'Asia/Irkutsk': '11 20', 'Asia/Chita': '93',
    'Asia/Yakutsk': '05', 'Asia/Vladivostok': '30 59 89', 'Asia/Sakhalin': '64', 'Asia/Magadan': '44', 'Asia/Kamchatka': '92',
    'Asia/Anadyr': '15',
  }),
};

/** The countries whose towns take their region's clock; in the others of several, the nearest principal place's. */
export const REGION_CLOCK_COUNTRIES: ReadonlySet<string> = new Set(['US', 'CA', 'AU', 'BR', 'MX', ...Object.keys(CODED_REGION_ZONES)]);

function byRegion(zones: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
  return Object.fromEntries(Object.entries(zones).flatMap(([zone, regions]) => regions.split(/\s+/).map((region) => [region, zone])));
}

/** The zone of a state or province, by country and postal code, where a country has several. */
export function regionZone(country: string, region: string): string | null {
  if (country === 'US') return usStateTimeZone(region);
  if (country === 'CA') return canadaProvinceTimeZone(region);
  if (country === 'AU') return AUSTRALIA_STATE_ZONES[region] ?? null;
  if (country === 'BR') return BRAZIL_STATE_ZONES[region] ?? null;
  if (country === 'MX') return MEXICO_STATE_ZONES[region] ?? null;
  return CODED_REGION_ZONES[country]?.[region] ?? null;
}

// States and provinces part of which keeps another clock than the one most of their people do.
const SPLIT_REGIONS: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  US: {
    AK: ['America/Adak'], AL: ['America/New_York'], AZ: ['America/Denver'], FL: ['America/Chicago'], ID: ['America/Los_Angeles'],
    IN: ['America/Chicago'], KS: ['America/Denver'], KY: ['America/Chicago'], MI: ['America/Chicago'],
    ND: ['America/Denver'], NE: ['America/Denver'], NV: ['America/Denver'], OR: ['America/Boise'], SD: ['America/Denver'],
    TN: ['America/New_York'], TX: ['America/Denver'],
  },
  CA: {
    BC: ['America/Edmonton', 'America/Creston'], NL: ['America/Goose_Bay'], NU: ['America/Rankin_Inlet', 'America/Cambridge_Bay'],
    ON: ['America/Winnipeg'], QC: ['America/Halifax', 'America/Blanc-Sablon'], SK: ['America/Edmonton'],
  },
  AU: { NSW: ['Australia/Broken_Hill'] },
  BR: { AM: ['America/Eirunepe'], PE: ['America/Noronha'] },
  MX: {
    CH: ['America/Ciudad_Juarez', 'America/Ojinaga'], CO: ['America/Matamoros'], NA: ['America/Bahia_Banderas'], NL: ['America/Matamoros'],
    TM: ['America/Matamoros'],
  },
};

// Florida's line between Eastern and Central time (49 CFR 71.5(f)): down the Apalachicola River from
// Jim Woodruff Dam, then west along the Intracoastal Waterway to Gulf County's west line, whose
// south keeps Eastern. The river by latitude and the waterway by longitude, north to south and east to west.
const APALACHICOLA_RIVER = [[30.71, -84.87], [30.44, -85.02], [30.1, -85.07], [29.95, -85.02], [29.78, -85]] as const;
const GULF_WATERWAY = [[-85, 29.78], [-85.22, 29.88], [-85.39, 30.03]] as const;
const GULF_COUNTY_WEST = -85.39;

/** The second value of a line at the first, between its points; beyond its ends, the nearest end's. */
function along(line: readonly (readonly [number, number])[], at: number): number {
  const descending = line[0]![0] > line[line.length - 1]![0];
  const index = line.findIndex(([key]) => (descending ? key <= at : key >= at));
  if (index <= 0) return index === 0 ? line[0]![1] : line[line.length - 1]![1];
  const [[fromKey, fromValue], [toKey, toValue]] = [line[index - 1]!, line[index]!];
  return fromValue + (toValue - fromValue) * (at - fromKey) / (toKey - fromKey);
}

// Western Amazonas keeps Acre's clock: the tz database divides the state by the great circle from Tabatinga
// to Porto Acre, which leaves Eirunepé, Envira and Benjamin Constant west of it and Boca do Acre east.
// Over this span the circle and the straight line between them differ by far less than a town; [latitude, longitude].
const TABATINGA_PORTO_ACRE = [[-4.231, -69.939], [-9.588, -67.533]] as const;

// Texas's El Paso and Hudspeth counties keep Mountain time (15 U.S.C. 265). Their east line is Culberson County's west
// line, 104.92°W in the Census Bureau's TIGER county outlines; only those two counties' towns lie west of it.
const CULBERSON_COUNTY_WEST = -104.918;

// Eastern Tennessee and Central Kentucky as 49 CFR 71.5(c) and (d) draw them: Tennessee east of the
// west lines of Scott, Morgan, Roane, Rhea and Hamilton counties keeps Eastern time, Kentucky west of
// Meade, Hardin, Larue, Taylor, Casey, Pulaski and Wayne counties Central time. The line follows the
// Census Bureau's cartographic county outlines to within a kilometre, [latitude, longitude] from its
// north end, and each ring closes beyond the state's borders on that side.
const TENNESSEE_EASTERN = [
  [37.2, -84.785], [36.603, -84.785], [36.395, -84.659], [36.371, -84.701], [36.377, -84.723], [36.354, -84.727],
  [36.351, -84.745], [36.338, -84.74], [36.325, -84.787], [36.298, -84.796], [36.28, -84.879], [36.239, -84.884],
  [36.208, -84.914], [36.156, -84.908], [36.137, -84.871], [36.084, -84.832], [36.091, -84.805],
  [36.059, -84.792], [35.995, -84.721], [35.908, -84.681], [35.825, -84.782], [35.774, -84.905],
  [35.682, -84.99], [35.675, -84.982], [35.571, -85.108], [35.534, -85.099], [35.491, -85.146],
  [35.476, -85.116], [35.446, -85.149], [35.456, -85.168], [35.319, -85.246], [35.147, -85.387],
  [35.12, -85.392], [35.088, -85.362], [35.045, -85.382], [35.041, -85.409], [35.007, -85.428],
  [34.983, -85.474], [34.5, -85.474], [34.5, -81], [37.2, -81]
] as const;

const KENTUCKY_CENTRAL = [
  [38.9, -86.491], [38.046, -86.491], [37.799, -86.151], [37.594, -86.275], [37.585, -86.268], [37.602, -86.246],
  [37.575, -86.233], [37.555, -86.176], [37.567, -86.114], [37.496, -86.054], [37.476, -86.05],
  [37.458, -86.067], [37.422, -85.657], [37.437, -85.665], [37.471, -85.635], [37.46, -85.61], [37.47, -85.583],
  [37.433, -85.585], [37.364, -85.478], [37.249, -85.393], [37.226, -85.411], [37.221, -85.372],
  [37.192, -85.353], [37.227, -85.308], [37.247, -85.311], [37.272, -85.193], [37.312, -85.176],
  [37.256, -85.057], [37.197, -85.053], [37.113, -84.97], [37.102, -84.954], [37.116, -84.901],
  [37.047, -84.906], [36.998, -84.836], [36.945, -84.908], [36.961, -84.943], [36.91, -84.973],
  [36.859, -85.064], [36.756, -85.004], [36.69, -85.019], [36.677, -85.001], [36.625, -84.999],
  [36.616, -84.975], [36, -84.975], [36, -90], [38.9, -90]
] as const;

// Indiana's Central-time counties as 49 CFR 71.5 lists them: Lake, Porter, LaPorte, Newton, Jasper and Starke in the
// north-west, Gibson, Posey, Vanderburgh, Warrick, Spencer and Perry in the south-west. Each line follows their
// boundary with the state's Eastern counties in the Census Bureau's cartographic county outlines, [latitude, longitude]
// from the Michigan line and from the Wabash, and each ring closes beyond the state's borders.
const INDIANA_NORTHWEST_CENTRAL = [
  [42.2, -86.524], [41.76, -86.524], [41.65, -86.527], [41.571, -86.486], [41.433, -86.525], [41.433, -86.467],
  [41.171, -86.467], [41.172, -86.93], [40.912, -86.931], [40.838, -86.986], [40.838, -87.1], [40.736, -87.098],
  [40.737, -87.267], [40.737, -87.526], [40.737, -88.5], [42.2, -88.5]
] as const;

const INDIANA_SOUTHWEST_CENTRAL = [
  [38.416, -87.74], [38.451, -87.599], [38.533, -87.463], [38.376, -87.408], [38.375, -87.316], [38.246, -87.317],
  [38.233, -87.073], [38.204, -87.073], [38.204, -87.017], [38.205, -86.791], [38.249, -86.792], [38.263, -86.68],
  [38.266, -86.57], [38.208, -86.572], [38.207, -86.46], [38.082, -86.427], [37.5, -86.427], [37.5, -88.5],
  [38.416, -88.5]
] as const;

// The minor parts of the other split states and provinces, [latitude, longitude], each ring closed beyond their borders.
// In the US as 49 CFR 71 lists the counties, on the same outlines: Idaho north of the Salmon River; Oregon's Malheur County
// but its southern strip; Michigan's Gogebic, Iron, Dickinson and Menominee; Kansas's Sherman, Wallace, Greeley and Hamilton;
// Nebraska's west, with Cherry County west of Crookston; the Dakotas' south-west but two towns on Central time, Fort Pierre
// in South Dakota's Stanley County, by custom, and Watford City in North Dakota's McKenzie County. Alabama's towns beside
// Columbus, Georgia, go by its clock, and West Wendover by Utah's. Elsewhere as the tz database draws them: British
// Columbia's East Kootenay, Ontario west of 90°W, Labrador but its south-east coast, the Magdalen Islands, Nunavut west of
// Hudson Bay, Broken Hill, Fernando de Noronha, and in Mexico the border towns that keep US daylight saving time and
// Bahía de Banderas.
const MINOR_PARTS: Readonly<Record<string, readonly { readonly zone: string; readonly ring: readonly (readonly [number, number])[] }[]>> = {
  'US-ID': [{ zone: 'America/Los_Angeles', ring: [[49.5, -118], [45.46, -118], [45.46, -114.5], [46.5, -114.2], [49.5, -114.2]] }],
  'US-OR': [{ zone: 'America/Boise', ring: [
    [44.3, -116.5], [44.3, -117.49], [44.39, -117.49], [44.45, -117.59], [44.44, -117.97], [44.27, -118.15], [44.26, -118.23],
    [42.45, -118.21], [42.45, -116.5],
  ] }],
  'US-MI': [{ zone: 'America/Chicago', ring: [
    [47.2, -89.89], [46.59, -89.87], [46.59, -89.74], [46.51, -89.74], [46.51, -89.36], [46.33, -89.37], [46.33, -88.99],
    [46.42, -88.99], [46.42, -88.12], [46.25, -88.12], [46.25, -87.62], [45.99, -87.62], [45.98, -87.37], [45.9, -87.33],
    [45.55, -87.33], [45.55, -87], [44.9, -87], [44.9, -91], [47.2, -91],
  ] }],
  'US-KS': [{ zone: 'America/Denver', ring: [
    [39.57, -103], [39.57, -101.39], [39.13, -101.39], [39.13, -101.48], [38.7, -101.48], [38.7, -101.57], [37.74, -101.53], [37.74, -103],
  ] }],
  'US-NE': [{ zone: 'America/Denver', ring: [
    [43.5, -100.85], [42.09, -100.85], [41.74, -100.84], [41.74, -101.41], [41.4, -101.41], [41.4, -101.27], [41.05, -101.25],
    [40.7, -101.25], [40.7, -101.34], [39.5, -101.32], [39.5, -105], [43.5, -105],
  ] }],
  'US-SD': [{ zone: 'America/Denver', ring: [
    [46.5, -100.5], [45.94, -100.5], [45.87, -100.39], [45.71, -100.31], [45.67, -100.32], [45.65, -100.41], [45.53, -100.49],
    [45.5, -100.36], [45.38, -100.27], [45.02, -100.28], [45.01, -100.41], [44.88, -100.39], [44.76, -100.54], [44.83, -100.7],
    [44.76, -100.74], [44.78, -100.91], [44.72, -101.02], [44.75, -101.14], [44.17, -101.17], [44.17, -101.05], [43.84, -101.06],
    [43.79, -101.23], [42.5, -101.23], [42.5, -105], [46.5, -105],
  ] }],
  'US-ND': [{ zone: 'America/Denver', ring: [
    [47.33, -105], [47.33, -103.1], [47.67, -103.1], [47.67, -102.64], [47.82, -102.64], [47.75, -102.27], [47.58, -102.2],
    [47.33, -102.21], [47.33, -102.14], [46.98, -102.1], [46.72, -102.1], [46.72, -101.72], [46.63, -101.72], [46.63, -101.3],
    [46.37, -101.3], [46.37, -101.05], [46.28, -101.03], [46.15, -101.19], [46.05, -101.49], [46.01, -101.66], [46.07, -101.85],
    [46.05, -102], [45.5, -102], [45.5, -105],
  ] }],
  'US-AL': [{ zone: 'America/New_York', ring: [[33, -85.21], [32.7, -85.21], [32.55, -85.12], [32.2, -85.08], [32.2, -84.8], [33, -84.8]] }],
  'US-NV': [{ zone: 'America/Denver', ring: [[40.9, -114.2], [40.6, -114.2], [40.6, -113.9], [40.9, -113.9]] }],
  'CA-BC': [{ zone: 'America/Edmonton', ring: [[48.9, -116.35], [50.5, -116.4], [51, -117.2], [52, -117.6], [52, -113], [48.9, -113]] }],
  'CA-ON': [{ zone: 'America/Winnipeg', ring: [[57, -96], [57, -90], [49.1, -90], [49.1, -92.2], [47.9, -92.2], [47.9, -96]] }],
  'CA-NL': [{ zone: 'America/Goose_Bay', ring: [[62, -70], [52, -70], [52, -57.5], [53.2, -57.2], [53.2, -55], [62, -55]] }],
  'CA-QC': [{ zone: 'America/Halifax', ring: [[48, -62.4], [47.1, -62.4], [47.1, -61], [48, -61]] }],
  'CA-NU': [
    { zone: 'America/Cambridge_Bay', ring: [[85, -102], [70.5, -102], [70.5, -88], [67.5, -88], [67.5, -102], [59, -102], [59, -125], [85, -125]] },
    { zone: 'America/Rankin_Inlet', ring: [[67.5, -102], [67.5, -85.5], [59, -85.5], [59, -102]] },
    { zone: 'America/Rankin_Inlet', ring: [[78, -102], [78, -88], [72, -88], [72, -102]] },
  ],
  'AU-NSW': [{ zone: 'Australia/Broken_Hill', ring: [[-31.3, 140.9], [-31.3, 141.9], [-32.4, 141.9], [-32.4, 140.9]] }],
  'BR-PE': [{ zone: 'America/Noronha', ring: [[-3, -33], [-3, -32], [-5, -32], [-5, -33]] }],
  'MX-TM': [{ zone: 'America/Matamoros', ring: [[25.23, -97], [25.23, -98], [25.5, -98.4], [26, -98.95], [26.3, -99.5], [27.2, -100.2], [28, -100.2], [28, -97]] }],
  'MX-NL': [{ zone: 'America/Matamoros', ring: [[28, -101], [27.15, -101], [27.15, -99], [28, -99]] }],
  'MX-CO': [{ zone: 'America/Matamoros', ring: [
    [30, -103.6], [27.02, -103.6], [27.02, -102.3], [28.1, -102.3], [28.1, -100.5], [27.7, -100.3], [27.7, -99], [30, -99],
  ] }],
  'MX-CH': [
    { zone: 'America/Ciudad_Juarez', ring: [[32, -109.2], [30.75, -109.2], [30.75, -107.3], [31.2, -106.8], [31.2, -105.7], [32, -105.7]] },
    { zone: 'America/Ojinaga', ring: [[30.3, -105.3], [29.2, -105.3], [28.7, -104.4], [28.7, -103], [30.3, -103]] },
  ],
  'MX-NA': [{ zone: 'America/Bahia_Banderas', ring: [[20.97, -106], [20.97, -105], [20.5, -105], [20.5, -106]] }],
};

/** Whether a point lies inside a ring of [latitude, longitude] points. */
function insideRing(ring: readonly (readonly [number, number])[], latitude: number, longitude: number): boolean {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const [latA, lonA] = ring[index]!;
    const [latB, lonB] = ring[previous]!;
    if ((latA > latitude) !== (latB > latitude) && longitude < lonA + (lonB - lonA) * (latitude - latA) / (latB - latA)) inside = !inside;
  }
  return inside;
}

/**
 * The zone of a point in a state split between zones, where its place decides: Florida's
 * Panhandle keeps Central time, Texas's El Paso and Hudspeth counties Mountain time, eastern
 * Tennessee Eastern time, western Kentucky and Indiana's north-western and south-western
 * corners Central time, western Amazonas Acre's, and `MINOR_PARTS` the rest.
 * Null where the state's main zone holds.
 */
export function splitRegionZone(country: string, region: string, latitude: number, longitude: number): string | null {
  if (country === 'US' && region === 'TX') return longitude < CULBERSON_COUNTY_WEST ? 'America/Denver' : null;
  if (country === 'US' && region === 'TN') return insideRing(TENNESSEE_EASTERN, latitude, longitude) ? 'America/New_York' : null;
  if (country === 'US' && region === 'KY') return insideRing(KENTUCKY_CENTRAL, latitude, longitude) ? 'America/Chicago' : null;
  if (country === 'US' && region === 'IN') {
    return [INDIANA_NORTHWEST_CENTRAL, INDIANA_SOUTHWEST_CENTRAL].some((ring) => insideRing(ring, latitude, longitude)) ? 'America/Chicago' : null;
  }
  if (country === 'BR' && region === 'AM') return longitude < along(TABATINGA_PORTO_ACRE, latitude) ? 'America/Eirunepe' : null;
  const parts = MINOR_PARTS[`${country}-${region}`];
  if (parts) return parts.find((part) => insideRing(part.ring, latitude, longitude))?.zone ?? null;
  if (country !== 'US' || region !== 'FL') return null;
  const central = longitude < GULF_COUNTY_WEST
    || (longitude < along(APALACHICOLA_RIVER, latitude) && latitude > along(GULF_WATERWAY, longitude));
  return central ? 'America/Chicago' : null;
}

/** The clocks of a state or province besides its main one, where part of it keeps another. */
export function otherRegionZones(country: string, region: string): readonly string[] {
  return SPLIT_REGIONS[country]?.[region] ?? [];
}

/** Whether a country keeps several zones, among which a scan's place must choose. */
export function hasSeveralClocks(country: string): boolean {
  return Object.hasOwn(COUNTRY_CLOCKS, country);
}

/** Whether a country keeps this zone, as its one clock or as one of its several. */
export function keepsZone(country: string, zone: string): boolean {
  const clocks = COUNTRY_CLOCKS[country];
  return clocks ? clocks.some(([clock]) => clock === zone) : (SINGLE_CLOCKS[country] ?? countryTimeZone(country)) === zone;
}

/** The zones a country keeps: its one clock or each of its several; none for an unknown code. */
export function countryZones(country: string): readonly string[] {
  const clocks = COUNTRY_CLOCKS[country];
  if (clocks) return [...new Set(clocks.map(([zone]) => zone))];
  const zone = SINGLE_CLOCKS[country] ?? countryTimeZone(country);
  return zone ? [zone] : [];
}

/** The zone of a country that keeps one, or the one most of its people live on; null for an unknown code. */
export function mainZone(country: string): string | null {
  return MAIN_CLOCKS[country] ?? SINGLE_CLOCKS[country] ?? countryTimeZone(country);
}

/**
 * The zone of a point in a country: the country's one zone, else the zone whose
 * principal place lies nearest. Near a border between zones that can be the
 * neighbour's; `placeTimeZone` asks the region first where the zones follow states.
 */
export function pointZone(country: string, latitude: number, longitude: number): string | null {
  const clocks = COUNTRY_CLOCKS[country];
  if (!clocks) return SINGLE_CLOCKS[country] ?? countryTimeZone(country);
  let nearest: Clock = clocks[0]!;
  let best = Infinity;
  for (const clock of clocks) {
    // Degrees of longitude shrink towards the poles; this is enough to rank a few places.
    const distance = (clock[1] - latitude) ** 2 + ((clock[2] - longitude) * Math.cos(latitude * Math.PI / 180)) ** 2;
    if (distance < best) [nearest, best] = [clock, distance];
  }
  return nearest[0];
}

// GLS's gateway abroad, as GLS writes it: "US ORD gateway", "US ORD gateway west".
const GLS_GATEWAY = /^[A-Z]{2} [A-Z]{3} gateway(?: [a-z]+)?$/;

/**
 * The clock of a scan at the gateway abroad of GLS's European network, or null for any other place. GLS stamps it, as every
 * scan of its network, on Central European time: so read, its record of a parcel's data comes within a minute of the
 * forwarder's own arrival scan in Illinois, and seven hours after it on Chicago's clock.
 */
export function glsGatewayZone(location: string): string | null {
  return GLS_GATEWAY.test(location.trim()) ? 'Europe/Berlin' : null;
}

// The carriers that write every scan in a country on one clock, whatever its place keeps.
const CARRIER_COUNTRY_CLOCKS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  // carriers/imile/clock.ts says what shows it.
  imile: { NZ: 'Pacific/Auckland', AU: 'Australia/Sydney', MX: 'America/Mexico_City', BR: 'America/Sao_Paulo' },
  // DPD Portugal's depots, on Italy's clock: carriers/brt/parser.ts.
  brt: { PT: 'Europe/Rome' },
};

/** The one clock a carrier writes its scans in a country on, or null where it keeps each place's, or none is known. */
export function carrierCountryClock(carrier: string, country: string): string | null {
  return CARRIER_COUNTRY_CLOCKS[carrier]?.[country] ?? null;
}
