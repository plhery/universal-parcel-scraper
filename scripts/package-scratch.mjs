import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** The package test's install folders in the temp folder, one per checkout, and the file in each that names its checkout. */
const PREFIX = 'parcel-scraper-package-';
const OWNER = 'checkout.txt';

const folderName = (root) => `${PREFIX}${createHash('sha256').update(root).digest('hex').slice(0, 8)}`;

/** The install folder of the checkout at `root`, inside `temp`. */
export function scratchFolder(temp, root) {
  return path.join(temp, folderName(root));
}

/** Write the checkout's path into its install folder. */
export function claimScratch(scratch, root) {
  writeFileSync(path.join(scratch, OWNER), root);
}

/**
 * Delete the install folders in `temp` whose checkout is gone, and return their paths. A folder that names no checkout,
 * or one its own name does not come from, stays: nothing shows whose it is.
 */
export function removeAbandonedScratch(temp) {
  return readdirSync(temp, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(PREFIX))
    .map((entry) => path.join(temp, entry.name))
    .filter((folder) => {
      const file = path.join(folder, OWNER);
      if (!existsSync(file)) return false;
      const root = readFileSync(file, 'utf8');
      if (path.basename(folder) !== folderName(root) || existsSync(root)) return false;
      rmSync(folder, { recursive: true, force: true });
      return true;
    });
}
