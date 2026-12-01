import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

// A made-up number, and the platform's answer for it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = JSON.stringify({ Susscess: true, success: true, TabList: [{ rsCount: 1, Data: [{ CheckinID: '', NO1: UNKNOWN, NO2: UNKNOWN,
  NO3: '', NO4: '', Transit: '', CityCN: '', CountryEn: '', Piece: '', trackLastTime: '', trackLast: '' }] }] });
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Suda International Supply Chain', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Suda International Supply Chain', '速达国际供应链管理(广州)有限公司', '速达国际供应链', 'Guangzhou Suda International']) expect(carrierIdFromName(name), name).toBe('suda-international');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('suda-international');
  });

  it('asks the platform as a guest of its own tenant, and reads the platform’s empty row as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('http://gzsdexp.jiyunamei.com:5903/ashx/a3.ashx');
    expect(fetcher.mock.calls[0]![1]!.body).toBe(`module=Track&method=query&guest=1&Company=gzsdexp&NOS=${UNKNOWN}&dataType=json`);
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['TEST', `${UNKNOWN},${UNKNOWN}`, '1'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
