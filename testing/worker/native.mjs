/**
 * Lets the test workers load the package's sources as Node loads any module, instead of through vitest's own loader, which
 * asks the main process for each of them: nine thousand when a test needs every carrier.
 *
 * Node strips the types itself, which leaves every line and column where it was. What it cannot strip is a constructor's
 * parameter properties, so those are written out first. And as in the built package, the adapter registry and the list
 * of status maps load a carrier's module when it is first asked for.
 */
import { readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadedOnFirstUse } from '../../scripts/lazy-modules.mjs';
import { REPLACES_MODULES } from './alone.ts';
import { withoutParameterProperties } from './parameterProperties.mjs';

const ROOT = new URL('../../', import.meta.url).href;
const { compilerOptions: { paths } } = JSON.parse(readFileSync(new URL('tsconfig.json', ROOT), 'utf8'));
/** The package's own import names, as TypeScript reads them. */
const own = new Map(Object.entries(paths).map(([name, [file]]) => [name, new URL(file, ROOT).href]));
const lazy = new Map([['generated/registry.ts', 'factories: {'], ['core/catalog/statusMaps.ts', 'STATUS_MAPS = {']].map(([file, opening]) => [new URL(file, ROOT).href, opening]));
/** Replies in XML are watched as those in JSON are (`testing/unread`). */
const [XML, WATCHED_XML] = ['core/transport/xml.ts', 'testing/unread/xml.ts'].map((file) => new URL(file, ROOT).href);
const isSource = (url) => url.startsWith(ROOT) && /\.ts(?:\?|$)/.test(url) && !url.includes('/node_modules/');

/** The folder of the carrier whose test file replaces modules. A module that stands for another is awaited, so the carrier's own can't be loaded later. */
let carrier;

registerHooks({
  resolve(name, context, next) {
    const url = own.get(name) ?? (name.startsWith('.') && name.endsWith('.js') && context.parentURL && isSource(context.parentURL) ? new URL(name.replace(/js$/, 'ts'), context.parentURL).href : null);
    if (url === XML && process.env.UNREAD_VALUES_DIR && context.parentURL !== WATCHED_XML) return { url: WATCHED_XML, format: 'module', shortCircuit: true };
    if (url) return { url, format: 'module', shortCircuit: true };
    const found = next(name, context);
    return name.endsWith('.json') ? { ...found, importAttributes: { type: 'json' } } : found;
  },
  load(url, context, next) {
    if (!isSource(url)) return next(url, context);
    const file = fileURLToPath(url);
    const source = stripTypeScriptTypes(withoutParameterProperties(file, readFileSync(file, 'utf8')));
    if (url.includes('.test.ts?') && REPLACES_MODULES.test(source)) {
      carrier = /\/carriers\/[^/]+\//.exec(url)?.[0];
      // vitest reads such a file with a parser that does not know import attributes: `resolve` gives them.
      return { format: 'module', shortCircuit: true, source: source.replace(/(?<=\.json') with \{ type: 'json' \}/g, (attribute) => ' '.repeat(attribute.length)) };
    }
    const opening = lazy.get(url);
    return { format: 'module', shortCircuit: true, source: opening ? loadedOnFirstUse(source.replace(/ +=/, ' ='), opening, (path) => carrier && path.includes(carrier)) : source };
  },
});
