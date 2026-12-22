import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseTracking } from './parser.js';
import { statusMap } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');

describe('Tamex tracking', () => {
  it('reads the public shipment with its latest carrier clock', () => {
    const result = parseTracking(fixture('found'), '32796769098312', 200);
    expect(result.current_stage).toBe('delivered');
    expect(result.last_update_local).toBe('2026-08-18');
    expect(result.events).toHaveLength(6);
    // The second warehouse receipt, after the sorting, is the destination's.
    expect(result.events!.map(event => event.stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit', 'in_transit',
      'accepted', 'registered']);
  });

  it('reads a failed delivery with the reason on its second line, and the parcel kept for another round', () => {
    const result = parseTracking(fixture('failed-attempt'), '35212641415477', 200);
    expect(result).toMatchObject({ current_stage: 'delivered', last_update_local: '2026-03-19' });
    expect(result.events!.slice(0, 5).map(event => [event.local_time, event.stage, event.description])).toEqual([
      ['2026-03-19', 'delivered', 'تم تسليم الشحنة للعميل بنجاح'],
      ['2026-03-18', 'out_for_delivery', 'الشحنة مع المندوب للتوصيل'],
      ['2026-03-18', 'in_transit', 'في المستودع لمحاولة توصيل اخرى'],
      ['2026-03-17', 'failed_attempt', 'فشل بالتوصيل: Delay التاجيل'],
      ['2026-03-16', 'out_for_delivery', 'الشحنة مع المندوب للتوصيل'],
    ]);
    expect(statusMap.stage(null, 'فشل بالتوصيل: delay التاجيل')).toBe('failed_attempt');
  });

  it('rejects a result for another shipment', () => {
    expect(() => parseTracking(fixture('found'), '30000000000000', 200)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('recognizes the carrier\'s explicit absence reply', () => {
    expect(() => parseTracking(fixture('unknown'), '30000000000000', 200)).toThrow(expect.objectContaining({ kind: 'not_found' }));
  });

  it('treats an unavailable route as a tracking failure', () => {
    expect(() => parseTracking('<html>Unavailable</html>', '30000000000000', 404)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads a wording its map lacks by the shared wording rules', () => {
    // Synthetic: the sample's newest row reworded.
    const result = parseTracking(fixture('found').replace('تم تسليم الشحنة للعميل بنجاح', 'Returned to sender'), '32796769098312', 200);
    expect(result).toMatchObject({ current_stage: 'returned', current_stage_source: 'wording:language' });
  });
});
