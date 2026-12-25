/**
 * What the check of one file depends on, as one value that changes when any of it does: a check that passed for that
 * value would pass again (`passed.mjs`).
 *
 * A test depends on the text of all it loads and reads. Its files are found in the text of the sources, and too many
 * rather than too few: every string that is a relative path is a file it may load, and one that uses the file system
 * may read all of its own folder.
 *
 * Lint depends on the text of the file and on the types of what it imports. Those are the declarations TypeScript can
 * write from a module alone (`isolatedDeclarations`); a module it cannot do that for counts by its whole text and by the
 * types of its own imports.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';

const SOURCE = /\.(?:ts|mjs|js)$/;
/** A string that is a relative path, or its beginning up to a value put into it. */
const RELATIVE = /(?<=['"`])(?:\.\.(?=['"`/])|\.(?=\/))[\w@+./-]*/g;
/** A name of the package's own `imports`, which tsconfig.json gives the source file of. */
const OWN = /(?<=['"`])#[a-z][\w-]*(?=['"`])/g;
/** A string that may be a path from the folder the command runs in, or a part of one that is put together. */
const ROOTED = /['"`](\.?\w[\w@+-]*(?:[./][\w@+-]+)*)/g;
const USES_FILES = /['"](?:node:)?(?:fs|fs\/promises|child_process|worker_threads)['"]/;
/** An import() of a name only known as it runs. */
const COMPUTED = /(?:\bawait|\breturn|=>|[=(,:?])\s*import\(\s*(?!['"`\s?])/;
const AMBIENT = /^\s*declare\s+(?:global|module)\b/m;
const VARIABLE = /\bprocess\.env(?:\.|\[['"])([A-Z]\w+)/g;
/** Environment variables that change with the shell or the run, not with what a test does, and those the commands set themselves. */
const PASSING = /^(?:PATH|HOME|UNREAD_VALUES_DIR|GITHUB_\w+|CHECK|LINT_CLEAN|NODE_ENV|VITEST\w*)$/;
/** What the caches of names may grow to before they are read anew. */
const MOST_BYTES = 40_000_000;

const digest = (...parts) => {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(part).update('\0');
  return hash.digest();
};
const git = (root, ...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
const paths = (text) => [...new Set([...text.match(RELATIVE) ?? [], ...text.match(OWN) ?? []])];

/** What the text of a source names, apart from where it stands. `top`: the names in the package's own folder. */
export function namesIn(text, top = new Set()) {
  const files = USES_FILES.test(text);
  const rooted = files ? [...text.matchAll(ROOTED)].map(([, name]) => name).filter((name) => top.has(name.split('/', 1)[0])) : [];
  return { paths: paths(text), rooted: [...new Set(rooted)], files, computed: COMPUTED.test(text), ambient: AMBIENT.test(text),
    variables: [...new Set([...text.matchAll(VARIABLE)].map(([, name]) => name).filter((name) => !PASSING.test(name)))] };
}

/** Every file of the working tree Git tracks or would track, with the id of what it holds now. @returns {Map<string, string>} */
export function filesOf(root) {
  const ids = new Map();
  for (const line of git(root, 'ls-files', '-s', '-z').split('\0')) if (line) ids.set(line.slice(line.indexOf('\t') + 1), line.slice(7, line.indexOf(' ', 7)));
  for (const file of new Set(git(root, 'ls-files', '-m', '-o', '-d', '--exclude-standard', '-z').split('\0'))) {
    if (!file) continue;
    let held;
    try { held = readFileSync(path.join(root, file)); } catch { ids.delete(file); continue; }
    ids.set(file, createHash('sha1').update(`blob ${held.length}\0`).update(held).digest('hex'));
  }
  return ids;
}

/** The files not committed yet or, with none, those the branch wrote since it left main. */
export function changedFiles(root) {
  const asked = (...args) => { try { return git(root, ...args).split('\0').filter(Boolean); } catch { return []; } };
  const written = [...asked('diff', '--name-only', '-z', 'HEAD'), ...asked('ls-files', '-o', '--exclude-standard', '-z')];
  if (written.length) return written;
  const [since] = asked('merge-base', 'HEAD', 'origin/main');
  return since ? asked('diff', '--name-only', '-z', since.trim()) : [];
}

/** Where the checks of all worktrees of this repository keep what they know, or null outside of Git. */
export function cacheFolder(root) {
  try { return path.resolve(root, git(root, 'rev-parse', '--git-common-dir').trim(), 'checks'); } catch { return null; }
}

/** What `read` finds in each of the files, kept by the id of their text. */
function known(root, ids, wanted, cache, name, read) {
  const store = cache && path.join(cache, name), held = new Map(), added = [];
  try {
    if (statSync(store).size > MOST_BYTES) rmSync(store, { force: true });
    // A line another command was adding at the same moment may be torn.
    for (const line of readFileSync(store, 'utf8').split('\n')) try { const [id, found] = JSON.parse(line); held.set(id, found); } catch { /* read again */ }
  } catch { /* the first run */ }
  const found = new Map();
  for (const file of wanted) {
    const id = ids.get(file);
    if (!held.has(id)) {
      held.set(id, read(readFileSync(path.join(root, file), 'utf8')));
      added.push(JSON.stringify([id, held.get(id)]));
    }
    found.set(file, held.get(id));
  }
  if (store && added.length) { mkdirSync(cache, { recursive: true }); appendFileSync(store, `\n${added.join('\n')}\n`); }
  return found;
}

/** Files and folders by path, and what a path in one of them stands for. */
class Tree {
  folders = new Map();
  constructor(root, ids) {
    this.ids = ids;
    try { this.own = JSON.parse(readFileSync(path.join(root, 'tsconfig.json'), 'utf8')).compilerOptions.paths; } catch { /* no such names */ }
    for (const file of ids.keys()) for (let folder = path.posix.dirname(file); ; folder = path.posix.dirname(folder)) {
      const held = this.folders.get(folder);
      if (held) held.push(file); else this.folders.set(folder, [file]);
      if (folder === '.') break;
    }
  }

  /** The file at a path, as the runner and TypeScript find it, or the folder, with a slash. */
  at(name) {
    if (name.startsWith('#')) return this.own?.[name] ? this.at(this.own[name][0]) : null;
    const at = path.posix.normalize(name).replace(/(?<=.)\/$/, '');
    if (at.startsWith('..')) return null;
    for (const file of [at, at.replace(/\.js$/, '.ts'), `${at}.ts`]) if (this.ids.has(file)) return file;
    return this.folders.has(at) ? `${at}/` : null;
  }

  /** What a file names by a path from its own folder. Half a name, as in `./fixtures/day-${n}.json`, is its folder. */
  from(file, name) {
    if (name.startsWith('#')) return this.at(name);
    const at = path.posix.join(path.posix.dirname(file), name);
    return this.at(at) ?? (name.endsWith('/') ? null : this.at(path.posix.dirname(at)));
  }

  hash(name) {
    if (!name.endsWith('/')) return digest(name, this.ids.get(name) ?? '');
    return digest(name, ...[...this.folders.get(path.posix.normalize(name).replace(/(?<=.)\/$/, ''))].sort().flatMap((file) => [file, this.ids.get(file)]));
  }
}

/** Things that depend on one another. The value of some of them stands for them and all they depend on. */
class Graph {
  #at = new Map(); #names = []; #hashes = []; #edges = []; #stamp = new Int32Array(1 << 16); #turn = 0;

  add(name, hash, to = []) {
    const at = this.#node(name);
    this.#hashes[at] = hash;
    this.#edges[at] = to.map((other) => this.#node(other));
  }

  #node(name) {
    let at = this.#at.get(name);
    if (at === undefined) { at = this.#names.push(name) - 1; this.#at.set(name, at); this.#edges[at] = []; }
    return at;
  }

  has(name) { return this.#hashes[this.#at.get(name)] !== undefined; }
  *missing() { for (const [at, name] of this.#names.entries()) if (!this.#hashes[at]) yield name; }

  #walk(names, visit) {
    if (this.#stamp.length < this.#names.length) { this.#stamp = new Int32Array(this.#names.length); this.#turn = 0; }
    const turn = ++this.#turn, open = [];
    const reach = (at) => { if (this.#stamp[at] !== turn) { this.#stamp[at] = turn; open.push(at); } };
    for (const name of names) reach(this.#node(name));
    while (open.length) { const at = open.pop(); visit(at); this.#edges[at].forEach(reach); }
  }

  /** @param {string[]} names @returns {string[]} */
  of(...names) { const found = []; this.#walk(names, (at) => found.push(this.#names[at])); return found; }

  /** How many steps each thing is from the nearest of these files, by what names it. A folder is a step from what it holds. */
  steps(files) {
    const by = this.#names.map(() => []), found = new Map(), folders = new Set();
    for (const [at, to] of this.#edges.entries()) for (const other of to) by[other].push(at);
    for (const file of files) for (let folder = path.posix.dirname(file); folder !== '.'; folder = path.posix.dirname(folder)) folders.add(`${folder}/`);
    let open = files.map((name) => this.#at.get(name)), next = [...folders].map((name) => this.#at.get(name));
    for (let step = 0; open.length; step++) {
      for (const at of open) if (at !== undefined && !found.has(this.#names[at])) { found.set(this.#names[at], step); next.push(...by[at]); }
      open = next; next = [];
    }
    return found;
  }

  value(names, rest) {
    const sum = new Int32Array(8);
    this.#walk(names, (at) => { const hash = this.#hashes[at]; for (let word = 0; word < 8; word++) sum[word] ^= hash.readInt32LE(word * 4); });
    return digest(names.join('\0'), rest, sum).toString('hex').slice(0, 32);
  }
}

/** The installed packages, the copies this package holds of some and the runtime, for every check. */
export function surroundings(root, ids) {
  let packages = '';
  try { packages = JSON.stringify(JSON.parse(readFileSync(path.join(root, 'node_modules/.package-lock.json'), 'utf8')).packages); } catch { /* installed another way */ }
  const copies = [...ids].filter(([file]) => file.startsWith('vendor/')).map(([file, id]) => `${file}\0${id}`).sort();
  return digest(packages, ...copies, process.version, process.platform, process.arch, Intl.DateTimeFormat().resolvedOptions().timeZone).toString('hex');
}

/** One value for all files `reads` picks. */
export const treeValue = (root, reads, ids = filesOf(root)) => digest(surroundings(root, ids), ...[...ids].filter(([file]) => reads(file)).map(([file, id]) => `${file}\0${id}`).sort()).toString('hex').slice(0, 32);

const isTest = (file) => file.endsWith('.test.ts') && !file.endsWith('.live.test.ts');
/** The carrier or provider a file belongs to, as testing/unread counts them. */
export const ownerOf = (file) => /^((?:carriers|providers)\/[^/]+)\//.exec(file)?.[1];

/** What each test file loads and reads. */
export function testInputs(root, { ids = filesOf(root), cache = cacheFolder(root) } = {}) {
  const tree = new Tree(root, ids), graph = new Graph();
  const top = new Set([...ids.keys()].map((file) => file.split('/', 1)[0]));
  const names = known(root, ids, [...ids.keys()].filter((file) => SOURCE.test(file)), cache, `names-2-${digest(...[...top].sort()).toString('hex').slice(0, 8)}.jsonl`, (text) => {
    const found = namesIn(text, top);
    return [found.paths, found.rooted, Number(found.files), Number(found.computed), found.variables];
  });
  for (const file of ids.keys()) {
    const [relative, rooted, files, computed] = names.get(file) ?? [[], [], 0, 0];
    const to = new Set([...relative.map((name) => tree.from(file, name)), ...rooted.map((name) => tree.at(name))].filter(Boolean));
    if (files) {
      to.add(`${path.posix.dirname(file)}/`);
      // A path given to a helper that reads from a folder of its own, as `fixture('../../dhl/fixtures/day.json')`.
      for (const folder of [...to]) if (folder?.endsWith('/')) for (const name of relative) if (name.startsWith('../')) to.add(tree.at(path.posix.join(folder, name)));
      to.delete(null);
    }
    // A module picked as it runs may be any, with all that one imports.
    if (computed) to.add('./');
    // What a shared module leaves out of a reply is said beside it (testing/unread).
    const unread = file.replace(/\.ts$/, '.unread.json');
    if (unread !== file && ids.has(unread)) to.add(unread);
    if (isTest(file) && ownerOf(file)) to.add(`${ownerOf(file)}/`);
    to.delete(file);
    graph.add(file, tree.hash(file), [...to]);
  }
  for (const folder of [...graph.missing()]) graph.add(folder, tree.hash(folder));
  // What every run does around the files: its settings, and how it loads them.
  const settings = [...ids.keys()].filter((file) => /^(?:vitest\.config\.ts|tsconfig\.json|testing\/sourceImports\.ts|scripts\/lazy-modules\.mjs|testing\/(?:worker|unread)\/\w+\.m?[jt]s)$/.test(file)).map((file) => `${file}\0${ids.get(file)}`);
  const variables = new Set([...names.values()].flatMap(([, , , , used]) => used));
  const rest = digest(surroundings(root, ids), ...settings, ...[...variables].filter((name) => process.env[name] !== undefined).sort().map((name) => `${name}=${process.env[name]}`)).toString('hex');
  const always = ['testing/worker/setup.ts', 'testing/unread/track.ts', 'core/transport/xml.ts'].filter((file) => ids.has(file));
  let unjudged = {};
  try { unjudged = JSON.parse(readFileSync(path.join(root, 'testing/unread/baseline.json'), 'utf8')); } catch { /* every carrier is judged */ }
  return {
    files: [...ids.keys()].filter(isTest),
    of: (file) => graph.of(file, ...always),
    steps: (files) => graph.steps(files),
    value: (file) => graph.value([file, ...always], `${rest}\0${JSON.stringify(unjudged[ownerOf(file)] ?? null)}`),
    // The scripts' own tests, which Node runs (`npm run test:scripts`).
    scripts: [...ids.keys()].filter((file) => /^(?:trawl|scripts)\/[^/]+\.test\.mjs$/.test(file)),
    scriptValue: (file) => graph.value([file], rest),
  };
}

/** What the linter reads of each file: its text and the types it imports. `ts`: the TypeScript the rules use. */
export function lintInputs(root, ts, { ids = filesOf(root), cache = cacheFolder(root), context = () => '' } = {}) {
  const tree = new Tree(root, ids), graph = new Graph();
  const sources = [...ids.keys()].filter((file) => SOURCE.test(file));
  const typed = sources.filter((file) => file.endsWith('.ts'));
  const names = known(root, ids, typed, cache, 'imports-1.jsonl', (text) => [paths(text), Number(AMBIENT.test(text))]);
  // No file imports a test, so nobody asks for its types.
  const types = known(root, ids, typed.filter((file) => !/\.test\.ts$/.test(file)), cache, `types-1-${ts.version}.jsonl`, (text) => typesOf(ts, text));
  const files = (file, found) => found.map((name) => tree.from(file, name)).filter((name) => name && !name.endsWith('/') && name !== file).map((name) => `types of ${name}`);
  for (const file of ids.keys()) {
    const [text, imports] = types.get(file) ?? [null, null];
    graph.add(`types of ${file}`, text ? digest(file, text) : tree.hash(file), files(file, imports ?? names.get(file)?.[0] ?? []));
    graph.add(file, tree.hash(file), files(file, names.get(file)?.[0] ?? []));
  }
  const settings = ['eslint.config.mjs', 'tsconfig.json', ...sources.filter((file) => /^scripts\/eslint-[\w-]+\.mjs$/.test(file) && !file.endsWith('.test.mjs')),
    ...typed.filter((file) => file.endsWith('.d.ts') || names.get(file)[1])];
  const rest = digest(surroundings(root, ids), ...settings.map((file) => `${file}\0${ids.get(file)}`)).toString('hex');
  return { files: sources.filter((file) => !/^(?:generated|dist|coverage)\//.test(file)), of: (file) => graph.of(file), value: (file) => graph.value([file], `${rest}\0${context(file)}`) };
}

/** The types a module gives, when they can be written from its text alone, and the paths they name. */
function typesOf(ts, text) {
  const { outputText, diagnostics } = ts.transpileDeclaration(text, { reportDiagnostics: true,
    compilerOptions: { isolatedDeclarations: true, declaration: true, strict: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
  return diagnostics.length ? [null, null] : [digest(outputText).toString('hex'), paths(outputText)];
}
