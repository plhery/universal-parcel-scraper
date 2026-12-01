import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

// A made-up number, and the system's answer for a number it does not know.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = JSON.stringify({ data: [{ CNum: UNKNOWN, OtherName: '', OtherNum: '', list: [], ErrorCode: 'NotExistsCNum',
  ErrorMsg: '[运单号/转运单号]不存在!' }], code: 0, msg: '获取成功' });
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Jiachen International Express', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Jiachen International Express', '佳辰国际速递']) expect(carrierIdFromName(name), name).toBe('jiachen-express');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('jiachen-express');
  });

  it('asks the firm’s FlowLink tenant as its tracking page does, and reads NotExistsCNum as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`http://flowlinkjiachenexpress.changyunda.cn/APIAdmin/Account/TrackingSelectDomain?CNum=${UNKNOWN}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: '', headers: { Origin: 'https://www.jiachenexpress.com', Referer: 'https://www.jiachenexpress.com/' } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['TEST', `${UNKNOWN},${UNKNOWN}`, '1'.repeat(31)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
