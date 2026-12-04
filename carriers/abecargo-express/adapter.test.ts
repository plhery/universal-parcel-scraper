import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

// The form's page for a made-up number, as a host on ControlBox answers it.
const UNKNOWN = 'ZZNOTAGUIDE0000';
const NOT_FOUND = readFileSync(new URL('../vimenpaq/fixtures/rastreo-not-found-500.html', import.meta.url));
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Abecargo Express', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Abecargo Express', 'Abecargo', 'Abecargo Express Colombia']) expect(carrierIdFromName(name), name).toBe('abecargo-express');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('abecargo-express');
  });

  it('posts the number to the firm’s tracking form, and reads its missing guide as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(NOT_FOUND, { status: 500 }));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://cbone.controlbox.net/AbeCargo/cbone/app/rastreo/rastreo.asp');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: `nrogui=${UNKNOWN}&Submit=Buscar&ffw=00001` });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('sends nothing for a number the form cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['ABCDEFGHIJ', '1234567', `${UNKNOWN},${UNKNOWN}`, '1'.repeat(31)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
