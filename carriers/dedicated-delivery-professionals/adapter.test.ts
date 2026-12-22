import { describe, expect, it, vi } from 'vitest';
import { parseTrackingInput } from '../../core/detection/index.js';
import { IndeterminateError, NotFoundError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseWbprotrk, wbprotrkUrl } from '../numark-transportation/wbprotrk.js';
import { adapter, tenant } from './adapter.js';

// Synthetic pages in the platform's layout: no Dedicated Delivery Professionals trace is public.
const form = (pro: string, message = '') => `<form name="main">${message ? `<font color="#FF0000"><b>${message}<br></b></font>` : ''}<input type="text" name="wbfb" value="${pro}"></form>`;
const cell = (value: string) => `<td><font size="1">${value}</font></td>`;
const row = (...values: string[]) => `<tr>${values.map(cell).join('')}</tr>`;
const page = (pro: string) => `<html><body>${form(pro)}<b>Pro: ${pro}</b><table>
${row('Signature', 'Status', 'Date', 'In', 'Out', 'Origin Term', 'Destination Term')}
${row('00000001', 'PICK UP MADE', '20260105', '', '', 'FRESNO', 'FRESNO')}
${row('A.SAMPLE', 'DELIVERED', '20260107', '1302', '1320', '', '')}
</table></body></html>`;
const PRO = '12345678';

describe('Dedicated Delivery Professionals PRO trace', () => {
  it('asks the carrier\'s own trace', async () => {
    expect(String(wbprotrkUrl(tenant, PRO))).toBe('https://my.ddpddl.com/cgi-bin/wbprotrk?wbfb=12345678&wbscac=&idbutton=Trace');
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(page(PRO)));
    const instance = adapter({ fetcher, env: {}, recorder: NOOP_RECORDER, trawl: null, browserExecutablePath: null });
    await expect(instance.track({ number: PRO })).resolves.toMatchObject({ last_status_text: 'DELIVERED' });
  });

  it('reads the rows newest first, without a stage for wording it has not seen', () => {
    const result = parseWbprotrk(page(PRO), PRO, tenant);
    expect(result).toMatchObject({ status: 'unknown', last_update_local: '2026-01-07T13:20:00', signed_by: 'A.SAMPLE' });
    expect(result.events).toEqual([
      { description: 'DELIVERED', local_time: '2026-01-07T13:20:00' },
      { description: 'PICK UP MADE', local_time: '2026-01-05', location: 'FRESNO' },
    ]);
    expect(JSON.stringify(result)).not.toContain('00000001');
  });

  it('reads the absence message for the requested number only', () => {
    const absent = form(PRO, 'Error: Bill not found');
    expect(() => parseWbprotrk(absent, PRO, tenant)).toThrow(NotFoundError);
    expect(() => parseWbprotrk(absent, '87654321', tenant)).toThrow(IndeterminateError);
  });

  it('reads the PRO number from a link to the trace', () => {
    expect(parseTrackingInput('https://my.ddpddl.com/cgi-bin/wbprotrk?wbfb=12345678&wbscac=&idbutton=Trace'))
      .toMatchObject({ trackingNumber: PRO, carrier: 'dedicated-delivery-professionals', source: 'link' });
  });
});
