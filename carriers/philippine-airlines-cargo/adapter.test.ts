import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { directTrackingNumber } from '../../core/adapter/track.js';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { parseTracking } from './parser.js';

const payload: unknown = JSON.parse(readFileSync(new URL('./fixtures/ready-for-pickup.json', import.meta.url), 'utf8'));
const unknown = { Table0: [], Table1: [], Table2: [], Table3: [] };
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

it("asks PAL's own iCMS server and reads the milestones in station wall time", async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(JSON.stringify(payload)));
  const tracker = adapter(environment(fetcher));
  const result = await tracker.track({ number: directTrackingNumber('philippine-airlines-cargo', '079-27914950') });

  expect(tracker.id).toBe('philippine-airlines-cargo');
  const url = new URL(String(fetcher.mock.calls[0]![0]));
  expect(url.origin + url.pathname).toBe('https://cargo.pal.com.ph/Services/Shipment/AWBTrackingService.svc/GetAWBTrackingRecord');
  expect(url.searchParams.get('CarrierCode')).toBe('079');
  expect(url.searchParams.get('AWBNo')).toBe('27914950');
  expect(result).toMatchObject({
    current_stage: 'ready_for_pickup', provider_code: 'NFD', last_status_text: 'Ready for pick-up', last_update_local: '2025-12-29T13:42',
  });
  expect(result.events?.map(event => [event.provider_code, event.location])).toEqual([
    ['NFD', 'MNL'], ['RCF', 'MNL'], ['ARR', 'MNL'], ['DEP', 'CGY'], ['MAN', 'CGY'], ['PRE', 'CGY'], ['RCS', 'CGY'], ['EXE', 'CGY'], ['BKD', 'CGY'],
  ]);
  expect(result.events?.some(event => event.time)).toBe(false);
});

it('reads an empty reply as no record and refuses another airline’s waybill unasked', async () => {
  expect(() => parseTracking(unknown, '27914950')).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
  expect(() => parseTracking(payload, '27914961')).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: undefined }));
  const fetcher = vi.fn<typeof fetch>();
  await expect(adapter(environment(fetcher)).track({ number: '126-27914950' })).rejects.toMatchObject({ kind: 'invalid_input' });
  expect(fetcher).not.toHaveBeenCalled();
});

it('is offered and asked about waybills from 079 whose last digit can be the check digit', async () => {
  expect(detectCarrierMatch('079-27914950')).toMatchObject({ carrier: 'unknown', confidence: 'low' });
  expect(recognitionCandidates('07927914950').map(({ carrier }) => carrier)).toContain('philippine-airlines-cargo');
  for (const number of ['07927914957', '07827914950', '0792791495']) expect(detectCarrierMatch(number).candidates, number).not.toContain('philippine-airlines-cargo');
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(JSON.stringify(payload))).mockResolvedValueOnce(Response.json(JSON.stringify(unknown)));
  const { recognize } = adapter(environment(fetcher));
  await expect(recognize!('07927914950')).resolves.toMatchObject({ known: true });
  await expect(recognize!('07999999992')).resolves.toEqual({ known: false });
  await expect(recognize!('27914950')).resolves.toEqual({ known: false });
  expect(fetcher).toHaveBeenCalledTimes(2);
});
