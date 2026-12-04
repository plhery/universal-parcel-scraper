import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

// A made-up number, which the tracker answers as unknown.
const UNKNOWN = 'TEST0000000001';
const shared = (name: string) => readFileSync(new URL(`../gzyl/fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const unknownReplies = () => vi.fn<typeof fetch>().mockResolvedValueOnce(reply(shared('no-track.json')))
  .mockResolvedValueOnce(reply(shared('page-unknown.html').replaceAll('NOTFOUND000001', UNKNOWN)));

describe('BYond Global Ship', () => {
  it('takes the firm’s names, claims no shape and reads the number out of links to its tracker and its site’s query page', () => {
    for (const name of ['BYond Global Ship', '比洋云仓', '深圳市比洋云仓物流科技有限公司', 'Byond Express']) expect(carrierIdFromName(name), name).toBe('byond-global-ship');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('byond-global-ship');
    for (const link of [`http://45.117.195.246:8082/trackIndex.htm?documentCode=${UNKNOWN}`,
      `http://www.byondglobalship.com/html/query.html?no=${UNKNOWN}&auto=1`]) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: UNKNOWN, carrier: 'byond-global-ship' });
    }
  });

  it('asks its own Hualei tracker over plain HTTP, and settles the interface’s no-row answer with the page', async () => {
    const fetcher = unknownReplies();
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      ['http://45.117.195.246:8082/selectTrack.htm?documentCode=TEST0000000001', 'GET'], ['http://45.117.195.246:8082/trackIndex.htm', 'POST'],
    ]);
    await expect(adapter(environment(unknownReplies())).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['TEST', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
