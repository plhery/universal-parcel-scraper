import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NotFoundError } from '../../core/errors/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter } from './adapter.js';
import { parseTracking } from './parser.js';

const delivered = readFileSync(new URL('./fixtures/delivered.html', import.meta.url), 'utf8');
const missing = readFileSync(new URL('./fixtures/missing.html', import.meta.url), 'utf8');

const cells = (partner: string, signer: string, station: string) => delivered.replace('<td class="browse_item0 browse_item_time', `
  <td class="mbhide"><a data-content="&lt;div class=&quot;store&quot;&gt;&lt;span class=&quot;title&quot;&gt;Depot&lt;/span&gt;&lt;span class=&quot;value&quot;&gt;${station}&lt;/span&gt;&lt;/div&gt;"></a></td>
  <td class="browse_item0 mbhide" title="Last Mile Track. No."><span><a href="https://example.com">${partner}</a></span></td>
  <td class="browse_item0 mbhide" title="Delivered To">${signer}<span></span></td>$&`);

describe('BIZ Courier Track iT', () => {
  it('reads the exact result row and tracks its dated history', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(delivered));
    const result = await adapter({ trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {}, fetcher }).track({ number: 'SWS43517108' });
    expect(result).toMatchObject({ current_stage: 'delivered', last_update: '2020-07-22T08:51:10Z' });
    expect(result.events).toHaveLength(9);
    expect(result.events).toContainEqual(expect.objectContaining({ provider_code: 'INDEL', stage: 'out_for_delivery' }));
    expect(result.events).toContainEqual(expect.objectContaining({ provider_code: 'ONTOU', stage: 'in_transit' }));
  });

  it("reads the last-mile partner's number and who took the parcel", () => {
    const result = parseTracking(cells('1234567895', 'ANN EXAMPLE', 'AA-BB from ACS SAMPLE'), 'SWS43517108');
    expect(result).toMatchObject({ delivery_carrier: 'acs-courier', delivery_tracking_number: '1234567895', signed_by: 'ANN EXAMPLE' });
    expect(viewerText(result)).not.toContain('ANN EXAMPLE');
    expect(parseTracking(cells('BZ000000001', '', 'OMEST SRL'), 'SWS43517108')).toMatchObject({ delivery_carrier: 'omest', delivery_tracking_number: 'BZ000000001' });
    const other = parseTracking(cells('000000001', ' ', 'SAMPLE LTD'), 'SWS43517108');
    expect(other).toMatchObject({ delivery_tracking_number: '000000001' });
    expect(other).not.toHaveProperty('delivery_carrier');
    expect(other).not.toHaveProperty('signed_by');
    expect(normalizeCarrierResult(parseTracking(cells('', 'the customer', ''), 'SWS43517108')).signed_by).toBe('Recipient');
  });

  it('names no partner without a number of its own, and no signer before the delivery', () => {
    for (const partner of ['', 'SWS43517108']) {
      expect(parseTracking(cells(partner, '', 'OMEST SRL'), 'SWS43517108')).not.toHaveProperty('delivery_tracking_number');
    }
    const waiting = cells('', 'ANN EXAMPLE', '').replaceAll('Delivered</', 'Pending For Delivery</').replace('DLIVRD#', '#');
    expect(parseTracking(waiting, 'SWS43517108')).not.toHaveProperty('signed_by');
  });

  it('separates an explicit empty result from a mismatched shipment and malformed HTML', () => {
    expect(() => parseTracking(missing, 'SWS99999999')).toThrow(NotFoundError);
    expect(() => parseTracking(delivered, 'SWS4351710')).toThrow(/matching shipment/);
    expect(() => parseTracking('<html></html>', 'SWS43517108')).toThrow(/Missing Track iT results/);
  });
});
