/**
 * Lists the values of recorded replies that no parser looks at (`testing/unread`).
 *
 *   npm run unread -- delhivery providers/ship24   those carriers and providers
 *   npm run unread -- --all                        every one, into the file UNREAD_REPORT names, else to the terminal
 *   npm run unread -- --baseline [names]           writes their paths, or every one's, into testing/unread/baseline.json
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const args = process.argv.slice(2);
const baseline = args.includes('--baseline');
const names = args.filter((name) => !name.startsWith('--'));
if (!names.length && !baseline && !args.includes('--all')) {
  console.error('Name the carriers to list, or --all, or --baseline.');
  process.exit(2);
}
const folders = names.map((name) => name.includes('/') ? name : `carriers/${name}`);
const missing = folders.filter((folder) => !existsSync(join(root, folder)));
if (missing.length) {
  console.error(`No such folder: ${missing.join(', ')}`);
  process.exit(2);
}
const { status } = spawnSync('npx', ['vitest', 'run', '--reporter=dot', ...(folders.length ? folders.map((folder) => `${folder}/`) : ['carriers/', 'providers/'])], {
  cwd: root, stdio: 'inherit', env: { ...process.env, UNREAD: baseline ? 'baseline' : 'list' },
});
process.exitCode = status ?? 1;
