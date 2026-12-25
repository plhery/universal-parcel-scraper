import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * The package's own `#` imports as the source files tsconfig.json names. Tests read these; a built entry point takes its
 * file by the `imports` conditions of package.json.
 */
const { paths } = (JSON.parse(readFileSync(new URL('../tsconfig.json', import.meta.url), 'utf8')) as { compilerOptions: { paths: Record<string, [string]> } }).compilerOptions;
export const sourceImports = { alias: Object.fromEntries(Object.entries(paths).map(([name, [file]]) => [name, fileURLToPath(new URL(`../${file}`, import.meta.url))])) };
