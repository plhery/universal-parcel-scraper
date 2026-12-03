import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

// A made-up number, and the system's answer for a number the tenant does not hold.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = JSON.stringify({ IsSuccess: true, Data: [{ OrderId: null, OrderNO: null, ReferenceNO: UNKNOWN, TrackingNumber: null,
  Country: null, LastTime: null, Activity: null, Status: '运单不存在', TrackList: null }], Message: '请求成功', Code: 200 });
const reply = (body: string) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Renxin Logistics', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Renxin Logistics', '上海任鑫物流有限公司', 'Shanghai Renxin Logistics']) expect(carrierIdFromName(name), name).toBe('renxin-logistics');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('renxin-logistics');
  });

  it('asks the firm’s YUNTISOFT host as its tracking page does, and reads 运单不存在 as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`http://shrx56.ytdns.net/AjaxHandler/AjaxHandler.ashx?action=getTrack&no=${UNKNOWN}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', headers: { Referer: 'http://shrx56.ytdns.net/member/ViewTracking.aspx' } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });
});
