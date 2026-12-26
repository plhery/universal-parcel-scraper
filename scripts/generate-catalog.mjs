// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Paul-Louis Hery
import { readFile, writeFile, mkdir, readdir, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';
import { plainHttpFrontDoors } from './plain-http-front-doors.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const carriersPath = path.join(root, 'carriers');
const carrierSchemaPath = path.join(root, 'core/catalog/carrier.schema.json');
async function readCarrierDocuments() {
  const entries = await readdir(carriersPath, { withFileTypes: true });
  const folders = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  const documents = [];
  for (const folder of folders) {
    const file = path.join(carriersPath, folder, 'carrier.json');
    const source = await readFile(file, 'utf8').catch(() => null);
    if (source === null) {
      throw new Error(
        `carriers/${folder} has no carrier.json. `
        + 'Every carrier folder must define one; use npm run carrier:new to scaffold it.',
      );
    }
    let document;
    try {
      document = JSON.parse(source);
    } catch (cause) {
      throw new Error(`carriers/${folder}/carrier.json is not valid JSON: ${cause.message}`, { cause });
    }
    if (document.id !== folder) {
      throw new Error(
        `carriers/${folder}/carrier.json declares id ${JSON.stringify(document.id)}; `
        + 'the id must equal the folder name.',
      );
    }
    documents.push(document);
  }
  return documents;
}

/**
 * Folders that ship their own `adapter.ts`. An automatic carrier either runs a
 * universal provider or names one of these folders — its own, or the folder
 * whose adapter serves it (delivengo -> la-poste, quickpac -> planzer). There
 * is no free-text adapter name any more: a typo must fail the generator rather
 * than reach the registry.
 */
async function readAdapterFolders() {
  const entries = await readdir(carriersPath, { withFileTypes: true });
  const folders = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  const withAdapter = new Set();
  for (const folder of folders) {
    const found = await access(path.join(carriersPath, folder, 'adapter.ts'))
      .then(() => true, () => false);
    if (found) withAdapter.add(folder);
  }
  return withAdapter;
}

const carrierInputValidators = {
  trackingUrl: new Set(['planzerSharedUrl', 'planzerDeliveryUrl', 'dachserCapabilityUrl', 'instaboxCapabilityUrl', 'budbeeCapabilityUrl', 'truskCapabilityUrl', 'sevenHoursCapabilityUrl', 'pickupMtaaniCapabilityUrl', 'steadfastCapabilityUrl', 'freightwaysCapabilityUrl', 'amazonShareUrl', 'temuShareUrl', 'mendrixCapabilityUrl', 'transOFlexCapabilityUrl', 'trackYourParcelUrl']),
  postcode: new Set([
    'swissPostcode',
    'francePostcode',
    'germanyPostcode',
    'swissOrFrancePostcode',
    'internationalPostcode',
    'paackPostcode',
    'colisPrivePostcode',
  ]),
  phoneDigits: new Set(['phoneLastFour']),
  houseNumber: new Set(['houseNumber']),
};

/** Structural validation: the shape is owned by core/catalog/carrier.schema.json. */
async function validateCarrierSchema(documents) {
  const schema = JSON.parse(await readFile(carrierSchemaPath, 'utf8'));
  const ajv = new Ajv({ allErrors: true, allowUnionTypes: true });
  const validate = ajv.compile(schema);
  for (const carrier of documents) {
    if (!validate(carrier)) {
      const details = validate.errors
        .map((error) => `${error.instancePath || '/'} ${error.message}${error.params.allowedValues ? `: ${error.params.allowedValues.join(', ')}` : ''}`)
        .join('; ');
      throw new Error(`carriers/${carrier.id}/carrier.json is invalid: ${details}`);
    }
  }
}

/** Checks the schema cannot express: adapter/mode agreement, canary URLs, regexes. */
function validateCarrierSemantics(carrier, adapterFolders) {
  const where = `carriers/${carrier.id}/carrier.json`;
  const { tracking, portal } = carrier;
  if (
    (tracking.mode === 'automatic' && typeof tracking.adapter !== 'string')
    || (tracking.mode === 'link-only' && tracking.adapter !== null)
  ) {
    throw new Error(`${where} has an invalid tracking adapter`);
  }
  if (
    tracking.mode === 'automatic'
    && tracking.adapter !== 'universal'
    && !adapterFolders.has(tracking.adapter)
  ) {
    throw new Error(
      `${where} names tracking.adapter ${JSON.stringify(tracking.adapter)}, which is neither `
      + '"universal" nor a carrier folder containing adapter.ts.',
    );
  }
  // A carrier with no live official page is tracked through the universal providers, or by its adapter when the
  // service behind the page still answers. The apps show every page the catalog gives as a button, so it gives none.
  if (portal.noOfficialPage !== undefined) {
    if (tracking.mode !== 'automatic' || Object.hasOwn(plainHttpFrontDoors, carrier.id)
      || ['url', 'postcodeUrl', 'urlForms', 'searchUrl', 'helpUrl', 'canaryUrl'].some(field => portal[field] !== undefined)) {
      throw new Error(`${where} marks portal.noOfficialPage, so it must be automatic, stay out of scripts/plain-http-front-doors.mjs and define no portal.url, postcodeUrl, urlForms, searchUrl, helpUrl or canaryUrl`);
    }
  } else if (Object.hasOwn(plainHttpFrontDoors, carrier.id)) {
    if (tracking.mode !== 'automatic' || portal.canaryUrl !== undefined) {
      throw new Error(`${where} is listed in scripts/plain-http-front-doors.mjs, so it must be automatic and define no portal.canaryUrl`);
    }
  } else if (tracking.mode === 'automatic') {
    let canaryUrl;
    try {
      canaryUrl = new URL(portal.canaryUrl);
    } catch {
      throw new Error(`${where} must define a valid portal.canaryUrl`);
    }
    if (
      canaryUrl.protocol !== 'https:'
      || canaryUrl.username
      || canaryUrl.password
      || canaryUrl.search
      || canaryUrl.hash
    ) {
      throw new Error(`${where} must define a public HTTPS portal.canaryUrl`);
    }
  }
  // The apps open portal links over HTTPS; plain HTTP stays with the carriers whose site has none.
  const linkProtocols = Object.hasOwn(plainHttpFrontDoors, carrier.id) ? ['https:', 'http:'] : ['https:'];
  const links = [
    ...['url', 'postcodeUrl', 'searchUrl', 'helpUrl'].map(field => [`portal.${field}`, portal[field]]),
    ...(portal.urlForms ?? []).map((form, index) => [`portal.urlForms[${index}].url`, form.url]),
  ];
  for (const [field, template] of links) {
    if (template === undefined) continue;
    let link;
    try {
      link = new URL(template.replaceAll('{trackingNumber}', 'number').replaceAll('{postcode}', 'postcode'));
    } catch {
      throw new Error(`${where} must define a valid ${field}`);
    }
    if (link.username || link.password) throw new Error(`${where} must define a credential-free ${field}`);
    if (!linkProtocols.includes(link.protocol)) {
      throw new Error(`${where} must define an HTTPS ${field}, unless scripts/plain-http-front-doors.mjs lists its carrier`);
    }
  }
  // The groups a form writes are the ones its pattern has: clients would write anything else in their own way.
  for (const [index, form] of (portal.urlForms ?? []).entries()) {
    const groups = new RegExp(`${form.pattern}|`).exec('').length - 1;
    const written = [...(form.number ?? '').matchAll(/\$(\d)/g)].map(([, group]) => Number(group));
    if (portal.url === undefined || written.some(group => group > groups) || Array.from({ length: groups }, (_, group) => group + 1).some(group => !written.includes(group))) {
      throw new Error(`${where} defines portal.urlForms[${index}], so it must define portal.url and write each group of the pattern in the form's number`);
    }
  }
  // The postcode's page is the tracking page with one more value, for the parcels whose owner gave the carrier one, or
  // the page the carrier's own links open: one the link rules read.
  if (portal.postcodeUrl !== undefined) {
    const host = template => new URL(template.replaceAll('{trackingNumber}', 'number').replaceAll('{postcode}', 'postcode')).host;
    const own = portal.url === undefined ? [] : [host(portal.url), ...carrier.links.flatMap(rule => rule.postcodePath || rule.postcodeQuery ? rule.domains : [])];
    if (!own.includes(host(portal.postcodeUrl))
      || !(tracking.requirements ?? []).some(requirement => requirement.field === 'postcode')) {
      throw new Error(`${where} defines portal.postcodeUrl, so it must define portal.url, stand on its host or one whose links name a postcode, and take a postcode input`);
    }
  }
  // A page in the reader's language is the same link with another part in it: `localizedCarrierUrl` swaps the parts.
  for (const [index, parts] of (portal.languages ?? []).entries()) {
    const at = `${where} defines portal.languages[${index}], so`;
    const values = Object.values(parts);
    if (values.some((part, position) => values.some((other, place) => place !== position && other.includes(part)))) {
      throw new Error(`${at} none of its parts may stand inside another`);
    }
    const written = links.map(([, template]) => template).filter(template => template && values.some(part => template.includes(part)));
    if (!written.length) throw new Error(`${at} one of the portal's links must hold one of its parts`);
    for (const template of written) {
      const [own, ...more] = values.filter(part => template.includes(part));
      const host = link => new URL(link.replaceAll('{trackingNumber}', 'number').replaceAll('{postcode}', 'postcode')).host;
      if (more.length || template.split(own).length > 2 || values.some(part => host(template.replace(own, part)) !== host(template))) {
        throw new Error(`${at} a link must hold one of its parts once and stay on its host in every language`);
      }
    }
  }
  // One requirement per field, or several that each name the numbers they apply to.
  const fields = new Map();
  for (const requirement of tracking.requirements ?? []) {
    const validators = carrierInputValidators[requirement.field];
    const earlier = fields.get(requirement.field);
    const shared = earlier && !(earlier.whenTrackingNumber && requirement.whenTrackingNumber);
    if (!validators || shared || !validators.has(requirement.validator)) {
      throw new Error(`${where} has an invalid input requirement`);
    }
    fields.set(requirement.field, requirement);
    if (requirement.readsCountry && requirement.field !== 'postcode') throw new Error(`${where} reads a country only with a postcode`);
    if (requirement.replacedByUrl && (requirement.optional || requirement.field === 'trackingUrl' || !carrier.links.some((rule) => rule.capabilityParams))) {
      throw new Error(`${where} replaces only an input it requires, by a link one of its rules keeps`);
    }
    if (requirement.whenTrackingNumber) new RegExp(requirement.whenTrackingNumber);
    if (requirement.pattern) new RegExp(requirement.pattern);
  }
  const pickup = tracking.pickupInput;
  if (pickup) {
    if (pickup.optional !== true || !carrierInputValidators[pickup.field]?.has(pickup.validator)) {
      throw new Error(`${where} defines tracking.pickupInput, so it must be optional and its validator one its field accepts`);
    }
    if (pickup.whenTrackingNumber) new RegExp(pickup.whenTrackingNumber);
    if (pickup.pattern) new RegExp(pickup.pattern);
  }
  if (tracking.recognition?.pattern) new RegExp(tracking.recognition.pattern);
  if (tracking.browserRecognition?.pattern) new RegExp(tracking.browserRecognition.pattern);
  for (const rule of carrier.detection) {
    new RegExp(rule.pattern);
    if (rule.rawPattern) new RegExp(rule.rawPattern);
    // Preference orders suggestions; a high-confidence rule already selects.
    if (rule.preferred !== undefined && (rule.preferred !== true || rule.confidence !== 'low')) {
      throw new Error(`${where} detection rule ${rule.id} may only prefer a low-confidence match`);
    }
    // A high-confidence rule names its carrier wherever the number stands.
    if (rule.standalone !== undefined && (rule.standalone !== true || rule.confidence !== 'low')) {
      throw new Error(`${where} detection rule ${rule.id} may only keep a low-confidence match out of text`);
    }
    if (rule.servedCountriesOnly !== undefined && (rule.servedCountriesOnly !== true || rule.confidence !== 'low')) {
      throw new Error(`${where} detection rule ${rule.id} may only keep a low-confidence match to its countries`);
    }
    if (rule.servedCountryLookupsOnly !== undefined && (rule.servedCountryLookupsOnly !== true || rule.confidence !== 'low')) {
      throw new Error(`${where} detection rule ${rule.id} may only keep a low-confidence match to lookups from its countries`);
    }
    if (rule.lastResort !== undefined && (rule.lastResort !== true || rule.confidence !== 'low')) {
      throw new Error(`${where} detection rule ${rule.id} may only ask last about a low-confidence match`);
    }
    // A named-only shape stands apart from the rules detection reads, so a flag about how they offer a carrier says nothing.
    if (rule.namedOnly !== undefined && (rule.namedOnly !== true || rule.confidence !== 'low'
      || ['preferred', 'standalone', 'servedCountriesOnly', 'servedCountryLookupsOnly', 'lastResort'].some(flag => rule[flag] !== undefined))) {
      throw new Error(`${where} detection rule ${rule.id} may only keep a low-confidence match, with no other flag, to texts that name its carrier`);
    }
  }
  for (const rule of carrier.links) {
    for (const field of ['query', 'path', 'pathPattern', 'fragment']) {
      if (rule[field] !== undefined) new RegExp(rule[field], 'i');
    }
  }
}

/** Detection rule ids are referenced by the sweep and the collision file. */
function validateDetectionRuleIds(documents) {
  const owners = new Map();
  for (const carrier of documents) {
    for (const rule of carrier.detection) {
      const owner = owners.get(rule.id);
      if (owner) {
        throw new Error(`Detection rule id ${rule.id} is used by both ${owner} and ${carrier.id}`);
      }
      owners.set(rule.id, carrier.id);
    }
  }
}

/**
 * The unknown carrier's grey marks a parcel no carrier claims. A named carrier needs a colour
 * of its own: Peek's apps refuse a release that gives one the grey, so it never reaches them.
 */
function validateBrandColors(documents) {
  const unknown = documents.find(carrier => carrier.id === 'unknown');
  if (!unknown) return;
  const grey = unknown.brand.color.toLowerCase();
  const greyed = documents.filter(carrier => carrier.id !== 'unknown' && carrier.brand.color.toLowerCase() === grey);
  if (greyed.length) {
    throw new Error(
      `${greyed.map(carrier => `carriers/${carrier.id}/carrier.json`).join(', ')} use${greyed.length === 1 ? 's' : ''} `
      + `the unknown carrier's ${grey} as brand.color; give each the colour of its logo or site.`,
    );
  }
}

// ---------------------------------------------------------------------------
// Folders -> x-carriers
// ---------------------------------------------------------------------------

/** The rules detection reads: a named-only shape is published apart, so clients that know no such flag never read it. */
const detectionRules = carrier => carrier.detection.filter(rule => !rule.namedOnly);

function contractDetectionRule(rule) {
  // `id` stays out of the published contract, which keeps the old shape; DETECTION_RULE_IDS carries it. A named-only
  // rule is in `namedOnlyRules`, so the flag itself is left out.
  const contractRule = { pattern: rule.pattern, confidence: rule.confidence };
  if (rule.rawPattern !== undefined) contractRule.rawPattern = rule.rawPattern;
  if (rule.checksum !== undefined) contractRule.checksum = rule.checksum;
  if (rule.preferred !== undefined) contractRule.preferred = rule.preferred;
  if (rule.standalone !== undefined) contractRule.standalone = rule.standalone;
  if (rule.servedCountriesOnly !== undefined) contractRule.servedCountriesOnly = rule.servedCountriesOnly;
  if (rule.servedCountryLookupsOnly !== undefined) contractRule.servedCountryLookupsOnly = rule.servedCountryLookupsOnly;
  if (rule.lastResort !== undefined) contractRule.lastResort = rule.lastResort;
  return contractRule;
}

function contractTracking(tracking) {
  const contractValue = { mode: tracking.mode, adapter: tracking.adapter };
  if (tracking.upstreamName !== undefined) contractValue.upstreamName = tracking.upstreamName;
  if (tracking.requirements !== undefined) contractValue.requirements = tracking.requirements;
  // Clients ask for it on the page of a parcel that waits.
  if (tracking.pickupInput !== undefined) contractValue.pickupInput = tracking.pickupInput;
  // Clients predict which carriers the Add sheet's recognition asks.
  if (tracking.recognition !== undefined) contractValue.recognitionRank = tracking.recognition.rank;
  if (tracking.recognition?.pattern !== undefined) contractValue.recognitionPattern = tracking.recognition.pattern;
  if (tracking.recognition?.servedCountriesOnly) contractValue.recognitionServedCountriesOnly = true;
  if (tracking.browserRecognition !== undefined) contractValue.browserRecognitionRank = tracking.browserRecognition.rank;
  if (tracking.browserRecognition?.pattern !== undefined) contractValue.browserRecognitionPattern = tracking.browserRecognition.pattern;
  if (tracking.refresh !== undefined) contractValue.refresh = tracking.refresh;
  if (tracking.localClocks !== undefined) contractValue.localClocks = tracking.localClocks;
  // Consumers read the day of a scan on its place's clock, not on the clock the page states.
  if (tracking.pageClock !== undefined) contractValue.pageClock = tracking.pageClock;
  // Consumers need not ask fallback providers for the clock of a scan dated by its day alone.
  if (tracking.dateOnlyScans !== undefined) contractValue.dateOnlyScans = tracking.dateOnlyScans;
  // No fallback provider is asked about a link's token, and clients need not show it.
  if (tracking.linkToken !== undefined) contractValue.linkToken = tracking.linkToken;
  // Clients space out repeated lookups that can open a browser.
  if (tracking.browser !== undefined) contractValue.browser = tracking.browser;
  return contractValue;
}

/** The keys of an x-carriers entry, in the order `contractEntry` writes them. */
const ENTRY_KEYS = ['displayName', 'displayNames', 'color', 'aliases', 'countries', 'selectable', 'timezone', 'tracking', 'canaryUrl',
  'noOfficialPage', 'trackingUrlTemplate', 'postcodeTrackingUrlTemplate', 'trackingUrlForms', 'trackingSearchUrl', 'trackingSiteName', 'helpUrl', 'pageLanguages', 'hidesDestinationLeg', 'linkRules', 'detectionRules',
  'namedOnlyRules'];

/** Projects one carrier.json onto the published x-carriers entry shape. */
function contractEntry(carrier) {
  const entry = { displayName: carrier.displayName };
  if (carrier.displayNames !== undefined) entry.displayNames = carrier.displayNames;
  entry.color = carrier.brand.color;
  // The carrier pickers search other names and show and search countries.
  if (carrier.aliases.length) entry.aliases = carrier.aliases;
  if (carrier.region.countries.length) entry.countries = carrier.region.countries;
  entry.selectable = carrier.selectable;
  entry.timezone = carrier.timezone;
  entry.tracking = contractTracking(carrier.tracking);
  if (carrier.portal.canaryUrl !== undefined) entry.canaryUrl = carrier.portal.canaryUrl;
  // Consumers tell a carrier with no live official page apart, and the canary skips it.
  if (carrier.portal.noOfficialPage !== undefined) entry.noOfficialPage = carrier.portal.noOfficialPage;
  if (carrier.portal.url !== undefined) entry.trackingUrlTemplate = carrier.portal.url;
  if (carrier.portal.postcodeUrl !== undefined) entry.postcodeTrackingUrlTemplate = carrier.portal.postcodeUrl;
  // Consumers build the link of a number that the page takes in another form, or that another page opens.
  if (carrier.portal.urlForms !== undefined) entry.trackingUrlForms = carrier.portal.urlForms;
  if (carrier.portal.searchUrl !== undefined) entry.trackingSearchUrl = carrier.portal.searchUrl;
  if (carrier.portal.siteName !== undefined) entry.trackingSiteName = carrier.portal.siteName;
  if (carrier.portal.helpUrl !== undefined) entry.helpUrl = carrier.portal.helpUrl;
  // Consumers swap one language's part of a link for another's, so the page opens in the reader's.
  if (carrier.portal.languages !== undefined) entry.pageLanguages = carrier.portal.languages;
  if (carrier.portal.hidesDestinationLeg !== undefined) entry.hidesDestinationLeg = carrier.portal.hidesDestinationLeg;
  entry.linkRules = carrier.links;
  entry.detectionRules = detectionRules(carrier).map(contractDetectionRule);
  // Short codes valid only beside the carrier's name, apart from `detectionRules`: the released apps read every rule
  // there as one that offers its carrier for any number of the shape, and skip a key they don't know.
  const namedOnly = carrier.detection.filter(rule => rule.namedOnly).map(contractDetectionRule);
  if (namedOnly.length) entry.namedOnlyRules = namedOnly;
  return entry;
}


const documents = await readCarrierDocuments();
await validateCarrierSchema(documents);
const adapters = await readAdapterFolders();
documents.forEach(document => validateCarrierSemantics(document, adapters));
validateDetectionRuleIds(documents);
validateBrandColors(documents);
const order = JSON.parse(await readFile(path.join(root, 'data/carrier-order.json'), 'utf8'));
const byId = new Map(documents.map(document => [document.id, document]));
const ids = [...order.filter(id => byId.has(id)), ...documents.map(document => document.id).filter(id => !order.includes(id))];
const catalog = Object.fromEntries(ids.map(id => [id, contractEntry(byId.get(id))]));
// Most rule ids are the carrier's and the rule's place among its rules, from 1: the table lists the others, by place from 0.
const namedRuleIds = ids.map(id => [id, Object.fromEntries(detectionRules(byId.get(id)).map((rule, index) => [index, rule.id])
  .filter(([index, rule]) => rule !== `${id}-${index + 1}`))]).filter(([, named]) => Object.keys(named).length);
// The ids are read back from the table's own keys, which come in the order written unless one reads as an array index.
if (ids.some(id => /^\d+$/.test(id))) throw new Error('A carrier id of digits alone would leave the order of the table');
const stages = JSON.parse(await readFile(path.join(root, 'data/stages.json'), 'utf8'));
// The catalog is emitted as JSON text that JSON.parse reads when the module loads: engines read JSON faster than an
// object literal of the same size. Each carrier's entry is one single-quoted string on its own line, so a change to
// one carrier stays one line of diff, and the line list is an array rather than a chain of concatenations.
const quoted = text => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const jsonTable = (type, entries) => [
  `${type} = /* @__PURE__ */ JSON.parse('{' + [`,
  ...entries.map(([id, value]) => `  ${quoted(`${JSON.stringify(id)}:${JSON.stringify(value)}`)},`),
  "].join(',') + '}');",
];
const header = ['// SPDX-License-Identifier: AGPL-3.0-only', '/* Generated by scripts/generate-catalog.mjs. Do not edit. */', ''];
// A browser bundle reads its table through `#catalog`, which leaves out what no browser screen needs: the canary's
// page, and the search and help pages, which `universal-parcel-scraper/pages` serves from a chunk of their own.
const PAGE_KEYS = ['trackingSearchUrl', 'helpUrl'];
const NODE_ONLY_KEYS = ['canaryUrl', ...PAGE_KEYS];
for (const id of ids) {
  const positions = Object.keys(catalog[id]).map(key => ENTRY_KEYS.indexOf(key));
  if (positions.some((position, index) => position < 0 || (index > 0 && position <= positions[index - 1]))) {
    throw new Error(`${id}: contractEntry writes keys outside ENTRY_KEYS's order, which the whole table's entries follow`);
  }
}
const pick = (entry, keys) => Object.fromEntries(Object.entries(entry).filter(([key]) => keys.includes(key)));
const browserEntries = ids.map(id => [id, Object.fromEntries(Object.entries(catalog[id]).filter(([key]) => !NODE_ONLY_KEYS.includes(key)))]);
const pageEntries = ids.map(id => [id, pick(catalog[id], PAGE_KEYS)]).filter(([, pages]) => Object.keys(pages).length);
const canaryEntries = ids.filter(id => catalog[id].canaryUrl !== undefined).map(id => [id, catalog[id].canaryUrl]);
const browserCatalog = [
  ...header,
  "import type { CarrierDefinition } from '../core/catalog/types.js';", '',
  '/** The carriers without `canaryUrl`, `trackingSearchUrl` and `helpUrl`: what a browser bundle reads through `#catalog`. */',
  // A literal type of the whole catalog grows past what TypeScript writes into declarations.
  ...jsonTable('export const CARRIER_CATALOG: Readonly<Record<CarrierId, CarrierDefinition>>', browserEntries), '',
  // The ids are a type alone: at run time the table's own keys say them again.
  `type CarrierIds = readonly ${JSON.stringify(ids, null, 2)};`,
  'export const CARRIER_IDS: CarrierIds = /* @__PURE__ */ Object.keys(CARRIER_CATALOG) as unknown as CarrierIds;',
  'export type CarrierId = CarrierIds[number];', '',
  '/** The detection rule ids other than the carrier\'s and the rule\'s place, `<carrier>-1` for its first, by place from 0. */',
  ...jsonTable('const NAMED_RULE_IDS: Readonly<Partial<Record<CarrierId, Readonly<Record<number, string>>>>>', namedRuleIds), '',
  '/** The id of a carrier\'s detection rule, by its place in `detectionRules`, from 0. */',
  'export function detectionRuleId(carrier: CarrierId, index: number): string {',
  '  return NAMED_RULE_IDS[carrier]?.[index] ?? `${carrier}-${index + 1}`;',
  '}', '',
  '/** Each carrier\'s detection rule ids, in the order of its `detectionRules`. */',
  'export const DETECTION_RULE_IDS = /* @__PURE__ */ (() => Object.fromEntries(CARRIER_IDS.map((id) => [',
  '  id, CARRIER_CATALOG[id].detectionRules.map((_, index) => detectionRuleId(id, index)),',
  '])))() as unknown as Readonly<Record<CarrierId, readonly string[]>>;', '',
  `export const STAGES = ${JSON.stringify(stages, null, 2)} as const;`,
  'export type Stage = (typeof STAGES)[number];', '',
].join('\n');
const carrierPages = [
  ...header,
  "import type { CarrierPages } from '../core/catalog/types.js';",
  "import type { CarrierId } from './catalog.browser.js';", '',
  '/** Each carrier\'s search and help pages, for the carriers that have one. */',
  ...jsonTable('export const CARRIER_PAGES: Readonly<Partial<Record<CarrierId, CarrierPages>>>', pageEntries), '',
].join('\n');
const canaryUrls = [
  ...header,
  "import type { CarrierId } from './catalog.browser.js';", '',
  '/** The public page the canary opens for each carrier that has one. */',
  ...jsonTable('export const CANARY_URLS: Readonly<Partial<Record<CarrierId, string>>>', canaryEntries), '',
].join('\n');
const generated = [
  ...header,
  "import type { CarrierDefinition } from '../core/catalog/types.js';",
  "import { CARRIER_CATALOG as BROWSER_CATALOG, type CarrierId } from './catalog.browser.js';",
  "import { CARRIER_PAGES } from './carrierPages.js';",
  "import { CANARY_URLS } from './canaryUrls.js';", '',
  "export { CARRIER_IDS, DETECTION_RULE_IDS, detectionRuleId, STAGES, type CarrierId, type Stage } from './catalog.browser.js';", '',
  `const ENTRY_KEYS = ${JSON.stringify(ENTRY_KEYS)} as const;`, '',
  '/** The whole table, as `data/catalog.json` gives it: what Node reads through `#catalog`. */',
  'export const CARRIER_CATALOG: Readonly<Record<CarrierId, CarrierDefinition>> = /* @__PURE__ */ Object.fromEntries(',
  '  Object.entries(BROWSER_CATALOG).map(([id, entry]) => {',
  '    const whole: Record<string, unknown> = { ...entry, ...CARRIER_PAGES[id as CarrierId], canaryUrl: CANARY_URLS[id as CarrierId] };',
  '    return [id, Object.fromEntries(ENTRY_KEYS.filter((key) => whole[key] !== undefined).map((key) => [key, whole[key]]))];',
  '  }),',
  // Each entry has the keys of a CarrierDefinition: generated from the same carrier.json as the browser table's.
  ') as unknown as Record<CarrierId, CarrierDefinition>;', '',
].join('\n');
const outputs = {
  'data/catalog.json': JSON.stringify(catalog, null, 2)+'\n', 'data/carrier.schema.json': await readFile(carrierSchemaPath, 'utf8'),
  'generated/catalog.ts': generated, 'generated/catalog.browser.ts': browserCatalog, 'generated/carrierPages.ts': carrierPages, 'generated/canaryUrls.ts': canaryUrls,
};
for (const [relative, content] of Object.entries(outputs)) {
  const file = path.join(root, relative);
  if (process.argv.includes('--check')) {
    if (await readFile(file, 'utf8').catch(() => '') !== content) throw new Error(`${relative} is stale; run npm run generate`);
  } else { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, content); }
}
console.log(`Catalog: ${ids.length} carriers.`);
