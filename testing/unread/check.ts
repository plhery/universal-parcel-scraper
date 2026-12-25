/**
 * After a run: which values of the recorded replies no parser looked at, carrier by carrier (`track.ts`).
 *
 * A value of a JSON or XML reply has to be read, or named with the reason in the carrier's `unread.json`, by its path
 * (`*` stands for any part of it). A module several carriers share says it once for all of them, in
 * `<module>.unread.json` beside it. Carriers nobody has judged yet have their paths in `testing/unread/baseline.json`:
 * once a carrier has its own file, that one counts. Markup is only listed, by `npm run unread`: which of a page's
 * words are values, a person has to say.
 *
 * Only a carrier whose test files all ran, whole, is judged.
 */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';
import { runFolder } from './folder.js';
import type { Seen, Value, Values } from './track.js';

const ROOT = join(import.meta.dirname, '../..');
const BASELINE = join(import.meta.dirname, 'baseline.json');
type Reasons = Record<string, string>;

const json = <T>(file: string): T => JSON.parse(readFileSync(file, 'utf8')) as T;

function testFiles(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.test.ts') && !file.endsWith('.live.test.ts'))
    .map((file) => join(folder, file));
}

function merge(into: Values, from: Values): void {
  for (const [path, value] of Object.entries(from)) {
    const known = into[path];
    if (!known) { into[path] = { ...value }; continue; }
    if (!known.look && !value.look && known.twin !== value.twin) delete known.twin;
    known.filled += value.filled;
    if (value.look === 'read' || !known.look) known.look = value.look;
  }
}

/** What the files of a run left in `folder`, by the carrier or provider whose tests all ran. */
function wholeOwners(folder: string): Map<string, Seen> {
  const owners = new Map<string, Seen & { files: Set<string> }>();
  for (const name of readdirSync(folder)) {
    const { owner, file, seen } = json<{ owner: string; file: string; seen: Seen }>(join(folder, name));
    const known = owners.get(owner) ?? { json: {}, markup: {}, files: new Set<string>() };
    known.files.add(file);
    merge(known.json, seen.json);
    merge(known.markup, seen.markup);
    owners.set(owner, known);
  }
  for (const [owner, { files }] of owners) if (testFiles(join(ROOT, owner)).some((file) => !files.has(file))) owners.delete(owner);
  return owners;
}

const pattern = (path: string) => new RegExp(`^${path.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);

const judged = (owner: string): boolean => existsSync(join(ROOT, owner, 'unread.json'));

/** The files that say why a path of the carrier is left out: its own, and those of the shared modules its code imports. */
function reasonFiles(owner: string): string[] {
  const folder = join(ROOT, owner);
  const code = readdirSync(folder).filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts')).map((file) => readFileSync(join(folder, file), 'utf8')).join('\n');
  const shared = [...code.matchAll(/from '(\.\.?\/(?:[\w-]+\/)?[\w-]+)\.js'/g)].map(([, module]) => `${module}.unread.json`);
  return [...new Set(['unread.json', ...shared].map((file) => join(folder, file)))].filter((file) => existsSync(file));
}

/** What those files say of an unread path. */
function reasons(owner: string): (path: string) => string | undefined {
  const known = reasonFiles(owner).flatMap((file) => Object.entries(json<Reasons>(file))).map(([path, reason]) => ({ matches: pattern(path), reason }));
  return (path) => known.find(({ matches }) => matches.test(path))?.reason;
}

/** The paths no code asked for, without the ones that only repeat a value it read. */
const unreadPaths = (values: Values): [string, Value][] => Object.entries(values).filter(([, value]) => !value.look && !value.twin).sort(([a], [b]) => a < b ? -1 : 1);

/** Fields that hold a person's details: named, never shown. */
const PERSONAL = /name|address|addr|street|city|zip|post(?:al)?_?code|phone|mobile|tel\b|mail|sign|recei|recip|consignee|courier|driver|sender|shipper|operator|customer|contact|remark|note/i;
const shown = (path: string, { sample, label = '' }: Value): string => PERSONAL.test(`${path} ${label}`) ? 'a value, not shown' : `${label ? `${label} → ` : ''}${sample}`;

/** Every unread value of each owner, with what its files say of it. */
function listing(owners: Map<string, Seen>): string {
  const line = ([path, value]: [string, Value], note = '') => `  ${path}  ×${value.filled}  ${shown(path, value)}${note}`;
  return [...owners].sort(([a], [b]) => a < b ? -1 : 1).map(([owner, { json, markup }]) => {
    const explained = reasons(owner);
    const open: string[] = [];
    const known: string[] = [];
    for (const entry of unreadPaths(json)) {
      const reason = explained(entry[0]);
      (reason ? known : open).push(line(entry, reason ? `  — ${reason}` : ''));
    }
    const twins = Object.entries(json).filter(([, { look, twin }]) => !look && twin).map((entry) => line(entry, `  = ${entry[1].twin}`));
    const copied = Object.entries(json).filter(([, { look }]) => look === 'copied').map((entry) => line(entry));
    const words = unreadPaths(markup).filter(([, { sample }]) => /\d/.test(sample) || sample.length > 24);
    const part = (title: string, lines: readonly string[]) => lines.length ? [` ${title}`, ...lines] : [];
    if (!Object.keys(json).length && !Object.keys(markup).length) return `${owner}: no reply seen; its tests may hand the parser one that nothing parsed`;
    return [`${owner}: ${Object.keys(json).length} paths, ${open.length} unread`,
      ...part('unread', open), ...part('left out', known), ...part('the same as a value it reads', twins),
      ...part('only copied with the whole record: see whether the result names them', copied), ...part('text of a page nothing reads', words.map((entry) => line(entry)))].join('\n');
  }).join('\n\n');
}

export default function setup(project: TestProject): (() => void) | undefined {
  const { testNamePattern, watch } = project.vitest.config;
  if (testNamePattern || watch) return undefined;
  const folder = runFolder(tmpdir());
  process.env.UNREAD_VALUES_DIR = folder;
  return () => {
    try {
      const owners = wholeOwners(folder);
      const baseline = existsSync(BASELINE) ? json<Record<string, string[]>>(BASELINE) : {};
      const { UNREAD: mode, UNREAD_REPORT: report } = process.env;
      if (mode === 'list' && !report) console.log(`\n${listing(owners)}`);
      if (report) writeFileSync(report, `${listing(owners)}\n`);
      if (mode === 'baseline') {
        for (const [owner, { json: values }] of owners) baseline[owner] = unreadPaths(values).map(([path]) => path).filter((path) => !reasons(owner)(path));
        const open = Object.entries(baseline).filter(([owner, paths]) => paths.length && existsSync(join(ROOT, owner)) && !judged(owner)).sort(([a], [b]) => a < b ? -1 : 1);
        writeFileSync(BASELINE, `{\n${open.map(([owner, paths]) => ` ${JSON.stringify(owner)}: ${JSON.stringify(paths)}`).join(',\n')}\n}\n`);
      }
      if (mode) return;
      const failures = [...owners].flatMap(([owner, seen]) => {
        const explained = reasons(owner);
        const known = (path: string) => explained(path) ?? (!judged(owner) && baseline[owner]?.includes(path) ? 'not judged yet' : undefined);
        return unreadPaths(seen.json).filter(([path]) => !known(path)).map(([path, value]) => `  ${owner}  ${path}  (${shown(path, value)})`);
      });
      if (failures.length) throw new Error(`No parser looks at these values of recorded replies. Read each, or say in the carrier's unread.json, or in the one of the module it shares, why it is left out:\n${failures.join('\n')}`);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  };
}
