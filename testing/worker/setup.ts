/**
 * Around each test file that shares its worker: the file starts with the runtime's own clock, globals, environment
 * variables and process listeners, and has to leave them so, because the next file finds whatever this one leaves. What
 * `vi` put in place is undone here; the rest is the file's to undo. A file that does not fails, and the next one starts
 * clean all the same.
 */
import { afterAll, vi } from 'vitest';
import { held, putBack } from './globals.js';

// Spies first: one that replaces a function of the fake clock puts that function back.
function undo(): void {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
}

undo();
const before = held();
afterAll(() => {
  undo();
  const left = putBack(before);
  if (left.length) throw new Error(`This file leaves changed: ${left.join(', ')}. The files after it in its worker would find it so: undo it in an afterAll, or use vi.stubGlobal or vi.stubEnv.`);
});
