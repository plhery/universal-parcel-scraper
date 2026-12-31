// Builds places/at-postcodes.json: where each Austrian postcode is and the town it is named after, for Austrian
// Post's scans placed only at a postcode ("6020", "PLZ 6020").
//
// Sources: the towns the postcodes are named after, from the regulator's list of Austrian Post's postcodes, open data to be
// used with its source named, https://data.rtr.at/api/v1/tables/plz.json; where they are, from GeoNames AT postal codes,
// CC BY 4.0, https://download.geonames.org/export/zip/AT.zip; and the GeoNames towns of places/places.tsv.br.
//
// Run: node scripts/generate-at-postcodes.mjs [cache directory]. Needs `unzip`.
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliDecompressSync } from 'node:zlib';
import { nameKey } from '../places/names.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cache = process.argv[2] ?? '/tmp/universal-parcel-scraper-places';
// A gazetteer town of the postcode's name this close gives it its spelling ("Vienna" for "Wien"), so a map names it once.
const SAME_TOWN_KM = 10;

function distanceKm([lat1, lon1], [lat2, lon2]) {
  const radians = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * radians / 2) ** 2
    + Math.cos(lat1 * radians) * Math.cos(lat2 * radians) * Math.sin((lon2 - lon1) * radians / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

async function download(name, url) {
  const file = join(cache, name);
  if (!existsSync(file)) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
    await writeFile(file, Buffer.from(await response.arrayBuffer()));
  }
  return file;
}

await mkdir(cache, { recursive: true });
const zip = await download('AT-postal.zip', 'https://download.geonames.org/export/zip/AT.zip');
const list = JSON.parse(await readFile(await download('AT-rtr-plz.json', 'https://data.rtr.at/api/v1/tables/plz.json?size=0'), 'utf8')).data;
const key = (name) => nameKey(name.replace(/\bSt\. ?/g, 'Sankt '));
const names = new Map(list.map(({ plz, ort }) => [String(plz), ort.trim()]));

// Each postcode's places in GeoNames, with their municipalities.
const codes = new Map();
// Vienna's points by district, the first three digits: only its larger customers' postcodes ("1024") have an exact one (accuracy 4).
const districts = new Map();
for (const line of execFileSync('unzip', ['-p', zip, 'AT.txt'], { maxBuffer: 64 * 1024 * 1024 }).toString('utf8').split('\n')) {
  const [, code, place, , , , , municipality, , lat, lon, accuracy] = line.split('\t');
  if (!/^\d{4}$/.test(code ?? '') || !place || !lat || !lon) continue;
  const vienna = /^Wien\b/.test(place) && code !== '1300';
  // Vienna's postcodes start with 1; the towns around it have some of its places too.
  if (vienna !== (code[0] === '1' && code !== '1300')) continue;
  const point = [Number(lat), Number(lon)];
  const town = vienna ? 'Wien' : municipality || place.replace(/,.*$|\s+Postfach$/g, '').trim();
  codes.set(code, [...codes.get(code) ?? [], { place, municipality, town, point }]);
  if (vienna && Number(accuracy) === 4) districts.set(code.slice(0, 3), [...districts.get(code.slice(0, 3)) ?? [], point]);
}

const townsByKey = new Map();
for (const line of brotliDecompressSync(await readFile(join(root, 'places/places.tsv.br'))).toString('utf8').split('\n')) {
  const [kind, name, ascii, country, , , lat, lon, people, alternates] = line.split('\t');
  if (kind !== 'P' || country !== 'AT') continue;
  for (const each of new Set([nameKey(name), nameKey(ascii || name), ...(alternates ? alternates.split(',') : [])])) {
    townsByKey.set(each, [...townsByKey.get(each) ?? [], { name, people: Number(people), point: [Number(lat), Number(lon)] }]);
  }
}

const round = (value) => Math.round(value * 1e3) / 1e3;
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const middle = (points) => [median(points.map(([lat]) => lat)), median(points.map(([, lon]) => lon))];
/** The gazetteer's spelling of the town a name means around a point: its largest there. */
const near = (name, at) => (townsByKey.get(key(name)) ?? []).filter(({ point }) => distanceKm(at, point) <= SAME_TOWN_KM)
  .sort((a, b) => b.people - a.people || distanceKm(at, a.point) - distanceKm(at, b.point))[0]?.name;
const placed = [];
for (const [code, rows] of [...codes].sort(([a], [b]) => a < b ? -1 : 1)) {
  const count = (town) => rows.filter((row) => row.town === town).length;
  // A postcode of a customer or of post boxes is not in the list: its places' most frequent municipality.
  const most = [...new Set(rows.map(({ town }) => town))].sort((a, b) => count(b) - count(a))[0];
  const listed = names.get(code) ?? most;
  // "Graz-Andritz" is Graz, and "Gratwein-Straßengel" a municipality; "Wien-Flughafen", Vienna's airport, is in Schwechat.
  const [first] = listed.split('-');
  const part = first !== listed && !rows.some((row) => row.municipality && key(row.municipality) === key(listed));
  const town = !part ? listed : code === '1300' ? most : near(first, middle(rows.map(({ point }) => point))) ? first
    : rows.some(({ place }) => key(place) === key(listed)) ? listed : most;
  const own = rows.filter((row) => key(row.town) === key(town) || key(row.place) === key(town));
  const at = middle((town === 'Wien' ? districts.get(code.slice(0, 3)) : undefined) ?? (own.length ? own : rows).map(({ point }) => point));
  placed.push([code, (town === 'Wien' ? 'Vienna' : near(town, at)) ?? town, round(at[0]), round(at[1])]);
}

const source = 'Postcodes and their towns: RTR open data. Points: GeoNames AT postal codes and towns, CC BY 4.0. Generated by scripts/generate-at-postcodes.mjs.';
const text = `{\n  "source": ${JSON.stringify(source)},\n  "postcodes": {\n${
  placed.map(([code, ...place]) => `    ${JSON.stringify(code)}: ${JSON.stringify(place)}`).join(',\n')}\n  }\n}\n`;
await writeFile(join(root, 'places/at-postcodes.json'), text);
console.log(`at-postcodes.json: ${placed.length} postcodes, ${Math.round(text.length / 1024)} KB`);
