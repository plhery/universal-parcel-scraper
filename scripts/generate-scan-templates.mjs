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
 * language, a stage the template's disagrees with, and two templates for one key of a carrier.
 *
 * A template says no more than its wording does, so a wording one carrier's entry templates is the same scan
 * with any other carrier: those are the shared wordings. A wording whose entries disagree, on the template,
 * its language or the stage, stays with the carriers that name one, unless two name the same template and
 * nine carriers in ten give its stage. So does a single word only one carrier's entry templates.
 *
 * Results show a wording without what plainWords takes out of it, such as the sentence that announces a link, so a wording
 * is keyed as the carrier gives it and as results show it.
 * `--check` fails when the committed file is stale.
 */
import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { respelled } from '../core/status/spelling.ts';

// The sources import each other as the build names them, ".js".
registerHooks({
  resolve: (specifier, context, next) => next(context.parentURL?.endsWith('.ts') && /^\..*\.js$/.test(specifier)
    ? specifier.replace(/\.js$/, '.ts') : specifier, context),
});
const { plainWords } = await import('../core/result/plainWords.ts');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputPath = path.join(root, 'generated', 'scanTemplates.ts');
const read = (file) => JSON.parse(readFileSync(path.join(root, file), 'utf8'));

/** The same as `normalizeStatusWording` in core/status/statusMap.ts. */
const normalize = (wording) => respelled(wording.trim().split(/\s+/).join(' ')).toLocaleLowerCase('en-US').slice(0, 500);
const placeholder = /<[^>]+>|…/;
/** A pattern's source: the wording in `normalize` form with something in place of each placeholder. */
const patternOf = (wording) => normalize(wording).split(placeholder)
  .map((part) => part.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')).join('.+');
/** The same as `sharedWording` in core/status/templates.ts. */
const shared = (wording) => normalize(wording).replace(/[\s.!。]+$/u, '');

/** A wording as the carrier gives it, then as results show it where that differs. */
const given = (wording) => {
  const shown = plainWords(wording);
  return normalize(shown) === normalize(wording) ? [wording] : [wording, shown];
};

/** A word alone, such as "Departure", which can be a flight's with one carrier and a truck's with another. */
const oneWord = /^[\p{Script=Latin}\p{Script=Cyrillic}]+$/u;

const { languages, templates } = read('data/scan-templates.json');
const stages = new Set(read('data/stages.json'));
const problems = [];
for (const [id, template] of Object.entries(templates)) {
  if (!/^[a-z][a-z0-9_]*$/.test(id)) problems.push(`template ${id}: the id is not snake_case`);
  if (!stages.has(template.stage)) problems.push(`template ${id}: unknown stage ${template.stage}`);
  const given = Object.keys(template.text);
  if (given.join() !== languages.join()) problems.push(`template ${id}: needs ${languages.join(', ')} in that order`);
  for (const language of languages) {
    const text = template.text[language];
    if (typeof text !== 'string' || !text || text !== text.trim()) problems.push(`template ${id}: no ${language} text`);
  }
}

/** Whether a stage is the template's. The way back is an exception until the sender has the parcel, or a return where the history ends with it. */
const says = (template, stage) => stage === template?.stage || (template?.stage === 'returned' && stage === 'exception');

const carriers = {};
/** Every wording of an entry, in `shared` form: its template keys, the carriers that name one, and each carrier's stage. */
const wordingUse = new Map();
for (const folder of readdirSync(path.join(root, 'carriers')).sort()) {
  const file = `carriers/${folder}/statuses.json`;
  if (!existsSync(path.join(root, file))) continue;
  const codes = new Map();
  const wordings = new Map();
  const patterns = new Map();
  const add = (keys, key, value, at) => {
    const known = keys.get(key);
    if (known && (known[0] !== value[0] || known[1] !== value[1])) {
      problems.push(`${file} entry ${at}: ${JSON.stringify(key)} is already ${known.join('/')}, not ${value.join('/')}`);
    } else keys.set(key, value);
  };
  const { entries } = read(file);
  entries.forEach((entry, at) => {
    for (const [wording, language] of [[entry.wording, entry.language], [entry.english, 'en']]) {
      if (!wording || placeholder.test(wording)) continue;
      for (const key of new Set(given(wording).map(shared))) {
        const use = wordingUse.get(key) ?? { keys: new Set(), named: new Set(), stages: new Set() };
        if (entry.template) {
          use.keys.add(JSON.stringify([entry.template, language]));
          use.named.add(folder);
        }
        if (entry.stage) use.stages.add(`${entry.stage} ${folder}`);
        wordingUse.set(key, use);
      }
    }
    if (entry.template === undefined) return;
    const template = templates[entry.template];
    if (!template) return problems.push(`${file} entry ${at}: unknown template ${entry.template}`);
    if (!entry.language) return problems.push(`${file} entry ${at}: a templated entry needs its language`);
    if (entry.stage && !says(template, entry.stage)) {
      return problems.push(`${file} entry ${at}: stage ${entry.stage}, but ${entry.template} is ${template.stage}`);
    }
    const key = [entry.template, entry.language];
    if (!entry.wording) {
      if (entry.code === undefined) problems.push(`${file} entry ${at}: a templated entry needs a code or a wording`);
      else add(codes, String(entry.code), key, at);
    } else if (placeholder.test(entry.wording)) {
      const ownCode = entry.code !== undefined && !entries.some((other) => other.code === entry.code
        && (other.template !== entry.template || other.language !== entry.language));
      if (ownCode) add(codes, String(entry.code), key, at);
      const said = entry.wording.split(placeholder).join('').replace(/[^\p{L}]/gu, '');
      if (said.length > 5) for (const wording of given(entry.wording)) add(patterns, patternOf(wording), key, at);
      else if (!ownCode) problems.push(`${file} entry ${at}: says too little around its placeholder to be told by its wording`);
    } else {
      for (const wording of given(entry.wording)) add(wordings, normalize(wording), key, at);
      if (entry.english) for (const wording of given(entry.english)) add(wordings, normalize(wording), [entry.template, 'en'], at);
    }
  });
  if (codes.size || wordings.size || patterns.size) {
    carriers[folder] = {
      ...(codes.size ? { codes: Object.fromEntries([...codes].sort(([a], [b]) => a.localeCompare(b))) } : {}),
      ...(wordings.size ? { wordings: Object.fromEntries([...wordings].sort(([a], [b]) => a.localeCompare(b))) } : {}),
      ...(patterns.size ? { patterns: Object.fromEntries([...patterns].sort(([a], [b]) => a.localeCompare(b))) } : {}),
    };
  }
}
const sharedKeys = [...wordingUse].flatMap(([wording, { keys, named, stages: stated }]) => {
  if (!wording || keys.size !== 1 || (named.size < 2 && oneWord.test(wording))) return [];
  const [template, language] = JSON.parse([...keys][0]);
  // A carrier that also gives the wording another stage by a code of its own, as on the way back, still agrees.
  const agree = new Set([...stated].filter((stage) => says(templates[template], stage.split(' ')[0])).map((stage) => stage.split(' ')[1]));
  const agreeing = [...stated].filter((stage) => agree.has(stage.split(' ')[1])).length;
  const settled = agreeing === stated.size || (named.size > 1 && agreeing >= stated.size * 0.9);
  return settled ? [[wording, [template, language]]] : [];
}).sort(([a], [b]) => a.localeCompare(b));

if (problems.length) throw new Error(`Scan templates:\n${problems.join('\n')}`);

const content = [
  '/* This file is generated by scripts/generate-scan-templates.mjs from the carriers\' statuses.json. Do not edit. */',
  '',
  '/** A scan template\'s id and the language of the carrier wording it stands for. */',
  'export type ScanTemplateKey = readonly [template: string, language: string];',
  '',
  '/**',
  ' * By carrier: the templates its scans take, by provider code, by `normalizeStatusWording` wording and by the',
  ' * source of a pattern that whole wording matches, for one that names a place.',
  ' */',
  'export const SCAN_TEMPLATE_KEYS: Readonly<Record<string, {',
  '  readonly codes?: Readonly<Record<string, ScanTemplateKey>>;',
  '  readonly wordings?: Readonly<Record<string, ScanTemplateKey>>;',
  '  readonly patterns?: Readonly<Record<string, ScanTemplateKey>>;',
  '}>> = {',
  ...Object.entries(carriers).flatMap(([carrier, keys]) => [
    `  ${JSON.stringify(carrier)}: {`,
    ...Object.entries(keys).flatMap(([kind, map]) => [
      `    ${kind}: {`,
      ...Object.entries(map).map(([key, value]) => `      ${JSON.stringify(key)}: ${JSON.stringify(value)},`),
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
].join('\n');

if (process.argv.includes('--check')) {
  if (!existsSync(outputPath) || readFileSync(outputPath, 'utf8') !== content) {
    throw new Error('generated/scanTemplates.ts is stale. Run node scripts/generate-scan-templates.mjs.');
  }
  console.log('Scan templates are current.');
} else {
  writeFileSync(outputPath, content);
  console.log(`Wrote ${outputPath}: ${Object.keys(carriers).length} carriers, ${sharedKeys.length} shared wordings.`);
}
