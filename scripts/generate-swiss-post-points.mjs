// Builds carriers/swiss-post/points.json: Swiss Post's My Post 24 terminals and
// My Post Service (PickPost) points, each as [name, street, postcode, town, id], for
// the adapter to give the address and hours of the point a parcel waits at.
//
// Source: Swiss Post's public location search, https://places.post.ch/en/location-search,
// through the API its page calls. `T6` and `T1` are the tags its `Types` call
// gives My Post 24 and My Post Service.
//
// Run: node scripts/generate-swiss-post-points.mjs
import { writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const api = 'https://places.post.ch/StandortSuche/StaoCacheServiceV2/api/v1';
const NETWORKS = { '001MP24': 'My Post 24', '001AG-PICK': 'My Post Service' };

const types = await (await fetch(`${api}/Types?lang=de`)).json();
const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const points = [];
for (const [id, label] of Object.entries(NETWORKS)) {
  const type = types.types?.find((entry) => entry.id === id);
  if (!type) throw new Error(`${label}: no type ${id}`);
  const query = new URLSearchParams({
    // Switzerland and Liechtenstein.
    extent: '5.9,45.8,10.6,47.9', clusterdist: '0', query: type.tag, agglevel: '0', lod: '2',
    lang: 'de', autoexpand: 'false', encoding: 'UTF-8', maxpois: '5000',
  });
  const reply = await (await fetch(`${api}/Find?${query}`)).json();
  if (!reply.ok || reply.pois?.length !== type.count) {
    throw new Error(`${label}: ${reply.pois?.length} of ${type.count} points (${reply.info})`);
  }
  for (const poi of reply.pois) {
    const point = [poi.name, poi.info?.Street, poi.info?.Zip, poi.info?.City, poi.id].map(clean);
    if (point.some((field) => !field)) throw new Error(`${label}: incomplete point ${JSON.stringify(poi)}`);
    points.push(point);
  }
}
points.sort(([left], [right]) => left.localeCompare(right, 'de-CH'));
const body = `[\n${points.map((point) => `  ${JSON.stringify(point)}`).join(',\n')}\n]\n`;
await writeFile(resolve(root, 'carriers/swiss-post/points.json'), body);
console.log(`carriers/swiss-post/points.json: ${points.length} points`);
