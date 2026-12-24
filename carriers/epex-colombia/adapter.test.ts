import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { directTrackingNumber } from '../../core/adapter/track.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter } from './adapter.js';
import { parseTracking } from './parser.js';
import numbers from './numbers.json' with { type: 'json' };

const number = numbers.records[0]!.number;
const fixture = (name: string) => readFileSync(new URL('./fixtures/' + name + '.json', import.meta.url), 'utf8');
const history = fixture('history');

it('posts the full guide and preserves the dated status and distinct tied scans', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(history));
  const tracker = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
  const result = await tracker.track({ number: directTrackingNumber('epex-colombia', number) });
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    'https://epex.com.co/wp-json/epex-connect/v1/tracking',
    expect.objectContaining({ method: 'POST', body: JSON.stringify({ data: { ReferenciaEntrega: number } }) }),
  );
  expect(result).toMatchObject({
    status: 'exception', last_status_text: 'Incidencia', last_update_local: '2022-02-28T09:37:12',
  });
  expect(result.events).toHaveLength(5);
  expect(result.events?.filter(event => event.local_time === '2021-10-07T08:36:39').map(event => event.description))
    .toEqual(['Pendiente En Agencia', 'Descargado']);
  expect(result.events?.find(event => event.description === 'Pendiente En Agencia')).not.toHaveProperty('stage');
  expect(result).not.toHaveProperty('last_update');
});

it('requires an exact guide and only accepts the guide-specific missing response', () => {
  expect(() => parseTracking(history, '000000000000')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  expect(() => parseTracking(fixture('missing'), '000000000000')).toThrow(expect.objectContaining({ kind: 'not_found' }));
  expect(() => parseTracking(fixture('missing'), number)).toThrow(expect.objectContaining({ kind: 'schema' }));
});

it('gives the recipient and the delivery address, with the town alone when the parcel is collected at a branch', () => {
  const addressed = (street: string) => {
    const reply = JSON.parse(history);
    Object.assign(reply.parsed.EXPEDICION, {
      DESTINATARIO: 'Ana Ejemplo', DOMICILIO_DESTINATARIO: street, CDP_DESTINATARIO: '000000', POBLACION_DESTINATARIO: 'Pueblo Ejemplo',
    });
    return parseTracking(JSON.stringify(reply), number);
  };
  const result = addressed('Calle Ejemplo # 0 - 00');
  expect(result).toMatchObject({ receiver_name: 'Ana Ejemplo', receiver_address: 'Calle Ejemplo # 0 - 00\n000000 Pueblo Ejemplo' });
  expect(viewerText(result)).not.toMatch(/Ana Ejemplo|Calle Ejemplo/);
  expect(addressed('Oficina ')).toMatchObject({ receiver_address: '000000 Pueblo Ejemplo' });
});

it('keeps a scan that names who signed and leaves out one that holds a PIN', () => {
  const worded = (words: string) => parseTracking(history.replace('"ESTADO": "Descargado"', `"ESTADO": "${words}"`), number);
  expect(worded('Descargado, firmado por Persona Ejemplo').events)
    .toContainEqual(expect.objectContaining({ description: 'Descargado, firmado por Persona Ejemplo', stage: 'in_transit' }));
  expect(JSON.stringify(worded('Descargado, PIN 1234'))).not.toContain('1234');
});
