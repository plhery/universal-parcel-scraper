import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { parseTracking } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');

describe('Velocity Express tracking', () => {
  it('reads the public shipment with its latest carrier clock', () => {
    const result = parseTracking(fixture('found'), 'VIN0392703', 200);
    expect(result.current_stage).toBe('delivered');
    expect(result.last_update_local).toBe('2026-11-04T18:08:26');
    expect(result.events).toHaveLength(13);
  });

  it('keeps who signed from a remark, and words one that holds a delivery code by its status instead', () => {
    const remarked = (remarks: string) => {
      const reply = JSON.parse(fixture('found'));
      reply[0].Child.find((row: { Statuscode: string }) => row.Statuscode === 'SPD').Remarks = remarks;
      return parseTracking(JSON.stringify(reply), reply[0].Parent[0].AirwayBill, 200);
    };
    const signed = remarked('Delivered, signed by A Neighbour');
    expect(signed).toMatchObject({ signed_by: 'A Neighbour', last_status_text: 'Delivered, signed by A Neighbour' });
    expect(signed.events![0]).toMatchObject({ provider_code: 'SPD', stage: 'delivered' });
    const coded = remarked('Delivered with OTP 1234');
    expect(coded.events![0]).toMatchObject({ description: 'Delivered', provider_code: 'SPD', stage: 'delivered' });
    expect(JSON.stringify(coded)).not.toContain('1234');
  });

  it('gives the recipient, the PIN code of the delivery and who received it', () => {
    const received = (name: string, code = 'SPD', remarks = 'Delivered') => {
      const reply = JSON.parse(fixture('found'));
      Object.assign(reply[0].Parent[0], { Consignee: 'Sample Recipient', Pincode: '000000' });
      Object.assign(reply[0].Child.find((row: { Statuscode: string }) => row.Statuscode === 'SPD'), { ReceivedBy: name, Statuscode: code, Remarks: remarks });
      return parseTracking(JSON.stringify(reply), reply[0].Parent[0].AirwayBill, 200);
    };
    const result = received('Sample Neighbour');
    expect(result).toMatchObject({ receiver_name: 'Sample Recipient', receiver_address: '000000', signed_by: 'Sample Neighbour' });
    expect(viewerText(result)).not.toMatch(/Sample (?:Recipient|Neighbour)|000000/);
    expect(received('Self')).toMatchObject({ signed_by: 'Self' });
    expect(normalizeCarrierResult(received('Customer')).signed_by).toBe('Recipient');
    // The remark's own name stands before the field, and a parcel that is not delivered has no signer.
    expect(received('Sample Neighbour', 'SPD', 'Delivered, signed by A Neighbour')).toMatchObject({ signed_by: 'A Neighbour' });
    expect(received('Sample Neighbour', 'OFD', 'Out for delivery')).not.toHaveProperty('signed_by');
  });

  it('rejects a result for another shipment', () => {
    expect(() => parseTracking(fixture('found'), 'VIN0000000', 200)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('recognizes the carrier\'s explicit absence reply', () => {
    expect(() => parseTracking(fixture('unknown'), 'VIN0000000', 404)).toThrow(expect.objectContaining({ kind: 'not_found' }));
  });

  it('treats an unavailable route as a tracking failure', () => {
    expect(() => parseTracking('<html>Unavailable</html>', 'VIN0000000', 404)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
});
