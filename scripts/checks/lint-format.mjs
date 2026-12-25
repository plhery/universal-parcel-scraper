/** ESLint's own report, and the files it found nothing in, for `scripts/lint.mjs`. */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { ESLint } from 'eslint';

export default async function format(results, { cwd }) {
  const stylish = await new ESLint({ cwd }).loadFormatter('stylish');
  if (process.env.LINT_CLEAN) writeFileSync(process.env.LINT_CLEAN, JSON.stringify(results.filter(({ messages }) => !messages.length).map(({ filePath }) => path.relative(cwd, filePath))));
  return stylish.format(results);
}
