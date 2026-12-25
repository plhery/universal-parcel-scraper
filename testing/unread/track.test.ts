import { describe, expect, it } from 'vitest';
import { parseDelhivery } from '../../carriers/delhivery/parser.js';
import { load } from '../../core/transport/html.js';
import { takeSeen, watchReplies, watched } from './track.js';

const reply = (extra: object) => ({ statusCode: 200, data: [{ awb: '0000000000001', ...extra,
  status: { status: 'In Transit', statusType: 'UD', statusDateTime: '2026-01-03T14:00:00.000000', instructions: '' },
  trackingStates: [{ label: 'In Transit', scans: [{ scan: 'In Transit', scanDateTime: '2026-01-02T10:00:00', cityLocation: 'Example City', dock: 'Dock 9' }] }] }] });

describe('the values of a reply that a parser looks at', () => {
  it('tells the ones it reads from the ones it never asks for, and forgets the empty ones', () => {
    watchReplies();
    takeSeen();
    parseDelhivery(watched(reply({ lockerCode: '4711', lockerNote: ' ', lockerFee: 0, copyOfCity: 'Example City' })), '0000000000001');
    const { json } = takeSeen();
    const looks = Object.fromEntries(Object.entries(json).map(([path, { look }]) => [path, look]));
    expect(looks).toMatchObject({ 'data[].awb': 'read', 'data[].status.status': 'read', 'data[].trackingStates[].scans[].cityLocation': 'read',
      'data[].lockerCode': null, 'data[].trackingStates[].scans[].dock': null });
    expect(looks).not.toHaveProperty(['data[].lockerNote']);
    expect(looks).not.toHaveProperty(['data[].lockerFee']);
    expect(json['data[].copyOfCity']).toMatchObject({ look: null, twin: 'data[].trackingStates[].scans[].cityLocation' });
  });

  it('does not take what a test reads, nor a reply no parser asks for anything', () => {
    watchReplies();
    takeSeen();
    const data = watched(reply({ lockerCode: '4711' }));
    expect(data.data[0]!.awb).toBe('0000000000001');
    expect(takeSeen().json).toEqual({});
  });

  it('knows the words of a page by where they stand, but for its frame and its scripts', () => {
    watchReplies();
    takeSeen();
    load('<html><body><nav>Track 1</nav><table id="scans"><tr><td>Weight</td><td>2.5 kg</td></tr></table><script>var a = 1</script></body></html>');
    expect(takeSeen().markup).toEqual({
      'table#scans > tbody > tr > td[1]': { filled: 1, look: null, sample: 'Weight', label: '' },
      'table#scans > tbody > tr > td[2]': { filled: 1, look: null, sample: '2.5 kg', label: 'Weight' },
    });
  });

  it('knows the text after one that an entity cuts in pieces', () => {
    watchReplies();
    takeSeen();
    load('<reply><shop>Fish &amp; Chips</shop><dock>Dock 9</dock><door>Door 2</door></reply>', { xml: true });
    expect(takeSeen().markup).toEqual({
      'reply > shop': { filled: 1, look: null, sample: 'Fish & Chips', label: '' },
      'reply > dock': { filled: 1, look: null, sample: 'Dock 9', label: 'Fish & Chips' },
      'reply > door': { filled: 1, look: null, sample: 'Door 2', label: 'Dock 9' },
    });
  });

  it('watches a page of very many words without delay', () => {
    watchReplies();
    takeSeen();
    expect(load(`<p>${'x '.repeat(150_000)}</p>`)('p').text()).toHaveLength(300_000);
    takeSeen();
  }, 10_000);
});
