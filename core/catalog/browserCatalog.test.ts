import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { CARRIER_CATALOG, CARRIER_IDS, DETECTION_RULE_IDS } from '../../generated/catalog.js';
import { CARRIER_CATALOG as BROWSER_CATALOG } from '../../generated/catalog.browser.js';
import { carrierPages } from '../../pages.js';
import { AUTOMATIC_CARRIER_IDS, CARRIER_NAMES, isAutomaticCarrier } from './definitions.js';
import { CARRIERS, carrierInfo, SELECTABLE_CARRIERS } from './index.js';
import { TRACKING_LINK_RULES, trackingLinkRules } from './linkRules.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const NODE_ONLY_KEYS = ['canaryUrl', 'trackingSearchUrl', 'helpUrl'] as const;
const NODE_ONLY_MODULES = ['generated/catalog.ts', 'generated/carrierPages.ts', 'generated/canaryUrls.ts'];
const packageImports: Record<string, Record<string, string>> = JSON.parse(read('package.json')).imports;
const catalogImport = packageImports['#catalog']!;

/** A built target of the package's `imports`, as its source file. */
const sourceOf = (target: string) => target.replace(/^\.\/dist\//, '').replace(/\.js$/, '.ts');

/** The modules a file imports or re-exports for their values, as files under the root; packages are left out. */
function staticImports(file: string, condition: 'browser' | 'default'): string[] {
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, false);
  const found: string[] = [];
  for (const statement of source.statements) {
    if (!(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement))) continue;
    const specifier = statement.moduleSpecifier;
    if (!specifier || !ts.isStringLiteral(specifier)) continue;
    if (ts.isImportDeclaration(statement) && statement.importClause) {
      const clause = statement.importClause;
      const named = clause.namedBindings;
      if (clause.isTypeOnly || (!clause.name && named && ts.isNamedImports(named) && named.elements.length && named.elements.every((element) => element.isTypeOnly))) continue;
    }
    if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      if (statement.isTypeOnly || (clause && ts.isNamedExports(clause) && clause.elements.length && clause.elements.every((element) => element.isTypeOnly))) continue;
    }
    const name = specifier.text;
    const own = packageImports[name];
    if (own) found.push(sourceOf(own[condition] ?? own.default!));
    else if (name.startsWith('.')) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), name));
      const typescript = target.replace(/\.js$/, '.ts');
      found.push(existsSync(path.join(root, typescript)) ? typescript : target);
    }
  }
  return found;
}

function reachable(entry: string, condition: 'browser' | 'default'): Set<string> {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (file.endsWith('.ts')) queue.push(...staticImports(file, condition));
  }
  return seen;
}

describe('the browser catalog', () => {
  it('keeps the canary, search and help pages out of what a browser bundle of the main and app entries imports', () => {
    expect(sourceOf(catalogImport.browser!)).toBe('generated/catalog.browser.ts');
    expect(sourceOf(catalogImport.default!)).toBe('generated/catalog.ts');
    for (const entry of ['index.ts', 'app.ts']) {
      const browser = reachable(entry, 'browser');
      expect(browser.has('generated/catalog.browser.ts')).toBe(true);
      expect(NODE_ONLY_MODULES.filter((file) => browser.has(file))).toEqual([]);
      // In Node the same entries read the whole table.
      expect(reachable(entry, 'default').has('generated/catalog.ts')).toBe(true);
    }
    const text = read('generated/catalog.browser.ts');
    expect(NODE_ONLY_KEYS.filter((key) => text.includes(`"${key}":`))).toEqual([]);
    expect(Object.values(BROWSER_CATALOG).some((entry) => NODE_ONLY_KEYS.some((key) => key in entry))).toBe(false);
  });

  it('reads a number, a text and a carrier without the date library', () => {
    for (const entry of ['core/detection/index.ts', 'core/catalog/index.ts', 'core/catalog/parcel.ts', 'core/catalog/recognition.ts']) {
      const loaded = [...reachable(entry, 'browser')].filter((file) => file.endsWith('.ts'));
      expect(loaded.filter((file) => /from 'luxon'/.test(read(file))), entry).toEqual([]);
    }
  });

  it("names each carrier's rules after it, whatever their place", () => {
    expect(CARRIER_IDS).toEqual(Object.keys(CARRIER_CATALOG));
    for (const id of CARRIER_IDS) {
      const { detection } = JSON.parse(read(`carriers/${id}/carrier.json`)) as { detection: { id: string; namedOnly?: boolean }[] };
      expect(DETECTION_RULE_IDS[id], id).toEqual(detection.filter((rule) => !rule.namedOnly).map((rule) => rule.id));
    }
  });

  // Core reads one carrier at a time, and a browser bundle drops the tables of them all (`scripts/test-package.mjs`).
  it('gives in its tables what it reads one carrier at a time', () => {
    expect(Object.keys(CARRIERS)).toEqual(CARRIER_IDS);
    expect(CARRIER_IDS.filter((id) => CARRIERS[id] !== carrierInfo(id))).toEqual([]);
    expect(SELECTABLE_CARRIERS).toEqual(CARRIER_IDS.filter((id) => CARRIER_CATALOG[id].selectable).map((id) => carrierInfo(id)));
    expect([...AUTOMATIC_CARRIER_IDS]).toEqual(CARRIER_IDS.filter(isAutomaticCarrier));
    expect([...CARRIER_NAMES.keys()]).toEqual([...AUTOMATIC_CARRIER_IDS]);
    expect(TRACKING_LINK_RULES).toBe(trackingLinkRules());
    for (const id of ['toString', 'no-such-carrier'] as unknown as (typeof CARRIER_IDS)[number][]) {
      expect(isAutomaticCarrier(id)).toBe(false);
      expect(carrierInfo(id)).toBe(CARRIERS.unknown);
    }
  });

  it('gives Node the whole table, in the order of data/catalog.json', () => {
    expect(JSON.stringify(CARRIER_CATALOG)).toBe(JSON.stringify(JSON.parse(read('data/catalog.json'))));
  });

  it("serves each carrier's search and help pages from the pages entry", () => {
    const withPages = Object.entries(CARRIER_CATALOG).filter(([, entry]) => entry.trackingSearchUrl || entry.helpUrl);
    expect(withPages.length).toBeGreaterThan(0);
    for (const [id, entry] of Object.entries(CARRIER_CATALOG) as [keyof typeof CARRIER_CATALOG, (typeof CARRIER_CATALOG)[keyof typeof CARRIER_CATALOG]][]) {
      const expected = Object.fromEntries((['trackingSearchUrl', 'helpUrl'] as const).filter((key) => entry[key] !== undefined).map((key) => [key, entry[key]]));
      expect(carrierPages(id)).toEqual(expected);
    }
    const [id] = withPages[0]!;
    const pages = carrierPages(id as keyof typeof CARRIER_CATALOG);
    pages.helpUrl = 'https://example.invalid/';
    expect(carrierPages(id as keyof typeof CARRIER_CATALOG).helpUrl).not.toBe('https://example.invalid/');
  });
});
