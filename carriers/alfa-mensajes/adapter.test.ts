import { expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter } from './adapter.js';
import delivered from './fixtures/delivered.json' with { type: 'json' };
import missing from './fixtures/missing.json' with { type: 'json' };
import numbers from './numbers.json' with { type: 'json' };
import { parseTracking } from './parser.js';

const number = numbers.records[0]!.number;

it('uses the public physical guide route and the carrier’s dated status movements', async () => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(delivered));
  const tracker = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
  const result = await tracker.track({ number });
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(`https://api.dimail.co/api/v1/public/notificaciones/${number}`,
    expect.objectContaining({ headers: expect.objectContaining({ Accept: 'application/json' }) }));
  expect(result).toMatchObject({
    status: 'delivered', last_status_text: 'entregado', last_update: '2026-10-21T18:42:09.328Z', delivered_at: '2026-10-21T18:42:09.328Z',
  });
  expect(result.events?.map(event => event.provider_code)).toEqual(['entregado', 'Asignado', 'casillero', 'revision']);
  expect(result.events?.find(event => event.provider_code === 'casillero')?.stage).toBeUndefined();
});

it('gives the recipient and the delivery address with its town', () => {
  const reply = { ...delivered, data: {
    ...delivered.data, nombreDestinatario: 'Ana Ejemplo', direccionDestinatario: 'Calle Ejemplo # 0 - 00', ciudad: 'Pueblo', departamento: 'Ejemplo',
  } };
  const result = parseTracking(JSON.stringify(reply), number, 200);
  expect(result).toMatchObject({ receiver_name: 'Ana Ejemplo', receiver_address: 'Calle Ejemplo # 0 - 00\nPueblo, Ejemplo' });
  expect(viewerText(result)).not.toMatch(/Ana Ejemplo|Calle Ejemplo/);
});

it('requires the exact physical guide and the native not-found response', () => {
  expect(() => parseTracking(JSON.stringify(missing), 'NF000000000', 404)).toThrow(expect.objectContaining({ kind: 'not_found' }));
  expect(() => parseTracking(JSON.stringify(delivered), 'NF000000000', 200)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  expect(() => parseTracking(JSON.stringify(missing), number, 200)).toThrow(expect.objectContaining({ kind: 'schema' }));
});
