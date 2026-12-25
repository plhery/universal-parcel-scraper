/*
 * The Node copy of a compiled module that lists the carriers' modules in one object: each is loaded when its entry is
 * first read. Loaded as they are written, the adapter registry and the status maps bring thousands of modules of carriers
 * a process may never ask. An entry becomes a getter around `require`, which gives the very module an `import` of it
 * gives, without a promise, so whoever reads the object sees no difference.
 *
 * Only Node takes this copy, by the `imports` conditions of package.json. A bundler takes the module as compiled, since
 * it follows imports and not this `require`.
 */
const IMPORT = /^import \{ ([\w$, ]+) \} from '(\.[^']*\/carriers\/[^']+)';\n/gm;
const SPACE = /(?:\s|\/\/.*|\/\*[\s\S]*?\*\/)*/y;
const ENTRY = /(?:("[^"]+"|'[^']+'|[\w$]+)\s*:\s*)?([\w$]+)\s*(?:,|(?=\}))/y;

/** `source` with the entries of the object opened by `opening` loaded on first use, but for those of a module `now` says yes to. It throws when none can be. */
export function loadedOnFirstUse(source, opening, now = () => false) {
  const names = new Map();
  for (const [, list, path] of source.matchAll(IMPORT)) {
    if (now(path)) continue;
    for (const item of list.split(',')) {
      const [exported, local = exported] = item.trim().split(' as ');
      names.set(local, `require('${path}').${exported}`);
    }
  }
  const start = source.indexOf(opening) + opening.length;
  if (start < opening.length || source.indexOf(opening, start) !== -1) throw new Error(`Not one "${opening}" in the compiled module`);
  const entries = [];
  let end = start;
  const take = (pattern) => { pattern.lastIndex = end; const match = pattern.exec(source); if (match) end = pattern.lastIndex; return match; };
  while (take(SPACE) && source[end] !== '}') {
    const entry = take(ENTRY);
    if (!entry) throw new Error(`An entry of "${opening}" is no plain name: ${source.slice(end, end + 80)}`);
    const [, key = entry[2], name] = entry;
    entries.push(names.has(name) ? `get ${key}() { return ${names.get(name)}; }` : `${key}: ${name}`);
  }
  // An import something else reads as well stays an import.
  const elsewhere = new Set(`${source.slice(0, start)}${source.slice(end)}`.replace(IMPORT, '').replace(/"[^"\n]*"/g, '').match(/[\w$]+/g));
  const stays = (name) => !names.has(name) || elsewhere.has(name);
  const rest = (part) => part.replace(IMPORT, (line, list) => (list.split(',').some(item => stays(item.trim().split(' as ').at(-1))) ? line : ''));
  if (!entries.some(entry => entry.startsWith('get '))) throw new Error(`"${opening}" lists no module of a carrier`);
  return `import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);\n${rest(source.slice(0, start))}\n${entries.join(',\n')}\n${rest(source.slice(end))}`;
}
