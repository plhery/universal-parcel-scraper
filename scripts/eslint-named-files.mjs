/**
 * Type information for a lint run that names its files: a program of those
 * files and what they import. The project service, which editors and a run over
 * the whole repository keep, opens every carrier for the first file it is asked
 * about. A file's types come from its imports alone, since no file of the
 * project declares globals, so the rules see the same types either way.
 */
import { globSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

/** Runs that read a file more than once, write it, or need a configuration that can be copied. */
const WHOLE = /^--(?:fix|cache|concurrency|print-config|inspect-config|stdin|init|env-info)/;

/** The `.ts` files the command names, by file or folder, or null when it names none, all, or a pattern. */
export function namedFiles(argv, root) {
  if (!/[\\/]eslint(?:\.js)?$/.test(argv[1] ?? '')) return null;
  const args = argv.slice(2);
  if (args.some((arg) => WHOLE.test(arg) || (!arg.startsWith('-') && /[*?{[]/.test(arg)))) return null;
  const files = new Set();
  for (const arg of args.filter((value) => !value.startsWith('-'))) {
    const at = path.resolve(arg);
    if (at === root) return null;
    const stat = statSync(at, { throwIfNoEntry: false });
    if (stat?.isDirectory()) for (const file of globSync('**/*.ts', { cwd: at, exclude: ['**/node_modules'] })) files.add(path.join(at, file));
    else if (stat && at.endsWith('.ts')) files.add(at);
  }
  return files.size ? [...files] : null;
}

/** The parser options for this run. */
export function typeInformation(root, argv = process.argv) {
  const files = namedFiles(argv, root);
  if (!files) return { projectService: true, tsconfigRootDir: root };
  const config = ts.getParsedCommandLineOfConfigFile(path.join(root, 'tsconfig.json'), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {}, readDirectory: () => [] });
  return { programs: [ts.createProgram(files, config.options)] };
}
