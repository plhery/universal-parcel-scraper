// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Paul-Louis Hery
/*
 * Generates generated/scanTemplates.ts: the scan templates the carriers' statuses.json entries name, by
 * carrier, keyed by provider code or by wording in `normalizeStatusWording` form, with the wording's language.
 *
 * An entry without a wording keys its template by its code. One whose wording has a placeholder, such as
 * <town>, keys it by the words around it, as a pattern, and by its code too when no other entry gives that
 * code another scan. The rest key it by their wording, and by its `english`. data/scan-templates.json holds the
 * templates' text in every language. The script fails on a template that is not there, an entry without a
 * language, a stage the template's disagrees with, and two templates for one key of a carrier. A template whose
 * stage is null is a notice, which moves the parcel nowhere by itself: an entry of any stage, or of none, may name it.
 * `templateAt` names other templates for the same words where a parser gives the scan another stage than the entry's, by
 * that stage: iMile's "Your order has been received." is an arrival at a depot, and the acceptance as its first scan.
 * They go with that carrier's parser: a wording it shares is shared with the entry's own template alone.
 *
 * A code takes any wording under it and a pattern anything in place of its placeholder, the pattern with the most words
 * first. An entry they would tell as another scan is told apart: with a code and a wording, by both; without a template,
 * by none. So are two entries of one wording whose codes give it two templates.
 *
 * A template says no more than its wording does, so a wording one carrier's entry templates is the same scan
 * with any other carrier: those are the shared wordings. Four carriers in five settle a template, of five or more that
 * name one. A wording whose entries disagree otherwise, on the template, its language or the stage, stays with the carriers
 * that name one, unless two name the same template and nine carriers in ten give its stage. So does a single word only one
 * carrier's entry templates, and "Arrival" or "Departure" alone, whose entries can agree and still not say what arrives, and
 * "Payment required", which does not say for what.
 *
 * Such a wording can still mean one thing at each stage, as "Shipment arrived at facility" is the parcel's acceptance or an arrival
 * on its way: at a stage whose entries agree so, it is shared there alone (`STAGED_SCAN_TEMPLATES`).
 *
 * A shared wording that any carrier's entry gives another template or stage, or templates at other stages, is also listed as one
 * whose carrier must be known: read with any carrier but told to no reader while nobody knows whose scan it is.
 *
 * An entry with `own` holds a meaning its carrier alone gives the words, as Stone3PL's "Departed" is its ship's: it names that
 * carrier's template and leaves the one the others share as it is.
 *
 * A Chinese wording that names offices in 【】, "邮件到达处理中心【…】", is shared without them, and a sentence in another language
 * that names its sites so, "【…】Arrived.", with the brackets left empty. Results show the brackets no more
 * where a word leads to the name, so such a sentence is also listed as it then reads: "Your order has arrived at …".
 *
 * Results show a wording without what scanWords takes out of it, such as the sentence that announces a link or the Chinese
 * beside its English, so a wording is keyed as the carrier gives it and as results show it.
 * `--check` fails when the committed file is stale.
 */
import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The sources import each other as the build names them, ".js".
registerHooks({
  resolve: (specifier, context, next) => next(context.parentURL?.endsWith('.ts') && /^\..*\.js$/.test(specifier)
    ? specifier.replace(/\.js$/, '.ts') : specifier, context),
});
const { scanWords } = await import('../core/result/plainWords.ts');
const { normalizeStatusWording: normalize } = await import('../core/status/statusMap.ts');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputPath = path.join(root, 'generated', 'scanTemplates.ts');
const read = (file) => JSON.parse(readFileSync(path.join(root, file), 'utf8'));

