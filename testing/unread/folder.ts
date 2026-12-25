/** The folder in the temp folder where the test files of one run leave what was read of their replies. Its name holds the run's process. */
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const PREFIX = 'unread-values-';

function runs(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Another user's process answers that it may not be signalled.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** A new folder for this run. A run that was killed leaves its own behind: those go first. */
export function runFolder(temp: string): string {
  for (const name of readdirSync(temp)) {
    const pid = name.startsWith(PREFIX) ? /^(\d+)-/.exec(name.slice(PREFIX.length))?.[1] : undefined;
    if (pid && !runs(Number(pid))) rmSync(join(temp, name), { recursive: true, force: true });
  }
  return mkdtempSync(join(temp, `${PREFIX}${process.pid}-`));
}
