import { describe, expect, it } from 'vitest';
import { parseTM4WebBill, readTM4WebTrace, tm4webViewerUrl } from '../maritime-ontario/tm4web.js';
import { site } from './adapter.js';

// Synthetic replies in the platform's layout: no National Delivery Systems bill is public.
const bill = {
  TLORDER: { BILL_NUMBER: '1234567 ' },
  ODRSTAT: [
    { OS_STATUS_CODE: 'DELIVERED', S_SHORT_DESCRIPTION: 'DELIVERED', OS_CHANGED: '2026-01-07 13:20:00.000000' },
    { OS_STATUS_CODE: 'ZZTEST', S_SHORT_DESCRIPTION: 'ZZ TEST', OS_CHANGED: '2026-01-06 08:00:00.000000' },
  ],
};

describe('National Delivery Systems tracking', () => {
  it('sends every type of its trace form, in its order, with the number under its own', () => {
    const url = new URL(tm4webViewerUrl(site, '1234567'));
    expect(url.origin).toBe('https://ndsweb.tmwcloud.com');
    expect(url.searchParams.getAll('trace_type[]')).toEqual(['BPTRACE', '~PTLORDER', 'PPTRACE']);
    expect(url.searchParams.getAll('search_value[]')[url.searchParams.getAll('trace_type[]').indexOf('~PTLORDER')]).toBe('1234567');
  });

  it('reads the trace\'s answer for an unknown number as not found, and a bill id as its bill', () => {
    expect(() => readTM4WebTrace({ NO_RESULTS: true }, '1234567', site)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(readTM4WebTrace({ DETAIL_LINE_ID: '42' }, '1234567', site)).toBe('42');
  });

  it('stages a code the shared wording rules read and keeps another without a stage, wall clocks local', () => {
    const result = parseTM4WebBill(bill, '1234567', site);
    expect(result).toMatchObject({ current_stage: 'delivered', last_update_local: '2026-01-07T13:20:00' });
    expect(result.events!.map((event) => [event.provider_code, event.stage])).toEqual([['DELIVERED', 'delivered'], ['ZZTEST', undefined]]);
  });

  it('refuses a bill for another number and a number outside the shape', () => {
    expect(() => parseTM4WebBill(bill, '7654321', site)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => site.normalize('ABCDEFG')).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    expect(() => site.normalize('12345678901')).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  });
});