const placeholder = /<[^>]+>|…/;
/** A pattern's source: the wording in `normalize` form with something in place of each placeholder. */
const patternOf = (wording) => normalize(wording).split(placeholder)
  .map((part) => part.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')).join('.+');
/** The same as `sharedWording` in core/status/templates.ts. */
const shared = (wording) => normalize(wording).replace(/[\s.!。]+$/u, '');

const han = /\p{Script=Han}/u;
/** The same as `wordingWithoutNames` and `wordingsAtSites` in core/status/templates.ts, of an entry whose only placeholders are the offices it names. */
const withoutNames = (wording) => {
  if (!han.test(wording)) {
    if (!/【\s*(?:<[^<>]+>|…)?\s*】/u.test(wording)) return undefined;
    const emptied = shared(wording.replace(/【\s*(?:<[^<>]+>|…)?\s*】(?:\s*【\s*(?:<[^<>]+>|…)?\s*】)*/gu, '【】').replace(/\s*(【[^【】]*】)\s*/gu, '$1'));
    return placeholder.test(emptied) || !/\p{L}{4}/u.test(emptied) ? undefined : emptied;
  }
  const bare = shared(wording.replace(/【\s*(?:<[^<>]+>|…)\s*】|…/gu, ''));
  return !placeholder.test(bare) && (bare.match(/\p{Script=Han}/gu)?.length ?? 0) >= (bare.startsWith('已') ? 3 : 4) ? bare : undefined;
};
const lastPlace = /\[(<[^>]+>)\]$/;
/**
 * A wording in its language as the carrier gives it, then as results show it beside its stage and its place where that
 * differs: in English without its Chinese, and without the place in brackets that ends it.
 */
const given = (wording, language, stage) => {
  const shown = scanWords(wording, stage, lastPlace.exec(wording)?.[1]);
  return normalize(shown) === normalize(wording) ? [[wording, language]] : [[wording, language], [shown, han.test(wording) && !han.test(shown) ? 'en' : language]];
};

/** A word alone, such as "Departure", which can be a flight's with one carrier and a truck's with another. */
const oneWord = /^[\p{Script=Latin}\p{Script=Cyrillic}]+$/u;
/**
 * The wordings that stay with the carriers that template them, however many do: a facility's scan or a flight's, import
 * charges or cash on delivery, a posting or its data alone, customs clearance done or begun, of a parcel that leaves or comes in, papers
 * customs or the delivery company misses, a parcel collected from its sender, for the round or by its recipient, or goods at the airport,
 * a branch or a collection point where it starts, passes or waits. "Shipment loaded" may name a vehicle or a ship, and a destination the
 * country or a depot.
 */
const eitherWay = new Set(['arrival', 'departure', '抵达', 'payment required', 'despacho aduaneiro', 'incomplete documentation',
  'shipment arrived at an air hub', 'shipment loaded',
  'your parcel has been collected', 'shipment ready for collection', 'registered for collection', 'your order has been received',
  'arrived at the post office', 'arrived at the collection point', 'arrived to the branch', 'transferred to pick-up location',
  'collected at the post office', 'the parcel has been collected and is on its way', 'the goods have been picked up',
  'package has been picked up',
  'packet has arrived at the final destination', 'arrival at the collection center', 'arrival processing center',
  'arrived at transit logistics facility', 'domestic sorting center inbound', 'the package has arrived at the operation center',
  'item created', 'arriving at the terminal', 'shipping by courier', 'customs declaration completed', 'import customs clearance',
  'clearance in progress', 'arrived at destination', 'international transit', '已提货', '已收取',
  'arrived at airport', 'arrived at the airport', 'shipment arrived at the airport', 'arrived at international airport',
  'arrived at the international airport', 'arrival at the airport', 'arrive at international airport',
  'manifestado', 'order received from the sender', 'preparing for customer collection']);

const { languages, templates } = read('data/scan-templates.json');
const stages = new Set(read('data/stages.json'));
const problems = [];
for (const [id, template] of Object.entries(templates)) {
  if (!/^[a-z][a-z0-9_]*$/.test(id)) problems.push(`template ${id}: the id is not snake_case`);
  if (template.stage !== null && !stages.has(template.stage)) problems.push(`template ${id}: unknown stage ${template.stage}`);
  const given = Object.keys(template.text);
  if (given.join() !== languages.join()) problems.push(`template ${id}: needs ${languages.join(', ')} in that order`);
  for (const language of languages) {
    const text = template.text[language];
    if (typeof text !== 'string' || !text || text !== text.trim()) problems.push(`template ${id}: no ${language} text`);
  }
}

/** Whether a stage is the template's, or the template is a notice, which any stage can hold. The way back is an exception until the sender has the parcel, or a return where the history ends with it. */
const says = (template, stage) => template?.stage === null || stage === template?.stage || (template?.stage === 'returned' && stage === 'exception');

/** What an entry's wording leads to: its template, the wording's language, and its templates at other stages. */
const keyOf = ({ template, templateAt }, language) => (templateAt ? [template, language, templateAt] : [template, language]);

const carriers = {};
/** Adds a carrier to those that name a template key. */
const vote = (keys, key, folder) => keys.set(key, (keys.get(key) ?? new Set()).add(folder));
/**
 * Every wording of an entry, in `shared` form: its template keys with the carriers that name each, the carriers that name one, each
 * carrier's stage, and its template keys at each stage.
 */
const wordingUse = new Map();
/** What each entry says of a wording, in `shared` form. */
const entriesOf = new Map();
/** By carrier, the wordings of its entries that name no template, with each entry's code and stage. */
const untold = new Map();
for (const folder of readdirSync(path.join(root, 'carriers')).sort()) {
  const file = `carriers/${folder}/statuses.json`;
  if (!existsSync(path.join(root, file))) continue;
  const codes = new Map();
  const wordings = new Map();
  const patterns = new Map();
  const add = (keys, key, value, at) => {
    const known = keys.get(key);
    if (known && JSON.stringify(known) !== JSON.stringify(value)) {
      problems.push(`${file} entry ${at}: ${JSON.stringify(key)} is already ${JSON.stringify(known)}, not ${JSON.stringify(value)}`);
    } else keys.set(key, value);
  };
  const { entries } = read(file);
  /** The templates each wording has, to key the ones a code tells apart by both. */
  const said = new Map();
  for (const { wording, template, language } of entries) {
    if (!wording || !template || placeholder.test(wording)) continue;
    const key = normalize(wording);
    said.set(key, (said.get(key) ?? new Set()).add(`${template}/${language}`));
  }
  const toldByCode = (entry) => entry.code !== undefined && said.get(normalize(entry.wording))?.size > 1;
  const both = new Map();
  entries.forEach((entry, at) => {
    if (entry.own !== undefined && (entry.own !== true || !entry.template)) problems.push(`${file} entry ${at}: own is true, beside the template it holds`);
    for (const [wording, language] of [[entry.wording, entry.language], [entry.english, 'en']]) {
      const bare = wording && (placeholder.test(wording) || wording.includes('【】')) ? withoutNames(wording) : undefined;
      if (!wording || (placeholder.test(wording) && !bare)) continue;
      for (const [key, spoken] of bare ? [[bare, language]] : new Map(given(wording, language, entry.stage).map(([words, spoken]) => [shared(words), spoken]))) {
        const use = wordingUse.get(key) ?? { keys: new Map(), named: new Set(), stages: new Set(), at: new Map() };
        // Words this carrier's codes give two meanings say nothing of what they mean with another.
        if (entry.template && !entry.own && !toldByCode(entry)) {
          const told = JSON.stringify([entry.template, spoken]);
          vote(use.keys, told, folder);
          use.named.add(folder);
          const stage = templates[entry.template]?.stage ?? entry.stage;
          if (stage) vote(use.at.get(stage) ?? use.at.set(stage, new Map()).get(stage), told, folder);
        }
        if (entry.stage && !entry.own) use.stages.add(`${entry.stage} ${folder}`);
        wordingUse.set(key, use);
        entriesOf.set(key, [...entriesOf.get(key) ?? [], entry]);
      }
    }
    if (entry.template === undefined) {
      if (entry.stage && entry.wording && !placeholder.test(entry.wording)) untold.set(folder, [...untold.get(folder) ?? [], entry]);
      return;
    }
    const template = templates[entry.template];
    if (!template) return problems.push(`${file} entry ${at}: unknown template ${entry.template}`);
    if (!entry.language) return problems.push(`${file} entry ${at}: a templated entry needs its language`);
    if (entry.stage && !says(template, entry.stage)) {
      return problems.push(`${file} entry ${at}: stage ${entry.stage}, but ${entry.template} is ${template.stage}`);
    }
    for (const [stage, other] of Object.entries(entry.templateAt ?? {})) {
      if (!stages.has(stage) || stage === entry.stage) problems.push(`${file} entry ${at}: templateAt needs another stage than ${stage}`);
      else if (!templates[other] || !says(templates[other], stage)) problems.push(`${file} entry ${at}: ${other} says nothing of a scan at ${stage}`);
    }
    const key = keyOf(entry, entry.language);
    if (!entry.wording) {
      if (entry.code === undefined) problems.push(`${file} entry ${at}: a templated entry needs a code or a wording`);
      else add(codes, String(entry.code), key, at);
    } else if (placeholder.test(entry.wording)) {
      const ownCode = entry.code !== undefined && !entries.some((other) => other.code === entry.code
        && (other.template !== entry.template || other.language !== entry.language));
      if (ownCode) add(codes, String(entry.code), key, at);
      const said = entry.wording.split(placeholder).join('').replace(/[^\p{L}]/gu, '');
      // A Chinese character says as much as two letters, and an office in 【】 leaves no doubt where the words end ("抵达【<office>】").
      const han = said.match(/\p{Script=Han}/gu)?.length ?? 0;
      if (said.length + han > 5 || (han > 1 && /【<[^>]+>】/u.test(entry.wording))) {
        for (const [wording, language] of given(entry.wording, entry.language, entry.stage)) {
          if (placeholder.test(wording)) add(patterns, patternOf(wording), keyOf(entry, language), at);
          else add(wordings, normalize(wording), keyOf(entry, language), at);
        }
      } else if (!ownCode && !withoutNames(entry.wording)) problems.push(`${file} entry ${at}: says too little around its placeholder to be told by its wording`);
    } else if (toldByCode(entry)) add(both, `${entry.code} ${normalize(entry.wording)}`, key, at);
    else {
      const inEnglish = entry.english ? given(entry.english, 'en', entry.stage) : [];
      for (const [wording, language] of [...given(entry.wording, entry.language, entry.stage), ...inEnglish]) add(wordings, normalize(wording), keyOf(entry, language), at);
    }
  });
  const mostWords = [...patterns].sort(([a], [b]) => b.length - a.length || a.localeCompare(b));
  const alone = new Set(entries.filter(({ own, wording }) => own && wording).map(({ wording }) => normalize(wording)));
  const compiled = mostWords.map(([source, key]) => [new RegExp(`^${source}$`, 'u'), key]);
  entries.forEach((entry, at) => {
    if (!entry.wording) return;
    const code = entry.code === undefined ? undefined : String(entry.code);
    const open = placeholder.test(entry.wording);
    const words = normalize(entry.wording.split(placeholder).join('x'));
    const own = entry.template ? keyOf(entry, entry.language) : null;
    const another = (key) => key && (own ? key[0] !== own[0] : entry.stage && !says(templates[key[0]], entry.stage));
    if (codes.has(code)) {
      if (another(codes.get(code)) && !open) both.set(`${code} ${words}`, own);
    } else if (!own && alone.has(words) && another(wordings.get(words))) {
      problems.push(`${file} entry ${at}: an entry with own gives its wording ${wordings.get(words)[0]}: name its own template`);
    } else if (!wordings.has(words) && another(compiled.find(([pattern]) => pattern.test(words))?.[1])) {
      if (!own && !open) wordings.set(words, null);
      else if (!own && code !== undefined) codes.set(code, null);
      else problems.push(`${file} entry ${at}: the pattern of another entry takes its wording`);
    }
  });
  if (codes.size || wordings.size || patterns.size) {
    carriers[folder] = {
      ...(both.size ? { both: Object.fromEntries([...both].sort(([a], [b]) => a.localeCompare(b))) } : {}),
      ...(codes.size ? { codes: Object.fromEntries([...codes].sort(([a], [b]) => a.localeCompare(b))) } : {}),
      ...(wordings.size ? { wordings: Object.fromEntries([...wordings].sort(([a], [b]) => a.localeCompare(b))) } : {}),
      ...(patterns.size ? { patterns: Object.fromEntries(mostWords) } : {}),
    };
  }
}
/** Clearance done, of a parcel that came in or went out: words some carriers write for one side alone say no more than that elsewhere. */
const eitherSide = { import_customs_cleared: 'customs_cleared', export_customs_cleared: 'customs_cleared' };
/** The template key a wording's carriers agree on: all of them, or four in five where five or more name one. */
const oneKey = (keys) => {
  if (!keys.size) return undefined;
  if (keys.size === 1) return JSON.parse([...keys.keys()][0]);
  const sides = new Set([...keys.keys()].map((key) => JSON.parse(key)).map(([template, ...rest]) => JSON.stringify([eitherSide[template] ?? template, ...rest])));
  if (sides.size === 1 && keys.has([...sides][0])) return JSON.parse([...sides][0]);
  const [most, by] = [...keys].reduce((best, next) => (next[1].size > best[1].size ? next : best));
  const named = new Set([...keys.values()].flatMap((folders) => [...folders])).size;
  return named >= 5 && by.size >= named * 0.8 ? JSON.parse(most) : undefined;
};
const sharedKeys = [...wordingUse].flatMap(([wording, { keys, named, stages: stated }]) => {
  // A word alone that one carrier means otherwise is shared by its stage at most.
  const key = keys.size > 1 && oneWord.test(wording) ? undefined : oneKey(keys);
  if (!wording || !key || eitherWay.has(wording) || (named.size < 2 && oneWord.test(wording))) return [];
  const [template] = key;
  // A carrier that also gives the wording another stage by a code of its own, as on the way back, still agrees.
  const agree = new Set([...stated].filter((stage) => says(templates[template], stage.split(' ')[0])).map((stage) => stage.split(' ')[1]));
  const agreeing = [...stated].filter((stage) => agree.has(stage.split(' ')[1])).length;
  const settled = agreeing === stated.size || (named.size > 1 && agreeing >= stated.size * 0.9);
  return settled ? [[wording, key]] : [];
}).sort(([a], [b]) => a.localeCompare(b));
const sharedAnywhere = new Set(sharedKeys.map(([wording]) => wording));
/** The wordings that aren't shared, by the stage at which they mean one thing. */
const stagedKeys = [...wordingUse].flatMap(([wording, { at }]) => {
  if (!wording || sharedAnywhere.has(wording) || eitherWay.has(wording)) return [];
  const told = [...at].flatMap(([stage, keys]) => {
    const key = oneKey(keys);
    return key && ([...keys.values()].flatMap((folders) => [...folders]).length > 1 || !oneWord.test(wording)) ? [[stage, key]] : [];
  });
  return told.length ? [[wording, Object.fromEntries(told.sort(([a], [b]) => a.localeCompare(b)))]] : [];
}).sort(([a], [b]) => a.localeCompare(b));

// A carrier that files a shared wording under another step may mean something else by it, as the South African Post Office by
// "FINAL DELIVERY", its last notice to collect. No template tells that scan where it would end the parcel's way or call the reader to
// collect it, nor where the wording is one word ("Arrived", the driver at the door); by the scan's code where another code of the
// carrier's agrees, a template of its own included ("Arrival", the empty truck at the shipper). A longer wording means what it
// says and keeps the template.
const ending = new Set(['delivered', 'ready_for_pickup', 'returned']);
const sharedTemplate = new Map(sharedKeys.map(([wording, [template]]) => [wording, templates[template]]));
for (const [folder, entries] of untold) {
  for (const { code, wording, stage } of entries) {
    const template = sharedTemplate.get(shared(wording)) ?? templates[carriers[folder]?.wordings?.[normalize(wording)]?.[0]];
    if (!template || says(template, stage) || !(ending.has(template.stage) || oneWord.test(shared(wording)))) continue;
    const key = normalize(wording);
    const agrees = [...wordingUse.get(shared(wording))?.stages ?? []].some((stated) => stated.endsWith(` ${folder}`) && says(template, stated.split(' ')[0]));
    if (agrees && code === undefined) continue;
    const [kind, told] = agrees ? ['both', `${code} ${key}`] : ['wordings', key];
    const own = (carriers[folder] ??= {})[kind] ??= {};
    if (!Object.hasOwn(own, told)) own[told] = null;
  }
}

/** The shared sentences whose sites results show without the 【】, as `scanWords` leaves them. */
const siteKeys = sharedKeys.flatMap(([wording, key]) => {
  if (!wording.includes('【】') || han.test(wording)) return [];
  const shown = shared(scanWords(wording.replaceAll('【】', '【…】')));
  return shown.includes('【') ? [] : [[shown, key, wording]];
});

/** Whether a carrier's entry gives a shared wording another template than all share, or a stage that template doesn't say. */
const meansOtherwise = (wording, shares) => entriesOf.get(wording).some(({ template, templateAt, stage }) =>
  templateAt || (template && template !== shares) || (stage && !says(templates[shares], stage)));
const carrierKeys = sharedKeys.filter(([wording, [template]]) => meansOtherwise(wording, template)).map(([wording]) => wording);
for (const [shown, , wording] of siteKeys) if (carrierKeys.includes(wording)) carrierKeys.push(shown);

if (problems.length) throw new Error(`Scan templates:\n${problems.join('\n')}`);

const content = [
  '/* This file is generated by scripts/generate-scan-templates.mjs from the carriers\' statuses.json. Do not edit. */',
  '',
  '/** A scan template\'s id, the language of the carrier wording it stands for, and the templates the wording has at other stages. */',
  'export type ScanTemplateKey = readonly [template: string, language: string, at?: Readonly<Record<string, string>>];',
  '',
  '/** The stage each template says, null for a notice, which any stage can hold. */',
  'export const SCAN_TEMPLATE_STAGES: Readonly<Record<string, string | null>> = {',
  ...Object.entries(templates).map(([id, { stage }]) => `  ${id}: ${JSON.stringify(stage)},`),
  '};',
  '',
  '/**',
  ' * By carrier: the templates its scans take, by provider code and `normalizeStatusWording` wording together, by code, by',
  ' * wording and by the source of a pattern that whole wording matches, for one that names a place. Null for a scan no',
  ' * template tells.',
  ' */',
  'export const SCAN_TEMPLATE_KEYS: Readonly<Record<string, {',
  '  readonly both?: Readonly<Record<string, ScanTemplateKey | null>>;',
  '  readonly codes?: Readonly<Record<string, ScanTemplateKey | null>>;',
  '  readonly wordings?: Readonly<Record<string, ScanTemplateKey | null>>;',
  '  readonly patterns?: Readonly<Record<string, ScanTemplateKey>>;',
  '}>> = {',
  ...Object.entries(carriers).sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([carrier, keys]) => [
    `  ${JSON.stringify(carrier)}: {`,
    ...['both', 'codes', 'wordings', 'patterns'].filter((kind) => keys[kind]).map((kind) => [kind, keys[kind]]).flatMap(([kind, map]) => [
      `    ${kind}: {`,
      ...(kind === 'patterns' ? Object.entries(map) : Object.entries(map).sort(([a], [b]) => a.localeCompare(b))).map(([key, value]) => `      ${JSON.stringify(key)}: ${JSON.stringify(value)},`),
      '    },',
    ]),
    '  },',
  ]),
  '};',
  '',
  '/** The templates of wordings that mean the same with any carrier, by `sharedWording` form. */',
  'export const SHARED_SCAN_TEMPLATES: Readonly<Record<string, ScanTemplateKey>> = {',
  ...sharedKeys.map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)},`),
  '};',
  '',
  '/** By stage, the templates of wordings that mean the same with any carrier at that stage alone, by `sharedWording` form. */',
  'export const STAGED_SCAN_TEMPLATES: Readonly<Record<string, Readonly<Record<string, ScanTemplateKey>>>> = {',
  ...stagedKeys.map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)},`),
  '};',
  '',
  '/** Those shared at any stage that name a site in 【】, as results show them, with … for the name. */',
  'export const SITE_SCAN_TEMPLATES: Readonly<Record<string, ScanTemplateKey>> = {',
  ...siteKeys.map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)},`),
  '};',
  '',
  '/** The shared wordings one carrier or more means another step by: they say which only once the carrier is known. */',
  'export const CARRIER_BOUND_WORDINGS: ReadonlySet<string> = new Set([',
  ...carrierKeys.map((wording) => `  ${JSON.stringify(wording)},`),
  ']);',
  '',
].join('\n');

if (process.argv.includes('--check')) {
  if (!existsSync(outputPath) || readFileSync(outputPath, 'utf8') !== content) {
    throw new Error('generated/scanTemplates.ts is stale. Run node scripts/generate-scan-templates.mjs.');
  }
  console.log('Scan templates are current.');
} else {
  writeFileSync(outputPath, content);
  console.log(`Wrote ${outputPath}: ${Object.keys(carriers).length} carriers, ${sharedKeys.length} shared wordings, ${stagedKeys.length} at a stage alone.`);
}
